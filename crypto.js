// ===================================
// Stepflow - Credential Encryption
// AES-256-GCM + PBKDF2 + IndexedDB
// v1.9.3
// ===================================
//
// Architecture:
//   Password → PBKDF2 (600k iterations) → AES-256-GCM CryptoKey
//   CryptoKey → stored in IndexedDB (non-extractable, survives refresh)
//   Credentials → encrypted with AES-GCM → stored in localStorage
//
// The CryptoKey in IndexedDB is non-extractable: even JS with full
// access to IndexedDB cannot read the raw key bytes. It can only be
// used via crypto.subtle.encrypt/decrypt.
//
// Flow:
//   First time:  password → deriveKey → store in IDB → encrypt creds
//   Refresh:     restoreVault() → reads CryptoKey from IDB → ready
//   Lock / idle: lockVault() → delete CryptoKey from IDB → password needed
//

// ===================================
// Constants
// ===================================

const VAULT_DB_NAME = 'stepflow_vault';
const VAULT_DB_VERSION = 1;
const VAULT_STORE_NAME = 'keys';
const VAULT_KEY_ID = 'master_key';
const VAULT_SALT_ID = 'master_salt';
const VAULT_TEST_KEY = 'stepflow_vault_test';
const VAULT_PROFILES_KEY = 'stepflow_encrypted_profiles';

const CRYPTO_SALT_LENGTH = 16;
const CRYPTO_IV_LENGTH = 12;
const PBKDF2_ITERATIONS = 600000;

// ===================================
// Module state
// ===================================

let _db = null;
let _cachedKey = null;

// ===================================
// IndexedDB helpers
// ===================================

function openVaultDB() {
    return new Promise((resolve, reject) => {
        if (_db) { resolve(_db); return; }
        const request = indexedDB.open(VAULT_DB_NAME, VAULT_DB_VERSION);
        request.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains(VAULT_STORE_NAME)) {
                db.createObjectStore(VAULT_STORE_NAME);
            }
        };
        request.onsuccess = (e) => { _db = e.target.result; resolve(_db); };
        request.onerror = (e) => reject(new Error('IndexedDB: ' + e.target.error));
    });
}

async function idbPut(key, value) {
    const db = await openVaultDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(VAULT_STORE_NAME, 'readwrite');
        tx.objectStore(VAULT_STORE_NAME).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = (e) => reject(e.target.error);
    });
}

async function idbGet(key) {
    const db = await openVaultDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(VAULT_STORE_NAME, 'readonly');
        const req = tx.objectStore(VAULT_STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = (e) => reject(e.target.error);
    });
}

async function idbDelete(key) {
    const db = await openVaultDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(VAULT_STORE_NAME, 'readwrite');
        tx.objectStore(VAULT_STORE_NAME).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = (e) => reject(e.target.error);
    });
}

// ===================================
// Core Crypto
// ===================================

async function deriveKey(password, salt) {
    const keyMaterial = await crypto.subtle.importKey(
        'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']
    );
    return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
        keyMaterial,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
    );
}

async function encryptWithKey(key, plaintext) {
    const iv = crypto.getRandomValues(new Uint8Array(CRYPTO_IV_LENGTH));
    const buf = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext)
    );
    return { iv, ciphertext: new Uint8Array(buf) };
}

async function decryptWithKey(key, iv, ciphertext) {
    const buf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    return new TextDecoder().decode(buf);
}

// ===================================
// Encoding helpers
// ===================================

function bufferToBase64(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    let bin = '';
    for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
}

function base64ToBuffer(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
}

// ===================================
// Public API — Vault lifecycle
// ===================================

function hasVault() {
    return localStorage.getItem(VAULT_TEST_KEY) !== null;
}

function isVaultUnlocked() {
    return _cachedKey !== null;
}

function getVaultKey() {
    return _cachedKey;
}

async function restoreVault() {
    try {
        const key = await idbGet(VAULT_KEY_ID);
        if (!key) return false;

        const testData = localStorage.getItem(VAULT_TEST_KEY);
        if (!testData) {
            await idbDelete(VAULT_KEY_ID);
            await idbDelete(VAULT_SALT_ID);
            return false;
        }

        const parsed = JSON.parse(testData);
        try {
            const decrypted = await decryptWithKey(
                key, base64ToBuffer(parsed.iv), base64ToBuffer(parsed.ciphertext)
            );
            if (decrypted !== 'stepflow_vault_ok') {
                await idbDelete(VAULT_KEY_ID);
                return false;
            }
        } catch {
            await idbDelete(VAULT_KEY_ID);
            return false;
        }

        _cachedKey = key;
        return true;
    } catch (e) {
        console.error('Vault restore failed:', e);
        return false;
    }
}

