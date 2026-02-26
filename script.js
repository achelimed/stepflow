// ===================================
// Step Function's State Machines Monitor - Dashboard
// Modern dashboard with calendar view
// ===================================

// Global state variables
let selectedMachineArn = null;
let selectedMachineName = '';
let allMachines = [];
let machineExecutions = new Map(); // Cache executions by machine ARN
let currentDays = 7; // Default to 7 days on first load
let autoRefreshIntervalId = null;
let autoRefreshSeconds = 60;
let batchSize = 2;
let batchDelay = 500;
let autoLockMinutes = 30;
let expandedMachines = new Set();
let favorites = new Set();
let currentTab = 'all';
let prefixesToRemove = [];
let suffixesToRemove = [];
let statusFilters = new Map(); // Track selected status filter per machine ARN
let previousExecutionStates = new Map(); // Track execution states before refresh: executionArn -> {status, machineName, executionName, startDate}
let notificationsEnabled = false; // Browser notifications permission
let isInitialLoad = true; // Track if this is the first load (show loading spinner) or a refresh (silent)
let debugMode = false; // Console logging
let refreshAbortController = null; // AbortController to cancel ongoing refresh
let isRefreshing = false; // Track if a refresh is in progress
let refreshAuthErrors = []; // Collect per-machine auth errors during refresh

// Execution cache (localStorage persistence)
let executionCache = new Map(); // machineArn -> [completed executions]
let cacheDebounceTimer = null;

// Profile management
let profiles = []; // Array of profile objects
let currentProfileId = null;
let editingProfileId = null; // Track if we're editing an existing profile
let selectedProfileColor = '#0ea5e9'; // Default color

// Custom lists management
let customLists = {}; // { listName: [machineArn1, machineArn2, ...] }
let machineLists = {}; // { machineArn: [listName1, listName2, ...] }
let currentListFilter = null;
let openMenuArn = null;

// Share report filters
let shareStatusFilter = new Set(['SUCCEEDED', 'FAILED', 'RUNNING', 'TIMED_OUT', 'ABORTED']);
let shareSortMode = 'chronological';

// ===================================
// Debug Logging
// ===================================

function initDebugMode() {
    debugMode = localStorage.getItem('stepflow_debug') === 'true';
}

function debugLog(...args) {
    if (debugMode) console.log(...args);
}

function debugError(...args) {
    if (debugMode) console.error(...args);
}

function debugWarn(...args) {
    if (debugMode) console.warn(...args);
}

// ===================================
// Days Preference
// ===================================

function initDays() {
    const saved = localStorage.getItem('stepflow_days');
    if (saved) {
        currentDays = parseInt(saved) || 7;
    }
    // Update button state
    document.querySelectorAll('.days-btn').forEach(btn => {
        btn.classList.toggle('active', parseInt(btn.dataset.days) === currentDays);
    });
    // Update header
    const headerDays = document.getElementById('header-days');
    if (headerDays) headerDays.textContent = currentDays;
}

// ===================================
// Execution Cache (localStorage)
// ===================================

function getExecutionCacheKey() {
    if (!currentProfileId) return null;
    return `stepflow_cache_${currentProfileId}`;
}

function loadExecutionCache() {
    executionCache.clear();
    const key = getExecutionCacheKey();
    if (!key) return;

    const saved = localStorage.getItem(key);
    if (!saved) return;

    try {
        const data = JSON.parse(saved);
        Object.entries(data).forEach(([arn, execs]) => {
            const withDates = execs.map(e => ({
                ...e,
                startDate: new Date(e.startDate),
                stopDate: e.stopDate ? new Date(e.stopDate) : null
            }));
            executionCache.set(arn, withDates);
        });
        debugLog(`Execution cache loaded: ${executionCache.size} machines`);
    } catch (e) {
        debugWarn('Failed to load execution cache:', e);
        executionCache.clear();
    }
}

function saveExecutionCache() {
    const key = getExecutionCacheKey();
    if (!key) return;

    // Keep only last 30 days of completed executions
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 30);

    const data = {};
    executionCache.forEach((execs, arn) => {
        const trimmed = execs
            .filter(e => new Date(e.startDate) >= cutoff)
            .map(e => ({
                executionArn: e.executionArn,
                name: e.name,
                status: e.status,
                startDate: e.startDate instanceof Date ? e.startDate.toISOString() : e.startDate,
                stopDate: e.stopDate ? (e.stopDate instanceof Date ? e.stopDate.toISOString() : e.stopDate) : null
            }));
        if (trimmed.length > 0) {
            data[arn] = trimmed;
        }
    });

    try {
        localStorage.setItem(key, JSON.stringify(data));
        debugLog(`Execution cache saved: ${Object.keys(data).length} machines`);
    } catch (e) {
        debugWarn('Cache save failed (quota?):', e);
        clearOldCaches();
    }
}

function debounceSaveCache() {
    if (cacheDebounceTimer) clearTimeout(cacheDebounceTimer);
    cacheDebounceTimer = setTimeout(() => saveExecutionCache(), 2000);
}

function clearOldCaches() {
    // Remove caches for profiles that no longer exist
    const profileIds = new Set(profiles.map(p => p.id));
    for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key && key.startsWith('stepflow_cache_')) {
            const id = key.replace('stepflow_cache_', '');
            if (!profileIds.has(id)) {
                localStorage.removeItem(key);
                debugLog(`Cleared orphan cache: ${key}`);
            }
        }
    }
}

// Check if a machine needs API refresh
function machineNeedsRefresh() {
    // Always refresh: we can't know from cached data alone whether
    // new executions have started on the AWS side since last fetch.
    return true;
}

// ===================================
// Theme Management
// ===================================

function initTheme() {
    const savedTheme = localStorage.getItem('theme') || 'dark';
    setTheme(savedTheme);
}

function setTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
    updateThemeIcon(theme);
}

function updateThemeIcon(theme) {
    const icon = document.getElementById('themeIcon');
    if (icon) {
        icon.textContent = theme === 'dark' ? '☀️' : '🌙';
    }
}

window.toggleTheme = function() {
    const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
    const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
    setTheme(newTheme);
}

// ===================================
// Notifications System
// ===================================

function initNotifications() {
    // Restore user preference from localStorage (default to false)
    const stored = localStorage.getItem('notificationsEnabled');
    if ('Notification' in window && Notification.permission === 'granted' && stored === 'true') {
        notificationsEnabled = true;
    }
    updateNotificationButton();

    // Create toast container if it doesn't exist
    if (!document.getElementById('toast-container')) {
        const toastContainer = document.createElement('div');
        toastContainer.id = 'toast-container';
        document.body.appendChild(toastContainer);
    }
}

// Request notification permission (must be called from user action)
window.requestNotificationPermission = async function() {
    if (!('Notification' in window)) {
        showToast({
            title: '⚠️ Not supported',
            message: 'Notifications are not supported by this browser',
            status: 'FAILED'
        });
        return;
    }

    // Toggle off if currently enabled
    if (notificationsEnabled) {
        notificationsEnabled = false;
        localStorage.setItem('notificationsEnabled', 'false');
        updateNotificationButton();
        showToast({
            title: '🔕 Notifications disabled',
            message: 'You will no longer receive alerts',
            status: 'ABORTED'
        });
        return;
    }

    if (Notification.permission === 'denied') {
        showToast({
            title: '🔕 Notifications blocked',
            message: 'Allow notifications in your browser settings',
            status: 'FAILED'
        });
        return;
    }

    try {
        const permission = Notification.permission === 'granted'
            ? 'granted'
            : await Notification.requestPermission();
        notificationsEnabled = permission === 'granted';
        localStorage.setItem('notificationsEnabled', String(notificationsEnabled));
        updateNotificationButton();

        if (notificationsEnabled) {
            showToast({
                title: '🔔 Notifications enabled',
                message: 'You will receive alerts when an execution completes',
                status: 'SUCCEEDED'
            });
        }
    } catch (error) {
        debugError('Error requesting notification permission:', error);
    }
}

function updateNotificationButton() {
    const btn = document.getElementById('notificationToggle');
    if (btn) {
        const icon = btn.querySelector('.notification-icon');
        if (notificationsEnabled) {
            btn.classList.add('enabled');
            btn.title = 'Notifications enabled';
            if (icon) icon.textContent = '🔔';
        } else {
            btn.classList.remove('enabled');
            btn.title = 'Enable notifications';
            if (icon) icon.textContent = '🔕';
        }
    }
}

function saveExecutionStates() {
    // Save current execution states before refresh
    previousExecutionStates.clear();
    
    machineExecutions.forEach((executions, machineArn) => {
        const machine = allMachines.find(m => m.stateMachineArn === machineArn);
        const machineName = machine ? cleanMachineName(machine.name) : 'Unknown';
        
        executions.forEach(exec => {
            previousExecutionStates.set(exec.executionArn, {
                status: exec.status,
                machineName: machineName,
                executionName: cleanMachineName(exec.name),
                startDate: exec.startDate,
                machineArn: machineArn
            });
        });
    });
}

function checkForStatusChanges() {
    // Check for:
    // 1. RUNNING -> any other status
    // 2. New execution (didn't exist before)
    const notifications = [];
    
    machineExecutions.forEach((executions, machineArn) => {
        const machine = allMachines.find(m => m.stateMachineArn === machineArn);
        const machineName = machine ? cleanMachineName(machine.name) : 'Unknown';
        
        executions.forEach(exec => {
            const previousState = previousExecutionStates.get(exec.executionArn);
            
            if (!previousState) {
                // New execution detected (didn't exist before)
                const duration = exec.stopDate 
                    ? formatDuration(new Date(exec.stopDate) - new Date(exec.startDate))
                    : formatDuration(Date.now() - new Date(exec.startDate));
                
                notifications.push({
                    machineName: machineName,
                    executionName: cleanMachineName(exec.name),
                    status: exec.status,
                    duration: duration,
                    isNew: true
                });
            } else if (previousState.status === 'RUNNING' && exec.status !== 'RUNNING') {
                // RUNNING -> other status transition
                const duration = exec.stopDate 
                    ? formatDuration(new Date(exec.stopDate) - new Date(exec.startDate))
                    : formatDuration(Date.now() - new Date(exec.startDate));
                
                notifications.push({
                    machineName: previousState.machineName,
                    executionName: previousState.executionName,
                    status: exec.status,
                    duration: duration,
                    isNew: false
                });
            }
        });
    });
    
    // Show notifications for each status change
    notifications.forEach(notif => {
        showStatusChangeNotification(notif);
    });
}

function showStatusChangeNotification(notif) {
    const statusEmoji = {
        'SUCCEEDED': '✅',
        'FAILED': '❌',
        'TIMED_OUT': '⏱️',
        'ABORTED': '🛑',
        'RUNNING': '🔄'
    };
    
    const statusLabel = {
        'SUCCEEDED': 'Succeeded',
        'FAILED': 'Failed',
        'TIMED_OUT': 'Timed Out',
        'ABORTED': 'Aborted',
        'RUNNING': 'Started'
    };
    
    const emoji = statusEmoji[notif.status] || '📋';
    const label = statusLabel[notif.status] || notif.status;
    
    // Different message for new vs completed executions
    let message;
    if (notif.isNew) {
        if (notif.status === 'RUNNING') {
            message = `${notif.executionName} started`;
        } else {
            message = `${notif.executionName} ${label} (${notif.duration})`;
        }
    } else {
        message = `${notif.executionName} ${label} (${notif.duration})`;
    }
    
    // Show in-page toast notification
    showToast({
        title: `${emoji} ${notif.machineName}`,
        message: message,
        status: notif.status
    });
    
    // Show browser notification
    if (notificationsEnabled && document.hidden) {
        let body;
        if (notif.isNew && notif.status === 'RUNNING') {
            body = `${notif.executionName}\nJust started`;
        } else {
            body = `${notif.executionName}\n${label} in ${notif.duration}`;
        }
        
        showBrowserNotification({
            title: `${emoji} ${notif.machineName}`,
            body: body,
            status: notif.status
        });
    }
}

function showToast({ title, message, status, duration = 5000 }) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    
    const toast = document.createElement('div');
    toast.className = `toast toast-${status}`;
    toast.innerHTML = `
        <div class="toast-icon">${getStatusIcon(status)}</div>
        <div class="toast-content">
            <div class="toast-title">${title}</div>
            <div class="toast-message">${message}</div>
        </div>
        <button class="toast-close" onclick="this.parentElement.remove()">×</button>
    `;
    
    container.appendChild(toast);
    
    // Trigger animation
    requestAnimationFrame(() => {
        toast.classList.add('toast-visible');
    });
    
    // Auto-remove after duration
    setTimeout(() => {
        toast.classList.remove('toast-visible');
        setTimeout(() => toast.remove(), 300);
    }, duration);
}

function showBrowserNotification({ title, body, status }) {
    if (!notificationsEnabled) return;
    
    try {
        const notification = new Notification(title, {
            body: body,
            icon: getNotificationIcon(status),
            tag: `stepflow-${Date.now()}`,
            requireInteraction: false
        });
        
        // Auto-close after 5 seconds
        setTimeout(() => notification.close(), 5000);
        
        // Focus window on click
        notification.onclick = function() {
            window.focus();
            notification.close();
        };
    } catch (error) {
        debugError('Error showing browser notification:', error);
    }
}

function getNotificationIcon(status) {
    // Return a data URL for the notification icon based on status
    const colors = {
        'SUCCEEDED': '#10b981',
        'FAILED': '#ef4444',
        'TIMED_OUT': '#f59e0b',
        'ABORTED': '#6b7280',
        'RUNNING': '#3b82f6'
    };
    const color = colors[status] || '#0ea5e9';
    
    // Create a simple colored circle as icon
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="28" fill="${color}"/></svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

// ===================================
// Initialization
// ===================================

document.addEventListener('DOMContentLoaded', function() {
    debugLog('DOM loaded, initializing...');
    init();
});

async function init() {
    initDebugMode();
    initTheme();
    initDays();
    initNotifications();

    // Vault: try to restore session from IndexedDB
    const vaultRestored = await restoreVault();
    debugLog('Vault restore:', vaultRestored, 'hasVault:', hasVault());

    // Load profiles (vault-aware)
    await loadProfiles();

    loadFavorites();
    loadCustomLists();
    loadExecutionCache();
    updateFavoritesCount();
    updateProfileSelector();
    renderListsFilter();
    setupEventListeners();
    setupColorPicker();
    updateVaultUI();

    // If vault exists but not unlocked → show lock screen
    if (hasVault() && !isVaultUnlocked()) {
        showLockScreen();
        return; // Don't load machines until unlocked
    }

    // Start auto-lock if vault is unlocked
    if (isVaultUnlocked()) {
        startAutoLock(autoLockMinutes, onAutoLock);
    }

    // If we have a current profile, load its data
    if (currentProfileId) {
        const profile = profiles.find(p => p.id === currentProfileId);
        if (profile) {
            applyProfile(profile);
            setTimeout(() => loadStateMachines(), 500);
        }
    }
}

function setupEventListeners() {
    // Close modal with ESC key
    document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
            closeConfigModal();
            closeDetailModal();
            closeShareModal();
            closePasswordModal();
            closeProfileMenu();
            closeAllActionsMenus();
        }
    });

    // Close modal when clicking outside
    document.getElementById('configModal').addEventListener('click', function(e) {
        if (e.target === this) closeConfigModal();
    });

    document.getElementById('detailModal').addEventListener('click', function(e) {
        if (e.target === this) closeDetailModal();
    });

    document.getElementById('shareModal').addEventListener('click', function(e) {
        if (e.target === this) closeShareModal();
    });

    document.getElementById('passwordModal').addEventListener('click', function(e) {
        if (e.target === this) closePasswordModal();
    });

    // Lock screen: Enter key to unlock
    const lockInput = document.getElementById('lockPasswordInput');
    if (lockInput) {
        lockInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') handleUnlockSubmit();
        });
    }

    // Password modal: Enter key to submit
    const pwConfirm = document.getElementById('passwordConfirmInput');
    if (pwConfirm) {
        pwConfirm.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') handlePasswordSubmit();
        });
    }

    // Close profile menu when clicking outside
    document.addEventListener('click', function(e) {
        const menu = document.getElementById('profileMenu');
        const selector = document.getElementById('profileSelector');
        if (menu && selector && !menu.contains(e.target) && !selector.contains(e.target)) {
            closeProfileMenu();
        }

        // Close actions menus when clicking outside
        if (!e.target.closest('.actions-btn') && !e.target.closest('.actions-menu')) {
            closeAllActionsMenus();
        }
    });
}

