'use strict';

// One-command release: build -> publish to GitHub -> un-draft.
//
// The GitHub token is read from a repo-local, git-ignored `.gh-token` file
// (or a `.env` line `GH_TOKEN=...`), NOT from a global environment variable.
// A global GH_TOKEN would be picked up by every other tool/project that reads
// it (gh CLI, other electron-builder repos, CI) and, since this token is
// scoped to only this repo, would make those unrelated commands fail with 403.
// Keeping it project-local means nothing outside this release ever sees it.

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

function loadToken() {
  // An explicit session token still wins, if someone sets one deliberately.
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;

  const tokenFile = path.join(root, '.gh-token');
  if (fs.existsSync(tokenFile)) {
    const t = fs.readFileSync(tokenFile, 'utf8').trim();
    if (t) return t.split(/\s+/)[0];
  }
  const envFile = path.join(root, '.env');
  if (fs.existsSync(envFile)) {
    const m = fs.readFileSync(envFile, 'utf8').match(/^\s*GH_TOKEN\s*=\s*(.+?)\s*$/m);
    if (m) return m[1].replace(/^["']|["']$/g, '');
  }
  return null;
}

const token = loadToken();
if (!token) {
  console.error(
    'release: no token found.\n' +
      'Put your fine-grained PAT (repo-scoped, Contents: read/write) in a\n' +
      '.gh-token file in the project root. It is git-ignored and stays local.'
  );
  process.exit(1);
}

// Confine the token to THIS process tree only. Also clear ELECTRON_RUN_AS_NODE,
// which this shell sets globally and which would break electron tooling.
const env = { ...process.env, GH_TOKEN: token };
delete env.ELECTRON_RUN_AS_NODE;

// Pass each step as a single command string (no args array) so Node's shell
// spawning doesn't emit the DEP0190 "args + shell:true" deprecation warning.
function run(command) {
  const r = spawnSync(command, { stdio: 'inherit', env, cwd: root, shell: true });
  if (r.status !== 0) {
    console.error(`release: step failed -> ${command}`);
    process.exit(r.status || 1);
  }
}

const builder = path.join(root, 'node_modules', '.bin', 'electron-builder');
run('node gen-icon.js');
run(`"${builder}" --win nsis --publish always`);
run('node scripts/undraft.js');

console.log('release: done.');
