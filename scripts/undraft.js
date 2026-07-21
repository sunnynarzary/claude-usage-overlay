'use strict';

// Post-publish step: electron-builder creates the GitHub release as a DRAFT,
// and electron-updater cannot read drafts. This flips the just-published
// vX.Y.Z release to a public "latest" release. Idempotent: a no-op if the
// release is already published.
//
// Needs GH_TOKEN (or GITHUB_TOKEN) in the environment — the same token used
// by `npm run publish`.

const https = require('https');
const pkg = require('../package.json');

const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
if (!token) {
  console.error('undraft: no GH_TOKEN/GITHUB_TOKEN in the environment.');
  process.exit(1);
}

const target = (pkg.build && pkg.build.publish && pkg.build.publish[0]) || {};
const owner = target.owner;
const repo = target.repo;
const tag = `v${pkg.version}`;
if (!owner || !repo) {
  console.error('undraft: build.publish[0].owner/repo missing in package.json.');
  process.exit(1);
}

function api(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request(
      {
        host: 'api.github.com',
        method,
        path,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': `${repo}-release-script`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        },
      },
      (res) => {
        let buf = '';
        res.on('data', (c) => (buf += c));
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) resolve(JSON.parse(buf || '{}'));
          else reject(new Error(`GitHub ${method} ${path} -> ${res.statusCode}: ${buf}`));
        });
      }
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

(async () => {
  const releases = await api('GET', `/repos/${owner}/${repo}/releases?per_page=100`);
  const rel = releases.find((r) => r.tag_name === tag);
  if (!rel) {
    console.error(`undraft: no release found for tag ${tag}. Did publish run?`);
    process.exit(1);
  }
  if (!rel.draft) {
    console.log(`undraft: ${tag} is already published -> ${rel.html_url}`);
    return;
  }
  const updated = await api('PATCH', `/repos/${owner}/${repo}/releases/${rel.id}`, {
    draft: false,
    make_latest: 'true',
  });
  console.log(`undraft: published ${tag} -> ${updated.html_url}`);
})().catch((err) => {
  console.error('undraft failed:', err.message);
  process.exit(1);
});