// ===================================
// Custom Lists Management
// ===================================

function loadCustomLists() {
    customLists = {};
    machineLists = {};

    // Load from current profile
    if (currentProfileId) {
        const profile = profiles.find(p => p.id === currentProfileId);
        if (profile && profile.customLists) {
            customLists = JSON.parse(JSON.stringify(profile.customLists)); // Deep copy
        }
    }

    // Rebuild machineLists reverse index
    Object.keys(customLists).forEach(listName => {
        customLists[listName].forEach(arn => {
            if (!machineLists[arn]) {
                machineLists[arn] = [];
            }
            machineLists[arn].push(listName);
        });
    });
}

function saveCustomLists() {
    // Save to current profile
    if (currentProfileId) {
        const profile = profiles.find(p => p.id === currentProfileId);
        if (profile) {
            profile.customLists = JSON.parse(JSON.stringify(customLists)); // Deep copy
            saveProfiles();
        }
    }
}

function renderListsFilter() {
    const container = document.getElementById('lists-filter');
    if (!container) return;

    container.innerHTML = '';

    const listNames = Object.keys(customLists);

    // Don't show anything if no lists
    if (listNames.length === 0) {
        return;
    }

    // List buttons with delete option (no "All" button)
    listNames.forEach(listName => {
        const count = customLists[listName].length;
        const btn = document.createElement('button');
        btn.className = `list-filter-btn ${currentListFilter === listName ? 'active' : ''}`;
        btn.innerHTML = `${listName} <span class="list-count">(${count})</span><span class="rename-list" title="Rename list">✎</span><span class="delete-list" title="Delete list">✕</span>`;

        btn.onclick = (e) => {
            if (e.target.classList.contains('delete-list')) {
                e.stopPropagation();
                deleteList(listName);
            } else if (e.target.classList.contains('rename-list')) {
                e.stopPropagation();
                renameList(listName);
            } else {
                filterByList(listName);
            }
        };
        container.appendChild(btn);
    });
}

function deleteList(listName) {
    if (!confirm(`Delete list "${listName}"? The State Machines will not be deleted, only the list.`)) {
        return;
    }

    // Remove list from machineLists
    if (customLists[listName]) {
        customLists[listName].forEach(arn => {
            if (machineLists[arn]) {
                machineLists[arn] = machineLists[arn].filter(l => l !== listName);
            }
        });
    }

    // Delete the list
    delete customLists[listName];

    // If we were filtering by this list, reset filter
    if (currentListFilter === listName) {
        currentListFilter = null;
    }

    saveCustomLists();
    renderListsFilter();
    filterMachines();
}

function renameList(oldName) {
    const newName = prompt(`Rename list "${oldName}" to:`, oldName);
    if (!newName || !newName.trim() || newName.trim() === oldName) return;

    const trimmed = newName.trim();
    if (customLists[trimmed]) {
        alert(`A list named "${trimmed}" already exists.`);
        return;
    }

    // Move list data to new name
    customLists[trimmed] = customLists[oldName];
    delete customLists[oldName];

    // Update machineLists reverse index
    customLists[trimmed].forEach(arn => {
        if (machineLists[arn]) {
            machineLists[arn] = machineLists[arn].map(l => l === oldName ? trimmed : l);
        }
    });

    // Update current filter if active
    if (currentListFilter === oldName) {
        currentListFilter = trimmed;
    }

    saveCustomLists();
    renderListsFilter();
    filterMachines();
}

window.filterByList = function(listName) {
    // Cancel any ongoing refresh
    cancelRefresh();

    if (listName === currentListFilter) {
        // Toggle off → back to All
        currentListFilter = null;
        currentTab = 'all';
    } else {
        currentListFilter = listName;
        currentTab = 'all'; // Reset tab (but don't highlight All)
    }

    // Update tab UI: deactivate All/Favorites when a list is selected
    document.querySelectorAll('.filter-tab').forEach(t => {
        t.classList.toggle('active', !currentListFilter && t.dataset.tab === currentTab);
    });

    renderListsFilter();
    filterMachines();
}

function addMachineToList(machineArn, listName) {
    if (!customLists[listName]) {
        customLists[listName] = [];
    }

    if (!customLists[listName].includes(machineArn)) {
        customLists[listName].push(machineArn);
    }

    if (!machineLists[machineArn]) {
        machineLists[machineArn] = [];
    }

    if (!machineLists[machineArn].includes(listName)) {
        machineLists[machineArn].push(listName);
    }

    saveCustomLists();
    renderListsFilter();
    filterMachines();
    closeAllActionsMenus();
}

function removeMachineFromList(machineArn, listName) {
    if (customLists[listName]) {
        customLists[listName] = customLists[listName].filter(arn => arn !== machineArn);
        if (customLists[listName].length === 0) {
            delete customLists[listName];
        }
    }

    if (machineLists[machineArn]) {
        machineLists[machineArn] = machineLists[machineArn].filter(l => l !== listName);
    }

    saveCustomLists();
    renderListsFilter();
    filterMachines();
    closeAllActionsMenus();
}

function createListAndAddMachine(machineArn) {
    const name = prompt('New list name:');
    if (!name || !name.trim()) return;

    const listName = name.trim();
    if (customLists[listName]) {
        alert('This list already exists');
        return;
    }

    customLists[listName] = [machineArn];
    machineLists[machineArn] = machineLists[machineArn] || [];
    machineLists[machineArn].push(listName);

    saveCustomLists();
    renderListsFilter();
    filterMachines();
    closeAllActionsMenus();
}

// ===================================
// Actions Menu (3 dots)
// ===================================

function toggleActionsMenu(machineArn, event) {
    event.stopPropagation();

    const menuId = `actions-menu-${machineArn.replace(/[^a-zA-Z0-9]/g, '_')}`;
    const menu = document.getElementById(menuId);

    // Close all other menus and remove menu-open class
    document.querySelectorAll('.actions-menu').forEach(m => {
        if (m.id !== menuId) {
            m.classList.remove('visible');
        }
    });
    document.querySelectorAll('.dashboard-row.menu-open').forEach(row => {
        if (!row.contains(menu)) {
            row.classList.remove('menu-open');
        }
    });

    if (menu) {
        const isOpening = !menu.classList.contains('visible');
        menu.classList.toggle('visible');

        // Add/remove menu-open class on parent row
        const parentRow = menu.closest('.dashboard-row');
        if (parentRow) {
            parentRow.classList.toggle('menu-open', isOpening);
        }

        openMenuArn = isOpening ? machineArn : null;
    }
}

function closeAllActionsMenus() {
    document.querySelectorAll('.actions-menu').forEach(menu => {
        menu.classList.remove('visible');
    });
    document.querySelectorAll('.dashboard-row.menu-open').forEach(row => {
        row.classList.remove('menu-open');
    });
    openMenuArn = null;
}

// ===================================
// Profile Management
// ===================================

async function loadProfiles() {
    currentProfileId = localStorage.getItem('stepflow_current_profile');

    // Vault path: encrypted profiles
    if (hasVault()) {
        if (isVaultUnlocked()) {
            try {
                profiles = await loadEncryptedProfiles();
                debugLog('Loaded encrypted profiles:', profiles.length);
            } catch (e) {
                debugError('Failed to load encrypted profiles:', e);
                profiles = loadProfileMetadata(); // Fallback: metadata only
            }
        } else {
            // Locked: load metadata only (no credentials)
            profiles = loadProfileMetadata();
            debugLog('Vault locked, loaded metadata only:', profiles.length);
        }
    } else {
        // Plain path: localStorage
        const saved = localStorage.getItem('stepflow_profiles');
        if (saved) {
            profiles = JSON.parse(saved);
        }
    }

    // Migration: convert old single-profile format to new format
    if (profiles.length === 0 && !hasVault()) {
        const oldAccessKey = localStorage.getItem('aws_access_key_id');
        if (oldAccessKey) {
            // Migrate old global custom lists
            let oldLists = {};
            const oldListsRaw = localStorage.getItem('stepflow_custom_lists');
            if (oldListsRaw) {
                try { oldLists = JSON.parse(oldListsRaw); } catch(e) { oldLists = {}; }
                localStorage.removeItem('stepflow_custom_lists');
            }

            const migratedProfile = {
                id: generateProfileId(),
                name: 'Default',
                color: '#0ea5e9',
                accessKeyId: oldAccessKey,
                secretAccessKey: localStorage.getItem('aws_secret_access_key') || '',
                sessionToken: localStorage.getItem('aws_session_token') || '',
                roleArn: localStorage.getItem('aws_role_arn') || '',
                region: localStorage.getItem('aws_region') || 'eu-west-3',
                autoRefresh: parseInt(localStorage.getItem('aws_auto_refresh')) || 60,
                batchSize: parseInt(localStorage.getItem('aws_batch_size')) || 2,
                batchDelay: parseInt(localStorage.getItem('aws_batch_delay')) || 500,
                prefixes: JSON.parse(localStorage.getItem('aws_prefixes_to_remove') || '[]'),
                suffixes: JSON.parse(localStorage.getItem('aws_suffixes_to_remove') || '[]'),
                customLists: oldLists
            };
            profiles.push(migratedProfile);
            currentProfileId = migratedProfile.id;
            saveProfiles();
        }
    }

    // Migration: move old global custom lists into existing profiles
    if (!hasVault()) {
        const oldGlobalLists = localStorage.getItem('stepflow_custom_lists');
        if (oldGlobalLists && profiles.length > 0) {
            try {
                const lists = JSON.parse(oldGlobalLists);
                const targetId = currentProfileId || profiles[0].id;
                const target = profiles.find(p => p.id === targetId);
                if (target) {
                    target.customLists = lists;
                    saveProfiles();
                }
            } catch(e) { /* ignore parse errors */ }
            localStorage.removeItem('stepflow_custom_lists');
        }
    }

    // Ensure all profiles have customLists property
    profiles.forEach(p => {
        if (!p.customLists) p.customLists = {};
    });
}

async function saveProfiles() {
    if (isVaultUnlocked()) {
        try {
            await saveEncryptedProfiles(profiles);
            debugLog('Profiles saved (encrypted)');
        } catch (e) {
            debugError('Failed to save encrypted profiles:', e);
        }
    } else if (!hasVault()) {
        localStorage.setItem('stepflow_profiles', JSON.stringify(profiles));
        debugLog('Profiles saved (plain)');
    }
    // Always save current profile ID
    localStorage.setItem('stepflow_current_profile', currentProfileId || '');
}

function generateProfileId() {
    return 'profile_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
}

function applyProfile(profile) {
    autoRefreshSeconds = profile.autoRefresh || 60;
    batchSize = profile.batchSize || 2;
    batchDelay = profile.batchDelay || 500;
    autoLockMinutes = profile.autoLockMinutes !== undefined ? profile.autoLockMinutes : 30;
    prefixesToRemove = profile.prefixes || [];
    suffixesToRemove = profile.suffixes || [];

    // Update form fields
    document.getElementById('accessKeyId').value = profile.accessKeyId || '';
    document.getElementById('secretAccessKey').value = profile.secretAccessKey || '';
    document.getElementById('sessionToken').value = profile.sessionToken || '';
    document.getElementById('roleArn').value = profile.roleArn || '';
    document.getElementById('region').value = profile.region || 'eu-west-3';
    document.getElementById('autoRefresh').value = profile.autoRefresh || 60;
    document.getElementById('batchSize').value = profile.batchSize || 2;
    document.getElementById('batchDelay').value = profile.batchDelay || 500;
    document.getElementById('autoLockMinutes').value = profile.autoLockMinutes !== undefined ? profile.autoLockMinutes : 30;
    document.getElementById('prefixesToRemove').value = (profile.prefixes || []).join(', ');
    document.getElementById('suffixesToRemove').value = (profile.suffixes || []).join(', ');
}

function updateProfileSelector() {
    const colorEl = document.getElementById('profileColor');
    const nameEl = document.getElementById('profileName');

    if (currentProfileId) {
        const profile = profiles.find(p => p.id === currentProfileId);
        if (profile) {
            colorEl.style.background = profile.color;
            nameEl.textContent = profile.name;
            return;
        }
    }

    colorEl.style.background = 'var(--color-neutral)';
    nameEl.textContent = 'No profile';
}

function openProfileMenu() {
    const menu = document.getElementById('profileMenu');
    const selector = document.getElementById('profileSelector');

    if (menu.classList.contains('visible')) {
        closeProfileMenu();
        return;
    }

    // Build profile list
    const listContainer = document.getElementById('profileList');
    listContainer.innerHTML = '';

    if (profiles.length === 0) {
        listContainer.innerHTML = '<div style="padding: 16px; text-align: center; color: var(--text-muted); font-size: 13px;">No profiles yet</div>';
    } else {
        profiles.forEach(profile => {
            const item = document.createElement('div');
            item.className = 'profile-menu-item' + (profile.id === currentProfileId ? ' active' : '');
            item.innerHTML = `
                <span class="profile-color" style="background: ${profile.color}"></span>
                <div class="profile-info">
                    <div class="profile-item-name">${profile.name}</div>
                    <div class="profile-item-region">${profile.region}</div>
                </div>
                ${profile.id === currentProfileId ? '<span class="profile-check">✔</span>' : ''}
            `;
            item.onclick = (e) => {
                e.stopPropagation();
                switchProfile(profile.id);
            };
            listContainer.appendChild(item);
        });
    }

    selector.classList.add('open');
    menu.classList.add('visible');
}

function closeProfileMenu() {
    document.getElementById('profileSelector').classList.remove('open');
    document.getElementById('profileMenu').classList.remove('visible');
}

function switchProfile(profileId) {
    closeProfileMenu();

    if (profileId === currentProfileId) {
        // Edit current profile
        openConfigModal(false);
        return;
    }

    currentProfileId = profileId;
    saveProfiles();
    updateProfileSelector();

    const profile = profiles.find(p => p.id === profileId);
    if (profile) {
        applyProfile(profile);

        // Reload lists for new profile
        currentListFilter = null;
        loadCustomLists();
        renderListsFilter();

        // Save current cache before switching, then load new profile's cache
        saveExecutionCache();

        // Reset data and reload
        allMachines = [];
        machineExecutions.clear();
        expandedMachines.clear();
        statusFilters.clear();
        isInitialLoad = true;

        loadExecutionCache();
        loadStateMachines();
    }
}

// ===================================
// Modal Functions - FIXED (single definition)
// ===================================

