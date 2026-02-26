# <img src="favicon.svg" width="32" height="32" alt="logo"> Stepflow

A modern, zero-backend dashboard for monitoring AWS Step Function's State Machines.

Stepflow runs entirely in your browser. No server, no backend, no SDK — just open `index.html` and connect to your AWS account.

<div align="center">

| Dashboard (Light) | Dashboard (Dark) + Execution Details |
|:-:|:-:|
| <img src="screenshots/dashboard-light.png" width="400"/> | <img src="screenshots/dashboard-dark-with-exec-details.png" width="400"/> |

| Configuration | Share Report | Vault Lock Screen |
|:-:|:-:|:-:|
| <img src="screenshots/config-modal.png" width="260"/> | <img src="screenshots/share-report.png" width="260"/> | <img src="screenshots/vault-screen-lock.png" width="260"/> |

</div>

## Features

- **Multi-profile support** — manage multiple AWS accounts with color-coded profiles
- **Real-time monitoring** — track executions with auto-refresh (RUNNING, SUCCEEDED, FAILED, TIMED_OUT, ABORTED)
- **Calendar timeline** — visual execution history up to 30 days with interactive dot grid
- **Execution details** — expandable panels with status filters, duration bars, and proportional scale
- **Duration charts** — interactive canvas-rendered charts for execution duration analysis
- **Encrypted vault** — optional AES-256-GCM encryption for credentials (PBKDF2, 600K iterations) with configurable auto-lock
- **Favorites & lists** — organize state machines with stars and renamable custom lists
- **Smart search** — filter machines by name across all views (favorites, lists, all)
- **Notifications** — browser alerts when executions complete or fail
- **Share reports** — generate email-ready reports filtered by current view, status, date range, with chronological timeline or alphabetical grouping
- **Dark/Light theme** — full theme support
- **Import/Export** — backup and restore your configuration as JSON
- **Zero dependencies** — no npm packages, no build step, no framework
- **Single-file release** — `stepflow.html` with all CSS/JS inlined and minified, ready to use anywhere

## Quick start

**Option A — Use the single-file release (recommended)**

Download `stepflow.html` from the [latest release](https://github.com/achelimed/stepflow/releases/latest) and open it in your browser. That's it.

**Option B — Clone the repository**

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

## Building from source

To produce the single-file `stepflow.html` locally:

```bash
npm install --no-save terser clean-css
node scripts/build.mjs
# → dist/stepflow.html
```

A GitHub Actions workflow automatically builds and attaches `stepflow.html` to every release when a `v*` tag is pushed.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

## License

[MIT](LICENSE)
