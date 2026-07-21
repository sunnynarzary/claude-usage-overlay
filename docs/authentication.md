# Authentication & token safety

The overlay reads the same Claude OAuth credentials that the Claude Code CLI
uses, from `~/.claude/.credentials.json`. It serves two kinds of user:

1. **Claude Code CLI users** — the credentials file already exists.
2. **Web/Desktop-only users** — they sign in through the overlay's own login
   window.

All of this lives in [auth.js](../auth.js).

## The critical rule: never race Claude Code

> **The overlay must NEVER auto-refresh the OAuth token on a machine that has
> the Claude Code CLI.**

Rotating the refresh token from here could invalidate the token Claude Code is
holding and effectively log the CLI out. So:

- `claudeCodeCliPresent()` detects the CLI by artifacts in the credentials
  directory (`settings.json`, `projects`, `sessions`, `shell-snapshots`,
  `statsig`, `history.jsonl`). A web-only user who signed in via the overlay has
  only `.credentials.json`.
- **CLI present** → the overlay is **read-only**. If the token is expired it
  shows an "expired" state and waits for Claude Code to refresh it, then
  self-recovers. It never writes the file.
- **CLI absent** → the overlay **owns** the token and may auto-refresh.

On a 401 for a token we thought was valid, `fetchUsage()` attempts one forced
refresh via `auth.getAccessToken({ forceRefresh: true })` — which is a no-op
that returns `needs-auth` when the CLI is present.

## OAuth constants

Extracted from the installed Claude Code bundle (these are public client
values, not secrets):

- **client_id:** `9d1c250a-e61b-44d9-88ed-5944d1962f5e`
- **authorize:** `https://claude.ai/oauth/authorize`
- **token endpoint:** `https://platform.claude.com/v1/oauth/token`
- **manual redirect:** `https://platform.claude.com/oauth/code/callback`
- **scopes:** `user:file_upload user:inference user:mcp_servers user:profile user:sessions:claude_code`
- **beta header:** `oauth-2025-04-20`
- PKCE **S256**; `code=true` so the callback shows `code#state` to paste.

## Refresh shape (mirrors Claude Code exactly)

Request body (JSON): `{ grant_type: "refresh_token", refresh_token, client_id, scope }`.
Response: `{ access_token, refresh_token, expires_in }`.

Written back in Claude Code's shape:
`{ accessToken, refreshToken: resp.refresh_token || old, expiresAt: now + expires_in*1000, scopes, subscriptionType, rateLimitTier }`.
Note Claude Code does **not** persist `refreshTokenExpiresAt` on refresh, so we
don't gate on it.

`writeOauth` is **atomic** (temp file + rename), **merges** into the existing
file preserving all other fields, and makes a one-time `.overlay-bak` backup.

## Testing hook

`OVERLAY_CREDENTIALS_PATH` overrides the credentials path for testing.

## Signed-out UX

`renderer.js` maps auth reasons to copy:

- `no-credentials` → "Sign in to see your Claude usage."
- `expired-claude-code` → "Your Claude Code session has expired." (auto-recovers)
- `refresh-failed` / `expired-no-refresh-token` → "Sign in again to continue."

The login window (`login.html`) runs the PKCE flow: `sign-in:begin` creates the
verifier/state, the user authorizes in a browser and pastes the code, and
`sign-in:complete` exchanges it and triggers a fresh fetch.