// Render the sidebar profile list inside the config modal
function renderConfigSidebar() {
    const container = document.getElementById('sidebarProfileList');
    if (!container) return;
    container.innerHTML = '';

    const isVaultEnabled = typeof hasVault === 'function' && hasVault();

    profiles.forEach(profile => {
        const item = document.createElement('div');
        item.className = 'sidebar-profile-item' + (profile.id === editingProfileId ? ' active' : '');
        item.onclick = () => selectConfigProfile(profile.id);
        item.innerHTML = `
            <span class="profile-dot" style="background: ${profile.color}"></span>
            <div class="sidebar-profile-info">
                <div class="sidebar-profile-name">${profile.name}</div>
                <div class="sidebar-profile-region">${profile.region || 'eu-west-3'}</div>
            </div>
            ${isVaultEnabled ? '<span class="sidebar-lock-icon">🔐</span>' : ''}
        `;
        container.appendChild(item);
    });

    // Show "New Profile" entry when creating a new profile
    if (editingProfileId === null) {
        const item = document.createElement('div');
        item.className = 'sidebar-profile-item active';
        item.innerHTML = `
            <span class="profile-dot" style="background: ${selectedProfileColor}"></span>
            <div class="sidebar-profile-info">
                <div class="sidebar-profile-name" style="font-style: italic; opacity: 0.7">New Profile</div>
            </div>
        `;
        container.appendChild(item);
    }
}

// Select a profile from the sidebar and load it into the form
window.selectConfigProfile = function(profileId) {
    const profile = profiles.find(p => p.id === profileId);
    if (!profile) return;

    editingProfileId = profileId;

    const deleteBtn = document.getElementById('deleteProfileBtn');
    deleteBtn.style.display = profiles.length > 1 ? 'block' : 'none';

    // Load profile data into form
    document.getElementById('profileNameInput').value = profile.name;
    selectedProfileColor = profile.color;
    updateColorSelection();
    applyProfile(profile);

    // Sync debug mode checkbox
    document.getElementById('debugMode').checked = debugMode;

    // Update sidebar active state
    renderConfigSidebar();
};

window.openConfigModal = function(isNew = false) {
    closeProfileMenu();

    const modal = document.getElementById('configModal');
    const deleteBtn = document.getElementById('deleteProfileBtn');

    if (isNew) {
        // New profile
        editingProfileId = null;
        deleteBtn.style.display = 'none';

        // Clear form
        document.getElementById('profileNameInput').value = '';
        document.getElementById('accessKeyId').value = '';
        document.getElementById('secretAccessKey').value = '';
        document.getElementById('sessionToken').value = '';
        document.getElementById('roleArn').value = '';
        document.getElementById('region').value = 'eu-west-3';
        document.getElementById('autoRefresh').value = '60';
        document.getElementById('batchSize').value = '2';
        document.getElementById('batchDelay').value = '500';
        document.getElementById('prefixesToRemove').value = '';
        document.getElementById('suffixesToRemove').value = '';

        // Reset color selection
        selectedProfileColor = '#0ea5e9';
        updateColorSelection();
    } else {
        // Edit existing profile
        if (currentProfileId) {
            const profile = profiles.find(p => p.id === currentProfileId);
            if (profile) {
                editingProfileId = currentProfileId;
                deleteBtn.style.display = profiles.length > 1 ? 'block' : 'none';

                document.getElementById('profileNameInput').value = profile.name;
                selectedProfileColor = profile.color;
                updateColorSelection();
                applyProfile(profile);
            }
        } else {
            // No profile selected, create new
            editingProfileId = null;
            deleteBtn.style.display = 'none';
            selectedProfileColor = '#0ea5e9';
            updateColorSelection();
        }
    }

    // Sync debug mode checkbox (global setting, not per-profile)
    document.getElementById('debugMode').checked = debugMode;

    // Render sidebar, reset to General tab, and show modal
    renderConfigSidebar();
    switchConfigTab('general');
    modal.classList.add('visible');
}

function closeConfigModal() {
    document.getElementById('configModal').classList.remove('visible');
    // Don't reset editingProfileId here to preserve state during form submission
}

window.switchConfigTab = function(tab) {
    document.querySelectorAll('.config-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
    document.getElementById('configTabGeneral').classList.toggle('active', tab === 'general');
    document.getElementById('configTabDisplay').classList.toggle('active', tab === 'display');
    document.getElementById('configTabSecurity').classList.toggle('active', tab === 'security');
}

function setupColorPicker() {
    const colorOptions = document.querySelectorAll('.color-option');
    colorOptions.forEach(option => {
        option.addEventListener('click', () => {
            selectedProfileColor = option.dataset.color;
            updateColorSelection();
        });
    });
}

function updateColorSelection() {
    document.querySelectorAll('.color-option').forEach(option => {
        option.classList.toggle('selected', option.dataset.color === selectedProfileColor);
    });
}

window.saveProfile = async function() {
    const name = document.getElementById('profileNameInput').value.trim();
    const accessKeyId = document.getElementById('accessKeyId').value;
    const secretAccessKey = document.getElementById('secretAccessKey').value;
    const region = document.getElementById('region').value;

    if (!name) {
        showError('Profile name is required');
        return;
    }

    if (!accessKeyId || !secretAccessKey || !region) {
        showError('Access Key, Secret Key and Region are required');
        return;
    }

    const autoLockInput = document.getElementById('autoLockMinutes');
    const autoLockValue = autoLockInput ? parseInt(autoLockInput.value) || 0 : 0;

    const profileData = {
        name: name,
        color: selectedProfileColor,
        accessKeyId: accessKeyId,
        secretAccessKey: secretAccessKey,
        sessionToken: document.getElementById('sessionToken').value || '',
        roleArn: document.getElementById('roleArn').value || '',
        region: region,
        autoRefresh: parseInt(document.getElementById('autoRefresh').value) || 60,
        batchSize: parseInt(document.getElementById('batchSize').value) || 2,
        batchDelay: parseInt(document.getElementById('batchDelay').value) || 500,
        autoLockMinutes: autoLockValue,
        prefixes: document.getElementById('prefixesToRemove').value.split(',').map(p => p.trim()).filter(p => p),
        suffixes: document.getElementById('suffixesToRemove').value.split(',').map(s => s.trim()).filter(s => s)
    };

    if (editingProfileId) {
        // Update existing profile
        const index = profiles.findIndex(p => p.id === editingProfileId);
        if (index !== -1) {
            profiles[index] = { ...profiles[index], ...profileData };
            currentProfileId = editingProfileId;
        }
    } else {
        // Create new profile
        const newProfile = {
            id: generateProfileId(),
            customLists: {},
            ...profileData
        };
        profiles.push(newProfile);
        currentProfileId = newProfile.id;
        editingProfileId = newProfile.id;
    }

    await saveProfiles();

    // Save debug mode (global setting)
    debugMode = document.getElementById('debugMode').checked;
    localStorage.setItem('stepflow_debug', debugMode);

    updateProfileSelector();
    renderConfigSidebar();
    closeConfigModal();
    editingProfileId = null;

    // Apply and reload
    const profile = profiles.find(p => p.id === currentProfileId);
    if (profile) {
        applyProfile(profile);

        // Reload lists for this profile
        currentListFilter = null;
        loadCustomLists();
        renderListsFilter();

        // Save current cache, then reload for this profile
        saveExecutionCache();

        // Reset data and reload
        allMachines = [];
        machineExecutions.clear();
        expandedMachines.clear();
        statusFilters.clear();
        isInitialLoad = true;

        loadExecutionCache();
        await loadStateMachines();
    }
};

window.deleteCurrentProfile = function() {
    if (!editingProfileId) return;
    if (profiles.length <= 1) {
        showError('Cannot delete the last profile');
        return;
    }

    if (!confirm('Are you sure you want to delete this profile?')) return;

    const deletedId = editingProfileId;
    const index = profiles.findIndex(p => p.id === deletedId);
    if (index !== -1) {
        profiles.splice(index, 1);

        // Clean up deleted profile's cache
        const deletedCacheKey = `stepflow_cache_${deletedId}`;
        localStorage.removeItem(deletedCacheKey);

        // Pick next profile in the sidebar (prefer same index, fallback to last)
        const nextProfile = profiles[Math.min(index, profiles.length - 1)];
        currentProfileId = nextProfile?.id || null;
        editingProfileId = currentProfileId;

        saveProfiles();
        updateProfileSelector();

        // Select next profile in the sidebar (stay in modal)
        if (currentProfileId) {
            selectConfigProfile(currentProfileId);
        }

        if (currentProfileId) {
            const profile = profiles.find(p => p.id === currentProfileId);
            if (profile) {
                applyProfile(profile);

                // Reload lists for new profile
                currentListFilter = null;
                loadCustomLists();
                renderListsFilter();

                // Reset and reload with new profile's cache
                machineExecutions.clear();
                loadExecutionCache();
                isInitialLoad = true;
                loadStateMachines();
            }
        }
    }
};

function openDetailModal(exec) {
    const modal = document.getElementById('detailModal');
    const title = document.getElementById('detail-modal-title');
    const body = document.getElementById('detail-modal-body');

    const cleanedName = cleanMachineName(exec.name);
    const startDate = new Date(exec.startDate);
    const stopDate = exec.stopDate ? new Date(exec.stopDate) : null;
    const duration = stopDate ? formatDuration(stopDate - startDate) : 'Running...';

    title.textContent = cleanedName;
    body.innerHTML = `
        <div class="detail-grid">
            <div class="detail-row">
                <div class="detail-label">Status</div>
                <div class="detail-value">
                    <span class="detail-value status-badge execution-status ${exec.status}">${exec.status}</span>
                </div>
            </div>
            <div class="detail-row">
                <div class="detail-label">Start Time</div>
                <div class="detail-value">${startDate.toLocaleString()}</div>
            </div>
            <div class="detail-row">
                <div class="detail-label">End Time</div>
                <div class="detail-value">${stopDate ? stopDate.toLocaleString() : '-'}</div>
            </div>
            <div class="detail-row">
                <div class="detail-label">Duration</div>
                <div class="detail-value">${duration}</div>
            </div>
            <div class="detail-row">
                <div class="detail-label">Original Name</div>
                <div class="detail-value">${exec.name}</div>
            </div>
            <div class="detail-row">
                <div class="detail-label">Execution ARN</div>
                <div class="detail-value" style="font-size: 11px;">${exec.executionArn}</div>
            </div>
        </div>
    `;

    modal.classList.add('visible');
}

function closeDetailModal() {
    document.getElementById('detailModal').classList.remove('visible');
}

// ===================================
// Tab Functions
// ===================================

window.changeTab = function(tab) {
    currentTab = tab;
    currentListFilter = null; // Mutual exclusion: clear list filter

    // Cancel any ongoing refresh
    cancelRefresh();

    // Update tab UI
    document.querySelectorAll('.filter-tab').forEach(t => {
        t.classList.toggle('active', t.dataset.tab === tab);
    });

    // Update list buttons
    renderListsFilter();

    // Filter and display machines (use cached data first)
    filterMachines();

    // Reset auto-refresh to use new tab context
    setupAutoRefresh();
}

// ===================================
// Favorites Functions
// ===================================

function toggleFavorite(e, machineArn) {
    e.stopPropagation();

    if (favorites.has(machineArn)) {
        favorites.delete(machineArn);
    } else {
        favorites.add(machineArn);
    }

    saveFavorites();
    updateFavoritesCount();
    filterMachines();
}

function saveFavorites() {
    localStorage.setItem('aws_step_functions_favorites', JSON.stringify(Array.from(favorites)));
}

function loadFavorites() {
    const saved = localStorage.getItem('aws_step_functions_favorites');
    if (saved) {
        favorites = new Set(JSON.parse(saved));
    }
}

function updateFavoritesCount() {
    const countElement = document.getElementById('favorites-count');
    if (countElement) {
        countElement.textContent = favorites.size;
    }
}

// ===================================
// Error Handling
// ===================================

function showError(message) {
    // If config modal is open, show error inside it; otherwise on the dashboard
    const configModal = document.getElementById('configModal');
    const isConfigOpen = configModal && configModal.classList.contains('visible');
    const errorDiv = isConfigOpen
        ? document.getElementById('configError')
        : document.getElementById('error');

    if (!errorDiv) return;
    errorDiv.textContent = message;
    errorDiv.classList.add('visible');
    if (isConfigOpen) errorDiv.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    setTimeout(() => {
        errorDiv.classList.remove('visible');
    }, 8000);
}

// ===================================
// Name Cleaning
// ===================================

function cleanMachineName(name) {
    let cleanedName = name;

    prefixesToRemove.forEach(prefix => {
        if (cleanedName.startsWith(prefix)) {
            cleanedName = cleanedName.substring(prefix.length);
        }
    });

    suffixesToRemove.forEach(suffix => {
        if (cleanedName.endsWith(suffix)) {
            cleanedName = cleanedName.substring(0, cleanedName.length - suffix.length);
        }
    });

    return cleanedName.trim() || name;
}

// ===================================
// Days Selector
// ===================================

window.changeDays = function(days) {
    const previousDays = currentDays;
    currentDays = days;

    // Save preference
    localStorage.setItem('stepflow_days', days.toString());

    // Update UI
    document.querySelectorAll('.days-btn').forEach(btn => {
        btn.classList.toggle('active', parseInt(btn.dataset.days) === days);
    });

    // Update header days display
    const headerDays = document.getElementById('header-days');
    if (headerDays) headerDays.textContent = days;

    if (allMachines.length > 0) {
        // Merge any cached data not already in memory for immediate display
        mergeCacheIntoMemory();

        // Render immediately with what we have (cache + memory)
        filterMachines();

        // If extending period, fetch all machines in background to fill gaps
        if (days > previousDays) {
            debugLog(`Period extended ${previousDays}→${days} days, fetching all machines`);
            loadAllMachineExecutions(true); // forceFetchAll
        }
    }
};

// Merge cached completed executions into machineExecutions (in-memory)
function mergeCacheIntoMemory() {
    const visibleMachines = getVisibleMachines();
    visibleMachines.forEach(machine => {
        const arn = machine.stateMachineArn;
        const memExecs = machineExecutions.get(arn) || [];
        const cached = executionCache.get(arn) || [];
        if (cached.length > 0) {
            const memArns = new Set(memExecs.map(e => e.executionArn));
            const extra = cached.filter(e => !memArns.has(e.executionArn));
            if (extra.length > 0) {
                machineExecutions.set(arn, [...memExecs, ...extra]);
            }
        }
    });
}

// ===================================
// Expand/Collapse All
// ===================================

window.toggleExpandAll = function() {
    const visibleMachines = getVisibleMachines();
    if (visibleMachines.length === 0) return;

    // Check if all are currently expanded
    const allExpanded = visibleMachines.every(m => expandedMachines.has(m.stateMachineArn));

    if (allExpanded) {
        // Collapse all
        visibleMachines.forEach(m => expandedMachines.delete(m.stateMachineArn));
    } else {
        // Expand all
        visibleMachines.forEach(m => expandedMachines.add(m.stateMachineArn));
    }

    // Re-render to update UI
    filterMachines();
}

function updateExpandAllIndicator(machines) {
    const indicator = document.getElementById('expandAllBtn');
    if (!indicator) return;

    const allExpanded = machines.length > 0 && machines.every(m => expandedMachines.has(m.stateMachineArn));
    indicator.classList.toggle('expanded', allExpanded);
    indicator.title = allExpanded ? 'Collapse all' : 'Expand all';
}

// ===================================
// Export / Import Configuration
// ===================================

window.exportConfiguration = function() {
    // Build export object without sensitive credentials
    const exportData = {
        version: 1,
        exportDate: new Date().toISOString(),
        profiles: profiles.map(p => ({
            id: p.id,
            name: p.name,
            color: p.color,
            region: p.region,
            autoRefresh: p.autoRefresh,
            batchSize: p.batchSize,
            batchDelay: p.batchDelay,
            prefixes: p.prefixes,
            suffixes: p.suffixes,
            customLists: p.customLists || {},
            // Credentials are intentionally excluded
            hasCredentials: !!(p.accessKeyId && p.secretAccessKey)
        })),
        currentProfileId: currentProfileId,
        favorites: Array.from(favorites),
        currentDays: currentDays
    };

    // Create and download file
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `stepflow-config-${new Date().toISOString().slice(0,10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    
    // Close modal first, then show success after a delay to let download start
    closeConfigModal();
    setTimeout(() => {
        URL.revokeObjectURL(url);
        showSuccess('Configuration exported successfully!');
    }, 500);
}

window.importConfiguration = function(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            const data = JSON.parse(e.target.result);

            // Validate structure
            if (!data.version || !data.profiles) {
                throw new Error('Invalid configuration file format');
            }

            // Confirm import
            const profileCount = data.profiles?.length || 0;
            const favCount = data.favorites?.length || 0;
            
            // Count total lists across all profiles
            let listCount = 0;
            if (data.profiles) {
                data.profiles.forEach(p => {
                    listCount += Object.keys(p.customLists || {}).length;
                });
            }
            // Also count legacy global lists
            listCount += Object.keys(data.customLists || {}).length;

            const confirmMsg = `Import configuration?\n\n` +
                `• ${profileCount} profile(s) (credentials will need to be re-entered)\n` +
                `• ${favCount} favorite(s)\n` +
                `• ${listCount} custom list(s)\n\n` +
                `This will MERGE with your existing configuration.`;

            if (!confirm(confirmMsg)) {
                event.target.value = '';
                return;
            }

            // Import profiles (merge, don't replace)
            if (data.profiles) {
                data.profiles.forEach(importedProfile => {
                    // Check if profile with same name exists
                    const existing = profiles.find(p => p.name === importedProfile.name);
                    if (existing) {
                        // Update existing profile (except credentials)
                        existing.color = importedProfile.color || existing.color;
                        existing.region = importedProfile.region || existing.region;
                        existing.autoRefresh = importedProfile.autoRefresh || existing.autoRefresh;
                        existing.batchSize = importedProfile.batchSize || existing.batchSize;
                        existing.batchDelay = importedProfile.batchDelay || existing.batchDelay;
                        existing.prefixes = importedProfile.prefixes || existing.prefixes;
                        existing.suffixes = importedProfile.suffixes || existing.suffixes;
                        // Merge lists
                        if (importedProfile.customLists) {
                            if (!existing.customLists) existing.customLists = {};
                            Object.keys(importedProfile.customLists).forEach(listName => {
                                if (!existing.customLists[listName]) {
                                    existing.customLists[listName] = [];
                                }
                                importedProfile.customLists[listName].forEach(arn => {
                                    if (!existing.customLists[listName].includes(arn)) {
                                        existing.customLists[listName].push(arn);
                                    }
                                });
                            });
                        }
                    } else {
                        // Add new profile (without credentials - user must enter them)
                        profiles.push({
                            id: generateProfileId(),
                            name: importedProfile.name,
                            color: importedProfile.color || '#0ea5e9',
                            accessKeyId: '',
                            secretAccessKey: '',
                            sessionToken: '',
                            roleArn: '',
                            region: importedProfile.region || 'eu-west-3',
                            autoRefresh: importedProfile.autoRefresh || 60,
                            batchSize: importedProfile.batchSize || 2,
                            batchDelay: importedProfile.batchDelay || 500,
                            prefixes: importedProfile.prefixes || [],
                            suffixes: importedProfile.suffixes || [],
                            customLists: importedProfile.customLists || {}
                        });
                    }
                });
            }

            // Import favorites (merge)
            if (data.favorites && Array.isArray(data.favorites)) {
                data.favorites.forEach(fav => favorites.add(fav));
            }

            // Handle legacy global customLists (from old export format)
            if (data.customLists && Object.keys(data.customLists).length > 0) {
                // Assign to current profile
                const targetId = currentProfileId || profiles[0]?.id;
                const target = profiles.find(p => p.id === targetId);
                if (target) {
                    if (!target.customLists) target.customLists = {};
                    Object.keys(data.customLists).forEach(listName => {
                        if (!target.customLists[listName]) {
                            target.customLists[listName] = [];
                        }
                        data.customLists[listName].forEach(arn => {
                            if (!target.customLists[listName].includes(arn)) {
                                target.customLists[listName].push(arn);
                            }
                        });
                    });
                }
            }

            // Save everything
            saveProfiles();
            saveFavorites();

            // Reload lists for current profile
            loadCustomLists();

            // Update UI
            updateProfileSelector();
            updateFavoritesCount();
            renderListsFilter();
            filterMachines();

            showSuccess(`Configuration imported! ${profileCount} profile(s) need credentials to be configured.`);
            closeConfigModal();

        } catch (error) {
            debugError('Import error:', error);
            showError('Failed to import configuration: ' + error.message);
        }

        // Reset file input
        event.target.value = '';
    };

    reader.readAsText(file);
}

function showSuccess(message) {
    // Reuse error div with success styling temporarily
    const errorDiv = document.getElementById('error');
    errorDiv.textContent = message;
    errorDiv.style.background = 'var(--color-success-light)';
    errorDiv.style.color = '#065f46';
    errorDiv.style.borderLeftColor = 'var(--color-success)';
    errorDiv.classList.add('visible');
    setTimeout(() => {
        errorDiv.classList.remove('visible');
        // Reset to error styling
        setTimeout(() => {
            errorDiv.style.background = '';
            errorDiv.style.color = '';
            errorDiv.style.borderLeftColor = '';
        }, 300);
    }, 4000);
}

// ===================================
// Load State Machines
// ===================================

async function loadStateMachines() {
    const container = document.getElementById('dashboard-grid');
    const header = document.getElementById('dashboard-header');
    const refreshBtn = document.querySelector('.btn-refresh');

    if (refreshBtn) refreshBtn.classList.add('loading');

    // Hide header during loading
    header.style.display = 'none';

    container.innerHTML = `
        <div class="loading">
            <div class="loading-spinner"></div>
            <div>Loading State Machines...</div>
        </div>
    `;

    try {
        const creds = await getCredentials();
        if (!creds) {
            container.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">⚙️</div>
                    <div class="empty-title">Configuration Required</div>
                    <div class="empty-text">Please configure your AWS credentials to continue</div>
                    <button class="btn-primary" onclick="openConfigModal()">Configure Now</button>
                </div>
            `;
            return;
        }

        // Paginate through all state machines
        let allStateMachines = [];
        let nextToken = null;

        do {
            const params = {};
            if (nextToken) params.nextToken = nextToken;

            const response = await makeAWSRequest(
                creds.region,
                'ListStateMachines',
                params,
                creds.accessKeyId,
                creds.secretAccessKey,
                creds.sessionToken,
                'states'
            );

            debugLog('ListStateMachines response:', response);

            if (response.stateMachines) {
                allStateMachines = allStateMachines.concat(response.stateMachines);
            }

            nextToken = response.nextToken || null;

            // Small delay between pages to avoid throttling
            if (nextToken) await sleep(300);
        } while (nextToken);

        if (allStateMachines.length === 0) {
            container.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">🔭</div>
                    <div class="empty-title">No State Machines Found</div>
                    <div class="empty-text">No state machines found in region ${creds.region}</div>
                </div>
            `;
            return;
        }

        allMachines = allStateMachines;
        debugLog(`Found ${allMachines.length} state machines`);

        // Load executions for all machines
        await loadAllMachineExecutions();

    } catch (error) {
        debugError('Error loading state machines:', error);
        showError(`Error: ${error.message}`);
        container.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">❌</div>
                <div class="empty-title">Loading Error</div>
                <div class="empty-text">${error.message}</div>
                <button class="btn-primary" onclick="loadStateMachines()">Retry</button>
            </div>
        `;
    } finally {
        if (refreshBtn) refreshBtn.classList.remove('loading');
    }
}

