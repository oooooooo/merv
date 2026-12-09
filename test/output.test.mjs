import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkConfigOutputs, commitPdf, outputPath, vivliostyleOutputs, workName } from '../merv.js';

const merv = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'merv.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'merv-output-'));
const at = (name) => path.join(tmp, name);
const pdf = '%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n';

try {
  // An earlier PDF at the target is what the user has until a new one is known
  // to be whole, so every rejected build has to leave it byte for byte.
  const target = at('doc.pdf');
  fs.writeFileSync(target, 'previous');
  for (const [label, contents] of [
    ['a missing PDF', null],
    ['an empty file', ''],
    ['a file without a PDF header', 'not a pdf %%EOF\n'],
    ['a truncated PDF', '%PDF-1.7\n1 0 obj\n<<'],
  ]) {
    const built = at('built.pdf');
    fs.rmSync(built, { force: true });
    if (contents !== null) fs.writeFileSync(built, contents);
    assert.throws(() => commitPdf(built, target), /vivliostyle exited 0/, `${label} should be rejected`);
    assert.equal(fs.readFileSync(target, 'utf8'), 'previous', `${label} should leave the old PDF`);
  }

  fs.writeFileSync(at('built.pdf'), pdf);
  commitPdf(at('built.pdf'), target);
  assert.equal(fs.readFileSync(target, 'utf8'), pdf, 'a complete PDF should replace the old one');
  assert.deepEqual(
    fs.readdirSync(tmp).filter((name) => name.endsWith('.tmp')),
    [],
    'the staging file should not be left behind'
  );

  // The staging file used to be named after the pid, so a link planted under
  // that name in a shared output directory was followed and its target
  // overwritten. Nothing at that name may be touched now.
  const victim = at('victim.txt');
  fs.writeFileSync(victim, 'untouched');
  fs.symlinkSync(victim, at(`.doc.pdf.${process.pid}.tmp`));
  commitPdf(at('built.pdf'), target);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'untouched', 'a planted link should not be followed');
  fs.rmSync(at(`.doc.pdf.${process.pid}.tmp`));

  // The workdir's files are named after the input, because the child tools
  // print their names; only characters a link needs no escaping for are kept,
  // and a name that would not start with one is "out".
  assert.equal(workName('docs/README.md'), 'README');
  assert.equal(workName('my doc (v2).md'), 'my_doc__v2_');
  assert.equal(workName('notes.markdown'), 'notes.markdown');
  assert.equal(workName('.md'), 'out');
  assert.equal(workName('-x.md'), 'out');
  // vivliostyle loads an input named vivliostyle.config* as its config, and
  // makes a file of its own from the name with 23 bytes more, which past 255
  // bytes cannot be created; both used to stop the build.
  assert.equal(workName('vivliostyle.config.md'), 'out');
  assert.equal(workName('vivliostyle.config.js.md'), 'out');
  assert.equal(workName('vivliostyle.config-extra.md'), 'out');
  assert.equal(workName(`${'a'.repeat(300)}.md`), 'a'.repeat(200));
  for (const name of ['vivliostyle.config.md', `${'a'.repeat(233)}.md`]) {
    fs.writeFileSync(at(name), '# t\n');
    const result = spawnSync(process.execPath, [merv, '--no-config', name], { cwd: tmp, encoding: 'utf8' });
    assert.equal(result.status, 0, `${name.slice(0, 30)} should build: ${result.stdout}${result.stderr}`);
    assert.ok(fs.existsSync(at(name.replace(/\.md$/, '.pdf'))), `${name.slice(0, 30)} should have its PDF`);
  }

  // A PDF that cannot be written is named, as merv's own message: the error
  // alone named only the staging file, which the user never asked for.
  const locked = at('locked');
  fs.mkdirSync(locked);
  fs.chmodSync(locked, 0o555);
  try {
    assert.throws(
      () => commitPdf(at('built.pdf'), path.join(locked, 'doc.pdf')),
      { message: new RegExp(`^could not write ${path.join(locked, 'doc.pdf')}: EACCES`) }
    );
    if (process.getuid?.() !== 0) {
      fs.writeFileSync(at('small.md'), '# t\n');
      const denied = spawnSync(process.execPath, [merv, '--no-config', 'small.md', '-o', 'locked/doc.pdf'], {
        cwd: tmp,
        encoding: 'utf8',
      });
      assert.equal(denied.status, 1);
      assert.match(denied.stderr, new RegExp(`(?:^|\\n)merv: could not write ${path.join(locked, 'doc.pdf')}: EACCES[^\\n]*\\n$`));
    }
  } finally {
    fs.chmodSync(locked, 0o755);
  }
  fs.writeFileSync(at('a-file'), '');
  assert.throws(() => commitPdf(at('built.pdf'), at('a-file/doc.pdf')), {
    message: new RegExp(`^could not write ${at('a-file/doc.pdf')}: EEXIST: `),
  });
  // A config that cannot be read is reported the same way.
  const missing = spawnSync(process.execPath, [merv, '--config', 'nope.json', 'small.md'], { cwd: tmp, encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.equal(missing.stderr, `merv: ${at('nope.json')}: config file not found\n`);

  // vivliostyle made missing parent directories when it wrote the target
  // itself, so commitPdf has to keep doing so.
  const nested = at('a/b/doc.pdf');
  commitPdf(at('built.pdf'), nested);
  assert.equal(fs.readFileSync(nested, 'utf8'), pdf, 'missing parent directories should be created');

  // A directory given to -o, written as one or already existing, gets a PDF
  // inside it named after the input.
  fs.mkdirSync(at('existing'));
  assert.equal(outputPath('dir/doc.md', at('existing')), at('existing/doc.pdf'));
  assert.equal(outputPath('dir/doc.md', `${at('new')}/`), at('new/doc.pdf'));
  assert.equal(outputPath('dir/doc.md', at('named.pdf')), at('named.pdf'));
  assert.equal(outputPath(at('doc.md')), at('doc.pdf'));

  // The outputs vivliostyle will write, read by commander as vivliostyle reads
  // them, in every spelling and wherever its parse puts them.
  const outputs = (args) => vivliostyleOutputs(['in.md', ...args], tmp);
  assert.deepEqual(outputs(['-o', 'a.pdf', '-f', 'pdf', '--output=web', '-ob.pdf', '-s', 'B5']), [
    at('a.pdf'),
    at('web'),
    at('b.pdf'),
  ]);
  // An option takes the token after it even when that token looks like one.
  assert.deepEqual(outputs(['--title', '--output=.', '-T', 'a', 'b', '--author', '-o']), []);
  // Short flags run together, and the corners of commander's reading of them.
  assert.deepEqual(outputs(['-ml', '--title', '-o', 'p']), [at('p')], '-ml takes --title as -l');
  assert.deepEqual(outputs(['-mo', 'q', '-mlja', '-mpox.pdf']), [at('q'), at('x.pdf')]);
  assert.deepEqual(outputs(['-o/abs/project', '-o./extra.pdf', '-mo/x']), ['/abs/project', at('extra.pdf'), '/x']);
  assert.deepEqual(outputs(['-mm-output=/abs/project']), ['/abs/project'], 'a long option out of a cluster');
  // After "--" these are inputs, more than vivliostyle takes, so it would stop;
  // merv stops first.
  assert.throws(() => outputs(['--', '-o', 'r']), /too many arguments/);
  // What it cannot read is refused, not passed on unchecked.
  assert.throws(() => outputs(['--no-such-option', '-o', '.']), /could not read the vivliostyle arguments/);

  // An extensionless -o is a webpub directory vivliostyle deletes before
  // writing, so one holding the project, the input or the cwd is refused; so is
  // one that would overwrite merv's own PDF before the build has succeeded.
  const project = at('project');
  const guard = {
    pdf: path.join(project, 'doc.pdf'),
    protect: [
      ["the input's directory", project],
      ['the input', path.join(project, 'doc.md')],
    ],
  };
  for (const output of [project, tmp, path.dirname(tmp)]) {
    assert.throws(() => checkConfigOutputs([output], guard), /which it could delete/, `${output} should be refused`);
  }
  assert.throws(() => checkConfigOutputs([guard.pdf], guard), /merv's own output/);
  // Named by what it would delete, and by where only when that is not the
  // output itself.
  assert.throws(() => checkConfigOutputs([project], guard), {
    message: `config output ${project} holds the input's directory, which it could delete`,
  });
  assert.throws(() => checkConfigOutputs([tmp], guard), {
    message: `config output ${tmp} holds the input's directory (${project}), which it could delete`,
  });
  checkConfigOutputs([path.join(project, 'web'), at('other.pdf')], guard);

  console.log('output test passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
