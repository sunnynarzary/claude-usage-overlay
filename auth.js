// Claude Code OAuth handling: read the stored token, refresh it on expiry
// (writing back to the same credentials file Claude Code uses), and run an
// interactive browser sign-in when there's no usable token.
//
// Constants below match the installed Claude Code build. The client is a public
// PKCE OAuth client — no secret is involved.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { shell, net } = require('electron');

const CREDENTIALS_PATH =
  process.env.OVERLAY_CREDENTIALS_PATH || path.join(os.homedir(), '.claude', '.credentials.json');
const CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';
const AUTHORIZE_URL = 'https://claude.ai/oauth/authorize';
const REDIRECT_URI = 'https://platform.claude.com/oauth/code/callback';
const DEFAULT_SCOPES = [
  'user:file_upload',
  'user:inference',
  'user:mcp_servers',
  'user:profile',
  'user:sessions:claude_code',
];
const EXPIRY_BUFFER_MS = 60_000; // treat tokens within 1 min of expiry as expired

// ---------- credentials file I/O ----------

function readRaw() {
  return JSON.parse(fs.readFileSync(CREDENTIALS_PATH, 'utf8'));
}

function readOauth() {
  try {
    return readRaw().claudeAiOauth || null;
  } catch {
    return null;
  }
}

// Merge `update` into claudeAiOauth, preserving everything else in the file.
// Backs the file up once, and writes atomically (temp file + rename).
function writeOauth(update) {
  let raw = {};
  try {
    raw = readRaw();
  } catch {
    raw = {};
  }
  try {
    fs.mkdirSync(path.dirname(CREDENTIALS_PATH), { recursive: true });
  } catch {}
  const backup = `${CREDENTIALS_PATH}.overlay-bak`;
  if (fs.existsSync(CREDENTIALS_PATH) && !fs.existsSync(backup)) {
    try {
      fs.copyFileSync(CREDENTIALS_PATH, backup);
    } catch {}
  }
  raw.claudeAiOauth = { ...(raw.claudeAiOauth || {}), ...update };
  const tmp = `${CREDENTIALS_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, CREDENTIALS_PATH);
}

// ---------- token endpoint ----------

async function postToken(body) {
  const res = await net.fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`token endpoint ${res.status}: ${text.slice(0, 300)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('token endpoint returned non-JSON response');
  }
}

function applyTokenResponse(data, prev) {
  if (!data || !data.access_token) throw new Error('token response missing access_token');
  const update = {
    accessToken: data.access_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 0) * 1000,
  };
  if (data.refresh_token) update.refreshToken = data.refresh_token;
  if (Array.isArray(data.scopes) && data.scopes.length) update.scopes = data.scopes;
  else if (typeof data.scope === 'string' && data.scope) update.scopes = data.scope.split(' ');
  else if (prev && prev.scopes) update.scopes = prev.scopes;
  writeOauth(update);
  return { ...(prev || {}), ...update };
}

async function refresh(oauth) {
  const scopes = oauth.scopes && oauth.scopes.length ? oauth.scopes : DEFAULT_SCOPES;
  const data = await postToken({
    grant_type: 'refresh_token',
    refresh_token: oauth.refreshToken,
    client_id: CLIENT_ID,
    scope: scopes.join(' '),
  });
  return applyTokenResponse(data, oauth);
}

// ---------- token state machine ----------

function isValid(oauth) {
  return !!(oauth && oauth.accessToken && oauth.expiresAt && oauth.expiresAt > Date.now() + EXPIRY_BUFFER_MS);
}

// Is the Claude Code CLI installed on this machine? If so, IT owns token
// rotation and the overlay must never refresh — otherwise the overlay could
// rotate the refresh token out from under a running Claude Code and break it.
// The CLI leaves these artifacts in its config dir; a web/Desktop-only user who
// only signed into the overlay has just `.credentials.json` there.
function claudeCodeCliPresent() {
  const dir = path.dirname(CREDENTIALS_PATH);
  const signals = ['settings.json', 'projects', 'sessions', 'shell-snapshots', 'statsig', 'history.jsonl'];
  try {
    return signals.some((name) => fs.existsSync(path.join(dir, name)));
  } catch {
    return false;
  }
}

// Returns:
//   { status: 'ok', token, oauth, managedBy }
//   { status: 'needs-auth', reason, managedBy }
// reason ∈ 'no-credentials' | 'expired-claude-code' | 'refresh-failed' | 'expired-no-refresh-token'
// managedBy ∈ 'claude-code' | 'overlay'
async function getAccessToken({ forceRefresh = false } = {}) {
  const oauth = readOauth();
  const cliPresent = claudeCodeCliPresent();
  const managedBy = cliPresent ? 'claude-code' : 'overlay';

  if (!oauth || (!oauth.accessToken && !oauth.refreshToken)) {
    return { status: 'needs-auth', reason: 'no-credentials', managedBy };
  }

  const valid = isValid(oauth);
  if (valid && !forceRefresh) {
    return { status: 'ok', token: oauth.accessToken, oauth, managedBy };
  }

  // Claude Code CLI machine: defer entirely. Never refresh here.
  if (cliPresent) {
    if (valid) return { status: 'ok', token: oauth.accessToken, oauth, managedBy };
    return { status: 'needs-auth', reason: 'expired-claude-code', managedBy };
  }

  // Overlay owns the token (no CLI): safe to refresh.
  if (oauth.refreshToken) {
    try {
      const next = await refresh(oauth);
      return { status: 'ok', token: next.accessToken, oauth: next, managedBy };
    } catch (e) {
      if (valid) return { status: 'ok', token: oauth.accessToken, oauth, managedBy };
      return { status: 'needs-auth', reason: 'refresh-failed', error: String(e.message || e), managedBy };
    }
  }
  if (valid) return { status: 'ok', token: oauth.accessToken, oauth, managedBy };
  return { status: 'needs-auth', reason: 'expired-no-refresh-token', managedBy };
}

// ---------- interactive sign-in (PKCE) ----------

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Build the authorize URL + PKCE material (no side effects).
function buildAuthorizeUrl() {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(32));
  const params = new URLSearchParams({
    code: 'true',
    client_id: CLIENT_ID,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    scope: DEFAULT_SCOPES.join(' '),
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  });
  return { url: `${AUTHORIZE_URL}?${params.toString()}`, verifier, state };
}

// Begin a sign-in: create PKCE material and open the browser to the authorize
// page. Returns the verifier/state that completeSignIn() needs.
function beginSignIn() {
  const session = buildAuthorizeUrl();
  shell.openExternal(session.url);
  return session;
}

// Exchange the code the user pasted back. `pasted` may be "code" or "code#state".
async function completeSignIn(pasted, session) {
  const raw = String(pasted || '').trim();
  if (!raw) throw new Error('No code provided');
  const [code, pastedState] = raw.split('#');
  const data = await postToken({
    grant_type: 'authorization_code',
    code: code.trim(),
    state: (pastedState || session.state || '').trim(),
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    code_verifier: session.verifier,
  });
  applyTokenResponse(data, readOauth());
  return { status: 'ok' };
}

module.exports = {
  CREDENTIALS_PATH,
  readOauth,
  isValid,
  claudeCodeCliPresent,
  getAccessToken,
  buildAuthorizeUrl,
  beginSignIn,
  completeSignIn,
  // exposed for tests only
  _internal: { writeOauth, applyTokenResponse },
};