// Get visible machines based on current filters
function getVisibleMachines() {
    const filter = document.getElementById('filterInput').value.toLowerCase();

    let filtered = allMachines;

    // Filter by tab (favorites)
    if (currentTab === 'favorites') {
        filtered = filtered.filter(m => favorites.has(m.stateMachineArn));
    }

    // Filter by custom list
    if (currentListFilter && customLists[currentListFilter]) {
        const listArns = customLists[currentListFilter];
        filtered = filtered.filter(m => listArns.includes(m.stateMachineArn));
    }

    // Filter by search text
    if (filter) {
        filtered = filtered.filter(m => m.name.toLowerCase().includes(filter));
    }

    return filtered;
}

async function loadAllMachineExecutions(forceFetchAll = false) {
    const container = document.getElementById('dashboard-grid');
    const allVisibleMachines = getVisibleMachines();

    if (allVisibleMachines.length === 0) {
        filterMachines();
        return;
    }

    // Cancel any previous refresh
    cancelRefresh();

    // Create new abort controller for this refresh
    refreshAbortController = new AbortController();
    const signal = refreshAbortController.signal;
    isRefreshing = true;
    updateRefreshButton();

    // Save current execution states before refresh (for notifications)
    saveExecutionStates();

    // Determine which machines actually need API calls
    let machinesToFetch;

    if (isInitialLoad) {
        // On initial load, populate from cache first
        allVisibleMachines.forEach(machine => {
            const cached = executionCache.get(machine.stateMachineArn);
            if (cached && cached.length > 0 && !machineExecutions.has(machine.stateMachineArn)) {
                machineExecutions.set(machine.stateMachineArn, [...cached]);
            }
        });
        // Fetch all on initial load (to get fresh data + RUNNING states)
        machinesToFetch = allVisibleMachines;

        container.innerHTML = `
            <div class="loading">
                <div class="loading-spinner"></div>
                <div id="loading-status">Loading executions for ${machinesToFetch.length} state machines...</div>
                <div id="loading-progress" style="font-size: 12px; color: var(--text-muted); margin-top: 8px;"></div>
            </div>
        `;
    } else if (forceFetchAll) {
        // Forced full fetch (e.g. period extension) — silent, no loading spinner
        machinesToFetch = allVisibleMachines;
        debugLog(`Forced full fetch: ${machinesToFetch.length} machines`);
    } else {
        // On auto-refresh: only fetch machines that might have changed
        machinesToFetch = allVisibleMachines.filter(m => machineNeedsRefresh(m.stateMachineArn));
        debugLog(`Smart refresh: ${machinesToFetch.length}/${allVisibleMachines.length} machines need API call`);
    }

    refreshAuthErrors = [];

    try {
        // Skip API calls if nothing needs refresh
        if (machinesToFetch.length > 0) {
            const creds = await getCredentials();

            // Load executions in batches to avoid throttling
            for (let i = 0; i < machinesToFetch.length; i += batchSize) {
                if (signal.aborted) {
                    debugLog('Refresh cancelled');
                    return;
                }

                const batch = machinesToFetch.slice(i, i + batchSize);
                const progress = Math.min(i + batchSize, machinesToFetch.length);

                // Update progress indicator (only on initial load)
                if (isInitialLoad) {
                    const progressEl = document.getElementById('loading-progress');
                    if (progressEl) {
                        progressEl.textContent = `Loading ${progress} of ${machinesToFetch.length}...`;
                    }
                }

                await Promise.all(batch.map(machine => loadMachineExecutions(machine.stateMachineArn, creds)));

                if (signal.aborted) {
                    debugLog('Refresh cancelled after batch');
                    return;
                }

                // Delay between batches
                if (i + batchSize < machinesToFetch.length) {
                    await sleep(batchDelay);
                }
            }
        }

        // Check for status changes and show notifications
        if (!isInitialLoad) {
            checkForStatusChanges();
        }

        // Render or update the dashboard
        if (isInitialLoad) {
            filterMachines();
            isInitialLoad = false;
        } else {
            // Differential update — pass ALL visible machines, not just fetched ones
            updateDashboardDifferential(allVisibleMachines);
        }

        // Surface auth errors without blocking the rest of the dashboard
        if (refreshAuthErrors.length > 0) {
            const names = refreshAuthErrors.map(arn => {
                const m = allMachines.find(m => m.stateMachineArn === arn);
                return m ? cleanMachineName(m.name) : arn.split(':').pop();
            });
            showError(`Access denied on ${refreshAuthErrors.length} machine(s): ${names.join(', ')}`);
        }
    } catch (error) {
        debugError('Error in loadAllMachineExecutions:', error);
        showError(`Refresh failed: ${error.message}`);
        // Always render dashboard on initial load to remove spinner
        if (isInitialLoad) {
            filterMachines();
            isInitialLoad = false;
        }
    } finally {
        isRefreshing = false;
        updateRefreshButton();
    }

    // Setup auto-refresh
    setupAutoRefresh();
}

// Cancel an ongoing refresh
function cancelRefresh() {
    if (refreshAbortController) {
        refreshAbortController.abort();
        refreshAbortController = null;
    }
    isRefreshing = false;
    updateRefreshButton();
}

// Update refresh button visual state
function updateRefreshButton() {
    const refreshBtn = document.querySelector('.btn-refresh');
    if (!refreshBtn) return;
    
    if (isRefreshing) {
        refreshBtn.classList.add('loading');
        refreshBtn.title = 'Cancel refresh';
    } else {
        refreshBtn.classList.remove('loading');
        refreshBtn.title = 'Refresh executions';
    }
}

// Update only the rows that have changed
function updateDashboardDifferential(machines) {
    const container = document.getElementById('dashboard-grid');
    
    machines.forEach(machine => {
        const existingRow = container.querySelector(`[data-arn="${machine.stateMachineArn}"]`);
        
        if (existingRow) {
            // Update existing row content
            updateMachineRow(existingRow, machine);
        } else {
            // Row doesn't exist, add it (e.g., new machine appeared)
            const newRow = createDashboardRow(machine);
            container.appendChild(newRow);
        }
    });
    
    // Scroll calendar cells to the right
    scrollCalendarCellsToRight();
}

// Update a single machine row without recreating it
function updateMachineRow(row, machine) {
    const executions = machineExecutions.get(machine.stateMachineArn) || [];
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - currentDays);
    const filteredExecutions = executions.filter(exec => new Date(exec.startDate) >= cutoffDate);
    
    // Update execution count in meta
    const metaEl = row.querySelector('.machine-meta');
    if (metaEl) {
        metaEl.textContent = `${filteredExecutions.length} executions`;
    }
    
    // Update calendar view
    const calendarCell = row.querySelector('.calendar-cell');
    if (calendarCell) {
        calendarCell.innerHTML = '';
        calendarCell.appendChild(createCalendarView(filteredExecutions));
    }
    
    // Update detail panel if expanded
    if (expandedMachines.has(machine.stateMachineArn)) {
        const detailPanel = row.querySelector('.detail-panel');
        if (detailPanel) {
            // Remove old detail panel
            detailPanel.remove();
            // Create and append new detail panel
            const newDetailPanel = createDetailPanel(machine, filteredExecutions);
            row.appendChild(newDetailPanel);
        }
    }
}

function setupAutoRefresh() {
    if (autoRefreshIntervalId) {
        clearInterval(autoRefreshIntervalId);
    }
    autoRefreshIntervalId = setInterval(() => loadAllMachineExecutions(), autoRefreshSeconds * 1000);
}

// Manual refresh - only refreshes executions for visible machines
window.refreshExecutions = async function() {
    // If already refreshing, cancel it
    if (isRefreshing) {
        cancelRefresh();
        return;
    }

    await loadAllMachineExecutions(true); // Force fetch all on manual refresh
};

