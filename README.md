# Storage Cleaner

An intelligent Windows desktop application designed to analyze storage, identify unnecessary files, and help users reclaim disk space safely.

Built with Electron and Node.js, Storage Cleaner combines storage analysis, application usage tracking, and smart cleanup recommendations into a modern desktop experience.

## Features

- **Smart PC Scan** — Analyze storage usage with a single click.
- **Smart Cleanup** — Get intelligent, rule-based cleanup recommendations.
- **Application & Game Detection** — Identify installed applications and games.
- **Storage Explorer** — Explore drives, folders, and large files.
- **Duplicate Detection** — Identify duplicate files using SHA-256 hashing.
- **Leftover Detection** — Discover potential leftover files and caches.
- **Usage Tracking** — Track application usage locally.
- **Safe Cleanup** — Move eligible files to the Recycle Bin with user confirmation.
- **Cleanup History** — Keep track of completed cleanup operations.
- **Modern Interface** — Clean, dark-themed desktop experience.

## Download

Download the Windows installer from the [Releases](../../releases) page once available.

1. Download the latest Windows x64 installer.
2. Run the installer.
3. Launch Storage Cleaner.
4. Click **Scan PC** to get started.

No Node.js or VS Code is required when using the installer.

## Tech Stack

| Technology | Purpose |
|---|---|
| Electron | Desktop application framework |
| Node.js | Backend and filesystem operations |
| JavaScript | Application logic |
| HTML5 | User interface structure |
| CSS3 | Interface styling |
| PowerShell | Windows system integration |
| Systeminformation | System information retrieval |
| Electron Builder | Application packaging |

## Privacy & Safety

Storage Cleaner is designed with a local-first approach.

- Application usage history is stored locally.
- Cleanup history is stored locally.
- Cleanup operations require user confirmation.
- Protected system files and shared resources are excluded from eligible cleanup operations.
- Supported file cleanup operations use the Recycle Bin.
- Application removal uses official uninstall mechanisms.

Users remain in control of what is removed.

## Run Locally

### Prerequisites

- Node.js
- npm
- Git
- Windows

Clone the repository:

```bash
git clone https://github.com/TharunEdrik1000/storage-cleaner.git
cd storage-cleaner
```

Install dependencies:

```bash
npm ci
```

Start the application:

```bash
npm start
```

## Build Windows Installer

```bash
npm run dist:win
```

The generated installer will be available in the `dist` directory.

## Testing

Run the automated tests:

```bash
npm test
```

## Roadmap

- Improved storage visualization
- Enhanced cleanup recommendations
- Faster scanning performance
- Expanded application detection
- Automatic application updates
- Further Windows compatibility testing

## Project Status

Version 1.0.0 — Initial pre-release.

The application is under active development and testing. Review cleanup selections before confirming any operation.

## Contributing

Suggestions, bug reports, and feature requests are welcome through GitHub Issues.

---

Built to make storage management smarter, simpler, and safer.
