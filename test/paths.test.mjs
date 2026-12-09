import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  checkMermaidExport,
  diagramSnapshot,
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
  // What vivliostyle itself takes for a directory rather than a package name
  // is one, written with "./" or not; run from the workdir, vivliostyle would
  // look for it there and stop with "Could not determine the package name".
  fs.mkdirSync(path.join(tmp, 'sub', 'nested-theme'), { recursive: true });
  fs.mkdirSync(path.join(tmp, '.dot-theme'));
  fs.mkdirSync(path.join(tmp, 'user', 'repo'), { recursive: true });
  assert.deepEqual(resolve(['-T', 'sub/nested-theme', 'bare-theme/', '.dot-theme', 'user/repo']), [
    '-T',
    path.join(tmp, 'sub', 'nested-theme'),
    path.join(tmp, 'bare-theme'),
    path.join(tmp, '.dot-theme'),
    path.join(tmp, 'user', 'repo'),
  ]);
  // A package with a version stays a package, and a value npm cannot read at
  // all is left for vivliostyle to report.
  assert.deepEqual(resolve(['-T', 'bare-theme@1.0.0', 'a\\b']), ['-T', 'bare-theme@1.0.0', 'a\\b']);
  // A stylesheet is one only as vivliostyle tells it: a file whose name ends
  // in ".css", in lower case. A directory so named, or "UP.CSS", is a package.
  fs.mkdirSync(path.join(tmp, 'dir.css'));
  fs.writeFileSync(path.join(tmp, 'UP.CSS'), 'up');
  assert.deepEqual(resolve(['-T', 'dir.css', 'UP.CSS']), ['-T', 'dir.css', 'UP.CSS']);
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
  // -e pdf makes merv turn its own diagrams back to SVG, in any spelling.
  for (const tokens of [['-e', 'pdf'], ['--outputFormat=pdf'], ['-epdf'], ['-qe', 'pdf']]) {
    assert.equal(mermaidPaths(tokens).outputFormat, 'pdf', `${tokens.join(' ')} should name the format`);
  }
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
  // The same file under another name is the same file to overwrite: a link to
  // the input, or a link to the PDF.
  fs.writeFileSync(doc, '');
  fs.symlinkSync(doc, path.join(tmp, 'alias.md'));
  assert.throws(() => check(['-o', path.join(tmp, 'alias.md')]), /would overwrite/, 'an -o linked to the input');
  fs.writeFileSync(path.join(tmp, 'built.pdf'), '');
  fs.symlinkSync(path.join(tmp, 'built.pdf'), path.join(tmp, 'pdf-alias.md'));
  assert.throws(
    () => check(['-o', path.join(tmp, 'pdf-alias.md')], path.join(tmp, 'built.pdf')),
    /would overwrite/,
    'an -o linked to the PDF'
  );
  fs.linkSync(path.join(tmp, 'built.pdf'), path.join(tmp, 'pdf-hardlink.md'));
  assert.throws(
    () => check(['-o', path.join(tmp, 'pdf-hardlink.md')], path.join(tmp, 'built.pdf')),
    /would overwrite/,
    'an -o hard-linked to the PDF'
  );
  // An -o still to be written is no file yet, and a link that leads nowhere
  // is not the input.
  fs.symlinkSync(path.join(tmp, 'nowhere.md'), path.join(tmp, 'dangling.md'));
  check(['-o', path.join(tmp, 'dangling.md')]);
  // From the command line: the input used to come back with its mermaid
  // source replaced by a link to the exported diagram, and merv exiting 0.
  const linked = path.join(tmp, 'linked');
  fs.mkdirSync(linked);
  const source = '```mermaid\nflowchart LR\n  A --> B\n```\n';
  fs.writeFileSync(path.join(linked, 'doc.md'), source);
  fs.symlinkSync('doc.md', path.join(linked, 'alias.md'));
  fs.writeFileSync(path.join(linked, 'merv.json'), JSON.stringify({ mermaid: ['-o', 'alias.md'] }));
  const aliased = spawnSync(process.execPath, [merv, 'doc.md'], { cwd: linked, encoding: 'utf8' });
  assert.equal(aliased.status, 1, `an -o linked to the input should be refused: ${aliased.stderr}`);
  assert.match(aliased.stderr, /^merv: the config's mermaid -o .*alias\.md would overwrite the input or the PDF$/m);
  assert.equal(fs.readFileSync(path.join(linked, 'doc.md'), 'utf8'), source, 'the input should be left as it was');
  fs.writeFileSync(path.join(linked, 'doc.pdf'), 'previous');
  fs.linkSync(path.join(linked, 'doc.pdf'), path.join(linked, 'pdf.md'));
  fs.writeFileSync(path.join(linked, 'merv.json'), JSON.stringify({ mermaid: ['-o', 'pdf.md'] }));
  const ontoPdf = spawnSync(process.execPath, [merv, 'doc.md'], { cwd: linked, encoding: 'utf8' });
  assert.equal(ontoPdf.status, 1, `an -o that is the PDF under another name should be refused: ${ontoPdf.stderr}`);
  assert.equal(fs.readFileSync(path.join(linked, 'doc.pdf'), 'utf8'), 'previous', 'the PDF should be left as it was');
  // Nor through a diagram the export writes, where a file by that name is the
  // PDF or the input under another name: mmdc writes through the link.
  for (const [label, target, ext] of [
    ['the PDF', 'doc.pdf', 'svg'],
    ['the input', 'doc.md', 'png'],
  ]) {
    const figure = path.join(linked, `fig-1.${ext}`);
    fs.linkSync(path.join(linked, target), figure);
    fs.writeFileSync(path.join(linked, 'merv.json'), JSON.stringify({ mermaid: ['-o', 'fig.md', '-e', ext] }));
    const before = fs.readFileSync(path.join(linked, target), 'utf8');
    const through = spawnSync(process.execPath, [merv, 'doc.md'], { cwd: linked, encoding: 'utf8' });
    assert.equal(through.status, 1, `a diagram that is ${label} under another name should be refused: ${through.stderr}`);
    assert.match(through.stderr, /^merv: a diagram the config's mermaid -o or -a exports would overwrite /m);
    assert.equal(fs.readFileSync(path.join(linked, target), 'utf8'), before, `${label} should be left as it was`);
    assert.ok(!fs.existsSync(path.join(linked, 'fig.md')), 'nothing should have been exported');
    fs.rmSync(figure);
  }
  // In every way an export names its diagrams, by any link, at any number;
  // but not a file by a diagram's name in a format this export does not write.
  const aliases = path.join(tmp, 'aliases');
  fs.mkdirSync(path.join(aliases, 'figs'), { recursive: true });
  const aliasPdf = path.join(aliases, 'doc.pdf');
  fs.writeFileSync(aliasPdf, '');
  const aliasCheck = (tokens) => checkMermaidExport(mermaidPaths(tokens), tokens, { input: doc, pdf: aliasPdf });
  for (const [label, name, link, tokens] of [
    ['a symbolic link under -a', 'figs/doc.md-1.svg', fs.symlinkSync, ['-a', path.join(aliases, 'figs')]],
    ['an image -o', 'fig-1.png', fs.linkSync, ['-o', path.join(aliases, 'fig.png')]],
    ['a later diagram', 'fig-2.svg', fs.linkSync, ['-o', path.join(aliases, 'fig.md')]],
  ]) {
    link(aliasPdf, path.join(aliases, name));
    assert.throws(() => aliasCheck(tokens), /a diagram .* would overwrite .*doc\.pdf$/, label);
    fs.rmSync(path.join(aliases, name));
  }
  fs.linkSync(doc, path.join(aliases, 'fig-1.png'));
  assert.throws(() => aliasCheck(['-o', path.join(aliases, 'fig.png')]), /would overwrite .*doc\.md$/, 'the input');
  fs.rmSync(path.join(aliases, 'fig-1.png'));
  fs.linkSync(aliasPdf, path.join(aliases, 'fig-1.png'));
  aliasCheck(['-o', path.join(aliases, 'fig.md'), '-e', 'svg']);
  // A directory the user may write into but not list is no reason to refuse:
  // mmdc writes there by name.
  const dropbox = path.join(aliases, 'dropbox');
  fs.mkdirSync(dropbox, { mode: 0o333 });
  try {
    aliasCheck(['-o', path.join(dropbox, 'fig.png')]);
  } finally {
    fs.chmodSync(dropbox, 0o755);
  }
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
  // merv adds -e svg after the config's tokens for -e pdf, which a "--"
  // would turn into stray arguments too.
  assert.throws(() => check(['-e', 'pdf', '--']), /"--"/, 'a "--" after -e pdf');
  check(['-e', 'png', '--']);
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
  // An earlier export's files are the numbered run mmdc wrote, from 1 up, in
  // any format, that this export left untouched. Not merv's own PDF, not a
  // file that only happens to end in a number, and not one this export wrote,
  // even with a time from a file server whose clock is behind.
  fs.mkdirSync(path.join(tmp, 'keep'));
  fs.mkdirSync(path.join(tmp, 'keep', 'x-4.svg'));
  const keep = (name) => path.join(tmp, 'keep', name);
  const hoursAgo = (n) => new Date(Date.now() - n * 3600 * 1000);
  const earlier = ['x-1.svg', 'x-2.svg', 'x-3.svg', 'x-1.png', 'x-2.png', 'x-10.png', 'x-1.pdf', 'x-2.pdf'];
  for (const name of [...earlier, 'x-2024.pdf', 'y-9.svg', 'x.md', 'x-3.txt']) {
    fs.writeFileSync(keep(name), '');
    fs.utimesSync(keep(name), hoursAgo(1), hoursAgo(1));
  }
  const before = diagramSnapshot(target);
  fs.writeFileSync(keep('x-1.svg'), 'new');
  fs.utimesSync(keep('x-1.svg'), hoursAgo(2), hoursAgo(2));
  fs.writeFileSync(keep('x-2.svg'), 'new');
  // Written as a new file, with the time and size the old one had.
  fs.writeFileSync(keep('x-3.svg.new'), '');
  fs.utimesSync(keep('x-3.svg.new'), hoursAgo(1), hoursAgo(1));
  fs.renameSync(keep('x-3.svg.new'), keep('x-3.svg'));
  // Not there before, whatever its time says.
  fs.writeFileSync(keep('x-3.png'), '');
  fs.utimesSync(keep('x-3.png'), hoursAgo(3), hoursAgo(3));
  assert.deepEqual(staleDiagrams(target, before, keep('x-2.pdf')), ['x-1.pdf', 'x-1.png', 'x-2.png']);
  assert.deepEqual(staleDiagrams(mermaidExportTarget({ output: path.join(tmp, 'gone', 'x.md') }, doc), {}, ''), []);
  // mmdc writes no diagram 0 and no leading zeros; and merv's own PDF does
  // not start a run that a file of the user's would continue.
  const other = mermaidExportTarget(mermaidPaths(['-o', path.join(tmp, 'other', 'y.md')]), doc);
  fs.mkdirSync(path.join(tmp, 'other'));
  for (const name of ['y-0.svg', 'y-01.svg', 'y-1.pdf', 'y-2.pdf']) {
    fs.writeFileSync(path.join(tmp, 'other', name), '');
    fs.utimesSync(path.join(tmp, 'other', name), hoursAgo(1), hoursAgo(1));
  }
  const otherBefore = diagramSnapshot(other);
  assert.deepEqual(staleDiagrams(other, otherBefore, path.join(tmp, 'other', 'y-1.pdf')), []);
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

  // A theme directory written without "./" is one to vivliostyle as well, and
  // used to stop the build the same way.
  const themeDir = path.join(tmp, 'themes-here', 'page-per-heading');
  fs.mkdirSync(themeDir, { recursive: true });
  fs.writeFileSync(path.join(themeDir, 'package.json'), JSON.stringify({ name: 'page-per-heading', style: 'theme.css' }));
  fs.copyFileSync(path.join(tmp, 'theme.css'), path.join(themeDir, 'theme.css'));
  const bare = spawnSync(
    process.execPath,
    [merv, '--no-config', 'doc.md', '-T', 'themes-here/page-per-heading', '-o', 'bare.pdf'],
    { cwd: tmp, encoding: 'utf8' }
  );
  assert.equal(bare.status, 0, `a theme directory without "./" should build: ${bare.stdout}${bare.stderr}`);
  assert.equal(pageCount(path.join(tmp, 'bare.pdf')), 3, 'the theme directory should be applied');

  // A document must not pick its own theme. vivliostyle reads vfm.theme from
  // frontmatter only for entries listed in a vivliostyle config, not for the
  // single input merv passes; were a vivliostyle update to start honouring it
  // there, a document converted from someone else could choose a package for
  // vivliostyle to install, overriding -T. The same theme that gave 3 pages
  // above has to leave this at 1. It is named relative to the document, as
  // vivliostyle reads it: honoured, it would be looked for beside the copy in
  // the workdir, find nothing and stop the build. An absolute path would not
  // show it, since one outside the workdir is a 404 to vivliostyle's server
  // and leaves the page count at 1 whether honoured or not.
  fs.writeFileSync(path.join(tmp, 'themed.md'), '---\nvfm:\n  theme: ./theme.css\n---\n\nintro\n\n# one\n\n# two\n');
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
