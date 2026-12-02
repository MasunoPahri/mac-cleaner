# Mac Cleaner

A small, open-source cleaner for macOS. **Scan → review → clean.** It finds caches, unused Docker images and forgotten clutter, shows you exactly what it found, and removes only what you tick.

![Results screen](docs/results.png)

## What it looks at

| Category | Examples | Default |
|---|---|---|
| **Docker** | Unused `public.ecr.aws/*` images, dangling images, build cache | Images ✓, build cache ✗ |
| **Developer caches** | npm, Gradle, uv, pip, Yarn, Homebrew, VS Code / Cursor, pnpm, Dart pub, Playwright | Common ones ✓ |
| **App caches** | Chrome cache, any other folder in `~/Library/Caches` over 100 MB | Known-safe ✓, unknown apps ✗ |
| **System clutter** | `~/Library/Logs`, Xcode DerivedData, Simulator caches, iOS DeviceSupport, old iPhone backups, the Trash | Logs/Xcode ✓, backups & Trash ✗ |
| **Downloads** | `.dmg` / `.pkg` installers, files over 500 MB | Installers ✓, large files ✗ |

You can change every checkbox before anything happens, and you confirm once more before cleaning.

## What it never touches

- Apple system caches (`com.apple.*`), and Claude / Electron app data
- Docker images used by **any** container (running or stopped), and images you built yourself
- Docker volumes and databases
- `.sql`, `.env`, `.pem`, `.key`, `.db`, `.sqlite` files
- Anything outside your home folder

## Deleted vs. moved to Trash

- **Caches, logs and Docker images** are deleted permanently. They are rebuilt automatically, so the only cost is that some apps or builds are a little slower the first time.
- **Installers, large files and iPhone backups** are moved to the **Trash**, so you can still restore them, unless you also tick *Empty the Trash*, which always runs last.

## Install

Download the latest `.dmg` from [Releases](../../releases), open it and drag **Mac Cleaner** to Applications.

> **"Mac Cleaner can't be opened" / "Apple could not verify…"**
> Unsigned builds are blocked by Gatekeeper the first time. Open **System Settings → Privacy & Security**, scroll down and click **Open Anyway**. Signed and notarized releases will open normally.

**Full Disk Access (optional).** macOS protects some folders, such as the Trash and iPhone backups. If those items fail, the app offers a button that opens **System Settings → Privacy & Security → Full Disk Access**, where you can allow Mac Cleaner.

Requires macOS on Apple silicon or Intel.

## Build from source

```bash
git clone https://github.com/MasunoPahri/mac-cleaner.git
cd mac-cleaner
npm install
npm test          # unit tests, including path-injection and unsafe-HOME cases
npm start         # run the app
npm run dist:unsigned   # build an unsigned .dmg into dist/
```

### Signed & notarized release

With an Apple Developer account, `electron-builder` signs and notarizes automatically when these are set:

```bash
export CSC_NAME="Developer ID Application: Your Name (TEAMID)"
export APPLE_ID="you@example.com"
export APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"
export APPLE_TEAM_ID="TEAMID"
npm run dist
```

Never commit these values.

## How it stays safe

- **The window cannot run commands.** The UI runs with `contextIsolation`, `sandbox` and no Node access. It can only ask for a scan and send back item **IDs**. All commands live in [`lib/scanner.js`](lib/scanner.js).
- **Paths from command output are validated.** Every path must be strictly inside its expected folder (no `..`, no newlines) before it can be removed, so a maliciously named folder can't redirect a delete.
- **Unsafe environment is refused.** If `HOME` is empty or `/`, every command aborts. System tool paths come first in `PATH`.
- **A scan is single-use.** After a clean, you must scan again before anything else can be removed.
- **Strict Content Security Policy**, no remote content, no navigation, no new windows.

## Contributing

Issues and pull requests are welcome. Please run `npm test` before submitting, and add a test for any new cleanup target.

## License

[MIT](LICENSE)

> This software is provided "as is", without warranty. You are responsible for what you choose to delete. Keep a backup (for example Time Machine) before any large cleanup.
