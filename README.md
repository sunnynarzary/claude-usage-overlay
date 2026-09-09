# AI Usage Overlay

A Windows overlay that shows your Claude and ChatGPT/Codex usage when you hover your mouse at the **top edge of the screen**, over any app including fullscreen ones. Move the mouse away and it slides back up.

## How it works

- A background Electron tray app polls the cursor position. Touching the top edge of any display slides the panel down on that display; moving off the top edge hides it instantly.
- Claude usage data comes from Anthropic's OAuth usage endpoint. Its token remains in `~/.claude/.credentials.json` and is used only for that endpoint.
- ChatGPT/Codex usage comes from the locally installed Codex client's read-only account rate-limit endpoint; no token is read or stored.
- Data refreshes when the panel opens with stale data, at most every 5 minutes while visible, and at most every 30 minutes in the background.

## Sign in

The overlay needs a Claude token. There are two ways it gets one:

- **You use the Claude Code CLI** → it already stored a token; the overlay just reads it. The overlay **never refreshes or writes** that token — it defers entirely to Claude Code so it can't interfere with the CLI's own token rotation. If the token is expired (e.g. you haven't run Claude Code in over an hour), the panel shows an "expired" note and updates itself automatically the next time you use Claude Code.
- **You only use Claude on the web or Desktop app** → click **Sign in with Claude** in the panel (or the tray). It opens Claude in your browser (you're likely already logged in), you approve and paste back the short code it shows, and the overlay stores its own token. Here the overlay owns the token and **auto-refreshes** it silently, so you never have to sign in again unless the session fully lapses.

The overlay auto-detects which case you're in (by whether the Claude Code CLI is installed) — no configuration.

## Install (share this with a colleague)

Hand them **`dist\AIUsageOverlay-Setup-1.2.0.exe`** — a standalone Windows installer. Double-clicking it installs the app (Start-menu + desktop shortcut) with no need for Node.js or this source folder.

Requirements on their machine:
- **Windows** (x64).
- **A Claude account** (Pro / Max / Team, or Claude Code). They do **not** need the Claude Code CLI — on first run they click **Sign in with Claude** and authorize in their browser.
- The installer is **unsigned**, so SmartScreen may warn on first run — "More info → Run anyway".

After installing, launch **Claude Usage Overlay** from the Start menu, click **Sign in with Claude** once, then hover the top edge of the screen to see usage. Use the tray menu → **Start at login** to have it auto-start.

## Run from source (development)

Double-click **`Claude Usage Overlay.vbs`** (no console window), or from a terminal:

```
npm start
```

A coral gauge icon appears in the system tray:

- **Show usage now** / click the icon — opens the panel immediately
- **Refresh** — force-refetch usage
- **Start at login** — toggle auto-start with Windows
- **Quit** — exit the overlay

## Notes

- Works over borderless-fullscreen apps (games/video). Apps in *exclusive* fullscreen mode can still cover it — switch them to borderless if needed.
- The panel never steals focus (`focusable: false`), so it won't interrupt whatever you're doing.
- Meter colors: blue = normal, and from 70% the row gains a labeled status chip — High (amber), Near limit (orange), At limit (red).
- **Token safety:** on a Claude Code CLI machine the overlay is strictly read-only toward `~/.credentials.json`; it only ever writes tokens it obtained itself via its own sign-in (web/Desktop case), and even then writes atomically and keeps a one-time `.overlay-bak` backup.
- Dev flags: `--selftest` prints auth status + fetched usage and exits; `--debug-show` pins the panel open; `--debug-login` opens the sign-in window on start.

## Building the installer

```
npm run dist
```

This regenerates the icon and runs electron-builder (NSIS, x64). Output lands in `dist\`.

Notes for a clean machine:
- Code signing is disabled (`CSC_IDENTITY_AUTO_DISCOVERY=false` in the `dist` script) — the app ships unsigned.
- electron-builder unpacks a `winCodeSign` toolkit whose archive contains macOS symlinks; creating symlinks on Windows needs admin/Developer Mode. On a machine without either, prime the cache once (extract ignoring the two harmless symlink failures) so the build reuses it:
  ```
  # from the project root, with a 7za shim that returns success:
  node_modules\app-builder-bin\win\x64\app-builder.exe download-artifact --name winCodeSign
  ```
  See the project memory note for the exact shim; the build then completes without re-extracting.

