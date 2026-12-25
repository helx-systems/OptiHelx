# OptiHelx

**English** · [Español](README.es.md)

OptiHelx is a maintenance and optimization toolkit for Windows. It has 17 modules written in Node.js, one-click optimization profiles, a headless CLI, live hardware stats, a Health Score, a restore point manager, a command palette (`Ctrl+K`) and a React dashboard that runs as a desktop app (Tauri v2) or in the browser.

> All processing and report storage happen on your machine. There is no cloud service and no telemetry. The app reaches the network to look for a newer version on GitHub when it opens (you can turn this off in Settings), to use the official package managers, and to measure your connection when you scan Network. [PRIVACY.md](PRIVACY.md) lists every connection.

## Modules

| Module | What it does |
|---|---|
| Update Checker | Checks winget (apps and drivers), pip, global npm and Chocolatey for updates in parallel. |
| Disk Cleanup | Scans and cleans temp files older than 24 hours, the current user's recycle bin, developer caches (`uv`, `pnpm`, `cargo`) and browser caches (Chrome, Edge, Firefox, Arc, Vivaldi, Opera). Old files in Downloads are moved to the Recycle Bin, not deleted. |
| Startup Optimizer | Audits and disables startup programs, auto-start services and logon tasks. Keeps a manifest to re-enable them and supports `dryRun`. |
| RAM Optimizer | Shows memory use per process and sorts processes by risk: safe, risky, or critical to the system. |
| Network Optimizer | Checks connectivity, latency, DNS cache size and network adapters. Can flush and re-register. |
| Services Optimizer | Lists automatic services, separating Microsoft from third-party ones. Can stop and disable the ones you pick. |
| Power Optimizer | Shows the active power plan, battery state and estimated draw. Switches plans and records the change so it can be undone. |
| App Manager | Lists installed apps through winget and uninstalls them silently in batches. |
| Privacy Optimizer | Audits and tightens Windows privacy policies (telemetry, advertising ID, Cortana, sensors, diagnostics). |
| Gaming Mode | Tunes the system for games: HAGS, GameDVR, fullscreen optimizations, DirectStorage and GPU priority. |
| System Integrity | Runs SFC and DISM checks and repairs on the Windows component store with live progress. |
| Context Menu | Removes leftover and unneeded entries from the Windows context menu without touching the system ones. |
| OEM Debloat | Finds and disables preinstalled vendor software (Dell, HP, Lenovo, ASUS, Acer) without touching drivers. |
| Search Indexer | Tunes the Windows Search service and turns off web and Bing results in the Start menu. |
| SSD Health & TRIM | Reads SMART health for physical drives, checks that TRIM is on and runs `defrag.exe /O /C`. |
| GPU Shader Cache | Finds and clears DirectX, NVIDIA, AMD and Intel shader caches, which helps with stutter after a driver update. |
| Development | Shows what each tool cache takes (npm, pnpm, Yarn, pip, uv, Cargo, Go, Gradle, NuGet, VS Code) and finds Rust `target` and `node_modules` folders on the drives you pick. Only folders their project can rebuild are offered, and you choose which to delete. |

Every module follows the same pattern:

- Scan reads the system and writes a Markdown report, a JSON file of counts and a JSON file of selectable items. It changes nothing.
- Action only touches what you selected. Before anything changes, a dialog lists what will change, split into those that can and cannot be undone. Cancel and nothing runs. Changes to settings go into a change log (`changes.json`) with their previous value, so they can be undone.

## Features