async function unlockVault(password) {
    if (!password) return false;

    try {
        const testData = localStorage.getItem(VAULT_TEST_KEY);

        if (testData) {
            const parsed = JSON.parse(testData);
            const salt = base64ToBuffer(parsed.salt);
            const key = await deriveKey(password, salt);

            try {
                const decrypted = await decryptWithKey(
                    key, base64ToBuffer(parsed.iv), base64ToBuffer(parsed.ciphertext)
                );
                if (decrypted !== 'stepflow_vault_ok') return false;
            } catch {
                return false;
            }

            await idbPut(VAULT_KEY_ID, key);
            await idbPut(VAULT_SALT_ID, salt);
            _cachedKey = key;
            return true;

        } else {
            const salt = crypto.getRandomValues(new Uint8Array(CRYPTO_SALT_LENGTH));
            const key = await deriveKey(password, salt);
            const { iv, ciphertext } = await encryptWithKey(key, 'stepflow_vault_ok');

            localStorage.setItem(VAULT_TEST_KEY, JSON.stringify({
                salt: bufferToBase64(salt),
                iv: bufferToBase64(iv),
                ciphertext: bufferToBase64(ciphertext)
            }));

            await idbPut(VAULT_KEY_ID, key);
            await idbPut(VAULT_SALT_ID, salt);
            _cachedKey = key;
            return true;
        }
    } catch (e) {
        console.error('Vault unlock failed:', e);
        return false;
    }
}

async function lockVault() {
    _cachedKey = null;
    try {
        await idbDelete(VAULT_KEY_ID);
        await idbDelete(VAULT_SALT_ID);
    } catch (e) {
        console.error('Vault lock failed:', e);
    }
}

async function changeVaultPassword(oldPassword, newPassword) {
    if (!newPassword) return false;
    if (!await unlockVault(oldPassword)) return false;

    const profileData = await loadEncryptedProfiles();

    await lockVault();
    localStorage.removeItem(VAULT_TEST_KEY);

    if (!await unlockVault(newPassword)) return false;
    await saveEncryptedProfiles(profileData);
    return true;
}

async function destroyVault() {
    await lockVault();
    localStorage.removeItem(VAULT_TEST_KEY);
    localStorage.removeItem(VAULT_PROFILES_KEY);
}

// ===================================
// Profile encryption / decryption
// ===================================

async function saveEncryptedProfiles(profileList) {
    const key = getVaultKey();
    if (!key) throw new Error('Vault is locked');

    const encrypted = [];
    for (const p of profileList) {
        const sensitive = JSON.stringify({
            accessKeyId: p.accessKeyId || '',
            secretAccessKey: p.secretAccessKey || '',
            sessionToken: p.sessionToken || '',
            roleArn: p.roleArn || ''
        });
        const { iv, ciphertext } = await encryptWithKey(key, sensitive);
        encrypted.push({
            id: p.id, name: p.name, color: p.color, region: p.region,
            autoRefresh: p.autoRefresh, batchSize: p.batchSize,
            batchDelay: p.batchDelay, prefixes: p.prefixes, suffixes: p.suffixes,
            customLists: p.customLists || {},
            _encrypted: { iv: bufferToBase64(iv), ciphertext: bufferToBase64(ciphertext) }
        });
    }
    localStorage.setItem(VAULT_PROFILES_KEY, JSON.stringify(encrypted));
}

async function loadEncryptedProfiles() {
    const key = getVaultKey();
    if (!key) throw new Error('Vault is locked');

    const stored = localStorage.getItem(VAULT_PROFILES_KEY);
    if (!stored) return [];

    const encrypted = JSON.parse(stored);
    const result = [];
    for (const ep of encrypted) {
        let creds = { accessKeyId: '', secretAccessKey: '', sessionToken: '', roleArn: '' };
        if (ep._encrypted) {
            try {
                const json = await decryptWithKey(
                    key, base64ToBuffer(ep._encrypted.iv), base64ToBuffer(ep._encrypted.ciphertext)
                );
                creds = JSON.parse(json);
            } catch (e) {
                console.error(`Decrypt failed for "${ep.name}":`, e);
            }
        }
        result.push({
            id: ep.id, name: ep.name, color: ep.color, region: ep.region,
            autoRefresh: ep.autoRefresh, batchSize: ep.batchSize,
            batchDelay: ep.batchDelay, prefixes: ep.prefixes, suffixes: ep.suffixes,
            customLists: ep.customLists || {},
            ...creds
        });
    }
    return result;
}

function loadProfileMetadata() {
    const stored = localStorage.getItem(VAULT_PROFILES_KEY);
    if (!stored) return [];
    return JSON.parse(stored).map(ep => ({
        id: ep.id, name: ep.name, color: ep.color, region: ep.region,
        autoRefresh: ep.autoRefresh, batchSize: ep.batchSize,
        batchDelay: ep.batchDelay, prefixes: ep.prefixes, suffixes: ep.suffixes,
        customLists: ep.customLists || {}
    }));
}

// ===================================
// Auto-lock on inactivity
// ===================================

let _autoLockTimer = null;
let _autoLockReset = null;

function startAutoLock(minutes, onLock) {
    stopAutoLock();
    if (!minutes || minutes <= 0) return;
    const ms = minutes * 60 * 1000;
    function reset() {
        if (_autoLockTimer) clearTimeout(_autoLockTimer);
        _autoLockTimer = setTimeout(async () => {
            await lockVault();
            _cachedKey = null;
            if (onLock) onLock();
        }, ms);
    }
    _autoLockReset = reset;
    ['mousemove', 'keydown', 'touchstart', 'click', 'scroll'].forEach(e =>
        document.addEventListener(e, _autoLockReset, { passive: true })
    );
    reset();
}

function stopAutoLock() {
    if (_autoLockTimer) { clearTimeout(_autoLockTimer); _autoLockTimer = null; }
    if (_autoLockReset) {
        ['mousemove', 'keydown', 'touchstart', 'click', 'scroll'].forEach(e =>
            document.removeEventListener(e, _autoLockReset)
        );
        _autoLockReset = null;
    }
}
