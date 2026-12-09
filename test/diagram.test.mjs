import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { prepareMarkdown } from '../merv.js';
import { imageBounds, imageSizes, pageCount, png } from './pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const merv = path.join(__dirname, '..', 'merv.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'merv-diagram-'));
// The default theme leaves margins well over 36pt, which a fitted diagram stays
// inside and one drawn at full size runs through. A PDF without the diagram has
// nothing to measure, and fails.
const assertInsideMargins = async (pdf, what) => {
  const pages = (await imageBounds(pdf)).filter(({ images }) => images);
  assert.ok(pages.length > 0, `${what} should be drawn: ${pdf} has no images`);
  const margin = 36;
  for (const { page, images } of pages) {
    assert.ok(
      images.top >= page.top + margin && images.bottom <= page.bottom - margin,
      `${what} should be drawn inside the page's margins: images ${JSON.stringify(images)} on page ${JSON.stringify(page)}`
    );
  }
};

try {
  // The sizing rule is aimed at the images mermaid-cli writes, and only a
  // document holding one needs it.
  const workdir = path.join(tmp, 'work');
  fs.mkdirSync(path.join(workdir, '_diagrams-Ab3xyz'), { recursive: true });
  fs.writeFileSync(path.join(workdir, '_diagrams-Ab3xyz', 'out-1.svg'), 'svg');
  fs.writeFileSync(path.join(workdir, '_diagrams-Ab3xyz', 'titled-1.svg'), 'svg');
  const withDiagram = path.join(workdir, 'out.md');
  fs.writeFileSync(withDiagram, '# t\n\n![diagram](./_diagrams-Ab3xyz/out-1.svg)\n');
  prepareMarkdown(withDiagram, tmp, workdir);
  assert.match(
    fs.readFileSync(withDiagram, 'utf8'),
    /<style>[\s\S]*img\[src\^="\.\/_diagrams-Ab3xyz\/"\][\s\S]*<\/style>\s*$/,
    'a document with a diagram should carry the sizing rule'
  );
  // Only a diagram the document shows: one quoted in code is not.
  const quoted = path.join(workdir, 'quoted.md');
  fs.writeFileSync(quoted, '```md\n![diagram](./_diagrams-Ab3xyz/out-1.svg)\n```\n');
  prepareMarkdown(quoted, tmp, workdir);
  assert.doesNotMatch(fs.readFileSync(quoted, 'utf8'), /<style>/, 'a diagram quoted in code should not be sized');
  // An image of the document's own is not a diagram, even named like one.
  fs.writeFileSync(path.join(tmp, 'plain-1.svg'), 'svg');
  const plain = path.join(workdir, 'plain.md');
  fs.writeFileSync(plain, '![mine](./plain-1.svg)\n');
  prepareMarkdown(plain, tmp, workdir);
  assert.doesNotMatch(fs.readFileSync(plain, 'utf8'), /<style>/, "the document's own image should not be sized");

  // accDescr and accTitle turn up as the alt text and a title, which used to
  // hide the diagram from the check. mmdc escapes the brackets in the alt
  // text, unbalanced ones included.
  for (const alt of ['a \\[b\\] "c"', 'a \\[draft', 'a\\]b \\\\']) {
    const titled = path.join(workdir, 'titled.md');
    fs.writeFileSync(titled, `![${alt}](./_diagrams-Ab3xyz/titled-1.svg "My [title] \\"q\\"")\n`);
    prepareMarkdown(titled, tmp, workdir);
    assert.match(fs.readFileSync(titled, 'utf8'), /max-height/, `a diagram with alt ${alt} should carry the sizing rule`);
  }

  // A diagram taller than a page was drawn at full size, from the top margin
  // past the foot of the page, as an image cannot be split; fitted to the page
  // area, it stays inside the margins. Still one page either way, so the page
  // count alone does not show it.
  const tall = path.join(tmp, 'tall.md');
  const edges = Array.from({ length: 40 }, (_, i) => `  n${i} --> n${i + 1}`).join('\n');
  fs.writeFileSync(tall, `\`\`\`mermaid\nflowchart TD\n${edges}\n\`\`\`\n`);
  //
  // The same build carries a config naming an mmdc -o, which used to take
  // mmdc's output away from merv and fail the build. The PDF still comes from
  // merv's own run, and a second one writes what the -o asked for, named and
  // linked as mmdc alone would.
  // The PDF goes beside the export, under a name like a diagram's, as one
  // the user once had listed among the stale diagrams to delete.
  const pdf = path.join(tmp, 'keep', 'export-1.pdf');
  const exported = path.join(tmp, 'keep', 'export.md');
  fs.mkdirSync(path.dirname(exported));
  // Left an hour ago by an earlier export of a document with three diagrams,
  // and by the build that wrote the PDF; and files of the user's own, which
  // mmdc would never have named so.
  const left = ['export-1.svg', 'export-2.svg', 'export-3.svg', 'export-1.pdf'];
  for (const name of [...left, 'export-2.pdf', 'export-2024.pdf', 'export-0.svg', 'export-01.svg']) {
    fs.writeFileSync(path.join(tmp, 'keep', name), 'old');
    fs.utimesSync(path.join(tmp, 'keep', name), new Date(Date.now() - 3600 * 1000), new Date(Date.now() - 3600 * 1000));
  }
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
  await assertInsideMargins(pdf, 'a tall diagram');
  // The same diagram described with brackets and a backslash, which mmdc
  // escapes in the alt text, used to be left unsized: drawn at full size and
  // cut off at the page, though still on one page.
  const described = path.join(tmp, 'described.md');
  const describedPdf = path.join(tmp, 'described.pdf');
  fs.writeFileSync(described, `\`\`\`mermaid\nflowchart TD\n  accDescr: a ]b [draft \\ note\n${edges}\n\`\`\`\n`);
  const describedRun = spawnSync(process.execPath, [merv, '--no-config', described], { encoding: 'utf8' });
  assert.equal(describedRun.status, 0, `the build should exit 0: ${describedRun.stderr}`);
  assert.deepEqual(
    imageSizes(describedPdf),
    imageSizes(pdf),
    'a described diagram should be drawn at the size of the same diagram undescribed'
  );
  await assertInsideMargins(describedPdf, 'a described diagram');
  assert.match(fs.readFileSync(exported, 'utf8'), /\]\(\.\/export-1\.svg\)/, 'the export should link its diagram');
  assert.ok(fs.existsSync(path.join(tmp, 'keep', 'export-1.svg')), 'the diagram should be exported beside it');
  // What the user is told to do about it: after vivliostyle's own output, so
  // that it is not scrolled away, and without the note for a failed build.
  assert.match(out, /export\.md is not beside the input/, 'a Markdown export elsewhere');
  assert.match(
    out,
    /did not write: export-2\.svg, export-3\.svg; delete them if unused/,
    'the stale diagrams, and only those, should be named'
  );
  assert.ok(out.lastIndexOf('Built successfully') < out.indexOf('merv: '), 'the advice should follow the build');
  assert.doesNotMatch(out, /may be updated, but/, 'a successful build is not a failed one');

  // A build that fails after the export has written says so: the export and
  // the PDF left as it was may no longer go together. An unknown log level
  // stops vivliostyle before it starts a browser.
  fs.writeFileSync(config, JSON.stringify({ mermaid: ['-o', exported], vivliostyle: ['--log-level', 'nope'] }));
  const failed = spawnSync(process.execPath, [merv, '--config', config, tall, '-o', pdf], { encoding: 'utf8' });
  assert.notEqual(failed.status, 0, 'an unknown log level should fail the build');
  assert.match(failed.stderr, /export in .*keep may be updated, but .* is not; fix the error above and run merv again/, 'a failed build should point at the export');

  // An image of the document's own, named as mmdc names a diagram, used to be
  // shadowed by the diagram: chapter.md's chapter-1.png was taken for the one
  // mmdc wrote, so the image never reached the PDF.
  const own = path.join(tmp, 'own');
  fs.mkdirSync(own);
  // Nor may a folder of the document's own that is named like the directory
  // merv has mmdc write into.
  fs.writeFileSync(
    path.join(own, 'chapter.md'),
    '```mermaid\nflowchart LR\n  A --> B\n```\n\n![mine](chapter-1.png)\n\n![mine too](_diagrams/chapter-1.png)\n'
  );
  fs.writeFileSync(path.join(own, 'chapter-1.png'), png(23, 7));
  fs.mkdirSync(path.join(own, '_diagrams'));
  fs.writeFileSync(path.join(own, '_diagrams', 'chapter-1.png'), png(29, 5));
  fs.writeFileSync(path.join(own, 'merv.json'), JSON.stringify({ mermaid: ['-e', 'png'] }));
  const shadowed = spawnSync(process.execPath, [merv, 'chapter.md'], { cwd: own, encoding: 'utf8' });
  assert.equal(shadowed.status, 0, `the build should exit 0: ${shadowed.stdout}${shadowed.stderr}`);
  const ownSizes = imageSizes(path.join(own, 'chapter.pdf'));
  assert.ok(ownSizes.includes('23x7'), `the document's own image should be embedded, got ${ownSizes}`);
  assert.ok(ownSizes.includes('29x5'), `the image in the document's _diagrams should be embedded, got ${ownSizes}`);
  assert.ok(ownSizes.some((size) => size !== '23x7' && size !== '29x5'), `the diagram should be embedded as well, got ${ownSizes}`);
  assert.ok(!ownSizes.includes('14x16'), `no image should be a broken-image icon, got ${ownSizes}`);

  // Exporting the diagrams as PDF used to make the PDF's own diagrams PDF
  // files too, which an <img> cannot show: Chrome's 14x16 broken-image icon,
  // with merv exiting 0. The export still comes out as asked.
  const asPdf = path.join(tmp, 'as-pdf');
  fs.mkdirSync(asPdf);
  fs.writeFileSync(path.join(asPdf, 'doc.md'), '```mermaid\nflowchart LR\n  A --> B\n```\n');
  fs.writeFileSync(path.join(asPdf, 'merv.json'), JSON.stringify({ mermaid: ['-a', 'figs', '-e', 'pdf'] }));
  const exportedPdf = spawnSync(process.execPath, [merv, 'doc.md'], { cwd: asPdf, encoding: 'utf8' });
  assert.equal(exportedPdf.status, 0, `the build should exit 0: ${exportedPdf.stdout}${exportedPdf.stderr}`);
  const pdfSizes = imageSizes(path.join(asPdf, 'doc.pdf'));
  // In the PDF the diagram turns up as raster images, which a page without
  // one has none of.
  assert.ok(!pdfSizes.includes('14x16'), `the diagram came out as a broken-image icon: ${pdfSizes}`);
  assert.ok(pdfSizes.length > 0, 'the diagram should be drawn');
  const figure = path.join(asPdf, 'figs', 'doc.md-1.pdf');
  assert.equal(fs.readFileSync(figure).subarray(0, 5).toString(), '%PDF-', 'the diagram should be exported as PDF');

  console.log('diagram test passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
