# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2025-02-07

### Added

- Multi-profile AWS configuration with color coding
- State machine listing and execution history monitoring
- Real-time status tracking (RUNNING, SUCCEEDED, FAILED, TIMED_OUT, ABORTED)
- Execution duration charts with interactive canvas rendering
- AES-256-GCM encryption vault for credential protection (PBKDF2 key derivation)
- Favorites and custom lists for organizing state machines
- Dark/Light theme toggle
- Browser notifications for execution status changes
- Email-style execution reports with copy-to-clipboard
- 30-day execution history cache (localStorage)
- Configurable batch API calls with rate-limit awareness
- Import/export configuration (JSON)
- Calendar-style execution grid visualization
- AWS Signature V4 request signing (zero SDK dependency)