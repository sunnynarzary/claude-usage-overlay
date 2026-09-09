const { app, BrowserWindow, screen, Tray, Menu, ipcMain, net, dialog, shell } = require('electron');
const path = require('path');
const auth = require('./auth');
const codex = require('./codex');
const { autoUpdater } = require('electron-updater');

const PANEL_WIDTH = 840;
const PANEL_MAX_HEIGHT = 560;
const SHOW_THRESHOLD = 2;      // cursor must be within this many px of the top edge to trigger
const EDGE_STRIP = 10;         // while open, staying within this strip keeps it open
const HIDE_DELAY_MS = 0;       // hide as soon as the cursor leaves (0 = instant)
const CURSOR_POLL_MS = 30;
// The /api/oauth/usage endpoint is a read-only stats endpoint with its own
// (undocumented, strict) rate limit — NOT the Messages API tier limits. It
// rate-limits aggressively and, once tripped, can stay 429 for hours (see
// anthropics/claude-code #31021, #31637, #30930). Usage numbers only move every
// few hours, so polling fast buys nothing and risks a persistent 429. Keep the
// cadence slow and lazy: fetch on demand (hover), not on a tight timer.
const STALE_MS = 5 * 60_000;   // refetch on show only if data older than 5 min
const TICK_MS = 60_000;        // how often the poll loop wakes (gated by staleness below)
const VISIBLE_REFRESH_MS = 5 * 60_000;   // while pinned open, refresh at most every 5 min
const HIDDEN_REFRESH_MS = 30 * 60_000;   // while hidden, refresh at most every 30 min

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

let win = null;
let loginWin = null;
let tray = null;
let panelVisible = false;
let hideTimer = null;
let contentHeight = 320;
let cached = null;
let claudeCached = null;
let codexCached = null;
let lastFetchAt = 0;
let codexLastFetchAt = 0;
let fetchInFlight = false;
let codexFetchInFlight = false;
let claudeAuth = null;
let claudeError = null;
let codexError = null;
let backoffUntil = 0;   // epoch ms; while in the future, suppress usage fetches (429/529)
let consecutive429 = 0; // escalates the backoff window across repeated rate-limits
let signInSession = null; // { verifier, state } while a sign-in is in progress
let authState = { status: 'unknown' }; // last known auth status, for the tray
let manualUpdateCheck = false; // true while a user-initiated update check is in flight

const isSelftest = process.argv.includes('--selftest');
const isDebugShow = process.argv.includes('--debug-show'); // pins the panel open for visual checks
const isDebugLogin = process.argv.includes('--debug-login'); // opens the sign-in window on start

// ---------- usage fetch ----------

function shapeUsage(raw, plan) {
  const limits = Array.isArray(raw.limits) ? raw.limits : [];
  const byKind = (kind) => limits.find((l) => l.kind === kind);

  const session = byKind('session');
  const weekly = byKind('weekly_all');
  const scoped = limits.filter((l) => l.kind === 'weekly_scoped');

  const metrics = [
    {
      id: 'session',
      label: 'Session',
      sub: '5-hour window',
      percent: session ? session.percent : raw.five_hour?.utilization ?? null,
      resetsAt: session?.resets_at ?? raw.five_hour?.resets_at ?? null,
    },
    {
      id: 'weekly',
      label: 'Weekly',
      sub: 'all models',
      percent: weekly ? weekly.percent : raw.seven_day?.utilization ?? null,
      resetsAt: weekly?.resets_at ?? raw.seven_day?.resets_at ?? null,
    },
  ];

  for (const s of scoped) {
    const name = s.scope?.model?.display_name || s.scope?.surface || 'Scoped';
    metrics.push({
      id: `weekly_${String(name).toLowerCase()}`,
      label: `Weekly · ${name}`,
      sub: `${name} models`,
      percent: s.percent,
      resetsAt: s.resets_at ?? null,
    });
  }

  let extra = null;
  const spend = raw.spend;
  if (spend?.enabled && spend.limit) {
    const exp = spend.limit.exponent ?? 2;
    extra = {
      used: (spend.used?.amount_minor ?? 0) / 10 ** exp,
      limit: spend.limit.amount_minor / 10 ** exp,
      currency: spend.limit.currency || 'USD',
    };
  }

  return { metrics, extra, plan, fetchedAt: Date.now() };
}

