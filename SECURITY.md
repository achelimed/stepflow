# Security Policy

## How Stepflow handles credentials

Stepflow runs entirely in your browser. AWS credentials are stored in `localStorage` and never leave your machine. When encryption is enabled, credentials are protected with AES-256-GCM using a password-derived key (PBKDF2, 600,000 iterations). Cryptographic keys are stored as non-extractable in IndexedDB.

**No data is sent to any server other than the AWS APIs you configure.**

## Recommendations

- Always enable the encryption vault in production use
- Use IAM credentials with minimal permissions (read-only access to State Machines)
- Use temporary session tokens or assume-role when possible
- Lock the vault when stepping away from your machine

## Reporting a vulnerability

If you discover a security vulnerability, please report it responsibly:

1. **Do not** open a public GitHub issue
2. Send an email to the maintainer with:
   - A description of the vulnerability
   - Steps to reproduce
   - Potential impact
3. Allow reasonable time for a fix before any public disclosure

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.1.x   | Yes       |