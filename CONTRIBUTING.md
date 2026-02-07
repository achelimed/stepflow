# Contributing to Stepflow

Thank you for your interest in contributing to Stepflow!

## Getting started

1. Fork the repository
2. Clone your fork locally
3. Open `index.html` in your browser - no build step required

## Development

Stepflow is a zero-dependency, pure frontend application. There is no build process, no bundler, and no package manager required for development. Just edit the files and refresh your browser.

### Project structure

| File | Purpose |
| --- | --- |
| `index.html` | Main HTML document, modals, forms |
| `script.js` | Application logic, AWS API integration, UI state |
| `style.css` | All styling, dark/light themes, responsive layout |
| `crypto.js` | AES-256-GCM encryption, PBKDF2, IndexedDB key storage |
| `favicon.svg` | Application icon |

### Code style

- Use vanilla JavaScript (ES6+), no frameworks
- Follow the existing code patterns and naming conventions
- Keep the zero-dependency philosophy

## Submitting changes

1. Create a feature branch from `main`
2. Make your changes
3. Test in both dark and light themes
4. Test with multiple browser profiles if touching storage/encryption
5. Open a pull request with a clear description of your changes

## Reporting bugs

Open a GitHub issue with:

- Steps to reproduce
- Expected behavior
- Actual behavior
- Browser and OS information

**Important:** Never include AWS credentials, access keys, or any sensitive data in bug reports.

## Feature requests

Open a GitHub issue tagged with "enhancement" describing:

- The use case
- The proposed solution
- Any alternatives you've considered