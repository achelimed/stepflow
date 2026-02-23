# Stepflow

A modern, zero-backend dashboard for monitoring AWS Step Function's State Machines.

Stepflow runs entirely in your browser. No server, no backend, no SDK — just open `index.html` and connect to your AWS account.

## Features

- **Multi-profile support** — manage multiple AWS accounts with color-coded profiles
- **Real-time monitoring** — track executions with auto-refresh (RUNNING, SUCCEEDED, FAILED, TIMED_OUT, ABORTED)
- **Execution history** — browse up to 30 days of execution data with date range filters
- **Duration charts** — interactive canvas-rendered charts for execution duration analysis
- **Encrypted vault** — optional AES-256-GCM encryption for credentials (PBKDF2, 600K iterations)
- **Favorites & lists** — organize state machines with stars and custom groupings
- **Notifications** — browser alerts when executions complete or fail
- **Reports** — generate email-ready execution summaries with one click
- **Dark/Light theme** — full theme support
- **Import/Export** — backup and restore your configuration as JSON
- **Zero dependencies** — no npm packages, no build step, no framework

## Quick start

```bash
git clone https://github.com/achelimed/stepflow.git
cd stepflow
open index.html
```

Or serve it with any static file server:

```bash
npx serve .
# or
python3 -m http.server 8000
```

Then:

1. Click the profile icon to create a new AWS profile
2. Enter your AWS Access Key, Secret Key, and region
3. Optionally enable the encryption vault to protect your credentials
4. Your state machines will appear automatically

## AWS permissions

Stepflow needs read-only access to State Machines. Minimal IAM policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "states:ListStateMachines",
        "states:ListExecutions"
      ],
      "Resource": "*"
    }
  ]
}
```

## Security

- All credentials stay in your browser (`localStorage` / `IndexedDB`)
- No data is sent to any server other than AWS APIs
- Optional AES-256-GCM encryption with PBKDF2 key derivation (600,000 iterations)
- Crypto keys stored as non-extractable in IndexedDB
- Auto-lock vault on inactivity

See [SECURITY.md](SECURITY.md) for the full security policy.

## Browser support

Stepflow requires a modern browser with support for:

- ES6+ JavaScript
- Web Crypto API
- IndexedDB
- Fetch API
- Notification API

Tested on Chrome, Firefox, Safari, and Edge (latest versions) and even IE6 (just kidding 🙃)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

## License

[MIT](LICENSE)