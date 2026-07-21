# Building & packaging

## Running in dev

```powershell
npm start           # launch the overlay
npm run selftest    # fetch usage once, print it, exit
```

## `ELECTRON_RUN_AS_NODE` — the #1 gotcha

The VS Code / Claude Code integrated shell sets `ELECTRON_RUN_AS_NODE=1` in the
environment. With that set, `electron.exe` silently runs as **plain Node** —
`require('electron')` returns a string path instead of the API, and the app
never starts (or a packaged exe exits 0 immediately because `main.js` never
runs).

- The npm scripts clear it inline (`set ELECTRON_RUN_AS_NODE=&& …`), and the
  `.vbs` launcher clears it too, so **normal launches are fine.**
- If you run electron or the packaged exe **directly from this shell**, clear it
  first: `$env:ELECTRON_RUN_AS_NODE=''` (PowerShell).
- Real Start-menu / shortcut / double-click launches never have this variable,
  so end users are unaffected.

## Electron detaches from the console on Windows

A launched GUI app detaches, so a background shell task reports "completed"
while the app keeps running. To stop instances:

```powershell
# dev instances
Get-Process electron | Where-Object { $_.Path -like "*claudeCredits*" } | Stop-Process

# packaged instances
Get-Process | Where-Object { $_.Path -like "*claudeCredits\dist\win-unpacked*" } | Stop-Process
```

`Get-Process -Name "Claude Usage Overlay"` does **not** match reliably (spaces).

## Single-instance lock

The lock is keyed by the app name `claude-usage-overlay` and is **shared
between the dev (`electron.exe`) and packaged builds**. A running dev instance
blocks the packaged one and vice-versa — kill the other before launching.

## Building the installer

```powershell
npm run dist       # build only, artifacts in dist\
npm run release    # build + publish a GitHub release (see releasing.md)
```

Output (NSIS, via electron-builder):

- `dist\ClaudeUsageOverlay-Setup-<version>.exe`
- `…​.exe.blockmap`
- `latest.yml` (the auto-update feed)

The installer is **unsigned**, so first-time installs trigger SmartScreen
("More info → Run anyway"). Silent auto-updates after that don't prompt. There
is no fix without a code-signing certificate.

## winCodeSign symlink blocker (one-time, on a fresh machine)

electron-builder unpacks `winCodeSign-2.6.0.7z`, which contains macOS dylib
**symlinks**. Creating symlinks on Windows needs admin or Developer Mode. If you
have neither, the build fails while extracting that archive.

Note: this fetch is triggered by the asar-integrity / rcedit exe-resource edit,
**not** by signing — `CSC_IDENTITY_AUTO_DISCOVERY=false` disables signing but
does **not** stop the fetch. Only priming the cache does.

**Fix — prime the cache once:**

1. Make a `7za.cmd` shim that runs
   `node_modules\7zip-bin\win\x64\7za.exe %*` then `exit /b 0`.
2. Put its directory first on `PATH`.
3. Run `app-builder.exe download-artifact --name winCodeSign`. It extracts
   (ignoring the 2 symlink failures) and renames to the final cache dir
   `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\winCodeSign-2.6.0`.

The cache persists, so subsequent builds just work.

## Verifying a packaged exe from this shell

Clear `ELECTRON_RUN_AS_NODE` first (see above), or the exe runs as
node-with-no-script and exits 0 immediately — an in-app guard can't help
because `main.js` never runs.
