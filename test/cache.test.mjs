import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const merv = path.join(__dirname, '..', 'merv.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'merv-cache-'));
const cache = path.join(tmp, 'cache');
const build = () =>
  spawnSync(process.execPath, [merv, '--no-config', 'doc.md'], {
    cwd: tmp,
    encoding: 'utf8',
    env: { ...process.env, XDG_CACHE_HOME: cache },
  });

try {
  fs.writeFileSync(path.join(tmp, 'doc.md'), '# t\n');
  // A cache of its own, seeded from the user's when there is one so the
  // default theme need not be fetched twice, and filled by a build when that
  // one lacks it.
  const shared = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'merv', 'themes');
  const unreadable = path.join(cache, 'merv', 'themes', 'node_modules', '@vivliostyle', 'theme-base', 'css', 'citation');
  if (fs.existsSync(shared)) {
    fs.mkdirSync(path.join(cache, 'merv'), { recursive: true });
    fs.cpSync(shared, path.join(cache, 'merv', 'themes'), { recursive: true, verbatimSymlinks: true });
  }
  if (!fs.existsSync(unreadable)) assert.equal(build().status, 0, 'the first build should fill the cache');

  // A copy of the cache that stops partway -- here at a directory it cannot
  // read -- used to leave half a theme behind, which vivliostyle took for installed and stopped on: "Failed to
  // resolve the CSS imports of the configured themes".
  // One the default theme imports from, so that a copy missing it shows.
  assert.ok(fs.statSync(unreadable).isDirectory(), `${unreadable} should be in the cache`);
  fs.chmodSync(unreadable, 0);
  fs.rmSync(path.join(tmp, 'doc.pdf'), { force: true });
  const result = build();
  assert.equal(result.status, 0, `a cache that cannot be copied whole should not stop the build: ${result.stderr}`);
  assert.ok(fs.existsSync(path.join(tmp, 'doc.pdf')), 'the PDF should be written');

  console.log('cache test passed');
} finally {
  // The unreadable directory may have moved with the cache it was in.
  spawnSync('chmod', ['-R', 'u+rwx', tmp]);
  fs.rmSync(tmp, { recursive: true, force: true });
}