// Helper function for delays
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function loadMachineExecutions(machineArn, creds, retryCount = 0) {
    const maxRetries = 3;
    const baseDelay = 1000; // 1 second base delay

    try {
        const response = await makeAWSRequest(
            creds.region,
            'ListExecutions',
            {
                stateMachineArn: machineArn,
                maxResults: 100
            },
            creds.accessKeyId,
            creds.secretAccessKey,
            creds.sessionToken,
            'states'
        );

        if (response.executions) {
            // Convert timestamps to dates
            const executionsWithDates = response.executions.map(exec => ({
                ...exec,
                startDate: convertTimestampToDate(exec.startDate),
                stopDate: exec.stopDate ? convertTimestampToDate(exec.stopDate) : null
            }));

            // Merge with cache: keep older cached completed execs not in API response
            const cachedExecs = executionCache.get(machineArn) || [];
            const apiArns = new Set(executionsWithDates.map(e => e.executionArn));
            const olderCached = cachedExecs.filter(e => !apiArns.has(e.executionArn));

            // Combine: API results (fresh) + older cached completed execs
            const merged = [...executionsWithDates, ...olderCached];
            machineExecutions.set(machineArn, merged);

            // Update cache with all completed (non-RUNNING) executions
            const completedExecs = merged.filter(e => e.status !== 'RUNNING' && e.stopDate);
            executionCache.set(machineArn, completedExecs);
            debounceSaveCache();
        }
    } catch (error) {
        // Check if it's a throttling error
        const isThrottling = error.message && (
            error.message.includes('ThrottlingException') ||
            error.message.includes('Rate exceeded') ||
            error.message.includes('429')
        );

        if (isThrottling && retryCount < maxRetries) {
            // Exponential backoff: 1s, 2s, 4s
            const delay = baseDelay * Math.pow(2, retryCount);
            debugLog(`Throttled for ${machineArn}, retrying in ${delay}ms (attempt ${retryCount + 1}/${maxRetries})`);
            await sleep(delay);
            return loadMachineExecutions(machineArn, creds, retryCount + 1);
        }

        debugError(`Error loading executions for ${machineArn}:`, error.message);

        // Track auth errors to surface them after all machines are loaded
        const isAuthError = error.message && (
            error.message.includes('403') ||
            error.message.includes('401') ||
            error.message.includes('ExpiredToken') ||
            error.message.includes('InvalidClientTokenId') ||
            error.message.includes('AccessDenied')
        );
        if (isAuthError) {
            refreshAuthErrors.push(machineArn);
        }

        // On error, fall back to cached data if available
        if (!machineExecutions.has(machineArn)) {
            const cachedExecs = executionCache.get(machineArn) || [];
            machineExecutions.set(machineArn, cachedExecs.length > 0 ? [...cachedExecs] : []);
        }
    }
}

// ===================================
// Filter and Render Dashboard
// ===================================

window.filterMachines = function() {
    const filtered = getVisibleMachines();
    renderDashboard(filtered);
};