// Parse a Retry-After header (delta-seconds or HTTP-date) into ms from now.
// Falls back to `fallbackMs` when absent/unparseable. Floors at 60s because this
// endpoint is known to send a bogus `Retry-After: 0` (anthropics/claude-code
// #30930) — honoring it literally would just hammer the limit and prolong it.
function retryAfterMs(res, fallbackMs) {
  const raw = res.headers.get('retry-after');
  let ms = fallbackMs;
  if (raw) {
    const secs = Number(raw);
    if (Number.isFinite(secs)) {
      ms = secs * 1000;
    } else {
      const when = Date.parse(raw);
      if (Number.isFinite(when)) ms = when - Date.now();
    }
  }
  return Math.min(Math.max(ms, 60_000), 30 * 60_000); // 60s .. 30m
}

function fmtWait(ms) {
  const secs = Math.ceil(ms / 1000);
  if (secs < 90) return `${secs}s`;
  return `${Math.round(secs / 60)} min`;
}

async function callUsage(token) {
  return net.fetch(USAGE_URL, {
    headers: {
      Authorization: `Bearer ${token}`,
      'anthropic-beta': 'oauth-2025-04-20',
    },
  });
}

function reportAuth(result) {
  authState = result;
  claudeAuth = result;
  updateTrayMenu();
  publishUsage();
}

function publishUsage() {
  const providers = [];
  if (claudeCached) providers.push({ id: 'claude', name: 'Claude', ...claudeCached });
  else if (claudeAuth) providers.push({ id: 'claude', name: 'Claude', status: 'Sign in with Claude to see usage limits.' });
  else if (claudeError) providers.push({ id: 'claude', name: 'Claude', status: claudeError });
  if (codexCached) providers.push(codexCached);
  else if (codexError) providers.push({ id: 'chatgpt', name: 'ChatGPT / Codex', status: codexError });
  cached = {
    providers,
    footer: claudeCached?.extra
      ? 'Extra credits $' + claudeCached.extra.used.toFixed(2) + ' of $' + claudeCached.extra.limit.toFixed(2)
      : codexCached?.footer || '',
    fetchedAt: Date.now(),
  };
  send('usage-data', cached);
}
async function fetchCodexUsage(force = false) {
  if (codexFetchInFlight || (!force && Date.now() - codexLastFetchAt < STALE_MS)) return;
  codexFetchInFlight = true;
  try {
    codexCached = await codex.getRateLimits();
    codexError = null;
    codexLastFetchAt = Date.now();
  } catch (error) {
    const detail = String(error?.message || error || 'Unknown error');
    codexError = detail === 'Codex CLI is not installed'
      ? 'Codex CLI is not installed. Install Codex or set CODEX_CLI_PATH to its executable.'
      : `Codex usage could not load: ${detail}`;
    console.error('Codex usage fetch failed:', detail);
  } finally {
    codexFetchInFlight = false;
    publishUsage();
  }
}

function fetchAllUsage(force = false) {
  return Promise.all([fetchUsage(force), fetchCodexUsage(force)]);
}

