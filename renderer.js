'use strict';

const state = { data: null, error: null, auth: null };

const el = {
  panel: document.getElementById('panel'),
  plan: document.getElementById('plan'),
  loading: document.getElementById('loading'),
  metrics: document.getElementById('metrics'),
  error: document.getElementById('error'),
  footer: document.getElementById('footer'),
  extra: document.getElementById('extra'),
  updated: document.getElementById('updated'),
  signedout: document.getElementById('signedout'),
  signedoutMsg: document.getElementById('signedout-msg'),
  signedoutNote: document.getElementById('signedout-note'),
  signinBtn: document.getElementById('signin-btn'),
};

const AUTH_COPY = {
  'no-credentials': {
    msg: 'Sign in to see your Claude usage.',
    note: '',
  },
  'expired-claude-code': {
    msg: 'Your Claude Code session has expired.',
    note: "It refreshes automatically next time you use Claude Code — or sign in here to update it now.",
  },
  'refresh-failed': {
    msg: 'Your session expired and could not be renewed.',
    note: 'Sign in again to continue.',
  },
  'expired-no-refresh-token': {
    msg: 'Your session has expired.',
    note: 'Sign in again to continue.',
  },
};

window.onerror = (msg, src, line) => console.error(`renderer error: ${msg} (${src}:${line})`);

function severity(percent) {
  if (percent == null) return null;
  if (percent >= 98) return { key: 'critical', label: 'At limit', color: 'var(--status-critical)' };
  if (percent >= 90) return { key: 'serious', label: 'Near limit', color: 'var(--status-serious)' };
  if (percent >= 70) return { key: 'warning', label: 'High', color: 'var(--status-warning)' };
  return null;
}

function fmtRelative(iso) {
  if (!iso) return '';
  const diff = new Date(iso).getTime() - Date.now();
  if (diff <= 0) return 'resetting…';
  const mins = Math.round(diff / 60000);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (days > 0) return `in ${days}d ${hours}h`;
  if (hours > 0) return `in ${hours}h ${m}m`;
  return `in ${m}m`;
}

function fmtAbsolute(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

function fmtAgo(ts) {
  const secs = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (secs < 5) return 'updated just now';
  if (secs < 60) return `updated ${secs}s ago`;
  const mins = Math.round(secs / 60);
  return `updated ${mins}m ago`;
}

function render() {
  const { data, error, auth } = state;

  // Signed-out view takes precedence when we have no usage to show.
  if (auth && !data) {
    el.loading.style.display = 'none';
    el.metrics.replaceChildren();
    el.footer.style.display = 'none';
    el.error.classList.remove('show');
    el.plan.textContent = '';
    const copy = AUTH_COPY[auth.reason] || AUTH_COPY['no-credentials'];
    el.signedoutMsg.textContent = copy.msg;
    el.signedoutNote.textContent = copy.note;
    el.signedout.classList.add('show');
    return;
  }
  el.signedout.classList.remove('show');

  if (!data) {
    el.loading.style.display = error ? 'none' : 'block';
    el.error.textContent = error || '';
    el.error.classList.toggle('show', !!error);
    el.footer.style.display = 'none';
    return;
  }

  el.loading.style.display = 'none';
  el.plan.textContent = data.plan ? `${data.plan} plan` : '';

  el.metrics.replaceChildren(
    ...data.metrics.map((m) => {
      const sev = severity(m.percent);
      const pct = m.percent == null ? null : Math.max(0, Math.min(100, m.percent));

      const row = document.createElement('div');
      row.className = 'metric';

      const top = document.createElement('div');
      top.className = 'row-top';
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = m.label;
      const sub = document.createElement('span');
      sub.className = 'sub';
      sub.textContent = m.sub || '';
      label.appendChild(sub);
      const pctEl = document.createElement('span');
      pctEl.className = 'pct';
      pctEl.textContent = pct == null ? '—' : `${Math.round(pct)}`;
      if (pct != null) {
        const sign = document.createElement('span');
        sign.className = 'sign';
        sign.textContent = '%';
        pctEl.appendChild(sign);
      }
      top.append(label, pctEl);

      const meter = document.createElement('div');
      meter.className = 'meter';
      const fill = document.createElement('div');
      fill.className = 'fill';
      fill.style.width = `${pct ?? 0}%`;
      if (sev) fill.style.background = sev.color;
      meter.appendChild(fill);

      const bottom = document.createElement('div');
      bottom.className = 'row-bottom';
      const resets = document.createElement('span');
      resets.textContent = m.resetsAt
        ? `resets ${fmtRelative(m.resetsAt)} · ${fmtAbsolute(m.resetsAt)}`
        : '';
      bottom.appendChild(resets);
      if (sev) {
        const chip = document.createElement('span');
        chip.className = 'chip';
        const dot = document.createElement('span');
        dot.className = 'dot';
        dot.style.background = sev.color;
        chip.append(dot, document.createTextNode(sev.label));
        bottom.appendChild(chip);
      }

      row.append(top, meter, bottom);
      return row;
    })
  );

  if (error) {
    el.error.textContent = `Couldn't refresh — showing cached data. ${error}`;
    el.error.classList.add('show');
  } else {
    el.error.classList.remove('show');
  }

  el.footer.style.display = 'flex';
  el.extra.textContent = data.extra
    ? `Extra credits $${data.extra.used.toFixed(2)} of $${data.extra.limit.toFixed(2)}`
    : '';
  el.updated.textContent = fmtAgo(data.fetchedAt);
}

window.overlay.onData((data) => {
  state.data = data;
  state.error = null;
  state.auth = null;
  render();
});

window.overlay.onError((message) => {
  state.error = message;
  render();
});

window.overlay.onNeedsAuth((info) => {
  state.auth = info || { reason: 'no-credentials' };
  state.data = null;
  state.error = null;
  render();
});

el.signinBtn.addEventListener('click', () => window.overlay.openSignIn());

window.overlay.onVisibility((visible) => {
  el.panel.classList.toggle('in', visible);
  if (visible) render(); // refresh relative times on each open
});

// keep relative times fresh while open
setInterval(render, 30_000);

// report content height so the window hugs the panel
const ro = new ResizeObserver(() => {
  const rect = el.panel.getBoundingClientRect();
  window.overlay.reportHeight(rect.bottom + 14);
});
ro.observe(el.panel);

window.overlay.requestUsage();
