# Releasing & auto-update

Updates are delivered in-app via **electron-updater**, fed by **GitHub
Releases** on the public repo
[`sunnynarzary/claude-usage-overlay`](https://github.com/sunnynarzary/claude-usage-overlay).

## One-time setup: the token

Publishing uploads files to GitHub, which needs a token. Keep it **local to
this project**, never a global environment variable.

1. Create a **fine-grained PAT**: GitHub → Settings → Developer settings →
   Fine-grained tokens. Scope it to **only** `claude-usage-overlay`, permission
   **Contents: Read and write**, with a sane expiry.
2. Put it in a file named `.gh-token` in the project root, token on one line.
   This file is **git-ignored** and stays on your machine.

> **Why not `setx GH_TOKEN`?** A global `GH_TOKEN` is read by every tool that
> looks for it (the `gh` CLI, other electron-builder projects, local CI). Since
> this token is scoped to just one repo, those other tools would get **403s**
> against their own repos. `scripts/release.js` reads `.gh-token` and injects the
> token only into its own process, so nothing else ever sees it.

`release.js` also accepts a `.env` line `GH_TOKEN=…`, or an explicit
`GH_TOKEN` already in the environment (that wins if set).

## Cutting a release

```powershell
# 1. bump "version" in package.json  (e.g. 1.0.2 -> 1.0.3)
# 2. one command:
npm run release
```

`npm run release` → `scripts/release.js` runs three steps:

1. `node gen-icon.js` — regenerate the icon
2. `electron-builder --win nsis --publish always` — build + upload
3. `node scripts/undraft.js` — publish the draft (see below)

Optional but tidy: commit the version bump and let the release tag match
`main` (electron-builder tags the release `v<version>`).

## The draft gotcha (handled automatically)

electron-builder creates the GitHub release as a **draft** by default, and
**electron-updater cannot read drafts** — so a drafted release updates nobody.

`scripts/undraft.js` fixes this: it finds the `v<version>` release, PATCHes it
to `draft: false` + `make_latest: true`, and is idempotent (a no-op if already
published). It uses only Node built-ins and reads owner/repo/version from
`package.json`.

If a release ever "doesn't update anyone," the first thing to check is whether
it's still a draft.

## How auto-update behaves

In `main.js`, `setupAutoUpdater()` (packaged builds only):

- checks ~8 seconds after launch, and auto-downloads,
- offers a **Restart now / Later** dialog when the download completes,
- also installs on next quit if the user chooses Later.

There is also a tray item **"Check for updates…"** (`checkForUpdatesManual()`)
that reports "no updates" / errors interactively.

The updater feed the app hits is:
`https://github.com/sunnynarzary/claude-usage-overlay/releases/latest/download/latest.yml`.

## The baseline rule

Auto-update only works **from** a version that already contains
electron-updater.

- **v1.0.0** (the first build shared with a colleague) has no updater and
  cannot update itself.
- **v1.0.1** is the last version that must be installed by hand.
- **v1.0.1 → v1.0.2 → …** update themselves.

So a new user installs the latest installer once (from the releases page), and
never manually again.

## Rotating / revoking the token

The token only matters for the publish step; the app and end users never use it
(the release feed is public). Revoke and recreate freely — just drop the new
value into `.gh-token`.
