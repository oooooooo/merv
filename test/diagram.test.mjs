import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { prepareMarkdown } from '../merv.js';
import { pageCount } from './pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const merv = path.join(__dirname, '..', 'merv.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'merv-diagram-'));

try {
  // The sizing rule is aimed at the images mermaid-cli writes, and only a
  // document holding one needs it.
  const workdir = path.join(tmp, 'work');
  fs.mkdirSync(workdir);
  fs.writeFileSync(path.join(workdir, 'out-1.svg'), 'svg');
  const withDiagram = path.join(workdir, 'out.md');
  fs.writeFileSync(withDiagram, '# t\n\n![diagram](./out-1.svg)\n');
  prepareMarkdown(withDiagram, tmp, workdir);
  assert.match(
    fs.readFileSync(withDiagram, 'utf8'),
    /<style>[\s\S]*img\[src\^="\.\/out-"\][\s\S]*<\/style>\s*$/,
    'a document with a diagram should carry the sizing rule'
  );

  // accDescr and accTitle turn up as the alt text and a title, which used to
  // hide the diagram from the check.
  const titled = path.join(workdir, 'titled.md');
  fs.writeFileSync(titled, '![a [b] "c"](./titled-1.svg "My [title] \\"q\\"")\n');
  prepareMarkdown(titled, tmp, workdir);
  assert.match(fs.readFileSync(titled, 'utf8'), /max-height/, 'a titled diagram should carry the sizing rule');

  // A diagram taller than a page used to run on over two, because an image
  // cannot be split; fitted to the page area, it takes one.
  const tall = path.join(tmp, 'tall.md');
  const edges = Array.from({ length: 40 }, (_, i) => `  n${i} --> n${i + 1}`).join('\n');
  fs.writeFileSync(tall, `\`\`\`mermaid\nflowchart TD\n${edges}\n\`\`\`\n`);
  //
  // The same build carries a config naming an mmdc -o, which used to take
  // mmdc's output away from merv and fail the build. The PDF still comes from
  // merv's own run, and a second one writes what the -o asked for, named and
  // linked as mmdc alone would.
  const pdf = path.join(tmp, 'tall.pdf');
  const exported = path.join(tmp, 'keep', 'export.md');
  fs.mkdirSync(path.dirname(exported));
  // Left by an earlier export of a document with more diagrams, an hour ago.
  const stale = path.join(tmp, 'keep', 'export-3.svg');
  fs.writeFileSync(stale, 'svg');
  fs.utimesSync(stale, new Date(Date.now() - 3600 * 1000), new Date(Date.now() - 3600 * 1000));
  const config = path.join(tmp, 'merv.json');
  fs.writeFileSync(config, JSON.stringify({ mermaid: ['-o', exported] }));
  // Both streams into one file, so that the output reads in the order shown.
  const log = path.join(tmp, 'build.log');
  const fd = fs.openSync(log, 'w');
  const result = spawnSync(process.execPath, [merv, '--config', config, tall, '-o', pdf], { stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  const out = fs.readFileSync(log, 'utf8');
  assert.equal(result.status, 0, `build failed: ${out}`);
  assert.equal(pageCount(pdf), 1, 'a tall diagram should be shrunk onto one page');
  assert.match(fs.readFileSync(exported, 'utf8'), /!\[[^\]]*\]\(\.\/export-1\.svg\)/, 'the export should link its diagram');
  assert.ok(fs.existsSync(path.join(tmp, 'keep', 'export-1.svg')), 'the diagram should be exported beside it');
  // What the user is told to do about it: after vivliostyle's own output, so
  // that it is not scrolled away, and without the note for a failed build.
  assert.match(out, /export\.md is not beside the input/, 'a Markdown export elsewhere');
  assert.match(out, /did not write: export-3\.svg; delete them if unused/, 'a stale diagram should be named');
  assert.ok(out.lastIndexOf('Built successfully') < out.indexOf('merv: '), 'the advice should follow the build');
  assert.doesNotMatch(out, /may be updated, but/, 'a successful build is not a failed one');

  // A build that fails after the export has written says so: the export and
  // the PDF left as it was may no longer go together. An unknown log level
  // stops vivliostyle before it starts a browser.
  fs.writeFileSync(config, JSON.stringify({ mermaid: ['-o', exported], vivliostyle: ['--log-level', 'nope'] }));
  const failed = spawnSync(process.execPath, [merv, '--config', config, tall, '-o', pdf], { encoding: 'utf8' });
  assert.notEqual(failed.status, 0, 'an unknown log level should fail the build');
  assert.match(failed.stderr, /export in .*keep may be updated, but .* is not; fix the error above and run merv again/, 'a failed build should point at the export');

  console.log('diagram test passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
