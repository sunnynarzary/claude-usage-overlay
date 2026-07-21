# Architecture

## Overview

The app is a tray-only Electron program. There is no main window in the usual
sense — instead a single frameless, transparent overlay window lives at the top
of the screen and is revealed when the cursor touches the top edge.

## The overlay window

Created once in `createWindow()` ([main.js](../main.js)) with:

- `frame: false`, `transparent: true`, `resizable: false`, `movable: false`
- `skipTaskbar: true`, `focusable: false`, `hasShadow: false`
- `alwaysOnTop: true` + `setAlwaysOnTop(true, 'screen-saver')` — floats above
  almost everything, including fullscreen apps
- `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`
- `backgroundThrottling: false` — see the flicker fix below

## Hover detection

`startCursorWatch()` polls `screen.getCursorScreenPoint()` every
`CURSOR_POLL_MS` (30 ms):

- **When hidden:** if the cursor is within `SHOW_THRESHOLD` (2 px) of the top
  edge of whichever display it's on, show the panel there.
- **When visible:** keep it open while the cursor is inside the panel's
  rectangle (with some padding) or still within `EDGE_STRIP` (10 px) of the top
  edge; otherwise hide. `HIDE_DELAY_MS` is 0 (hide instantly).

Because detection uses the global cursor position (not window mouse events), it
works even while the window is click-through.

## The flicker fix (important)

**Symptom that was fixed:** ~50% of the time, hovering the top edge made the
panel flash on → off → on before settling.

**Root cause:** the old code called `win.hide()` on leave and
`win.showInactive()` on enter. On a `transparent: true` window, `hide()` drops
the window's DWM compositor surface; the next `show` rebuilds it and Windows
often paints a stale/blank first frame, then clears it, then repaints — the
on/off/on flash. It was timing-dependent, hence intermittent.

**The fix:** never natively hide the transparent overlay.

- At startup (`did-finish-load`) the window is positioned and shown once with
  `showInactive()` while it is still fully transparent (the `#panel` has no
  `.in` class, so nothing is visible). The compositor surface is now warm.
- **Show** = reposition to the hovered display, `setIgnoreMouseEvents(false)`
  (so the sign-in button is clickable), re-assert always-on-top, and send
  `panel-visibility: true` — the CSS `.in` class fades the panel in.
- **Hide** = send `panel-visibility: false` (CSS fades out) and
  `setIgnoreMouseEvents(true, { forward: true })`. The window stays shown but
  transparent and click-through, so it never blocks the desktop and never has
  to be recomposited.

**Trade-off:** while the panel is visible, its region intercepts clicks (normal
for a visible panel); while hidden it is fully click-through.

## IPC channels

Main → renderer (`send()`):

- `usage-data` — shaped usage payload
- `usage-error` — error string (renderer shows cached data + banner)
- `usage-needs-auth` — `{ reason, managedBy }`; renderer shows the signed-out view
- `panel-visibility` — `true`/`false`; drives the CSS fade

Renderer → main:

- `usage-request` — ask for current usage (sends cached immediately, then refetches)
- `content-size` — reported panel height so the window hugs the content
- `open-sign-in` — open the login window
- `sign-in:begin` / `sign-in:complete` — PKCE handshake (see [authentication.md](authentication.md))

## Usage data

`fetchUsage()` calls `GET https://api.anthropic.com/api/oauth/usage` with
`Authorization: Bearer <token>` and `anthropic-beta: oauth-2025-04-20`.

`shapeUsage()` maps the `limits` array into metrics:

- `session` → "Session" (5-hour window)
- `weekly_all` → "Weekly" (all models)
- `weekly_scoped` → "Weekly · <model>" (e.g. Fable)

It also surfaces extra-credit spend (`raw.spend`) when enabled.

Refresh cadence: on show if data is older than `STALE_MS` (30 s); every
`VISIBLE_REFRESH_MS` (60 s) while visible; every `HIDDEN_REFRESH_MS` (5 min)
while hidden.

## Dev flags

- `--selftest` — fetch usage, print it, exit (used by `npm run selftest`)
- `--debug-show` — pin the panel open (dev only; packaged Electron rejects unknown `--` switches)
- `--debug-login` — open the sign-in window on start