async function fetchUsage(force = false) {
  if (fetchInFlight) return;
  // While rate-limited, stop hitting the endpoint — hammering only extends the
  // window. Surface remaining time; the poll loop retries once it clears.
  if (Date.now() < backoffUntil) {
    claudeError = `Usage is rate limited - retrying in ${fmtWait(backoffUntil - Date.now())}`;
    publishUsage();
    send('usage-error', `Rate limited - retrying in ${fmtWait(backoffUntil - Date.now())}`);
    return;
  }
  if (!force && Date.now() - lastFetchAt < STALE_MS) return;
  fetchInFlight = true;
  try {
    let auth1 = await auth.getAccessToken();
    if (auth1.status !== 'ok') {
      reportAuth(auth1);
      return;
    }

    let res = await callUsage(auth1.token);

    // A 401 on a token we thought was valid: try one forced refresh (only does
    // anything when the overlay owns the token; on a Claude Code machine this
    // returns needs-auth without touching the file).
    if (res.status === 401) {
      const auth2 = await auth.getAccessToken({ forceRefresh: true });
      if (auth2.status !== 'ok') {
        reportAuth(auth2);
        return;
      }
      res = await callUsage(auth2.token);
      auth1 = auth2;
    }

    // Rate limited / overloaded: honor Retry-After and back off so we stop
    // hammering. Cached data (if any) stays on screen via the renderer.
    if (res.status === 429 || res.status === 529) {
      // Escalate: 5m, 10m, 20m, capped at 30m. This endpoint can stay 429 for
      // hours, so retrying on a fixed short interval just wastes requests.
      consecutive429 += 1;
      const escalated = 5 * 60_000 * 2 ** (consecutive429 - 1);
      const wait = retryAfterMs(res, escalated);
      backoffUntil = Date.now() + wait;
      claudeError = `Usage is rate limited - retrying in ${fmtWait(wait)}`;
      publishUsage();
      send('usage-error', `Rate limited - retrying in ${fmtWait(wait)}`);
      return;
    }

    if (!res.ok) {
      claudeError = `Usage API returned ${res.status}`;
      publishUsage();
      send('usage-error', `Usage API returned ${res.status}`);
      return;
    }

    backoffUntil = 0;
    consecutive429 = 0;

    const data = await res.json();
    const plan = (auth1.oauth && auth1.oauth.subscriptionType) || null;
    claudeCached = shapeUsage(data, plan);
    claudeCached.managedBy = auth1.managedBy;
    claudeAuth = null;
    claudeError = null;
    lastFetchAt = Date.now();
    authState = { status: 'ok', managedBy: auth1.managedBy };
    updateTrayMenu();
    publishUsage();
  } catch (err) {
    claudeError = `Usage could not load: ${String(err.message || err)}`;
    publishUsage();
    send('usage-error', String(err.message || err));
  } finally {
    fetchInFlight = false;
  }
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---------- overlay window ----------

function createWindow() {
  win = new BrowserWindow({
    width: PANEL_WIDTH,
    height: contentHeight,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    show: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false, // keep the compositor warm while "hidden" (off-edge)
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.webContents.on('console-message', (_e, _level, message) => {
    console.log('[renderer]', message);
  });
  win.loadFile('overlay.html');
}

function showPanel(display) {
  if (!win) return;
  const x = Math.round(display.bounds.x + (display.bounds.width - PANEL_WIDTH) / 2);
  const y = display.bounds.y;
  // Move (possibly to another monitor) while the window stays composited — no
  // hide/show cycle, so no transparent first-paint flash on Windows.
  win.setBounds({ x, y, width: PANEL_WIDTH, height: Math.min(contentHeight, PANEL_MAX_HEIGHT) });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(false); // let the sign-in button receive clicks while visible
  if (!win.isVisible()) win.showInactive(); // fallback if the startup warm-up didn't run
  panelVisible = true;
  clearHideTimer();
  send('panel-visibility', true); // CSS .in fades the panel in
  if (Date.now() - lastFetchAt > STALE_MS || Date.now() - codexLastFetchAt > STALE_MS) fetchAllUsage(true);
}

function hidePanel() {
  if (!win || !panelVisible) return;
  panelVisible = false;
  clearHideTimer();
  send('panel-visibility', false); // CSS fades the panel out
  // Keep the window shown (transparent) but let mouse events pass through, so it
  // never blocks the desktop underneath. Deliberately NOT win.hide() — that drops
  // the compositor surface and causes the on-off-on flash on the next show.
  win.setIgnoreMouseEvents(true, { forward: true });
}

function clearHideTimer() {
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
}

function scheduleHide() {
  if (HIDE_DELAY_MS <= 0) return hidePanel();
  if (!hideTimer) hideTimer = setTimeout(hidePanel, HIDE_DELAY_MS);
}

function startCursorWatch() {
  setInterval(() => {
    let pt;
    try {
      pt = screen.getCursorScreenPoint();
    } catch {
      return;
    }
    const display = screen.getDisplayNearestPoint(pt);

    if (!panelVisible) {
      if (pt.y <= display.bounds.y + SHOW_THRESHOLD) showPanel(display);
      return;
    }
    if (isDebugShow) return;

    const b = win.getBounds();
    const inPanel =
      pt.x >= b.x - 40 && pt.x <= b.x + b.width + 40 && pt.y <= b.y + b.height + 24;
    const onEdgeStrip = pt.y <= display.bounds.y + EDGE_STRIP;

    if (inPanel || onEdgeStrip) clearHideTimer();
    else scheduleHide();
  }, CURSOR_POLL_MS);
}

// ---------- tray ----------

// In a packaged install, Electron registers the installed exe itself — no path/args.
// In dev we must point the login item at electron.exe + this project folder.
function loginOptions() {
  return app.isPackaged ? {} : { path: process.execPath, args: [path.resolve(__dirname)] };
}

function updateTrayMenu() {
  if (!tray) return;
  const loginEnabled = app.getLoginItemSettings(loginOptions()).openAtLogin;
  const signedOut = authState && authState.status === 'needs-auth';
  const template = [
    {
      label: 'Show usage now',
      click: () => {
        showPanel(screen.getPrimaryDisplay());
        fetchAllUsage(true);
      },
    },
    { label: 'Refresh', click: () => fetchAllUsage(true) },
    { label: 'Check for updates…', click: () => checkForUpdatesManual() },
  ];
  if (signedOut) {
    template.push({ type: 'separator' }, { label: 'Sign in with Claude…', click: () => openLoginWindow() });
  }
  template.push(
    { type: 'separator' },
    {
      label: 'Start at login',
      type: 'checkbox',
      checked: loginEnabled,
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked, ...loginOptions() });
        updateTrayMenu();
      },
    },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() }
  );
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  tray = new Tray(path.join(__dirname, 'assets', 'icon.png'));
  tray.setToolTip('AI Usage Overlay - hover the top edge of the screen');
  updateTrayMenu();
  tray.on('click', () => {
    showPanel(screen.getPrimaryDisplay());
    fetchAllUsage(true);
  });
}

