import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// `npm run install:bin` run for real, on a package of its own with no
// dependencies, so that the clone, pack and npm ci it does take seconds.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'merv-install-bin-')));
const repo = path.join(tmp, 'repo');
const home = path.join(tmp, 'home');
const git = (...args) => {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo });
  assert.equal(result.status, 0, String(result.stderr));
};
const install = (cwd, ...args) =>
  spawnSync('npm', ['--prefix', repo, 'run', 'install:bin', ...(args.length ? ['--', ...args] : [])], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, HOME: home },
  });
// What running the installed command prints, or the error that stopped it.
const run = (bin) => {
  const result = spawnSync(path.join(bin, 'merv'), { encoding: 'utf8' });
  return result.error ? result.error.code : result.stdout;
};

try {
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'install-bin.sh'), path.join(repo, 'scripts', 'install-bin.sh'));
  const manifest = { name: 'fake-merv', version: '1.0.0', bin: { merv: 'merv.js' } };
  fs.writeFileSync(
    path.join(repo, 'package.json'),
    JSON.stringify({ ...manifest, files: ['merv.js', 'npm-shrinkwrap.json'], scripts: { 'install:bin': 'sh scripts/install-bin.sh' } })
  );
  fs.writeFileSync(
    path.join(repo, 'npm-shrinkwrap.json'),
    JSON.stringify({ ...manifest, lockfileVersion: 3, requires: true, packages: { '': manifest } })
  );
  fs.writeFileSync(path.join(repo, 'merv.js'), '#!/usr/bin/env node\nconsole.log("fake merv");\n');
  git('init', '-q');
  git('add', 'package.json', 'npm-shrinkwrap.json', 'merv.js', 'scripts/install-bin.sh');
  git('commit', '-qm', 'fake');

  // A bin directory that is a link, as ~/bin -> dotfiles/bin is: the command
  // used to be linked relative to where the link sits, and so led nowhere,
  // while the install said it had succeeded. The link a release before this
  // script left there, in that relative form, is the install's own to replace.
  fs.mkdirSync(path.join(home, 'dotfiles', 'bin'), { recursive: true });
  fs.symlinkSync('dotfiles/bin', path.join(home, 'bin'));
  fs.symlinkSync('../lib/node_modules/fake-merv/merv.js', path.join(home, 'bin', 'merv'));
  const linked = install(tmp);
  assert.equal(linked.status, 0, `the install should succeed: ${linked.stdout}${linked.stderr}`);
  assert.match(linked.stdout, new RegExp(`installed 1\\.0\\.0 at ${path.join(home, 'bin', 'merv')}\\n$`));
  assert.equal(run(path.join(home, 'bin')), 'fake merv\n', 'the command should run through the linked bin directory');

  assert.equal(
    fs.readlinkSync(path.join(home, 'bin', 'merv')),
    path.join(home, 'lib', 'node_modules', 'fake-merv', 'merv.js'),
    'the command should be linked by absolute path'
  );

  // A directory spelled ending in "/." -- "." itself, from where npm is run --
  // used to put the command one level off from its package. The first install
  // makes the directory; the second, of a newer version, replaces the first.
  const tools = path.join(home, 'tools', 'bin');
  const first = install(home, 'tools/bin/.');
  assert.equal(first.status, 0, `an install into tools/bin/. should succeed: ${first.stdout}${first.stderr}`);
  assert.equal(run(tools), 'fake merv\n', 'the install into tools/bin/. should run');
  fs.writeFileSync(path.join(repo, 'merv.js'), '#!/usr/bin/env node\nconsole.log("fake merv 2");\n');
  git('commit', '-qam', 'fake 2');
  // Linked another way to the same file, as a link npm made could be; and
  // with a rename not yet committed, as the install is of HEAD.
  fs.rmSync(path.join(tools, 'merv'));
  fs.symlinkSync('../lib/node_modules/fake-merv/./merv.js', path.join(tools, 'merv'));
  const committed = fs.readFileSync(path.join(repo, 'package.json'), 'utf8');
  fs.writeFileSync(path.join(repo, 'package.json'), committed.replace('"fake-merv"', '"renamed-merv"'));
  const second = install(tools, '.');
  fs.writeFileSync(path.join(repo, 'package.json'), committed);
  assert.equal(second.status, 0, `a second install into "." should succeed: ${second.stdout}${second.stderr}`);
  assert.equal(run(tools), 'fake merv 2\n', 'the second install should replace the first');
  assert.ok(fs.existsSync(path.join(home, 'tools', 'lib', 'node_modules', 'fake-merv')), 'beside the bin directory');
  assert.ok(!fs.existsSync(path.join(home, 'tools', 'lib', 'node_modules', 'renamed-merv')), 'named as HEAD names it');

  // A merv that is not this package's -- a script of the user's own, or a link
  // to another tool -- is not replaced, as npm itself refuses to with EEXIST.
  // Refused before anything is cloned or installed.
  const others = path.join(home, 'fresh', 'bin');
  fs.mkdirSync(others, { recursive: true });
  for (const [label, make] of [
    ['a script', (at) => fs.writeFileSync(at, '#!/bin/sh\necho mine\n', { mode: 0o755 })],
    ['a link elsewhere', (at) => fs.symlinkSync('/usr/bin/true', at)],
    ['a link to nothing', (at) => fs.symlinkSync('/nonexistent/merv', at)],
    ['a link into a package named longer', (at) => fs.symlinkSync('../lib/node_modules/fake-merv-other/merv.js', at)],
    ['a directory', (at) => fs.mkdirSync(at)],
  ]) {
    const at = path.join(others, 'merv');
    make(at);
    const before = fs.lstatSync(at);
    const refused = install(tmp, others);
    assert.equal(refused.status, 1, `${label} should not be replaced: ${refused.stdout}${refused.stderr}`);
    assert.ok(
      refused.stderr
        .split('\n')
        .includes(`install-bin: ${at} exists and is not this package's merv: remove it, or install into another directory`),
      `${label} should be named, with what to do: ${refused.stderr}`
    );
    assert.equal(fs.lstatSync(at).ino, before.ino, `${label} should be left as it was`);
    assert.ok(!fs.existsSync(path.join(home, 'fresh', 'lib')), 'nothing should have been installed');
    fs.rmSync(at, { recursive: true });
  }

  // A link into the package spelled in other case is the package's own on a
  // case-insensitive file system, as macOS and Windows have by default, and
  // npm compares the two lowercased for that reason.
  fs.symlinkSync('../LIB/node_modules/Fake-Merv/merv.js', path.join(others, 'merv'));
  const cased = install(tmp, others);
  assert.equal(cased.status, 0, `a link spelled in other case should be replaced: ${cased.stdout}${cased.stderr}`);
  assert.equal(run(others), 'fake merv 2\n', 'the install over a link spelled in other case should run');

  console.log('install-bin test passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
