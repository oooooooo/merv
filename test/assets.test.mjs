import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { prepareMarkdown } from '../merv.js';
import { imageSizes, png } from './pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const merv = path.join(__dirname, '..', 'merv.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'merv-assets-'));
const srcDir = path.join(tmp, 'src');
const workdir = path.join(tmp, 'work');
fs.mkdirSync(path.join(srcDir, 'sub'), { recursive: true });
fs.mkdirSync(workdir);
fs.writeFileSync(path.join(srcDir, 'img.png'), 'png');
fs.writeFileSync(path.join(srcDir, 'chart(v2).png'), 'png');
fs.writeFileSync(path.join(srcDir, 'icon.svg'), 'svg');
// Starts with ".." but sits inside the source.
fs.writeFileSync(path.join(srcDir, '..icon.png'), 'png');
// Outside both the source and the workdir, reached by absolute path.
fs.mkdirSync(path.join(tmp, 'elsewhere'));
fs.writeFileSync(path.join(tmp, 'elsewhere', 'far.png'), 'png');
// Inside the source, but pointing out of it.
fs.symlinkSync(path.join(tmp, 'elsewhere', 'far.png'), path.join(srcDir, 'far-link.png'));
fs.writeFileSync(path.join(srcDir, 'sub', '日本語 名前.png'), 'png');
// What mermaid-cli writes for merv, in a directory of the workdir's own whose
// name a document cannot know.
fs.mkdirSync(path.join(workdir, '_diagrams-Xy12ab'));
fs.writeFileSync(path.join(workdir, '_diagrams-Xy12ab', 'out-1.svg'), 'svg');
// The document's own folder by the name that directory once had.
fs.mkdirSync(path.join(srcDir, '_diagrams'));
fs.writeFileSync(path.join(srcDir, '_diagrams', 'out-1.svg'), 'mine too');
// The document's own image, named as mermaid-cli names a diagram, and a file
// by that name where mermaid-cli used to write the diagrams.
fs.writeFileSync(path.join(srcDir, 'out-1.svg'), 'mine');
fs.writeFileSync(path.join(workdir, 'out-1.svg'), 'not mine');

const input = `# t

plain: ![a](./img.png)

nested alt: ![a [b] c](./img.png)

title: ![a](./img.png "a title")

angle brackets: ![x](<./sub/日本語 名前.png>)

percent encoded: ![x](./sub/%E6%97%A5%E6%9C%AC%E8%AA%9E%20%E5%90%8D%E5%89%8D.png)

html double: <img src="./img.png" width="100">

html single: <img src='./img.png'>

html bare: <img src=./img.png>

parentheses: ![p](./chart(v2).png)

escaped alt: ![a \\[draft b\\\\](./img.png)

fragment: ![f](./icon.svg#symbol)

query: ![q](./img.png?v=2)

absolute: ![a](${path.join(srcDir, 'img.png')})

dot-dot name: ![a](..icon.png)

absolute outside: ![a](${path.join(tmp, 'elsewhere', 'far.png')})

parent outside: ![a](../elsewhere/far.png)

encoded parent outside: ![a](..%2Felsewhere%2Ffar.png)

link outside: ![a](./far-link.png)

[far]: ../elsewhere/far.png

reference: ![r][ref]

[ref]: ./img.png

mermaid output: ![diagram](./_diagrams-Xy12ab/out-1.svg)

own diagrams folder: ![mine](./_diagrams/out-1.svg)

named like a diagram: ![mine](out-1.svg)

remote: ![u](https://example.com/x.png)

data uri: ![d](data:image/png;base64,AAAA)

missing: ![n](./nope.png)

inline code: \`![c](./img.png)\`

\`\`\`md
![fenced](./img.png)
\`\`\`

    ![indented](./img.png)

span with backticks: \`\` a \` ![b](./img.png) \`\`

span across lines: \`a
![wrapped](./img.png)\`
`;

const mdPath = path.join(workdir, 'out.md');
fs.writeFileSync(mdPath, input);