function renderDashboard(machines) {
    const container = document.getElementById('dashboard-grid');
    const header = document.getElementById('dashboard-header');
    const headerDays = document.getElementById('header-days');

    container.innerHTML = '';

    if (machines.length === 0) {
        // Hide header when no machines
        header.style.display = 'none';

        const searchTerm = document.getElementById('filterInput').value.trim();
        let message = 'No State Machines match your criteria.';
        if (currentTab === 'favorites' && searchTerm) {
            message = `No favorites matching "${searchTerm}".`;
        } else if (currentTab === 'favorites') {
            message = 'No favorites yet. Click the star icon to add State Machines to your favorites.';
        } else if (currentListFilter && searchTerm) {
            message = `No State Machines matching "${searchTerm}" in list "${currentListFilter}".`;
        } else if (currentListFilter) {
            message = `No State Machines in list "${currentListFilter}".`;
        } else if (searchTerm) {
            message = `No State Machines matching "${searchTerm}".`;
        }

        container.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">${currentTab === 'favorites' ? '⭐' : currentListFilter ? '📋' : '🔍'}</div>
                <div class="empty-title">${currentTab === 'favorites' ? 'No Favorites' : currentListFilter ? 'Empty List' : 'No Results'}</div>
                <div class="empty-text">${message}</div>
            </div>
        `;
        return;
    }

    // Show header and update days count
    header.style.display = 'grid';
    if (headerDays) {
        headerDays.textContent = currentDays;
    }

    // Update expand-all indicator state
    updateExpandAllIndicator(machines);

    // Create rows for each machine (no header - it's fixed in HTML)
    machines.forEach(machine => {
        const row = createDashboardRow(machine);
        container.appendChild(row);
    });

    // Scroll all calendar cells to the right (show most recent executions)
    scrollCalendarCellsToRight();
}

// Scroll calendar cells to the right to show most recent executions
function scrollCalendarCellsToRight() {
    // Use requestAnimationFrame to ensure DOM is rendered
    requestAnimationFrame(() => {
        const calendarCells = document.querySelectorAll('.calendar-cell');
        calendarCells.forEach(cell => {
            // Scroll to the right (max scroll position)
            cell.scrollLeft = cell.scrollWidth;
        });
    });
}

function createDashboardRow(machine) {
    const row = document.createElement('div');
    row.className = 'dashboard-row';
    row.dataset.arn = machine.stateMachineArn;

    if (expandedMachines.has(machine.stateMachineArn)) {
        row.classList.add('expanded');
    }

    const isFavorite = favorites.has(machine.stateMachineArn);
    const cleanedName = cleanMachineName(machine.name);
    const executions = machineExecutions.get(machine.stateMachineArn) || [];
    const machineListsArr = machineLists[machine.stateMachineArn] || [];
    const safeArn = machine.stateMachineArn.replace(/[^a-zA-Z0-9]/g, '_');

    // Filter executions by current days
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - currentDays);
    const filteredExecutions = executions.filter(exec => new Date(exec.startDate) >= cutoffDate);

    // Lists tags HTML
    let listTagsHtml = '';
    if (machineListsArr.length > 0) {
        listTagsHtml = `<div class="machine-lists">${machineListsArr.map(l => `<span class="machine-list-tag">${l}</span>`).join('')}</div>`;
    }

    // Build actions menu items
    const existingLists = Object.keys(customLists);
    let listsMenuHtml = '';
    if (existingLists.length > 0) {
        listsMenuHtml = existingLists.map(listName => {
            const isInList = machineListsArr.includes(listName);
            return `<div class="actions-menu-item ${isInList ? 'in-list' : ''}"
                         onclick="event.stopPropagation(); ${isInList ? `removeMachineFromList('${machine.stateMachineArn}', '${listName}')` : `addMachineToList('${machine.stateMachineArn}', '${listName}')`}">
                ${listName}
            </div>`;
        }).join('');
    }

    // Machine name cell
    const nameCell = document.createElement('div');
    nameCell.className = 'machine-name-cell';
    nameCell.innerHTML = `
        <span class="expand-indicator">▶</span>
        <div class="machine-info">
            <div class="machine-name" title="${machine.name}">${cleanedName}</div>
            <div class="machine-meta">${filteredExecutions.length} executions</div>
            ${listTagsHtml}
        </div>
        <button class="favorite-btn ${isFavorite ? 'favorited' : ''}"
                onclick="toggleFavorite(event, '${machine.stateMachineArn}')"
                title="${isFavorite ? 'Remove from favorites' : 'Add to favorites'}">
            ${isFavorite ? '★' : '☆'}
        </button>
        <div style="position: relative;">
            <button class="actions-btn" onclick="toggleActionsMenu('${machine.stateMachineArn}', event)" title="Actions">
                <span class="dot"></span>
                <span class="dot"></span>
                <span class="dot"></span>
            </button>
            <div class="actions-menu" id="actions-menu-${safeArn}">
                <div class="actions-menu-header">Add to list</div>
                ${listsMenuHtml}
                <div class="actions-menu-divider"></div>
                <div class="actions-menu-item" onclick="event.stopPropagation(); createListAndAddMachine('${machine.stateMachineArn}')">
                    + Create new list
                </div>
            </div>
        </div>
    `;
    nameCell.onclick = (e) => {
        if (!e.target.classList.contains('favorite-btn') &&
            !e.target.classList.contains('actions-btn') &&
            !e.target.classList.contains('dot') &&
            !e.target.closest('.actions-menu')) {
            toggleMachineExpanded(machine.stateMachineArn, row);
        }
    };

    // Calendar cell
    const calendarCell = document.createElement('div');
    calendarCell.className = 'calendar-cell';
    calendarCell.appendChild(createCalendarView(filteredExecutions));

    row.appendChild(nameCell);
    row.appendChild(calendarCell);

    // Detail panel (hidden by default)
    const detailPanel = createDetailPanel(machine, filteredExecutions);
    row.appendChild(detailPanel);

    return row;
}

function createCalendarView(executions) {
    const container = document.createElement('div');
    container.className = 'calendar-grid';

    const today = new Date();
    const days = [];

    for (let i = currentDays - 1; i >= 0; i--) {
        const day = new Date(today);
        day.setDate(today.getDate() - i);
        days.push(day);
    }

    container.style.gridTemplateColumns = `repeat(${days.length}, 32px)`;

    function getDayIndex(date) {
        const d = new Date(date);
        d.setHours(0, 0, 0, 0);
        for (let i = 0; i < days.length; i++) {
            const dayStart = new Date(days[i]);
            dayStart.setHours(0, 0, 0, 0);
            if (d.getTime() === dayStart.getTime()) return i;
        }
        const firstDay = new Date(days[0]);
        firstDay.setHours(0, 0, 0, 0);
        return d < firstDay ? -1 : days.length;
    }

    function timeOfDay(date) {
        const d = new Date(date);
        return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
    }

    // === Place each execution as a dot on its start day ===
    const singleDayPerCol = days.map(() => []);

    executions.forEach(exec => {
        const sd = new Date(exec.startDate);
        const startIdx = getDayIndex(sd);
        if (startIdx < 0 || startIdx >= days.length) return;
        singleDayPerCol[startIdx].push(exec);
    });

    // === Sort by time desc per column, cap at 3 ===
    const maxDotsPerDay = 3;
    singleDayPerCol.forEach(arr => {
        arr.sort((a, b) => timeOfDay(b.startDate) - timeOfDay(a.startDate));
    });

    const visibleDots = singleDayPerCol.map(arr => arr.slice(0, maxDotsPerDay));
    const hiddenCounts = singleDayPerCol.map((arr, i) => arr.length - visibleDots[i].length);

    let maxVisDots = 0;
    visibleDots.forEach(arr => { maxVisDots = Math.max(maxVisDots, arr.length || 1); });

    // === Grid layout ===
    // Row 1:                  labels
    // Rows 2 .. 1+maxVisDots: dot rows (bottom-aligned)
    // Row 2+maxVisDots:       count badges

    const dotRowStart = 2;
    const totalRows = 2 + maxVisDots;

    const rowTemplate = [
        'auto', // labels row
        ...Array(maxVisDots).fill('minmax(24px, auto)'), // dot rows
        'auto' // count badges
    ].join(' ');
    container.style.gridTemplateRows = rowTemplate;

    // --- Place day labels (row 1) ---
    days.forEach((day, di) => {
        const label = document.createElement('div');
        label.className = 'day-label';
        label.style.gridColumn = `${di + 1}`;
        label.style.gridRow = '1';
        if (di === 0 || di === days.length - 1 || di % 5 === 0) {
            label.classList.add('always-visible');
        }
        // Mark weekends (Saturday=6, Sunday=0)
        const dayOfWeek = day.getDay();
        if (dayOfWeek === 0 || dayOfWeek === 6) {
            label.classList.add('weekend');
        }
        label.textContent = `${day.getDate()}/${day.getMonth() + 1}`;
        container.appendChild(label);
    });

    // --- Place hover zones ---
    days.forEach((day, di) => {
        const zone = document.createElement('div');
        zone.className = 'day-hover-zone';
        zone.style.gridColumn = `${di + 1}`;
        zone.style.gridRow = `1 / ${totalRows + 1}`;
        container.appendChild(zone);
    });

    // --- Place dots (bottom-aligned) ---
    days.forEach((day, di) => {
        const dots = visibleDots[di];
        const numDots = dots.length;

        if (numDots === 0) {
            const gridRow = dotRowStart + maxVisDots - 1;
            const dot = document.createElement('div');
            dot.className = 'exec-dot empty';
            dot.style.gridColumn = `${di + 1}`;
            dot.style.gridRow = `${gridRow}`;
            dot.title = day.toLocaleDateString() + '\nNo executions';
            container.appendChild(dot);

            // Add placeholders for rows above
            for (let p = 0; p < maxVisDots - 1; p++) {
                const placeholder = document.createElement('div');
                placeholder.className = 'grid-placeholder';
                placeholder.style.gridColumn = `${di + 1}`;
                placeholder.style.gridRow = `${dotRowStart + p}`;
                container.appendChild(placeholder);
            }
        } else {
            // Bottom-align: newest at top, oldest at bottom
            const offset = maxVisDots - numDots;
            
            // Add invisible placeholders for empty rows above to maintain grid structure
            for (let p = 0; p < offset; p++) {
                const placeholder = document.createElement('div');
                placeholder.className = 'grid-placeholder';
                placeholder.style.gridColumn = `${di + 1}`;
                placeholder.style.gridRow = `${dotRowStart + p}`;
                container.appendChild(placeholder);
            }
            
            dots.forEach((exec, i) => {
                const gridRow = dotRowStart + offset + i;
                const dot = document.createElement('div');
                dot.className = `exec-dot ${exec.status}`;
                dot.style.gridColumn = `${di + 1}`;
                dot.style.gridRow = `${gridRow}`;
                dot.title = `${exec.name}\n${new Date(exec.startDate).toLocaleTimeString()}\n${exec.status}`;
                dot.innerHTML = getStatusIcon(exec.status);
                dot.onclick = (e) => { e.stopPropagation(); openDetailModal(exec); };
                container.appendChild(dot);
            });
        }

        // Count badge
        if (hiddenCounts[di] > 0) {
            const count = document.createElement('div');
            count.className = 'exec-count';
            count.style.gridColumn = `${di + 1}`;
            count.style.gridRow = `${dotRowStart + maxVisDots}`;
            count.textContent = `+${hiddenCounts[di]}`;
            container.appendChild(count);
        }
    });

    return container;
}

function createDetailPanel(machine, executions) {
    const panel = document.createElement('div');
    panel.className = 'detail-panel';
    panel.id = `detail-panel-${machine.stateMachineArn.split(':').pop()}`;

    // Calculate stats
    const stats = {
        SUCCEEDED: 0,
        FAILED: 0,
        RUNNING: 0,
        TIMED_OUT: 0,
        ABORTED: 0
    };

    executions.forEach(exec => {
        if (stats[exec.status] !== undefined) {
            stats[exec.status]++;
        }
    });

    // Get current filter for this machine
    const currentFilter = statusFilters.get(machine.stateMachineArn) || null;

    panel.innerHTML = `
        <div class="detail-header">
            <div class="detail-title">${cleanMachineName(machine.name)} - Execution Details</div>
            <div class="detail-stats">
                <div class="stat-item stat-clickable ${currentFilter === 'SUCCEEDED' ? 'stat-selected' : ''}"
                     data-status="SUCCEEDED" data-arn="${machine.stateMachineArn}"
                     onclick="toggleStatusFilter('${machine.stateMachineArn}', 'SUCCEEDED')"
                     title="Click to filter by Success">
                    <span class="stat-dot success"></span>
                    <span class="stat-value">${stats.SUCCEEDED}</span>
                    <span class="stat-label">Success</span>
                </div>
                <div class="stat-item stat-clickable ${currentFilter === 'FAILED' ? 'stat-selected' : ''}"
                     data-status="FAILED" data-arn="${machine.stateMachineArn}"
                     onclick="toggleStatusFilter('${machine.stateMachineArn}', 'FAILED')"
                     title="Click to filter by Failed">
                    <span class="stat-dot failed"></span>
                    <span class="stat-value">${stats.FAILED}</span>
                    <span class="stat-label">Failed</span>
                </div>
                <div class="stat-item stat-clickable ${currentFilter === 'RUNNING' ? 'stat-selected' : ''}"
                     data-status="RUNNING" data-arn="${machine.stateMachineArn}"
                     onclick="toggleStatusFilter('${machine.stateMachineArn}', 'RUNNING')"
                     title="Click to filter by Running">
                    <span class="stat-dot running"></span>
                    <span class="stat-value">${stats.RUNNING}</span>
                    <span class="stat-label">Running</span>
                </div>
                <div class="stat-item stat-clickable ${currentFilter === 'TIMED_OUT' ? 'stat-selected' : ''}"
                     data-status="TIMED_OUT" data-arn="${machine.stateMachineArn}"
                     onclick="toggleStatusFilter('${machine.stateMachineArn}', 'TIMED_OUT')"
                     title="Click to filter by Timeout">
                    <span class="stat-dot timeout"></span>
                    <span class="stat-value">${stats.TIMED_OUT}</span>
                    <span class="stat-label">Timeout</span>
                </div>
                <div class="stat-item stat-clickable ${currentFilter === 'ABORTED' ? 'stat-selected' : ''}"
                     data-status="ABORTED" data-arn="${machine.stateMachineArn}"
                     onclick="toggleStatusFilter('${machine.stateMachineArn}', 'ABORTED')"
                     title="Click to filter by Aborted">
                    <span class="stat-dot aborted"></span>
                    <span class="stat-value">${stats.ABORTED}</span>
                    <span class="stat-label">Aborted</span>
                </div>
            </div>
        </div>
        ${currentFilter ? `<div class="filter-indicator">Filtered by: <strong>${currentFilter}</strong> <button class="clear-filter-btn" onclick="toggleStatusFilter('${machine.stateMachineArn}', '${currentFilter}')">✕ Clear</button></div>` : ''}
        <div class="execution-table-wrapper"></div>
    `;

    // Filter executions based on current status filter
    let filteredExecutions = executions;
    if (currentFilter) {
        filteredExecutions = executions.filter(exec => exec.status === currentFilter);
    }

    // Sort by startDate descending (newest first)
    filteredExecutions = [...filteredExecutions].sort((a, b) => new Date(b.startDate) - new Date(a.startDate));

    const wrapper = panel.querySelector('.execution-table-wrapper');

    if (filteredExecutions.length === 0) {
        wrapper.innerHTML = `<div class="no-data">${currentFilter ? `No ${currentFilter} executions in this period` : 'No executions in this period'}</div>`;
    } else {
        const displayedExecs = filteredExecutions.slice(0, 20);
        const now = Date.now();

        // Compute durations and maxDuration for proportional bars
        const durations = displayedExecs.map(exec => {
            if (exec.stopDate) return new Date(exec.stopDate) - new Date(exec.startDate);
            if (exec.status === 'RUNNING') return now - new Date(exec.startDate);
            return 0;
        });
        const maxDuration = Math.max(...durations, 1); // avoid divide-by-zero

        // Compute tick marks for the bar scale
        const ticks = computeBarTicks(maxDuration);
        const scaleHtml = ticks.map(t => `<span class="bar-scale-tick" style="left:${t.pct}%">${t.label}</span>`).join('');
        const tickLinesHtml = ticks.map(t => `<div class="bar-tick" style="left:${t.pct}%"></div>`).join('');

        const table = document.createElement('table');
        table.className = 'execution-table';
        table.innerHTML = `
            <thead>
                <tr>
                    <th class="col-name">Name</th>
                    <th class="col-status">Status</th>
                    <th class="col-date">Date</th>
                    <th class="col-time">Time</th>
                    <th class="col-duration">Duration</th>
                    <th class="col-bar"><div class="bar-scale">${scaleHtml}</div></th>
                </tr>
            </thead>
        `;

        const tbody = document.createElement('tbody');
        displayedExecs.forEach((exec, i) => {
            const startDate = new Date(exec.startDate);
            const durationMs = durations[i];
            const durationText = exec.stopDate ? formatDuration(durationMs) : (exec.status === 'RUNNING' ? 'Running...' : '-');
            const barPct = (durationMs / maxDuration) * 100;

            const tr = document.createElement('tr');
            tr.className = 'execution-table-row';
            tr.onclick = () => openDetailModal(exec);
            tr.innerHTML = `
                <td class="exec-cell-name" title="${cleanMachineName(exec.name)}">${cleanMachineName(exec.name)}</td>
                <td><span class="execution-status ${exec.status}">${exec.status}</span></td>
                <td>${startDate.toLocaleDateString()}</td>
                <td>${startDate.toLocaleTimeString()}</td>
                <td>${durationText}</td>
                <td>
                    <div class="bar-cell">
                        <div class="duration-bar-track">
                            <div class="duration-bar duration-bar-${exec.status}" style="width: ${barPct}%"></div>
                        </div>
                        ${tickLinesHtml}
                    </div>
                </td>
            `;
            tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        wrapper.appendChild(table);

        if (filteredExecutions.length > 20) {
            const moreInfo = document.createElement('div');
            moreInfo.className = 'no-data';
            moreInfo.textContent = `Showing 20 of ${filteredExecutions.length} executions`;
            wrapper.appendChild(moreInfo);
        }
    }

    return panel;
}


// Compute nice tick positions for the duration bar scale
function computeBarTicks(maxDuration) {
    if (maxDuration <= 0) return [];

    const steps = [
        1000, 2000, 5000, 10000, 15000, 30000,
        60000, 120000, 300000, 600000, 900000, 1800000,
        3600000, 7200000, 10800000, 21600000,
        43200000, 86400000
    ];

    // Pick the step that yields 2-6 ticks
    let bestStep = steps[steps.length - 1];
    for (const step of steps) {
        const count = Math.floor(maxDuration / step);
        if (count >= 2 && count <= 6) {
            bestStep = step;
            break;
        }
    }

    const ticks = [];
    for (let v = bestStep; v < maxDuration; v += bestStep) {
        const pct = (v / maxDuration) * 100;
        if (pct > 95) break;
        ticks.push({ label: formatTickLabel(v), pct });
    }
    return ticks;
}

function formatTickLabel(ms) {
    if (ms < 60000) return `${Math.round(ms / 1000)}s`;
    if (ms < 3600000) return `${Math.round(ms / 60000)}m`;
    const h = ms / 3600000;
    if (ms < 86400000) return Number.isInteger(h) ? `${h}h` : `${h.toFixed(1)}h`;
    return `${Math.round(ms / 86400000)}d`;
}

// Toggle status filter for a machine
window.toggleStatusFilter = function(machineArn, status) {
    const currentFilter = statusFilters.get(machineArn);

    if (currentFilter === status) {
        // Deselect - show all
        statusFilters.delete(machineArn);
    } else {
        // Select this status
        statusFilters.set(machineArn, status);
    }

    // Re-render the dashboard to update the detail panel
    filterMachines();
}

function toggleMachineExpanded(arn, row) {
    if (expandedMachines.has(arn)) {
        expandedMachines.delete(arn);
        row.classList.remove('expanded');
    } else {
        expandedMachines.add(arn);
        row.classList.add('expanded');
    }
}

// ===================================
// Share by Email
// ===================================

const STATUS_COLORS = {
    SUCCEEDED:    { bg: '#dcfce7', text: '#166534', dot: '#10b981', label: 'Succeeded', icon: '&#x2714;' },
    FAILED:       { bg: '#fee2e2', text: '#991b1b', dot: '#ef4444', label: 'Failed', icon: '&#x2718;' },
    RUNNING:      { bg: '#dbeafe', text: '#1e40af', dot: '#3b82f6', label: 'Running', icon: '&#x27F3;' },
    TIMED_OUT:    { bg: '#fef3c7', text: '#92400e', dot: '#f59e0b', label: 'Timed Out', icon: '&#x23F1;' },
    ABORTED:      { bg: '#f3f4f6', text: '#374151', dot: '#6b7280', label: 'Aborted', icon: '&#x2298;' },
    NOT_EXECUTED: { bg: '#f1f5f9', text: '#94a3b8', dot: '#cbd5e1', label: 'Not executed', icon: '&#x2014;' }
};

function collectRangeData(fromDate, toDate) {
    // Format date range for display
    const isSameDay = fromDate.toDateString() === toDate.toDateString();
    let dateRangeStr;
    
    if (isSameDay) {
        dateRangeStr = fromDate.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    } else {
        const fromStr = fromDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        const toStr = toDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        dateRangeStr = `${fromStr} – ${toStr}`;
    }
    
    const profileName = currentProfileId ? (profiles.find(p => p.id === currentProfileId)?.name || 'Unknown') : 'No profile';
    const profileColor = currentProfileId ? (profiles.find(p => p.id === currentProfileId)?.color || '#0ea5e9') : '#0ea5e9';

    const filteredMachines = [];
    const stats = { SUCCEEDED: 0, FAILED: 0, RUNNING: 0, TIMED_OUT: 0, ABORTED: 0 };

    const fromStart = new Date(fromDate);
    const toEnd = new Date(toDate);

    // Build context label
    let contextLabel = '';
    const visibleMachines = getVisibleMachines();
    if (currentListFilter && customLists[currentListFilter]) {
        contextLabel = `List: ${currentListFilter} (${visibleMachines.length})`;
    } else if (currentTab === 'favorites') {
        contextLabel = `Favorites (${visibleMachines.length})`;
    } else {
        contextLabel = `All machines (${visibleMachines.length})`;
    }

    // Collect all matching executions across all machines
    const allExecs = [];
    const machinesWithExecs = new Set();
    visibleMachines.forEach(machine => {
        const executions = machineExecutions.get(machine.stateMachineArn) || [];
        executions.forEach(exec => {
            const execDate = new Date(exec.startDate);
            if (execDate >= fromStart && execDate <= toEnd && shareStatusFilter.has(exec.status)) {
                allExecs.push({ machine, exec });
                machinesWithExecs.add(machine.stateMachineArn);
                if (stats[exec.status] !== undefined) stats[exec.status]++;
            }
        });
    });

    // Chronological: flat list sorted by startDate
    allExecs.sort((a, b) => new Date(a.exec.startDate) - new Date(b.exec.startDate));

    // Idle machines (no executions in period) — appended at the end, sorted alphabetically
    const idleMachines = visibleMachines
        .filter(m => !machinesWithExecs.has(m.stateMachineArn))
        .sort((a, b) => a.name.localeCompare(b.name));
    idleMachines.forEach(machine => {
        allExecs.push({ machine, exec: null });
    });

    // Alphabetical: group by machine, sorted by name
    if (shareSortMode === 'alphabetical') {
        const machineMap = new Map();
        allExecs.forEach(({ machine, exec }) => {
            const arn = machine.stateMachineArn;
            if (!machineMap.has(arn)) {
                machineMap.set(arn, { machine, executions: [] });
            }
            if (exec) machineMap.get(arn).executions.push(exec);
        });
        machineMap.forEach(entry => filteredMachines.push(entry));
        filteredMachines.sort((a, b) => a.machine.name.localeCompare(b.machine.name));
    }

    return { fromDate, toDate, dateRangeStr, isSameDay, profileName, profileColor, filteredMachines, allExecs, stats, contextLabel };
}

// Legacy wrapper for backward compatibility
function collectTodayData() {
    const today = new Date();
    return collectRangeData(today, today);
}

function generateEmailHTML() {
    const { fromDate, toDate } = getShareDateRange();
    const { dateRangeStr, isSameDay, profileName, profileColor, filteredMachines, allExecs, stats, contextLabel } = collectRangeData(fromDate, toDate);
    const total = Object.values(stats).reduce((a, b) => a + b, 0);

    const reportTitle = isSameDay ? 'Daily Report' : 'Period Report';

    // Outlook-compatible HTML: no empty divs, colored ● chars, explicit background-color
    let html = `
<div style="font-family:'Segoe UI',Calibri,Arial,sans-serif;max-width:640px;margin:0 auto;color:#1e293b;">
  <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
    <!-- Color bar (3 chevron colors) -->
    <tr>
      <td style="font-size:0;line-height:0;padding:0;border-radius:12px 12px 0 0;overflow:hidden;">
        <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
          <tr>
            <td style="background-color:#0ea5e9;height:5px;width:33%;">&nbsp;</td>
            <td style="background-color:#6366f1;height:5px;width:34%;">&nbsp;</td>
            <td style="background-color:#10b981;height:5px;width:33%;">&nbsp;</td>
          </tr>
        </table>
      </td>
    </tr>
    <!-- Header -->
    <tr>
      <td style="background-color:#1e293b;padding:24px 28px;">
        <div style="font-size:22px;font-weight:700;color:#ffffff;letter-spacing:-0.5px;">Stepflow</div>
        <div style="font-size:13px;color:#94a3b8;margin-top:6px;">${reportTitle} &mdash; ${dateRangeStr}</div>
        <div style="margin-top:8px;"><span style="display:inline-block;padding:3px 12px;border-radius:10px;font-size:11px;font-weight:600;background-color:${profileColor};color:#ffffff;line-height:1.4;">${profileName}</span>${contextLabel && !contextLabel.startsWith('All') ? `<span style="display:inline-block;padding:3px 12px;margin-left:6px;border-radius:10px;font-size:11px;font-weight:600;background-color:rgba(255,255,255,0.15);color:#e2e8f0;line-height:1.4;">${contextLabel}</span>` : ''}</div>
      </td>
    </tr>
    <!-- Summary -->
    <tr>
      <td style="background-color:#f8fafc;padding:20px 28px;border-left:1px solid #e2e8f0;border-right:1px solid #e2e8f0;">
        <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
          <tr>`;

    const summaryItems = [
        { key: 'SUCCEEDED' },
        { key: 'FAILED' },
        { key: 'RUNNING' },
    ];
    if (stats.TIMED_OUT > 0) summaryItems.push({ key: 'TIMED_OUT' });
    if (stats.ABORTED > 0) summaryItems.push({ key: 'ABORTED' });

    summaryItems.forEach(({ key }) => {
        const c = STATUS_COLORS[key];
        html += `
            <td style="text-align:center;padding:12px 8px;">
              <div style="font-size:26px;font-weight:700;color:${c.dot};">${stats[key]}</div>
              <div style="font-size:11px;color:#64748b;margin-top:2px;"><span style="color:${c.dot};">&#9679;</span> ${c.label}</div>
            </td>`;
    });

    html += `
            <td style="text-align:center;padding:12px 8px;border-left:2px solid #e2e8f0;">
              <div style="font-size:26px;font-weight:700;color:#334155;">${total}</div>
              <div style="font-size:11px;color:#64748b;margin-top:2px;">Total</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <!-- Details -->
    <tr>
      <td style="background-color:#ffffff;padding:20px 28px;border:1px solid #e2e8f0;border-top:none;">`;

    if (allExecs.length === 0) {
        html += `<div style="text-align:center;padding:30px 0;color:#94a3b8;font-style:italic;">No executions in this period.</div>`;
    } else if (shareSortMode === 'chronological') {
        // Flat chronological timeline: box-drawing connectors with arrows
        html += `<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:12px;">`;
        allExecs.forEach(({ machine, exec }, idx) => {
            const cName = cleanMachineName(machine.name);
            const isLast = idx === allExecs.length - 1;
            const connector = isLast ? '&#x2514;' : '&#x251C;'; // └ or ├
            if (!exec) {
                const c = STATUS_COLORS.NOT_EXECUTED;
                html += `
              <tr>
                <td style="padding:0 4px 0 0;vertical-align:middle;white-space:nowrap;font-family:monospace;font-size:13px;line-height:28px;color:#cbd5e1;">${connector}&#x2500;&#x2500;</td>
                <td style="padding:5px 8px;font-weight:600;color:#94a3b8;">${cName}</td>
                <td style="padding:5px 8px;">
                  <span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:10px;font-weight:600;background-color:${c.bg};color:${c.text};line-height:1.4;">${c.label}</span>
                </td>
                <td style="padding:5px 8px;color:#64748b;"></td>
                <td style="padding:5px 8px;color:#64748b;text-align:right;"></td>
              </tr>`;
                return;
            }
            const c = STATUS_COLORS[exec.status] || STATUS_COLORS.ABORTED;
            const execDate = new Date(exec.startDate);
            const dateStr = isSameDay ? '' : execDate.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ';
            const startTime = execDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            const duration = exec.stopDate
                ? formatDuration(new Date(exec.stopDate) - new Date(exec.startDate))
                : 'Running...';

            html += `
              <tr>
                <td style="padding:0 4px 0 0;vertical-align:middle;white-space:nowrap;font-family:monospace;font-size:13px;line-height:28px;"><span style="color:#cbd5e1;">${connector}&#x2500;</span><span style="color:${c.dot};">&#x25B6;</span></td>
                <td style="padding:5px 8px;font-weight:600;color:#0f172a;">${cName}</td>
                <td style="padding:5px 8px;">
                  <span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:10px;font-weight:600;background-color:${c.bg};color:${c.text};line-height:1.4;">${c.label}</span>
                </td>
                <td style="padding:5px 8px;color:#64748b;">${dateStr}${startTime}</td>
                <td style="padding:5px 8px;color:#64748b;text-align:right;">${duration}</td>
              </tr>`;
        });
        html += `</table>`;
    } else {
        // Alphabetical: grouped by machine
        filteredMachines.forEach(({ machine, executions }, idx) => {
            const cName = cleanMachineName(machine.name);
            const isIdle = executions.length === 0;

            if (idx > 0) html += `<div style="border-top:1px solid #e2e8f0;margin:16px 0;height:1px;font-size:0;">&nbsp;</div>`;

            // Machine name
            html += `<div style="font-size:14px;font-weight:600;color:${isIdle ? '#94a3b8' : '#0f172a'};margin-bottom:4px;">${cName}</div>`;

            if (isIdle) {
                const c = STATUS_COLORS.NOT_EXECUTED;
                html += `<div style="margin-bottom:10px;"><span style="display:inline-block;padding:3px 10px;border-radius:10px;font-size:11px;font-weight:600;background-color:${c.bg};color:${c.text};line-height:1.4;">${c.label}</span></div>`;
            } else {
                // Status badges
                const machineStats = {};
                executions.forEach(e => { machineStats[e.status] = (machineStats[e.status] || 0) + 1; });
                html += `<div style="margin-bottom:10px;">`;
                Object.entries(machineStats).forEach(([status, count]) => {
                    const c = STATUS_COLORS[status] || STATUS_COLORS.ABORTED;
                    html += `<span style="display:inline-block;padding:3px 10px;margin-right:6px;margin-bottom:4px;border-radius:10px;font-size:11px;font-weight:600;background-color:${c.bg};color:${c.text};line-height:1.4;">${count} ${c.label}</span>`;
                });
                html += `</div>`;
            }

            // Executions table
            html += `<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:12px;">`;
            executions.forEach(exec => {
                const c = STATUS_COLORS[exec.status] || STATUS_COLORS.ABORTED;
                const execDate = new Date(exec.startDate);
                const dateStr = isSameDay ? '' : execDate.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ';
                const startTime = execDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                const duration = exec.stopDate
                    ? formatDuration(new Date(exec.stopDate) - new Date(exec.startDate))
                    : 'Running...';

                html += `
              <tr>
                <td style="padding:5px 0;width:16px;font-size:14px;color:${c.dot};line-height:1;">&#9679;</td>
                <td style="padding:5px 8px;">
                  <span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:10px;font-weight:600;background-color:${c.bg};color:${c.text};line-height:1.4;">${c.label}</span>
                </td>
                <td style="padding:5px 8px;color:#64748b;">${dateStr}${startTime}</td>
                <td style="padding:5px 8px;color:#64748b;text-align:right;">${duration}</td>
              </tr>`;
            });
            html += `</table>`;
        });
    }

    html += `
      </td>
    </tr>
    <!-- Footer -->
    <tr>
      <td style="background-color:#f8fafc;padding:16px 28px;border-radius:0 0 12px 12px;border:1px solid #e2e8f0;border-top:none;text-align:center;">
        <span style="font-size:11px;color:#94a3b8;">Sent from </span><span style="font-size:11px;color:#64748b;font-weight:600;">Stepflow</span>
      </td>
    </tr>
  </table>
</div>`;

    return html;
}

