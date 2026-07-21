# Claude Usage Overlay — documentation

A Windows (Electron) tray app that shows your Claude usage (session / weekly /
Fable weekly) in a small panel that slides down when the mouse touches the top
edge of the screen — over fullscreen apps too.

## Docs index

| Doc | What's in it |
| --- | --- |
| [architecture.md](architecture.md) | How the overlay works: window, hover detection, the flicker fix, IPC, files. |
| [authentication.md](authentication.md) | OAuth, where credentials come from, and the token-safety rules (never race Claude Code). |
| [building.md](building.md) | Running in dev, packaging the installer, and Windows-specific gotchas (`ELECTRON_RUN_AS_NODE`, winCodeSign, single-instance lock). |
| [releasing.md](releasing.md) | Cutting a new version, the one-command release flow, auto-update, and the local token setup. |

## Quick reference

```powershell
# run in dev
npm start

# fetch usage once and exit (sanity check auth + API)
npm run selftest

# build the installer locally (no upload)
npm run dist

# build + publish a GitHub release + un-draft it (needs .gh-token)
npm run release
```

## The 30-second mental model

- **`main.js`** — Electron main process: the tray, the transparent overlay
  window, the cursor watcher that shows/hides it, the usage fetch, and
  auto-update.
- **`auth.js`** — reads/refreshes the Claude OAuth token, with strict rules so
  it never fights the Claude Code CLI over the shared credentials file.
- **`overlay.html` / `renderer.js`** — the panel UI and rendering.
- **`login.html` / `login.js` / `login-preload.js`** — the sign-in window for
  users who don't have Claude Code installed.
- **`scripts/release.js` / `scripts/undraft.js`** — the release pipeline.
