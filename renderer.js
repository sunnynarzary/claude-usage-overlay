'use strict';

const state = { data: null, error: null, auth: null };

const el = {
  panel: document.getElementById('panel'),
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
  title: document.getElementById('title'),
};

function severity(percent) {
  if (percent == null) return null;
  if (percent >= 98) return { label: 'At limit', color: 'var(--status-critical)' };
  if (percent >= 90) return { label: 'Near limit', color: 'var(--status-serious)' };
  if (percent >= 70) return { label: 'High', color: 'var(--status-warning)' };
  return null;
}

function fmtRelative(iso) {
  if (!iso) return '';
  const diff = new Date(iso).getTime() - Date.now();
  if (diff <= 0) return 'resetting...';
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
  const date = new Date(iso);
  const now = new Date();
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) return time;
  return `${date.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

function fmtAgo(timestamp) {
  const secs = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (secs < 5) return 'updated just now';
  if (secs < 60) return `updated ${secs}s ago`;
  return `updated ${Math.round(secs / 60)}m ago`;
}

function renderMetric(metric) {
  const sev = severity(metric.percent);
  const pct = metric.percent == null ? null : Math.max(0, Math.min(100, metric.percent));
  const row = document.createElement('div');
  row.className = metric.unavailable ? 'metric unavailable' : 'metric';
  const top = document.createElement('div');
  top.className = 'row-top';
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = metric.label;
  const sub = document.createElement('span');
  sub.className = 'sub';
  sub.textContent = metric.sub || '';
  label.appendChild(sub);
  const pctEl = document.createElement('span');
  pctEl.className = 'pct';
  pctEl.textContent = pct == null ? '-' : `${Math.round(pct)}`;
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
  resets.textContent = metric.note || (metric.resetsAt ? `resets ${fmtRelative(metric.resetsAt)} - ${fmtAbsolute(metric.resetsAt)}` : '');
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
}

function renderProvider(provider) {
  const section = document.createElement('section');
  section.className = 'provider';
  const header = document.createElement('div');
  header.className = 'provider-header';
  const name = document.createElement('span');
  name.className = 'provider-name';
  name.textContent = provider.name;
  const plan = document.createElement('span');
  plan.className = 'provider-plan';
  plan.textContent = provider.plan ? `${provider.plan} plan` : '';
  header.append(name, plan);
  section.appendChild(header);
  if (provider.metrics?.length) section.append(...provider.metrics.map(renderMetric));
  if (provider.status) {
    const status = document.createElement('p');
    status.className = 'provider-status';
    status.textContent = provider.status;
    section.appendChild(status);
  }
  return section;
}

function render() {
  const { data, error } = state;
  if (!data) {
    el.loading.style.display = error ? 'none' : 'block';
    el.error.textContent = error || '';
    el.error.classList.toggle('show', !!error);
    el.footer.style.display = 'none';
    return;
  }
  el.signedout.classList.remove('show');
  el.loading.style.display = 'none';
  el.metrics.replaceChildren(...data.providers.map(renderProvider));
  el.error.textContent = error || '';
  el.error.classList.toggle('show', !!error);
  el.footer.style.display = data.footer ? 'flex' : 'none';
  el.extra.textContent = data.footer || '';
  el.updated.textContent = fmtAgo(data.fetchedAt);
}

window.overlay.onData((data) => {
  state.data = data;
  state.error = null;
  render();
});
window.overlay.onError((message) => {
  state.error = message;
  render();
});
el.signinBtn.addEventListener('click', () => window.overlay.openSignIn());
el.title.addEventListener('click', () => window.overlay.checkForUpdates());
window.overlay.onVisibility((visible) => {
  el.panel.classList.toggle('in', visible);
  if (visible) render();
});
setInterval(render, 30_000);
new ResizeObserver(() => {
  const rect = el.panel.getBoundingClientRect();
  window.overlay.reportHeight(rect.bottom + 14);
}).observe(el.panel);
window.overlay.requestUsage();