function toDatetimeLocalStr(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const h = String(date.getHours()).padStart(2, '0');
    const min = String(date.getMinutes()).padStart(2, '0');
    return `${y}-${m}-${d}T${h}:${min}`;
}

window.openShareModal = function() {
    const modal = document.getElementById('shareModal');
    const preview = document.getElementById('sharePreview');
    const recipientInput = document.getElementById('shareRecipient');
    const dateFromInput = document.getElementById('shareDateFrom');
    const dateToInput = document.getElementById('shareDateTo');

    const savedRecipient = localStorage.getItem('stepflow_share_recipient') || '';
    recipientInput.value = savedRecipient;

    // Initialize date range to today
    const today = new Date();
    const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0);
    const todayEnd = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59);
    dateFromInput.value = toDatetimeLocalStr(todayStart);
    dateToInput.value = toDatetimeLocalStr(todayEnd);

    // Set max date to today end of day
    dateToInput.max = toDatetimeLocalStr(todayEnd);

    // Mark "Today" button as active
    setShareRangeActive('today');

    // Reset share filters
    shareStatusFilter = new Set(['SUCCEEDED', 'FAILED', 'RUNNING', 'TIMED_OUT', 'ABORTED']);
    shareSortMode = 'chronological';
    document.querySelectorAll('.share-status-toggle').forEach(btn => btn.classList.remove('inactive'));
    document.getElementById('sortChronoBtn').classList.add('active');
    document.getElementById('sortAlphaBtn').classList.remove('active');

    // Update context badge
    updateShareContextBadge();

    preview.innerHTML = generateEmailHTML();

    modal.classList.add('visible');
    if (!savedRecipient) recipientInput.focus();
}

// Set active state on quick range buttons
function setShareRangeActive(rangeType) {
    document.querySelectorAll('.share-quick-range .quick-range-btn').forEach(btn => {
        btn.classList.remove('active');
    });
    const activeBtn = document.querySelector(`.share-quick-range .quick-range-btn[onclick*="'${rangeType}'"]`);
    if (activeBtn) activeBtn.classList.add('active');
}

// Quick range selection
window.setShareRange = function(rangeType) {
    const dateFromInput = document.getElementById('shareDateFrom');
    const dateToInput = document.getElementById('shareDateTo');
    
    const today = new Date();
    let fromDate = new Date();
    let toDate = new Date();
    
    switch(rangeType) {
        case 'today':
            fromDate = today;
            toDate = today;
            break;
        case 'yesterday':
            fromDate = new Date(today);
            fromDate.setDate(today.getDate() - 1);
            toDate = new Date(fromDate);
            break;
        case 'week':
            fromDate = new Date(today);
            fromDate.setDate(today.getDate() - 6);
            toDate = today;
            break;
        case 'month':
            fromDate = new Date(today);
            fromDate.setDate(today.getDate() - 29);
            toDate = today;
            break;
    }
    
    fromDate.setHours(0, 0, 0, 0);
    toDate.setHours(23, 59, 0, 0);
    dateFromInput.value = toDatetimeLocalStr(fromDate);
    dateToInput.value = toDatetimeLocalStr(toDate);
    
    updateSharePreview();
    setShareRangeActive(rangeType);
}

// Update preview when dates change
window.updateSharePreview = function() {
    const preview = document.getElementById('sharePreview');
    preview.innerHTML = generateEmailHTML();

    // Clear active state on quick range buttons (user selected custom range)
    document.querySelectorAll('.share-quick-range .quick-range-btn').forEach(btn => {
        btn.classList.remove('active');
    });
}

// Toggle a status in the share filter
window.toggleShareStatus = function(status) {
    if (shareStatusFilter.has(status)) {
        if (shareStatusFilter.size <= 1) return; // Keep at least one active
        shareStatusFilter.delete(status);
    } else {
        shareStatusFilter.add(status);
    }
    const btn = document.querySelector(`.share-status-toggle[data-status="${status}"]`);
    if (btn) btn.classList.toggle('inactive', !shareStatusFilter.has(status));

    const preview = document.getElementById('sharePreview');
    preview.innerHTML = generateEmailHTML();
}

// Change sort mode
window.setShareSort = function(mode) {
    shareSortMode = mode;
    document.getElementById('sortChronoBtn').classList.toggle('active', mode === 'chronological');
    document.getElementById('sortAlphaBtn').classList.toggle('active', mode === 'alphabetical');

    const preview = document.getElementById('sharePreview');
    preview.innerHTML = generateEmailHTML();
}

// Update the context badge in the share modal
function updateShareContextBadge() {
    const badge = document.getElementById('shareContextBadge');
    if (!badge) return;
    const visibleMachines = getVisibleMachines();
    let label;
    if (currentListFilter && customLists[currentListFilter]) {
        label = `📋 List: ${currentListFilter} (${visibleMachines.length})`;
    } else if (currentTab === 'favorites') {
        label = `⭐ Favorites (${visibleMachines.length})`;
    } else {
        label = `All machines (${visibleMachines.length})`;
    }
    badge.textContent = label;
}

// Get the selected date range
function getShareDateRange() {
    const dateFromInput = document.getElementById('shareDateFrom');
    const dateToInput = document.getElementById('shareDateTo');
    
    const fromDate = dateFromInput?.value ? new Date(dateFromInput.value) : new Date();
    const toDate = dateToInput?.value ? new Date(dateToInput.value) : new Date();
    
    return { fromDate, toDate };
}

function closeShareModal() {
    document.getElementById('shareModal').classList.remove('visible');
}

function saveRecipient() {
    const recipient = document.getElementById('shareRecipient').value.trim();
    if (recipient) {
        localStorage.setItem('stepflow_share_recipient', recipient);
    }
}

async function copyRichHTMLToClipboard() {
    const htmlContent = generateEmailHTML();
    const blob = new Blob([htmlContent], { type: 'text/html' });
    const plainBlob = new Blob([generatePlainText()], { type: 'text/plain' });

    await navigator.clipboard.write([
        new ClipboardItem({
            'text/html': blob,
            'text/plain': plainBlob
        })
    ]);
}