try {
  const { missing, refused } = prepareMarkdown(mdPath, srcDir, workdir);
  const md = fs.readFileSync(mdPath, 'utf8');

  // A missing image still builds, so it has to be reported; a URL, a data URI
  // and mermaid-cli's own output are not missing.
  assert.deepEqual(missing, ['./nope.png'], 'only the missing local file should be reported');
  const line = (label) => md.split('\n').find((l) => l.startsWith(label));

  // A file outside the source directory is not copied in, however it is
  // reached: a document from someone else could otherwise have any file the
  // user can read served to the page and embedded in the PDF.
  // Only a reference that reads as inside but leads out through a link says
  // where it leads; the others are plainly outside as written.
  const far = path.join(fs.realpathSync(tmp), 'elsewhere', 'far.png');
  assert.deepEqual(
    refused.filter((r) => r.link).map((r) => [r.ref, r.link]),
    [['./far-link.png', far]]
  );
  assert.deepEqual(
    refused.map((r) => r.ref).sort(),
    [
      path.join(tmp, 'elsewhere', 'far.png'),
      '../elsewhere/far.png',
      '..%2Felsewhere%2Ffar.png',
      './far-link.png',
    ].sort(),
    'every reference outside the source should be refused'
  );
  for (const label of ['absolute outside:', 'parent outside:', 'encoded parent outside:', 'link outside:']) {
    assert.doesNotMatch(line(label), /_assets\//, `${label} should not be copied`);
  }
  assert.doesNotMatch(line('[far]:'), /_assets\//, 'a reference definition outside should not be copied');

  // A root the caller adds lets the same file in. merv itself adds none, the
  // cwd included.
  const widened = path.join(workdir, 'widened.md');
  fs.writeFileSync(widened, '![a](../elsewhere/far.png)\n');
  const wide = prepareMarkdown(widened, srcDir, workdir, [srcDir, tmp]);
  assert.deepEqual(wide.refused, [], 'a file under an added root should be accepted');
  assert.match(fs.readFileSync(widened, 'utf8'), /_assets\//, 'a file under an added root should be copied');

  for (const label of [
    'plain:',
    'nested alt:',
    'title:',
    'angle brackets:',
    'percent encoded:',
    'html double:',
    'html single:',
    'html bare:',
  ]) {
    assert.match(line(label), /_assets\//, `${label} should point at a copied asset`);
  }

  assert.match(
    md.split('\n').find((l) => l.startsWith('[ref]:')),
    /_assets\//,
    'reference definitions should point at a copied asset'
  );

  for (const label of ['parentheses:', 'escaped alt:', 'fragment:', 'query:', 'absolute:', 'dot-dot name:']) {
    assert.match(line(label), /_assets\//, `${label} should point at a copied asset`);
  }
  assert.match(line('parentheses:'), /\]\(_assets\/[\w.-]+\)$/, 'the whole parenthesised path should be replaced');
  assert.match(line('fragment:'), /\.svg#symbol\)$/, 'the fragment should ride along onto the copy');
  assert.match(line('query:'), /\.png\?v=2\)$/, 'the query should ride along onto the copy');
  assert.match(line('title:'), /"a title"/, 'the title should survive the rewrite');
  assert.equal(line('mermaid output:'), 'mermaid output: ![diagram](./_diagrams-Xy12ab/out-1.svg)');
  const mineToo = line('own diagrams folder:').match(/\]\((_assets\/[\w.-]+)\)$/);
  assert.ok(mineToo, `the document's own _diagrams folder should be copied from: ${line('own diagrams folder:')}`);
  assert.equal(fs.readFileSync(path.join(workdir, mineToo[1]), 'utf8'), 'mine too');
  const mine = line('named like a diagram:').match(/\]\((_assets\/[\w.-]+-out-1\.svg)\)$/);
  assert.ok(mine, `the document's own image should be copied: ${line('named like a diagram:')}`);
  assert.equal(fs.readFileSync(path.join(workdir, mine[1]), 'utf8'), 'mine');
  assert.equal(line('remote:'), 'remote: ![u](https://example.com/x.png)');
  assert.equal(line('data uri:'), 'data uri: ![d](data:image/png;base64,AAAA)');
  assert.equal(line('missing:'), 'missing: ![n](./nope.png)');
  assert.equal(line('inline code:'), 'inline code: `![c](./img.png)`');
  assert.ok(md.includes('![fenced](./img.png)'), 'fenced code blocks should be left alone');
  // Code the old line-based scanner did not recognise as code.
  assert.ok(md.includes('    ![indented](./img.png)'), 'indented code should be left alone');
  assert.ok(md.includes('`` a ` ![b](./img.png) ``'), 'a span with a backtick inside should be left alone');
  assert.ok(md.includes('![wrapped](./img.png)`'), 'a span across lines should be left alone');

  const copied = fs.readdirSync(path.join(workdir, '_assets'));
  assert.ok(copied.length > 0, 'assets should be copied into the workdir');
  for (const name of copied) {
    assert.match(name, /^[\w.-]+$/, `copied name ${name} should need no URL escaping`);
  }
  // A fragment or query rides along on the reference but is not in the name.
  for (const ref of md.match(/_assets\/[^)>"'\s?#]+/g) ?? []) {
    assert.ok(fs.existsSync(path.join(workdir, ref)), `${ref} should exist`);
  }

  // ...and end to end, because rewriting the reference is only half the job: the
  // build ran from the workdir, so an image the rewrite missed reaches the PDF as
  // Chrome's broken-image icon and the run still exits 0.
  const doc = path.join(srcDir, 'doc.md');
  fs.writeFileSync(
    doc,
    '# Image\n\nlocal: ![pic](./sub/pic.png)\n\nlinked folder: ![up](images/up.png)\n\nin the cwd: ![up](../shared/up.png)\n'
  );
  fs.writeFileSync(path.join(srcDir, 'sub', 'pic.png'), png(23, 7));
  // A folder in the input's directory that is a link out of it is left out,
  // which vivliostyle alone does not do, so the warning says where it leads:
  // "outside" alone read as wrong for a path the user sees inside.
  fs.mkdirSync(path.join(tmp, 'shared'));
  fs.writeFileSync(path.join(tmp, 'shared', 'up.png'), png(37, 11));
  fs.symlinkSync('../shared', path.join(srcDir, 'images'));
  const pdf = path.join(tmp, 'doc.pdf');
  // Run from the directory above the input's, which holds the shared folder:
  // the cwd is no root of its own.
  const built = spawnSync(process.execPath, [merv, doc, '-o', pdf], { cwd: tmp, encoding: 'utf8' });
  assert.equal(built.status, 0, `the image build should exit 0: ${built.stdout}${built.stderr}`);
  assert.ok(
    built.stderr.includes(
      `merv: referenced file is outside ${srcDir}, so not included: images/up.png, ` +
        `a link to ${path.join(fs.realpathSync(tmp), 'shared', 'up.png')}\n`
    ),
    `the warning should name where the link leads: ${built.stderr}`
  );
  assert.ok(
    built.stderr.includes(`merv: referenced file is outside ${srcDir}, so not included: ../shared/up.png\n`),
    `a file in the cwd but outside the input's directory should be left out: ${built.stderr}`
  );

  const sizes = imageSizes(pdf);
  assert.ok(sizes.includes('23x7'), `the image should be embedded at its own size, got ${sizes}`);
  assert.ok(!sizes.includes('37x11'), `the image through the link should be left out, got ${sizes}`);

  console.log('assets test passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