- Every operation runs as a job owned by the server. It keeps going when you change screens or reload, shows up in an activity bar on every screen, can be cancelled, and cannot be started twice by accident. The Tauri window asks before closing while one is changing Windows.
- One-click profiles for common setups (Gaming, Office, Laptop and battery, Developer). Each profile chains several actions and supports `dryRun`.
- A headless CLI (`server/cli.js`) runs diagnostics, cleanup, standby memory release, TRIM and profiles from PowerShell or CMD.
- Live hardware stats: CPU (usage, cores, clock speed, history chart), RAM (used, free, live sparkline), free space per drive, and active network adapters with local IP and hostname.
- English, Spanish and Portuguese, following the Windows language unless you pick one in Settings. Adding another is one JSON file: see [CONTRIBUTING.md](CONTRIBUTING.md#5-idiomas).
- A Settings screen shows the installed version, checks for updates (one click installs the new version, and the previous one comes back if it does not open), sets the language and the theme (dark, light or the Windows one), can start profiles and Quick Optimize in simulation mode, and restores the dashboard layout.
- A command palette (`Ctrl+K` / `Cmd+K`) jumps to any module or view, toggles light and dark mode, and exports reports.
- A Health Score from 0 to 100 rates the overall state of the system, and Quick Optimize runs the safest modules in one click.
- Large Files Hunter finds big files (threshold selectable from 100 MB to 5 GB, 250 MB by default) in your folders or on the drives you pick, and opens them in File Explorer.
- Settings lets you choose which modules appear in the menu and the dashboard.
- A restore point manager creates and lists Windows restore points. The confirmation dialog can also create one before applying changes; if that fails, nothing is changed. Windows itself allows at most one automatic restore point every 24 hours.

## CLI

The backend ships a CLI to run diagnostics and maintenance from a terminal:

```powershell
# Combined status of all modules
node server/cli.js status

# Health Score and recommended actions
node server/cli.js health

# List available profiles
node server/cli.js profiles

# Preview the Gaming profile without changing anything
node server/cli.js profile gaming --dry-run

# Apply the Gaming profile
node server/cli.js profile gaming

# Scan one module and save its report (changes nothing)
node server/cli.js scan privacy

# Clean temp files
node server/cli.js clean

# Free standby memory (closes no programs)
node server/cli.js ram

# Run TRIM on SSDs
node server/cli.js trim

# Clear GPU shader caches
node server/cli.js shaders
```

## Project layout

```
OptiHelx/
├── server/
│   ├── server.js            # Express: routes, security, rate limiting
│   ├── cli.js               # Headless CLI
│   ├── lib/                 # Logic for the 17 modules, plain Node.js
│   │   ├── shared.js        # Module whitelist, validators, spawn helpers, change log
│   │   ├── jobs.js          # Running operations: progress, cancel, mutual exclusion
│   │   ├── changes.js       # Undo for applied changes
│   │   ├── status.js        # Combined status
│   │   ├── profiles.js      # Optimization profiles
│   │   ├── smartdisk.js     # SMART and TRIM module
│   │   ├── shadercache.js   # GPU shader cache module
│   │   ├── devspace.js      # Development module: tool caches and project build folders
│   │   └── <module>.js      # One file per module: scan + action
│   └── tests/               # Unit and integration tests
├── frontend/                # React + Vite
│   ├── src/modules.js       # Declarative registry of the 17 modules
│   ├── src/lib/jobs.js      # Mirror of the server's jobs, over one event stream
│   ├── src/styles/tokens.css# Design tokens (color, spacing, type)
│   └── src/components/      # UI components
├── src-tauri/               # Tauri v2 desktop shell (bundles node.exe and the server)
├── scripts/                 # Scheduled tasks: they call the CLI, so the app can be closed
└── <module>/reports/        # Reports, counts, items, logs and change log
```

## Requirements

- Windows 10 or 11 (64-bit)
- [Node.js 20+](https://nodejs.org/) and `npm >= 9`
- For the desktop app: the Rust toolchain
- Optional, depending on the module: `winget`, `pip`, `npm`, `choco`. Missing ones are skipped without an error.

## Quick start: desktop app

Clone and install:

```powershell
git clone https://github.com/helx-systems/OptiHelx.git
cd OptiHelx
npm ci                     # Tauri tooling
npm ci --prefix server     # the installer bundles these
npm ci --prefix frontend
```

The app uses Tauri v2 and ships its own Node. Copy a `node.exe` into `resources/node/` once, then:

```powershell
npm start                  # run in development
npm run tauri:build        # build the NSIS installer
node tools/update-manifest.mjs  # write update.json next to it
```

Published versions are built by the [Installer workflow](.github/workflows/installer.yml) from the tag, not on anyone's computer. Upload both files to the GitHub Release, tagged `v<version>`. The app reads `update.json` from the latest release to find updates and to check the download.

## Quick start: web server mode

To run only the backend and open the dashboard in your browser (`http://localhost:5173` in development, or `http://localhost:3001` with the static build):

```powershell
# Terminal 1: backend
cd server
npm start

# Terminal 2: frontend in development mode
cd frontend
npm run dev
```

## Code signing policy

The installer is not signed yet, so Windows SmartScreen may warn. Its SHA-256 is in the `update.json` of each release. We plan to apply to [SignPath Foundation](https://signpath.org), which signs open source projects for free.

- Builds: only from a tag of this repository, on GitHub-hosted runners, with the [Installer workflow](.github/workflows/installer.yml).
- Committers, reviewers and approvers: [members of helx-systems](https://github.com/orgs/helx-systems/people). Changes from anyone else are reviewed by one of them, and one of them approves each release.
- Privacy policy: [PRIVACY.md](PRIVACY.md).

## Security

1. The Express server binds to `127.0.0.1` only, so other machines on the LAN or the internet cannot reach it.
2. Commands run through `spawn()` with argument arrays and no shell, npm updates included. npm package names are validated before use.
3. Only the 17 modules registered in `MODULES` can run. Any other module name gets an HTTP 404.
4. Every file deletion resolves the path with `realpath` and checks that it sits inside an allowed folder (`%TEMP%`, caches and similar).
5. Module actions, profiles and Quick Optimize accept a `dryRun` flag that shows what would change without changing it. The app always runs it first and asks you to confirm the result; the command line applies directly unless you pass `--dry-run`. Undoing a change, turning a scheduled task on or off, rescheduling it and deleting a log do not have a preview.
6. Changes that can be reverted store their previous value in `changes.json` before they are applied, and can be undone one by one. If it cannot be stored, the change is not applied; if the app is cut off halfway, the change stays in History and can be undone. Deleted files, uninstalled apps, updates and closed processes cannot be undone; create a restore point before large changes. Changes logged by older versions can still be undone, including those of modules that 1.6.0 removed (except the ad blocker: History explains how to clear the hosts file).
7. Endpoints use `express-rate-limit` and `helmet` security headers.