window.sendShareEmail = async function() {
    saveRecipient();

    const recipient = document.getElementById('shareRecipient').value.trim();
    const { fromDate, toDate } = getShareDateRange();
    const { dateRangeStr, profileName } = collectRangeData(fromDate, toDate);
    const subject = `Stepflow Report - ${dateRangeStr}${profileName ? ` (${profileName})` : ''}`;

    try {
        // Also copy rich HTML to clipboard for convenience
        await copyRichHTMLToClipboard();

        // Open mailto: with report in body
        const body = generatePlainText();
        const mailtoUrl = `mailto:${encodeURIComponent(recipient)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
        window.location.href = mailtoUrl;

        showSuccess('Report also copied to clipboard for rich paste');
        closeShareModal();
    } catch (err) {
        debugError('Send share failed:', err);
        // Fallback: just open mailto without clipboard
        const body = generatePlainText();
        const mailtoUrl = `mailto:${encodeURIComponent(recipient)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
        window.location.href = mailtoUrl;
        closeShareModal();
    }
}

window.copyShareToClipboard = async function() {
    saveRecipient();

    try {
        await copyRichHTMLToClipboard();
        showSuccess('Rich report copied! Paste in any email client or chat');
        closeShareModal();
    } catch (err) {
        console.error('Rich copy failed:', err);
        try {
            await navigator.clipboard.writeText(generatePlainText());
            showSuccess('Copied as text (rich copy not supported)');
            closeShareModal();
        } catch (err2) {
            showError('Failed to copy to clipboard');
        }
    }
}

function generatePlainText() {
    const { fromDate, toDate } = getShareDateRange();
    const { dateRangeStr, isSameDay, profileName, filteredMachines, allExecs, stats, contextLabel } = collectRangeData(fromDate, toDate);
    const total = Object.values(stats).reduce((a, b) => a + b, 0);

    const reportTitle = isSameDay ? 'DAILY REPORT' : 'PERIOD REPORT';

    let lines = [];
    lines.push(`STEPFLOW - ${reportTitle}`);
    const contextSuffix = contextLabel && !contextLabel.startsWith('All') ? ` | ${contextLabel}` : '';
    lines.push(`${dateRangeStr} | Profile: ${profileName}${contextSuffix}`);
    lines.push('');
    lines.push(`Summary: ${stats.SUCCEEDED} succeeded | ${stats.FAILED} failed | ${stats.RUNNING} running | ${total} total`);
    lines.push('');

    if (allExecs.length === 0) {
        lines.push('No executions in this period.');
    } else if (shareSortMode === 'chronological') {
        allExecs.forEach(({ machine, exec }) => {
            const cName = cleanMachineName(machine.name);
            if (!exec) {
                lines.push(`${cName} | Not executed`);
                return;
            }
            const execDate = new Date(exec.startDate);
            const dateStr = isSameDay ? '' : execDate.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ';
            const startTime = execDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            const duration = exec.stopDate
                ? formatDuration(new Date(exec.stopDate) - new Date(exec.startDate))
                : 'Running...';
            lines.push(`${cName} | ${exec.status} | ${dateStr}${startTime} | ${duration}`);
        });
        lines.push('');
    } else {
        filteredMachines.forEach(({ machine, executions }) => {
            const cName = cleanMachineName(machine.name);
            lines.push(`> ${cName}`);
            if (executions.length === 0) {
                lines.push(`  Not executed`);
            } else {
                executions.forEach(exec => {
                    const execDate = new Date(exec.startDate);
                    const dateStr = isSameDay ? '' : execDate.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ';
                    const startTime = execDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                    const duration = exec.stopDate
                        ? formatDuration(new Date(exec.stopDate) - new Date(exec.startDate))
                        : 'Running...';
                    lines.push(`  ${exec.status} | ${dateStr}${startTime} | ${duration}`);
                });
            }
            lines.push('');
        });
    }

    lines.push('---');
    lines.push('Sent from Stepflow');
    return lines.join('\n');
}

// ===================================
// Vault UI Functions
// ===================================

// Track password modal mode: 'enable', 'change', 'disable'
let _passwordModalMode = null;

function showLockScreen() {
    const screen = document.getElementById('lockScreen');
    if (!screen) return;

    // Populate profile chips from metadata
    const container = document.getElementById('lockScreenProfiles');
    const meta = loadProfileMetadata();
    container.innerHTML = meta.map(p =>
        `<div class="lock-profile-chip"><span class="chip-dot" style="background:${p.color}"></span>${p.name}</div>`
    ).join('');

    screen.style.display = 'flex';

    // Focus password input
    setTimeout(() => {
        const input = document.getElementById('lockPasswordInput');
        if (input) input.focus();
    }, 100);
}

function hideLockScreen() {
    const screen = document.getElementById('lockScreen');
    if (screen) screen.style.display = 'none';

    // Clear input
    const input = document.getElementById('lockPasswordInput');
    if (input) input.value = '';
    const err = document.getElementById('lockError');
    if (err) err.style.display = 'none';
}

window.handleUnlockSubmit = async function() {
    const input = document.getElementById('lockPasswordInput');
    const errEl = document.getElementById('lockError');
    const btn = document.getElementById('lockUnlockBtn');
    const btnText = btn.querySelector('.lock-btn-text');
    const spinner = btn.querySelector('.lock-spinner');

    const password = input.value;
    if (!password) {
        input.classList.add('error');
        setTimeout(() => input.classList.remove('error'), 500);
        return;
    }

    // Show loading
    btn.disabled = true;
    btnText.textContent = 'Unlocking...';
    spinner.style.display = 'inline-block';
    errEl.style.display = 'none';

    try {
        const success = await unlockVault(password);
        if (success) {
            // Reload profiles with decrypted credentials
            await loadProfiles();
            updateProfileSelector();
            loadCustomLists();
            renderListsFilter();
            updateVaultUI();
            hideLockScreen();

            // Start auto-lock
            startAutoLock(autoLockMinutes, onAutoLock);

            // Re-apply profile settings and resume auto-refresh
            if (currentProfileId) {
                const profile = profiles.find(p => p.id === currentProfileId);
                if (profile) {
                    applyProfile(profile);
                    setupAutoRefresh();
                }
            }
        } else {
            input.classList.add('error');
            setTimeout(() => input.classList.remove('error'), 500);
            errEl.textContent = 'Wrong password';
            errEl.style.display = 'block';
            input.value = '';
            input.focus();
        }
    } catch (e) {
        errEl.textContent = 'Error: ' + e.message;
        errEl.style.display = 'block';
    } finally {
        btn.disabled = false;
        btnText.textContent = 'Unlock';
        spinner.style.display = 'none';
    }
}

window.handleLockToggle = async function() {
    if (!hasVault()) return;

    if (isVaultUnlocked()) {
        // Lock now
        await lockVault();
        stopAutoLock();
        updateVaultUI();

        // Clear sensitive data from memory
        profiles.forEach(p => {
            p.accessKeyId = '';
            p.secretAccessKey = '';
            p.sessionToken = '';
            p.roleArn = '';
        });

        // Stop auto-refresh
        if (autoRefreshIntervalId) {
            clearInterval(autoRefreshIntervalId);
            autoRefreshIntervalId = null;
        }

        showLockScreen();
    }
}

function onAutoLock() {
    debugLog('Auto-lock triggered');
    updateVaultUI();

    profiles.forEach(p => {
        p.accessKeyId = '';
        p.secretAccessKey = '';
        p.sessionToken = '';
        p.roleArn = '';
    });

    if (autoRefreshIntervalId) {
        clearInterval(autoRefreshIntervalId);
        autoRefreshIntervalId = null;
    }

    showLockScreen();
}

function updateVaultUI() {
    const lockBtn = document.getElementById('lockToggle');
    const lockIcon = document.getElementById('lockIcon');
    const secDisabled = document.getElementById('securityDisabled');
    const secEnabled = document.getElementById('securityEnabled');

    if (hasVault()) {
        // Show lock button
        if (lockBtn) {
            lockBtn.style.display = 'flex';
            if (isVaultUnlocked()) {
                lockBtn.classList.add('encrypted');
                lockBtn.title = 'Click to lock vault';
                if (lockIcon) lockIcon.textContent = '🔐';
            } else {
                lockBtn.classList.remove('encrypted');
                lockBtn.title = 'Vault is locked';
                if (lockIcon) lockIcon.textContent = '🔒';
            }
        }
        // Config modal: show enabled state
        if (secDisabled) secDisabled.style.display = 'none';
        if (secEnabled) secEnabled.style.display = 'block';
    } else {
        // Hide lock button
        if (lockBtn) {
            lockBtn.style.display = 'none';
            lockBtn.classList.remove('encrypted');
        }
        // Config modal: show disabled state
        if (secDisabled) secDisabled.style.display = 'block';
        if (secEnabled) secEnabled.style.display = 'none';
    }
}

// --- Password Modal ---

function openPasswordModal(mode) {
    _passwordModalMode = mode;
    const modal = document.getElementById('passwordModal');
    const title = document.getElementById('password-modal-title');
    const oldGroup = document.getElementById('passwordOldGroup');
    const submitText = document.getElementById('passwordSubmitText');
    const errEl = document.getElementById('passwordError');

    // Reset
    document.getElementById('passwordOldInput').value = '';
    document.getElementById('passwordNewInput').value = '';
    document.getElementById('passwordConfirmInput').value = '';
    if (errEl) errEl.style.display = 'none';

    if (mode === 'enable') {
        title.textContent = 'Enable Encryption';
        oldGroup.style.display = 'none';
        submitText.textContent = '🔐 Enable Encryption';
    } else if (mode === 'change') {
        title.textContent = 'Change Password';
        oldGroup.style.display = 'block';
        submitText.textContent = '🔑 Change Password';
    }

    modal.classList.add('visible');
    setTimeout(() => {
        const input = mode === 'change' ? document.getElementById('passwordOldInput') : document.getElementById('passwordNewInput');
        if (input) input.focus();
    }, 100);
}

function closePasswordModal() {
    document.getElementById('passwordModal').classList.remove('visible');
    _passwordModalMode = null;
}

window.handleEnableEncryption = function() {
    openPasswordModal('enable');
}

window.handleChangePassword = function() {
    openPasswordModal('change');
}

window.handleDisableEncryption = async function() {
    if (!confirm('Disable encryption? Your credentials will be stored in plain text in localStorage.')) return;

    if (!isVaultUnlocked()) {
        showError('Vault must be unlocked to disable encryption');
        return;
    }

    try {
        // Save profiles in plain before destroying vault
        const plainProfiles = [...profiles];
        await destroyVault();

        // Save to plain localStorage
        localStorage.setItem('stepflow_profiles', JSON.stringify(plainProfiles));
        debugLog('Encryption disabled, profiles saved as plain');

        stopAutoLock();
        updateVaultUI();
        closeConfigModal();
        showSuccess('Encryption disabled');
    } catch (e) {
        showError('Failed to disable encryption: ' + e.message);
    }
}

window.handlePasswordSubmit = async function() {
    const errEl = document.getElementById('passwordError');
    const btn = document.getElementById('passwordSubmitBtn');
    const submitText = document.getElementById('passwordSubmitText');
    const spinner = document.getElementById('passwordSpinner');

    const newPw = document.getElementById('passwordNewInput').value;
    const confirmPw = document.getElementById('passwordConfirmInput').value;
    errEl.style.display = 'none';

    if (!newPw) {
        errEl.textContent = 'Password is required';
        errEl.style.display = 'block';
        return;
    }

    if (newPw.length < 6) {
        errEl.textContent = 'Password must be at least 6 characters';
        errEl.style.display = 'block';
        return;
    }

    if (newPw !== confirmPw) {
        errEl.textContent = 'Passwords do not match';
        errEl.style.display = 'block';
        return;
    }

    btn.disabled = true;
    submitText.style.display = 'none';
    spinner.style.display = 'inline-block';

    try {
        if (_passwordModalMode === 'enable') {
            // Enable encryption: create vault + encrypt current profiles
            const currentProfiles = [...profiles];
            const success = await unlockVault(newPw);
            if (!success) throw new Error('Failed to create vault');

            await saveEncryptedProfiles(currentProfiles);

            // Remove plain profiles
            localStorage.removeItem('stepflow_profiles');

            debugLog('Encryption enabled');
            startAutoLock(autoLockMinutes, onAutoLock);
            updateVaultUI();
            closePasswordModal();
            showSuccess('Encryption enabled! Your credentials are now protected.');

        } else if (_passwordModalMode === 'change') {
            const oldPw = document.getElementById('passwordOldInput').value;
            if (!oldPw) {
                errEl.textContent = 'Current password is required';
                errEl.style.display = 'block';
                return;
            }

            const success = await changeVaultPassword(oldPw, newPw);
            if (!success) {
                errEl.textContent = 'Current password is incorrect';
                errEl.style.display = 'block';
                return;
            }

            debugLog('Password changed');
            startAutoLock(autoLockMinutes, onAutoLock);
            closePasswordModal();
            showSuccess('Password changed successfully');
        }
    } catch (e) {
        errEl.textContent = 'Error: ' + e.message;
        errEl.style.display = 'block';
    } finally {
        btn.disabled = false;
        submitText.style.display = 'inline';
        spinner.style.display = 'none';
    }
}

// ===================================
// Helper Functions
// ===================================

function getStatusIcon(status) {
    // RUNNING: simple dot (no spinning icon), animation handled by CSS
    if (status === 'RUNNING') {
        return '●';
    }
    const icons = {
        'SUCCEEDED': '✔',
        'FAILED': '✗',
        'TIMED_OUT': '⏱',
        'ABORTED': '⊘'
    };
    return icons[status] || '?';
}

function formatDuration(ms) {
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
    const hours = Math.floor(minutes / 60);
    return `${hours}h ${minutes % 60}m`;
}

function convertTimestampToDate(timestamp) {
    if (timestamp instanceof Date) return timestamp;
    if (typeof timestamp === 'string' && timestamp.includes('T')) return new Date(timestamp);

    const num = typeof timestamp === 'number' ? timestamp : parseFloat(timestamp);
    if (!isNaN(num)) {
        return num > 1000000000000 ? new Date(num) : new Date(num * 1000);
    }

    debugWarn('Unrecognized date format:', timestamp);
    return new Date();
}

async function getCredentials() {
    // Get credentials from current profile
    const profile = currentProfileId ? profiles.find(p => p.id === currentProfileId) : null;

    let accessKeyId, secretAccessKey, sessionToken, roleArn, region;

    if (profile) {
        accessKeyId = profile.accessKeyId;
        secretAccessKey = profile.secretAccessKey;
        sessionToken = profile.sessionToken;
        roleArn = profile.roleArn;
        region = profile.region;
    } else {
        // Fallback to form values
        accessKeyId = document.getElementById('accessKeyId').value;
        secretAccessKey = document.getElementById('secretAccessKey').value;
        sessionToken = document.getElementById('sessionToken').value;
        roleArn = document.getElementById('roleArn').value;
        region = document.getElementById('region').value;
    }

    if (!accessKeyId || !secretAccessKey || !region) {
        return null;
    }

    // Assume role if specified
    if (roleArn) {
        try {
            const assumedCreds = await assumeRole(accessKeyId, secretAccessKey, sessionToken, roleArn, region);
            return {
                accessKeyId: assumedCreds.AccessKeyId,
                secretAccessKey: assumedCreds.SecretAccessKey,
                sessionToken: assumedCreds.SessionToken,
                region
            };
        } catch (error) {
            debugError('AssumeRole error:', error);
            throw error;
        }
    }

    return { accessKeyId, secretAccessKey, sessionToken, region };
}

// ===================================
// AWS API Functions
// ===================================

async function makeAWSRequest(region, action, payload, accessKeyId, secretAccessKey, sessionToken = null, service = 'states') {
    const url = `https://${service}.${region}.amazonaws.com/`;

    const date = new Date();
    const amzDate = date.toISOString().replace(/[:\-]|\.\d{3}/g, '');
    const dateStamp = amzDate.substr(0, 8);

    const payloadString = JSON.stringify(payload);
    const payloadHash = await sha256(payloadString);

    const canonicalUri = '/';
    const canonicalQuerystring = '';

    let canonicalHeaders = `host:${service}.${region}.amazonaws.com\nx-amz-date:${amzDate}\n`;
    let signedHeaders = 'host;x-amz-date';

    if (sessionToken) {
        canonicalHeaders += `x-amz-security-token:${sessionToken}\n`;
        signedHeaders += ';x-amz-security-token';
    }

    if (service === 'states') {
        canonicalHeaders += `x-amz-target:AWSStepFunctions.${action}\n`;
        signedHeaders += ';x-amz-target';
    }

    const canonicalRequest = `POST\n${canonicalUri}\n${canonicalQuerystring}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;

    const algorithm = 'AWS4-HMAC-SHA256';
    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
    const canonicalRequestHash = await sha256(canonicalRequest);
    const stringToSign = `${algorithm}\n${amzDate}\n${credentialScope}\n${canonicalRequestHash}`;

    const signingKey = await getSignatureKey(secretAccessKey, dateStamp, region, service);
    const signature = await hmacSha256(stringToSign, signingKey);

    const authorizationHeader = `${algorithm} Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const headers = {
        'Content-Type': 'application/x-amz-json-1.0',
        'X-Amz-Date': amzDate,
        'Authorization': authorizationHeader
    };

    if (sessionToken) {
        headers['X-Amz-Security-Token'] = sessionToken;
    }

    if (service === 'states') {
        headers['X-Amz-Target'] = `AWSStepFunctions.${action}`;
    }

    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: headers,
            body: payloadString,
            mode: 'cors'
        });

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`AWS API Error: ${response.status} - ${errorText}`);
        }

        return await response.json();
    } catch (error) {
        debugError('Fetch error:', error);
        throw error;
    }
}

async function assumeRole(accessKeyId, secretAccessKey, sessionToken, roleArn, region) {
    const service = 'sts';
    const url = `https://${service}.${region}.amazonaws.com/`;

    const params = new URLSearchParams({
        'Action': 'AssumeRole',
        'RoleArn': roleArn,
        'RoleSessionName': 'StepFunctionsMonitor-' + Date.now(),
        'Version': '2011-06-15'
    });

    const date = new Date();
    const amzDate = date.toISOString().replace(/[:\-]|\.\d{3}/g, '');
    const dateStamp = amzDate.substr(0, 8);

    const payloadString = params.toString();
    const payloadHash = await sha256(payloadString);

    let canonicalHeaders = `content-type:application/x-www-form-urlencoded; charset=utf-8\nhost:${service}.${region}.amazonaws.com\nx-amz-date:${amzDate}\n`;
    let signedHeaders = 'content-type;host;x-amz-date';

    if (sessionToken) {
        canonicalHeaders += `x-amz-security-token:${sessionToken}\n`;
        signedHeaders += ';x-amz-security-token';
    }

    const canonicalRequest = `POST\n/\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;

    const algorithm = 'AWS4-HMAC-SHA256';
    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
    const canonicalRequestHash = await sha256(canonicalRequest);
    const stringToSign = `${algorithm}\n${amzDate}\n${credentialScope}\n${canonicalRequestHash}`;

    const signingKey = await getSignatureKey(secretAccessKey, dateStamp, region, service);
    const signature = await hmacSha256(stringToSign, signingKey);

    const authorizationHeader = `${algorithm} Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const headers = {
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
        'X-Amz-Date': amzDate,
        'Authorization': authorizationHeader
    };

    if (sessionToken) {
        headers['X-Amz-Security-Token'] = sessionToken;
    }

    const response = await fetch(url, {
        method: 'POST',
        headers: headers,
        body: payloadString,
        mode: 'cors'
    });

    if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`AssumeRole Error: ${response.status} - ${errorText}`);
    }

    const xmlText = await response.text();
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(xmlText, 'text/xml');

    const credentials = {
        AccessKeyId: xmlDoc.querySelector('AccessKeyId')?.textContent,
        SecretAccessKey: xmlDoc.querySelector('SecretAccessKey')?.textContent,
        SessionToken: xmlDoc.querySelector('SessionToken')?.textContent
    };

    if (!credentials.AccessKeyId || !credentials.SecretAccessKey || !credentials.SessionToken) {
        throw new Error('Failed to parse AssumeRole response');
    }

    return credentials;
}

// ===================================
// Cryptographic Functions
// ===================================

async function sha256(message) {
    const msgBuffer = new TextEncoder().encode(message);
    const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hmacSha256(message, key) {
    const keyBuffer = typeof key === 'string' ? new TextEncoder().encode(key) : key;
    const msgBuffer = new TextEncoder().encode(message);

    const cryptoKey = await crypto.subtle.importKey(
        'raw',
        keyBuffer,
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
    );

    const signature = await crypto.subtle.sign('HMAC', cryptoKey, msgBuffer);
    const signatureArray = Array.from(new Uint8Array(signature));
    return signatureArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hmacSha256Raw(message, key) {
    const keyBuffer = typeof key === 'string' ? new TextEncoder().encode(key) : key;
    const msgBuffer = new TextEncoder().encode(message);

    const cryptoKey = await crypto.subtle.importKey(
        'raw',
        keyBuffer,
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
    );

    return await crypto.subtle.sign('HMAC', cryptoKey, msgBuffer);
}

async function getSignatureKey(key, dateStamp, regionName, serviceName) {
    const kDate = await hmacSha256Raw(dateStamp, 'AWS4' + key);
    const kRegion = await hmacSha256Raw(regionName, kDate);
    const kService = await hmacSha256Raw(serviceName, kRegion);
    const kSigning = await hmacSha256Raw('aws4_request', kService);
    return kSigning;
}