import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  checkMermaidExport,
  mermaidExportNotes,
  mermaidExportTarget,
  mermaidPaths,
  resolvePathArgs,
  staleDiagrams,
  themeArgs,
} from '../merv.js';
import { pageCount } from './pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const merv = path.join(__dirname, '..', 'merv.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'merv-paths-'));

try {
  const workdir = path.join(tmp, 'work');
  fs.mkdirSync(workdir);
  fs.writeFileSync(path.join(tmp, 'a.css'), 'a');
  fs.writeFileSync(path.join(tmp, 'b.css'), 'b');
  fs.writeFileSync(path.join(tmp, 'browser'), '');
  fs.mkdirSync(path.join(tmp, 'dir-theme'));
  const resolve = (tokens) => resolvePathArgs(tokens, tmp, workdir);
  const inWorkdir = (p, contents) =>
    p.startsWith(workdir + path.sep) && fs.readFileSync(p, 'utf8') === contents;

  // A stylesheet is copied into the workdir, since vivliostyle's server is
  // rooted there; -T takes several values.
  const served = resolve(['-T', './a.css', 'b.css', '--style', 'a.css', '--user-style=./b.css']);
  assert.equal(served[0], '-T');
  assert.ok(inWorkdir(served[1], 'a') && inWorkdir(served[2], 'b'), `-T files should be copied: ${served}`);
  assert.ok(inWorkdir(served[4], 'a'), `--style should be copied: ${served}`);
  assert.match(served[5], /^--user-style=/);
  assert.ok(inWorkdir(served[5].slice('--user-style='.length), 'b'), `--user-style= should be copied: ${served}`);

  // A directory theme vivliostyle installs itself, and a file it opens rather
  // than serves, only need to be found from the workdir.
  assert.deepEqual(
    resolve(['-T', './dir-theme', '--executable-browser', 'browser']),
    ['-T', path.join(tmp, 'dir-theme'), '--executable-browser', path.join(tmp, 'browser')]
  );

  // The same options take package names and URLs, which must pass as written,
  // and a value for any other option is not a path at all.
  assert.deepEqual(
    resolve(['-T', '@vivliostyle/theme-slide', '--style', 'https://example.com/a.css', '--title', 'a.css']),
    ['-T', '@vivliostyle/theme-slide', '--style', 'https://example.com/a.css', '--title', 'a.css']
  );
  // A theme written as a package name stays one even when the cwd holds a
  // directory by that name: a cloned repository could otherwise replace merv's
  // default theme without the user asking for any theme at all.
  fs.mkdirSync(path.join(tmp, '@vivliostyle', 'theme-techbook'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'bare-theme'));
  assert.deepEqual(
    resolve(['-T', '@vivliostyle/theme-techbook', 'bare-theme']),
    ['-T', '@vivliostyle/theme-techbook', 'bare-theme'],
    'a package-shaped theme should not be taken for a local directory'
  );
  // --theme is variadic, so a config's -T used to be applied on top of merv's
  // default rather than in its place. merv drops its own -T when the config
  // names a theme in any spelling commander accepts, and keeps it when a
  // theme-like token is only another option's value.
  assert.deepEqual(themeArgs('dflt', []), ['-T', 'dflt']);
  for (const tokens of [
    ['-T', './b.css'],
    ['--theme', 'x'],
    ['--theme=x'],
    ['-T./b.css'],
    ['-p', '-T', 'x'],
    ['-m-theme=x'],
  ]) {
    assert.deepEqual(themeArgs('dflt', tokens), [], `a config with ${tokens.join(' ')} should replace the theme`);
  }
  for (const tokens of [['--title', '-T'], ['-m-title', '--theme=./b.css']]) {
    assert.deepEqual(themeArgs('dflt', tokens), ['-T', 'dflt'], `${tokens.join(' ')} names a title, not a theme`);
  }

  // A config's mmdc -o and -a decide whether merv runs mmdc a second time, so
  // they are found in every spelling mmdc accepts, and not as another value.
  for (const tokens of [['-o', 'x.md'], ['--output=x.md'], ['-ox.md'], ['-qo', 'x.md'], ['--iconPacks', 'a', '-o', 'x.md']]) {
    assert.equal(mermaidPaths(tokens).output, 'x.md', `${tokens.join(' ')} should name an output`);
  }
  assert.equal(mermaidPaths(['-a', 'arts']).artefacts, 'arts');
  assert.equal(mermaidPaths(['-b', '-o', '-t', 'dark']).output, undefined, 'a background of "-o" is not an output');
  assert.throws(() => mermaidPaths(['-t']), /could not read the mermaid arguments/);

  // The second mmdc run must not overwrite the input or the PDF, through the
  // -o or through a diagram mmdc names after it, and cannot follow a "--".
  const doc = path.join(tmp, 'doc.md');
  const check = (tokens, pdf = path.join(tmp, 'doc.pdf')) =>
    checkMermaidExport(mermaidPaths(tokens), tokens, { input: doc, pdf });
  check(['-t', 'dark']);
  check(['-o', path.join(tmp, 'export.md')]);
  assert.throws(() => check(['-o', doc]), /would overwrite/, 'an -o onto the input');
  // With Markdown in, an image -o is only a template: mmdc writes doc-1.pdf
  // and so on, never doc.pdf itself.
  check(['-o', path.join(tmp, 'doc.pdf')]);
  assert.throws(
    () => check(['-o', path.join(tmp, 'export.md'), '-e', 'pdf'], path.join(tmp, 'export-1.pdf')),
    /would overwrite/,
    'a diagram named onto the PDF'
  );
  check(['-o', path.join(tmp, 'export.md')], path.join(tmp, 'export-1.pdf'));
  assert.throws(() => check(['-o', 'x.md', '--']), /"--"/, 'a "--" after an -o');
  assert.throws(() => check(['-o', '']), /is empty/);
  assert.throws(() => check(['-o', path.join(tmp, 'r.md')], path.join(tmp, 'r.md')), /would overwrite/, 'a PDF named .md');
  // A backslash is part of a name on POSIX, as it is to mmdc there.
  if (path.sep === '/') {
    assert.throws(() => check(['-o', path.join(tmp, 'a\\b.pdf')], path.join(tmp, 'a\\b-1.pdf')), /would overwrite/);
  }
  // mmdc ignores an empty -a, and an -o of ".pdf" names its diagrams "-1.pdf".
  assert.throws(
    () => check(['-o', path.join(tmp, 'export.md'), '-a', '', '-e', 'pdf'], path.join(tmp, 'export-1.pdf')),
    /would overwrite/,
    'an empty -a leaves the diagrams beside the -o'
  );
  assert.throws(() => check(['-o', path.join(tmp, '.pdf')], path.join(tmp, '-1.pdf')), /would overwrite/);
  // mmdc stops on an -o into a missing directory with a bare message; merv
  // says what to do first, unless -a, which mmdc creates, makes it.
  assert.throws(() => check(['-o', path.join(tmp, 'nodir', 'x.md')]), /needs .*nodir: create it/);
  check(['-o', path.join(tmp, 'made', 'x.md'), '-a', path.join(tmp, 'made', 'arts')]);

  // Where the export lands, and the advice that goes with it, are what the
  // user sees of it: worded as what to do, and only when it applies.
  const target = mermaidExportTarget(mermaidPaths(['-o', path.join(tmp, 'keep', 'x.md')]), doc);
  assert.deepEqual(target, {
    out: path.join(tmp, 'keep', 'x.md'),
    dir: path.join(tmp, 'keep'),
    name: 'x',
    ext: '.svg',
    markdown: true,
  });
  assert.equal(mermaidExportTarget({}, doc).out, `${doc}.svg`, "mmdc's default -o");
  assert.equal(mermaidExportTarget({ outputFormat: 'png' }, doc).out, `${doc}.png`, "mmdc's default -o for -e png");
  assert.equal(mermaidExportTarget({ output: 'x.png', outputFormat: 'svg' }, doc).ext, '.png', "the -o's extension wins");
  const notes = (configPath, srcDir = tmp) => mermaidExportNotes(target, { srcDir, configPath });
  assert.match(notes(path.join(os.homedir(), 'merv.json')).join('\n'), /every document.*overwrite each other; move .* project's merv\.json/);
  assert.deepEqual(notes(path.join(process.cwd(), 'merv.json'), path.join(tmp, 'keep')), [], 'nothing to say');
  assert.match(notes(null).join('\n'), /not beside the input.*set the mermaid -o to a path in/);
  // An earlier export's files are told apart by being older than this one,
  // whatever their number or format; other names and directories are not.
  fs.mkdirSync(path.join(tmp, 'keep'));
  fs.mkdirSync(path.join(tmp, 'keep', 'x-4.svg'));
  const hourAgo = new Date(Date.now() - 3600 * 1000);
  for (const name of ['x-1.svg', 'x-2.svg', 'x-10.png', 'y-9.svg', 'x.md', 'x-3.txt', 'x-1.png']) {
    fs.writeFileSync(path.join(tmp, 'keep', name), '');
    if (name !== 'x-1.png') fs.utimesSync(path.join(tmp, 'keep', name), hourAgo, hourAgo);
  }
  assert.deepEqual(staleDiagrams(target, Date.now()), ['x-1.svg', 'x-10.png', 'x-2.svg']);
  assert.equal(resolve(['--style', 'a.css', 'a.css'])[2], 'a.css', '--style takes one value only');
  assert.equal(resolve(['--title', '--style=a.css'])[1], '--style=a.css', 'a title is not a stylesheet');
  const joined = resolve(['-T./a.css'])[0];
  assert.ok(joined.startsWith('-T') && inWorkdir(joined.slice(2), 'a'), `-T joined to its value should be copied: ${joined}`);

  // A config's -o names a file still to be written, so it is resolved even
  // though nothing is there yet; -f after it is left alone.
  assert.deepEqual(resolve(['-o', 'extra.pdf', '-f', 'pdf', '--output=web']), [
    '-o',
    path.join(tmp, 'extra.pdf'),
    '-f',
    'pdf',
    `--output=${path.join(tmp, 'web')}`,
  ]);

  // End to end: vivliostyle runs from the workdir, where "./theme.css" used to
  // name nothing and the build stopped with "Could not determine the package
  // name" -- and an absolute path built fine with the theme silently missing,
  // its server answering 404. The theme starts every heading on a new page, so
  // the page count shows it applied, which the exit status could not.
  fs.writeFileSync(path.join(tmp, 'theme.css'), 'h1 { break-before: page; }\n');
  fs.writeFileSync(path.join(tmp, 'doc.md'), 'intro\n\n# one\n\n# two\n');
  const result = spawnSync(process.execPath, [merv, 'doc.md', '-T', './theme.css', '-o', 'doc.pdf'], {
    cwd: tmp,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `a relative theme should build: ${result.stdout}${result.stderr}`);
  assert.equal(pageCount(path.join(tmp, 'doc.pdf')), 3, 'the relative theme should be applied');

  // A document must not pick its own theme. vivliostyle reads vfm.theme from
  // frontmatter only for entries listed in a vivliostyle config, not for the
  // single input merv passes; were a vivliostyle update to start honouring it
  // there, a document converted from someone else could choose a package for
  // vivliostyle to install, overriding -T. The same theme that gave 3 pages
  // above has to leave this at 1.
  fs.writeFileSync(
    path.join(tmp, 'themed.md'),
    `---\nvfm:\n  theme: ${JSON.stringify(path.join(tmp, 'theme.css'))}\n---\n\nintro\n\n# one\n\n# two\n`
  );
  const themed = spawnSync(process.execPath, [merv, '--no-config', 'themed.md', '-o', 'themed.pdf'], {
    cwd: tmp,
    encoding: 'utf8',
  });
  assert.equal(themed.status, 0, `a document naming a theme should build: ${themed.stdout}${themed.stderr}`);
  assert.equal(pageCount(path.join(tmp, 'themed.pdf')), 1, "the document's own theme should be ignored");

  console.log('paths test passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