// ---------- auto-update ----------
// In-app updates via electron-updater, fed by GitHub Releases (see package.json
// "publish"). Only active in the packaged install — dev has no update feed.
// Publish a newer version with `npm run publish` (needs GH_TOKEN); installed
// copies pick it up on next launch or via the tray "Check for updates…" item.

function setupAutoUpdater() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-available', (info) => {
    if (manualUpdateCheck) {
      manualUpdateCheck = false;
      dialog.showMessageBox({
        type: 'info',
        title: 'Update available',
        message: `Version ${info.version} is downloading in the background.`,
        detail: "You'll be asked to restart once it's ready.",
      });
    }
  });

  autoUpdater.on('update-not-available', () => {
    if (manualUpdateCheck) {
      manualUpdateCheck = false;
      dialog.showMessageBox({
        type: 'info',
        title: 'No updates',
        message: `You're on the latest version (${app.getVersion()}).`,
      });
    }
  });

  autoUpdater.on('error', (err) => {
    console.error('autoUpdater error:', err);
    if (manualUpdateCheck) {
      manualUpdateCheck = false;
      dialog.showMessageBox({
        type: 'error',
        title: 'Update check failed',
        message: 'Could not check for updates.',
        detail: String((err && err.message) || err),
      });
    }
  });

  autoUpdater.on('update-downloaded', async (info) => {
    const { response } = await dialog.showMessageBox({
      type: 'question',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Update ready',
      message: `Version ${info.version} is ready to install.`,
      detail: 'The app will restart to apply it. (It also installs automatically next time you quit.)',
    });
    if (response === 0) setImmediate(() => autoUpdater.quitAndInstall());
  });

  // Quiet check a few seconds after launch, once the UI has settled.
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch((e) => console.error('update check failed:', e));
  }, 8000);
}

function checkForUpdatesManual() {
  if (!app.isPackaged) {
    dialog.showMessageBox({
      type: 'info',
      title: 'Updates',
      message: 'Update checks only run in the installed app, not in the dev build.',
    });
    return;
  }
  manualUpdateCheck = true;
  autoUpdater.checkForUpdates().catch((e) => {
    manualUpdateCheck = false;
    dialog.showMessageBox({
      type: 'error',
      title: 'Update check failed',
      message: String((e && e.message) || e),
    });
  });
}

// ---------- sign-in ----------

