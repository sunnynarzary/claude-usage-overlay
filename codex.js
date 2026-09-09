'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const REQUEST_TIMEOUT_MS = 15_000;

function formatPlan(plan) {
  if (!plan) return null;
  return String(plan)
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function windowLabel(window, fallback) {
  const minutes = window?.windowDurationMins;
  if (minutes === 300) return 'Session';
  if (minutes === 10_080) return 'Weekly';
  if (minutes === 43_200) return 'Monthly';
  if (!minutes) return fallback;
  if (minutes % 1_440 === 0) return `${minutes / 1_440}-day window`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour window`;
  return `${minutes}-minute window`;
}

function resetAt(window) {
  return window?.resetsAt ? new Date(window.resetsAt * 1000).toISOString() : null;
}

function unavailableMetric(id, label, sub) {
  return {
    id,
    label,
    sub,
    percent: null,
    resetsAt: null,
    note: 'Not reported by current plan',
    unavailable: true,
  };
}

function formatCreditLimit(limit) {
  const amount = Number(limit);
  return Number.isFinite(amount)
    ? `${new Intl.NumberFormat().format(amount)} credit allowance`
    : 'Individual credit allowance';
}
function shapeRateLimits(result) {
  const rateLimits = result?.rateLimits;
  if (!rateLimits) throw new Error('Codex did not return account usage data');

  const makeWindowMetric = (id, window, label, sub) => ({
    id,
    label,
    sub,
    percent: window.usedPercent,
    resetsAt: resetAt(window),
  });
  const windows = [rateLimits.primary, rateLimits.secondary].filter(Boolean);
  const sessionWindow = windows.find((window) => window.windowDurationMins === 300);
  const weeklyWindow = windows.find((window) => window.windowDurationMins === 10_080);
  const monthlyWindow = windows.find((window) => window.windowDurationMins === 43_200);
  const individualLimit = rateLimits.individualLimit;
  const monthlyPercent = Number(individualLimit?.remainingPercent);

  const metrics = [
    sessionWindow
      ? makeWindowMetric('session', sessionWindow, 'Session', '5-hour window')
      : unavailableMetric('session', 'Session', '5-hour window'),
    weeklyWindow
      ? makeWindowMetric('weekly', weeklyWindow, 'Weekly', rateLimits.limitName || 'ChatGPT plan allowance')
      : unavailableMetric('weekly', 'Weekly', 'ChatGPT plan allowance'),
    monthlyWindow
      ? makeWindowMetric('monthly', monthlyWindow, 'Monthly', rateLimits.limitName || 'ChatGPT plan allowance')
      : individualLimit
        ? {
            id: 'monthly',
            label: 'Monthly',
            sub: formatCreditLimit(individualLimit.limit),
            percent: Number.isFinite(monthlyPercent) ? 100 - monthlyPercent : null,
            resetsAt: resetAt(individualLimit),
          }
        : unavailableMetric('monthly', 'Monthly', 'Credit allowance'),
  ];

  const credits = rateLimits.credits;
  let footer = '';
  if (credits?.unlimited) footer = 'Flexible credits: unlimited';
  else if (credits?.hasCredits) footer = credits.balance ? `Credits: ${credits.balance}` : 'Flexible credits available';
  else if (credits) footer = 'No flexible credits available';

  return {
    id: 'chatgpt',
    name: 'ChatGPT / Codex',
    plan: formatPlan(rateLimits.planType),
    metrics,
    footer,
    fetchedAt: Date.now(),
  };
}


function addCandidates(candidates, directory) {
  if (!directory) return;
  candidates.push(path.join(directory, 'codex.exe'));
  candidates.push(path.join(directory, 'codex.cmd'));
  if (process.platform !== 'win32') candidates.push(path.join(directory, 'codex'));
}

function resolveCodexCommand() {
  const candidates = [];
  if (process.env.CODEX_CLI_PATH) candidates.push(process.env.CODEX_CLI_PATH);
  for (const directory of (process.env.PATH || '').split(path.delimiter)) addCandidates(candidates, directory);

  const homeDirs = [...new Set([os.homedir(), process.env.USERPROFILE].filter(Boolean))];
  for (const homeDir of homeDirs) {
    addCandidates(candidates, path.join(homeDir, '.codex', 'bin'));
    const extensionsDir = path.join(homeDir, '.cursor', 'extensions');
    let extensions = [];
    try {
      extensions = fs.readdirSync(extensionsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of extensions) {
      if (!entry.isDirectory() || !entry.name.startsWith('openai.chatgpt-')) continue;
      const binDir = path.join(extensionsDir, entry.name, 'bin');
      try {
        for (const platformDir of fs.readdirSync(binDir, { withFileTypes: true })) {
          if (platformDir.isDirectory() && platformDir.name.startsWith('windows-')) {
            addCandidates(candidates, path.join(binDir, platformDir.name));
          }
        }
      } catch {
        addCandidates(candidates, path.join(binDir, 'windows-x86_64'));
      }
    }
  }

  return candidates.find((candidate) => fs.existsSync(candidate)) || 'codex';
}

function getRateLimits() {
  return new Promise((resolve, reject) => {
    const command = resolveCodexCommand();
    const child = spawn(command, ['app-server', '--stdio'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let settled = false;

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      child.kill();
      if (error) reject(error);
      else resolve(value);
    };
    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    const timeout = setTimeout(() => finish(new Error('Codex usage request timed out')), REQUEST_TIMEOUT_MS);

    child.on('error', (error) => {
      if (error.code === 'ENOENT') finish(new Error(`Codex CLI could not be started: ${command}`));
      else finish(error);
    });
    child.stderr.on('data', () => {});

    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message.id === 1) {
        if (message.error) return finish(new Error(message.error.message || 'Codex initialization failed'));
        send({ method: 'initialized', params: {} });
        send({ id: 2, method: 'account/rateLimits/read', params: null });
      }
      if (message.id === 2) {
        if (message.error) return finish(new Error(message.error.message || 'Codex usage request failed'));
        try {
          finish(null, shapeRateLimits(message.result));
        } catch (error) {
          finish(error);
        }
      }
    });

    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'ai-usage-overlay', version: '1.2.0' }, capabilities: {} },
    });
  });
}

module.exports = { getRateLimits, shapeRateLimits, resolveCodexCommand };