function openLoginWindow() {
  if (loginWin && !loginWin.isDestroyed()) {
    loginWin.focus();
    return;
  }
  loginWin = new BrowserWindow({
    width: 460,
    height: 560,
    title: 'Sign in to Claude',
    resizable: false,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    backgroundColor: '#1a1a19',
    webPreferences: {
      preload: path.join(__dirname, 'login-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  loginWin.loadFile(path.join(__dirname, 'login.html'));
  loginWin.webContents.on('did-fail-load', (_e, code, desc) =>
    console.error('login window failed to load:', code, desc)
  );
  loginWin.on('closed', () => {
    loginWin = null;
  });
}

ipcMain.handle('sign-in:begin', () => {
  signInSession = auth.beginSignIn();
  return { ok: true };
});

ipcMain.handle('sign-in:complete', async (_e, code) => {
  if (!signInSession) return { ok: false, error: 'No sign-in in progress' };
  try {
    await auth.completeSignIn(code, signInSession);
    signInSession = null;
    if (loginWin && !loginWin.isDestroyed()) loginWin.close();
    lastFetchAt = 0;
    await fetchAllUsage(true);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

// ---------- ipc ----------

ipcMain.on('usage-request', () => {
  if (cached) send('usage-data', cached);
  fetchAllUsage();
});

ipcMain.on('open-sign-in', () => openLoginWindow());

// Easter egg: clicking the "Claude Usage" title runs a manual update check.
ipcMain.on('check-for-updates', () => checkForUpdatesManual());

ipcMain.on('content-size', (_e, height) => {
  const h = Math.max(120, Math.min(Math.ceil(height), PANEL_MAX_HEIGHT));
  if (h !== contentHeight) {
    contentHeight = h;
    if (panelVisible && win) {
      const b = win.getBounds();
      win.setBounds({ x: b.x, y: b.y, width: PANEL_WIDTH, height: h });
    }
  }
});

// ---------- lifecycle ----------

process.on('uncaughtException', (err) => console.error('uncaught exception:', err));

if (!isSelftest && !app.requestSingleInstanceLock()) {
  // Another copy is already running (it owns the tray + hover panel).
  app.quit();
} else {
  app.whenReady().then(async () => {
    if (isSelftest) {
      try {
        console.log('claudeCodeCliPresent:', auth.claudeCodeCliPresent());
        const a = await auth.getAccessToken();
        console.log('auth status:', a.status, a.reason || '', 'managedBy:', a.managedBy);
        if (a.status !== 'ok') throw new Error(`not signed in (${a.reason})`);
        const res = await callUsage(a.token);
        if (!res.ok) throw new Error(`Usage API returned ${res.status}`);
        const shaped = shapeUsage(await res.json(), (a.oauth && a.oauth.subscriptionType) || null);
        console.log('SELFTEST OK');
        console.log(JSON.stringify(shaped, null, 2));
        app.exit(0);
      } catch (err) {
        console.error('SELFTEST FAILED:', String(err.message || err));
        app.exit(1);
      }
      return;
    }

    createWindow();
    createTray();
    startCursorWatch();
    setupAutoUpdater();
    fetchAllUsage(true);
    // Wake every TICK_MS but actually fetch only when data is stale (or a 429
    // backoff has expired) — keeps requests to the endpoint rare while letting
    // a cleared backoff resume promptly.
    setInterval(() => {
      const claudeAge = Date.now() - lastFetchAt;
      const codexAge = Date.now() - codexLastFetchAt;
      if (panelVisible) {
        if (claudeAge > VISIBLE_REFRESH_MS || codexAge > VISIBLE_REFRESH_MS) fetchAllUsage(true);
      } else if (claudeAge > HIDDEN_REFRESH_MS || codexAge > HIDDEN_REFRESH_MS) {
        fetchAllUsage(true);
      }
    }, TICK_MS);
    win.webContents.once('did-finish-load', () => {
      console.log('overlay ready');
      // Warm-up: composite the window now (fully transparent — the panel has no
      // .in class yet, so nothing is visible) and make it click-through. From here
      // on, show/hide is just repositioning + a CSS fade, never a native show().
      const d = screen.getPrimaryDisplay();
      const x = Math.round(d.bounds.x + (d.bounds.width - PANEL_WIDTH) / 2);
      win.setBounds({ x, y: d.bounds.y, width: PANEL_WIDTH, height: Math.min(contentHeight, PANEL_MAX_HEIGHT) });
      win.setIgnoreMouseEvents(true, { forward: true });
      win.showInactive();
      if (isDebugShow) {
        setTimeout(() => showPanel(screen.getPrimaryDisplay()), 800);
      }
      if (isDebugLogin) {
        setTimeout(() => openLoginWindow(), 800);
      }
    });
  });

  app.on('window-all-closed', () => {
    // tray app: keep running with no windows
  });
}
