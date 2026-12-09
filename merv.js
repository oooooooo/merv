#!/usr/bin/env node
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const USAGE = `Usage: merv [options] [--] input.md
       merv -v | --version
       merv -h | --help

Options:
  -T, --theme       Vivliostyle theme (default: @vivliostyle/theme-techbook)
  -o, --output      Output PDF path (default: <input>.pdf)
  --config <file>   Use this config instead of searching for one
  --no-config       Use no config
  --keep-work-dir   Keep the intermediate files and print where they are
  --verbose         Print the config used, and each tool's arguments and cwd
  -v, --version     Show version
  -h, --help        Show this help
  --                Take what follows as the input, even if it starts with -

Themes:
  https://docs.vivliostyle.org/en/themes/gallery/

Markup:
  <!-- pagebreak -->   Start a new page here

Config, named merv.json or .merv.json (first one found wins, unless --config):
  ./
  $XDG_CONFIG_HOME/merv/
  $HOME/

  {"mermaid": ["-t", "dark"], "vivliostyle": ["--press-ready"]}
`;

function getVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  return pkg.version;
}

function resolveBin(pkgName, binName) {
  const req = createRequire(import.meta.url);
  for (const dir of req.resolve.paths(pkgName) ?? []) {
    const pkgJsonPath = path.join(dir, pkgName, 'package.json');
    if (fs.existsSync(pkgJsonPath)) {
      const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
      const rel = typeof pkgJson.bin === 'string' ? pkgJson.bin : pkgJson.bin?.[binName];
      if (!rel) throw new Error(`"${binName}" not found in ${pkgName}'s bin field`);
      return path.join(dir, pkgName, rel);
    }
  }
  throw new Error(
    `Cannot find installed package "${pkgName}". Run "npm install" in ${__dirname}.`
  );
}

let verbose = false;

function runTool(pkgName, binName, args, cwd = process.cwd()) {
  const binPath = resolveBin(pkgName, binName);
  // An array, not a shell line: a value with a space in it reads unambiguously.
  if (verbose) console.error(`merv: running ${binName} in ${cwd}: ${JSON.stringify(args)}`);
  const result = spawnSync(process.execPath, [binPath, ...args], { stdio: 'inherit', cwd });
  if (result.error) {
    console.error(`merv: failed to launch ${binName}: ${result.error.message}`);
    process.exit(1);
  }
  // The tool's own output streams past above, often at length; this line says
  // which of the two it came from and that it is the reason merv stopped.
  if (result.signal) {
    console.error(`merv: ${binName} was killed by ${result.signal}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`merv: ${binName} failed (exit ${result.status})`);
    process.exit(result.status);
  }
}

// Matched on the ".." segment, not the prefix: "..icon.png" is a file inside.
function isInside(dir, p) {
  const rel = path.relative(dir, p);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

// Where a reference in the intermediate markdown points, as one of:
//   { diagram }          a diagram mermaid-cli wrote, by its directory's name
//   { copy }             the source file to copy in
//   { outside, throughLink }
//                        a file outside every one of roots, at its real path
//                        outside; throughLink when the reference reads as
//                        inside a root and a symlink took it out, which is
//                        worth telling the user, as "outside" alone reads as
//                        wrong
//   null                 nothing
//
// A copied file is served to the page and, if it is an image, embedded in the
// PDF, so a document converted from someone else could otherwise pull in any
// file the user can read: "../../.config/x.png", an absolute path, or a
// symlink in the repository pointing out of it. The check is on the real path
// so the symlink cannot dodge it.
function resolveAsset(ref, srcDir, workdir, roots) {
  const candidates = [ref];
  try {
    candidates.push(decodeURIComponent(ref));
  } catch {}
  let found = null;
  for (const candidate of candidates) {
    // The diagrams mermaid-cli extracted already resolve, and must be left
    // alone. Only their own directory counts, so a document cannot name one.
    const inWorkdir = path.relative(workdir, path.resolve(workdir, candidate)).split(path.sep);
    if (inWorkdir.length > 1 && inWorkdir[0].startsWith(DIAGRAMS_PREFIX)) {
      if (fs.existsSync(path.join(workdir, ...inWorkdir))) return { diagram: inWorkdir[0] };
    }
    const abs = path.resolve(srcDir, candidate);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    const real = fs.realpathSync(abs);
    if (roots.some((root) => isInside(fs.realpathSync(root), real))) return { copy: abs };
    found = { outside: real, throughLink: roots.some((root) => isInside(path.resolve(root), abs)) };
  }
  return found;
}

// Rework the markdown mermaid-cli produced into something vivliostyle can render
// from the workdir: copy in the assets it still points at outside, and turn the
// page break markers into elements vivliostyle breaks on. Only files under one
// of roots are copied. Returns the local references that resolved nowhere, and
// those left out for lying outside the roots as { ref, link }, link being
// where a symlink took one that reads as inside.
export function prepareMarkdown(mdPath, srcDir, workdir, roots = [srcDir]) {
  const assetsDir = path.join(workdir, '_assets');
  const copies = new Map();
  const missing = new Set();
  const refused = new Map();
  let diagrams = null;

  const rewrite = (ref) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//') || ref.startsWith('#')) return ref;
    if (copies.has(ref)) return copies.get(ref);
    // "icon.svg#symbol" and "img.png?v=2" name the file before the suffix, and
    // the suffix still means something to the browser, so it rides along onto
    // the copy. The whole reference is tried first, for a file that really has
    // a "#" or "?" in its name.
    let found = resolveAsset(ref, srcDir, workdir, roots);
    let suffix = '';
    const split = ref.match(/^([^?#]+)([?#][\s\S]*)$/);
    if (found === null && split) {
      found = resolveAsset(split[1], srcDir, workdir, roots);
      suffix = split[2];
    }
    if (found === null) missing.add(ref);
    if (found?.outside) refused.set(ref, found.throughLink ? found.outside : undefined);
    if (found?.diagram) diagrams = found.diagram;
    if (!found?.copy) return ref;
    // Flatten and sanitize: the copy has to sit under the workdir with a name
    // that needs no URL escaping, whatever the source path looked like.
    const name = `${copies.size}-${urlSafe(path.basename(found.copy))}`;
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.copyFileSync(found.copy, path.join(assetsDir, name));
    const newRef = `_assets/${name}${suffix}`;
    copies.set(ref, newRef);
    return newRef;
  };

  const md = transformMarkdown(fs.readFileSync(mdPath, 'utf8'), rewrite);
  // These rules travel in the document rather than on vivliostyle's --css,
  // which holds a single value a merv.json could otherwise replace.
  // Appended, not prepended, so YAML frontmatter stays on the first line.
  const rules = [];
  if (md.includes(PAGE_BREAK_HTML)) rules.push(PAGE_BREAK_CSS);
  if (diagrams) rules.push(diagramCss(diagrams));
  const style = rules.length ? `\n<style>\n${rules.join('\n')}\n</style>\n` : '';
  fs.writeFileSync(mdPath, md + style);
  return { missing: [...missing], refused: [...refused].map(([ref, link]) => ({ ref, link })) };
}

// `![alt](dest)`, allowing one level of brackets in the alt text and one level
// of balanced parentheses in the destination, as in "chart(v2).png". A
// backslash escapes the next character in the alt text, as mermaid-cli writes
// a bracket in a diagram's description: "![a \[draft](./x-1.svg)".
const INLINE_IMAGE = /(!\[(?:\\[\s\S]|[^[\]\\]|\[(?:\\[\s\S]|[^\]\\])*\])*\]\(\s*)(<[^>]*>|(?:[^()\s]|\([^()\s]*\))*)/g;
const REFERENCE_DEFINITION = /^(\s{0,3}\[[^\]]+\]:\s*)(<[^>]*>|\S+)/;
const HTML_SRC = /(<img\b[^>]*?\bsrc\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/gi;
const PAGE_BREAK = /<!--\s*pagebreak\s*-->/gi;
const PAGE_BREAK_HTML = '<div class="merv-pagebreak"></div>';
// Written into the document so the break outranks the theme's own page rules.
// The :has() rule is for themes that lay a section out as a fixed height flex box
// (theme-slide does): a break inside one is never taken, so the container has to
// be turned back into ordinary block flow first.
const PAGE_BREAK_CSS = [
  '.merv-pagebreak { break-after: page !important; page-break-after: always !important; }',
  ':has(> .merv-pagebreak) { display: block !important; height: auto !important; }',
].join('\n');
// The start of the name of the directory merv has mermaid-cli write the
// PDF's diagrams in (its -a), which mermaid-cli then links as
// "./_diagrams-<random>/<name>-<n>.svg". A directory of their own, because next
// to the markdown they took the names the document's own images may have --
// chapter.md's diagrams are chapter-1.svg and so on -- and with a random end,
// because a document could have a folder by any fixed name.
const DIAGRAMS_PREFIX = '_diagrams-';
// A diagram is an image and cannot be split across pages, so a tall one ran on
// over two. Vivliostyle measures vh against the page area, so this fits it to
// whatever margins the theme sets. Block, so the line box holding an inline
// image adds no height; 95vh leaves room for the paragraph's own margins. Those
// are em, but vivliostyle ignored calc(100vh - 2.5em) when it was tried.
const diagramCss = (dir) =>
  `img[src^="./${dir}/"] { display: block; margin: 0 auto; max-width: 100%; max-height: 95vh; }`;

// A file name the page can link to without escaping: mermaid-cli writes its
// diagram links unescaped, and a copy's name goes into a link as it is.
function urlSafe(name) {
  return name.replace(/[^\w.-]/g, '_');
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// The name the intermediate files take in the workdir, from the input's:
// mermaid-cli and vivliostyle print them as they work, and "Finished building
// out.pdf" read as a file the user never got. Only characters a link needs no
// escaping for are kept, since mermaid-cli writes its diagram links unescaped;
// a name that would start with anything else, as ".md" or "-x.md" would, is
// "out". So is one vivliostyle would load as its own config, as without
// --config it does any input named "vivliostyle.config*". And it is cut to 200 characters, as
// vivliostyle's temporary copy adds 23 to it, past 255 a file too long to
// create.
export function workName(input) {
  const name = urlSafe(path.basename(input).replace(/\.md$/i, '')).slice(0, 200);
  return /^\w/.test(name) && !name.startsWith('vivliostyle.config') ? name : 'out';
}

function transformMarkdown(md, rewrite) {
  // A rewritten name is plain ASCII with no spaces, so whatever delimiters the
  // source used around the destination are no longer needed -- except the
  // quotes in HTML, which are part of the attribute.
  const swap = (dest) => {
    const bare = dest.replace(/^<([^>]*)>$/, '$1');
    const next = rewrite(bare);
    return next === bare ? dest : next;
  };
  const swapAttribute = (dest) => {
    const quote = dest[0] === '"' || dest[0] === "'" ? dest[0] : '';
    const bare = quote ? dest.slice(1, -1) : dest;
    const next = rewrite(bare);
    return next === bare ? dest : `${quote}${next}${quote}`;
  };

  // A break with nothing on the page before it -- at the top of the document,
  // or right after another break -- would only produce a blank page, so it is
  // dropped.
  let pageHasContent = false;
  const breakPages = (text) =>
    text
      .split(PAGE_BREAK)
      .map((segment, i) => {
        const marker = i > 0 && pageHasContent ? PAGE_BREAK_HTML : '';
        if (marker) pageHasContent = false;
        if (/\S/.test(segment)) pageHasContent = true;
        return marker + segment;
      })
      .join('');

  const rewriteProse = (text, startsLine) =>
    text
      .split('\n')
      .map((line, i) => {
        const rewritten = breakPages(line)
          .replace(INLINE_IMAGE, (_, head, dest) => head + swap(dest))
          .replace(HTML_SRC, (_, head, dest) => head + swapAttribute(dest));
        // A definition is only one if it opens the line, which the first line
        // of a stretch that follows a code span does not.
        return i > 0 || startsLine
          ? rewritten.replace(REFERENCE_DEFINITION, (_, head, dest) => head + swap(dest))
          : rewritten;
      })
      .join('\n');

  let out = '';
  let at = 0;
  for (const { start, end, content } of verbatimRanges(md)) {
    out += rewriteProse(md.slice(at, start), at === 0 || md[at - 1] === '\n');
    out += md.slice(start, end);
    if (content) pageHasContent = true;
    at = end;
  }
  return out + rewriteProse(md.slice(at), at === 0 || md[at - 1] === '\n');
}

// The stretches of the document to copy through untouched. Code is quoted
// markdown, not markup: rewriting it would corrupt a document that happens to
// be about writing markdown. Frontmatter is data, and renders to nothing.
// Finding them is left to VFM, the parser vivliostyle itself renders with, since
// a hand-written scanner kept disagreeing with it -- over indented code, code
// spans across lines, and spans with backticks inside.
function verbatimRanges(md) {
  const { VFM } = createRequire(import.meta.url)('@vivliostyle/vfm');
  const ranges = [];
  const visit = (node) => {
    if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'yaml') {
      const { start, end } = node.position;
      ranges.push({ start: start.offset, end: end.offset, content: node.type !== 'yaml' });
      return;
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(VFM().parse(md));
  return ranges.sort((a, b) => a.start - b.start);
}

const CONFIG_NAMES = ['merv.json', '.merv.json'];
const CONFIG_KEYS = ['mermaid', 'vivliostyle'];

// The config file a build uses, or null for none. The first file found wins
// outright: merging three of them would make the arguments a build actually ran
// with impossible to read off any single file. --config names the file instead
// of searching, and --no-config skips the search.
//
// The input's directory is not searched. A config can run code (vivliostyle's
// --config imports JavaScript), so one found next to the input would run for
// "merv ~/Downloads/repo/doc.md" without the user ever entering that directory.
// vivliostyle reads its own config from the cwd alone for the same exposure.
export function locateConfig(cwd, { file, none = false } = {}) {
  if (none) return null;
  if (file !== undefined) {
    const abs = path.resolve(cwd, file);
    // Falling back to the search would build with a config the user did not ask for.
    if (!fs.existsSync(abs)) throw new Error(`${abs}: config file not found`);
    return abs;
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const candidates = [cwd, path.join(xdg, 'merv'), os.homedir()].flatMap((dir) =>
    CONFIG_NAMES.map((name) => path.join(dir, name))
  );
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

// Tokens to hand the child tools, from the config locateConfig picks.
export function loadConfig(cwd, options) {
  const found = locateConfig(cwd, options);
  if (!found) return Object.fromEntries(CONFIG_KEYS.map((key) => [key, []]));

  // A config that cannot be honoured has to be reported: quietly ignoring it
  // would produce a PDF that disagrees with the file on disk.
  const reject = (reason) => {
    throw new Error(`${found}: ${reason}`);
  };
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(found, 'utf8'));
  } catch (err) {
    reject(err.message);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    reject('must hold a JSON object');
  }
  for (const key of Object.keys(parsed)) {
    if (!CONFIG_KEYS.includes(key)) reject(`unknown key "${key}" (expected ${CONFIG_KEYS.join(' or ')})`);
    if (!Array.isArray(parsed[key]) || parsed[key].some((token) => typeof token !== 'string')) {
      reject(`"${key}" must be an array of strings`);
    }
  }
  return Object.fromEntries(CONFIG_KEYS.map((key) => [key, parsed[key] ?? []]));
}

// merv's own options, so that one can be told apart from a value.
const OPTIONS = new Set([
  '-T',
  '--theme',
  '-o',
  '--output',
  '--config',
  '--no-config',
  '--keep-work-dir',
  '--verbose',
  '-v',
  '--version',
  '-h',
  '--help',
  '--',
]);

function parseArgs(argv) {
  let theme = '@vivliostyle/theme-techbook';
  let output;
  let input;
  let configFile;
  let noConfig = false;
  let keepWorkDir = false;
  let verbose = false;
  let positionalOnly = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    // "-T -o out.pdf" is a forgotten theme, not a theme named "-o": taking it
    // as one would also lose the output path the user did give.
    const value = () => {
      const next = argv[++i];
      if (next === undefined || next === '' || OPTIONS.has(next)) {
        console.error(`Option "${arg}" requires a value`);
        process.exit(1);
      }
      return next;
    };
    if (positionalOnly) {
      if (input !== undefined) {
        console.error(`Unexpected argument: ${arg}`);
        process.exit(1);
      }
      input = arg;
    } else if (arg === '--') {
      positionalOnly = true;
    } else if (arg === '-T' || arg === '--theme') {
      theme = value();
    } else if (arg === '-o' || arg === '--output') {
      output = value();
    } else if (arg === '--config') {
      configFile = value();
    } else if (arg === '--no-config') {
      noConfig = true;
    } else if (arg === '--keep-work-dir') {
      keepWorkDir = true;
    } else if (arg === '--verbose') {
      verbose = true;
    } else if (arg === '-v' || arg === '--version') {
      console.log(getVersion());
      process.exit(0);
    } else if (arg === '-h' || arg === '--help') {
      process.stdout.write(USAGE);
      process.exit(0);
    } else if (arg.startsWith('-')) {
      console.error(`Unknown option: ${arg}`);
      process.exit(1);
    } else if (input !== undefined) {
      console.error(`Unexpected argument: ${arg}`);
      process.exit(1);
    } else {
      input = arg;
    }
  }

  if (!input) {
    process.stderr.write(USAGE);
    process.exit(1);
  }
  if (configFile !== undefined && noConfig) {
    console.error('Options "--config" and "--no-config" cannot be used together');
    process.exit(1);
  }

  return { theme, output, input, configFile, noConfig, keepWorkDir, verbose };
}

// Every vivliostyle build option that takes a value, by its long name, as
// `vivliostyle build --help` lists them. The parse below has to know all of
// them, not just the ones merv acts on: commander hands an option the token
// after it even when that token starts with "-", so in "--title --output=."
// the second token is a title, not an output.
const SHORT_OPTIONS = {
  '-c': '--config',
  '-o': '--output',
  '-f': '--format',
  '-s': '--size',
  '-t': '--timeout',
  '-T': '--theme',
  '-l': '--language',
};
export const VALUE_OPTIONS = new Set([
  ...Object.values(SHORT_OPTIONS),
  '--bleed',
  '--crop-offset',
  '--css',
  '--style',
  '--user-style',
  '--title',
  '--author',
  '--reading-progression',
  '--render-mode',
  '--preflight',
  '--preflight-option',
  '--executable-browser',
  '--image',
  '--viewer',
  '--viewer-param',
  '--browser',
  '--proxy-server',
  '--proxy-bypass',
  '--proxy-user',
  '--proxy-pass',
  '--log-level',
  '--host',
  '--port',
  '--vite-config-file',
]);
// Variadic: they take values until the next token that looks like an option.
const MULTI_VALUE_OPTIONS = new Set(['--theme', '--preflight-option']);

// merv's own -T, unless the config names a theme. --theme is variadic, so a
// second -T adds a theme rather than replacing the first, and the config's
// would otherwise be applied on top of merv's default instead of in its place.
// Read by commander, as vivliostyle reads it, since a token like "-m-theme=x"
// names a theme and "--theme=x" after "-m-title" does not. Config tokens it
// cannot read keep merv's -T; vivliostyleOutputs then refuses them anyway.
export function themeArgs(theme, configTokens) {
  try {
    if (parseVivliostyle(configTokens).opts.theme !== undefined) return [];
  } catch {}
  return ['-T', theme];
}

// Used to rewrite paths in place, which needs each value's position. A misread
// here costs a theme that is not found; the outputs, where a misread could cost
// files, are read by vivliostyleOutputs instead.
// The values among vivliostyle tokens, each as { option, index, prefix }:
// tokens[index] is prefix + value, prefix being "--name=" or "-x" when the
// value is joined to its option and "" when it is a token of its own.
export function optionValues(tokens) {
  const values = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    // Past "--" nothing is an option.
    if (token === '--') break;
    const joined = token.match(/^(--[\w-]+)=/);
    if (joined) {
      if (VALUE_OPTIONS.has(joined[1])) values.push({ option: joined[1], index: i, prefix: joined[0] });
      continue;
    }
    // A short flag can carry its value or be run together with others, as
    // commander reads them: "-o/out" is -o taking "/out", "-mo out" is -m and
    // then -o taking the next token, "-mlja" is -m and then -l taking "ja".
    // Letters are read until one takes a value, which takes whatever follows
    // it, letter or not.
    let option = token;
    if (/^-[A-Za-z]./.test(token)) {
      let at = 1;
      while (at < token.length && /[A-Za-z]/.test(token[at]) && !SHORT_OPTIONS[`-${token[at]}`]) at++;
      if (!SHORT_OPTIONS[`-${token[at]}`]) continue;
      option = SHORT_OPTIONS[`-${token[at]}`];
      const prefix = token.slice(0, at + 1);
      if (token.length > prefix.length) {
        values.push({ option, index: i, prefix });
        continue;
      }
    }
    option = SHORT_OPTIONS[option] ?? option;
    if (!VALUE_OPTIONS.has(option) || i + 1 >= tokens.length) continue;
    values.push({ option, index: ++i, prefix: '' });
    if (MULTI_VALUE_OPTIONS.has(option)) {
      while (i + 1 < tokens.length && !tokens[i + 1].startsWith('-')) values.push({ option, index: ++i, prefix: '' });
    }
  }
  return values;
}

// The ones whose value names a file.
const PATH_OPTIONS = new Set(['--theme', '--style', '--user-style', '--config', '--executable-browser', '--vite-config-file']);
// The ones whose file the browser loads from vivliostyle's server.
const SERVED_OPTIONS = new Set(['--theme', '--style', '--user-style']);

// A package as @vivliostyle/cli resolves it, so the copy it runs with.
function requireAsVivliostyle(name) {
  return createRequire(createRequire(import.meta.url).resolve('@vivliostyle/cli/package.json'))(name);
}

// The file or directory a -T value names, read in the steps vivliostyle's
// parseTheme takes, or null for a package or something it cannot read: a file
// whose name ends in ".css" is a stylesheet, and the rest is what the
// npm-package-arg vivliostyle loads makes of it, a GitHub shorthand such as
// "user/repo" read again as a path. Past the stylesheet test, the value alone
// decides, so a directory in the cwd named like a package is not one.
function localTheme(value, baseDir) {
  const file = path.resolve(baseDir, value);
  if (value.endsWith('.css') && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
  const npa = requireAsVivliostyle('npm-package-arg');
  try {
    let spec = npa(value, baseDir);
    if (spec.type === 'git' && spec.saveSpec?.startsWith('github:')) spec = npa(`file:${value}`, baseDir);
    return spec.type === 'directory' ? spec.fetchSpec : null;
  } catch {
    return null;
  }
}

// Point the file values among vivliostyle tokens at something vivliostyle can
// use from the workdir it runs in. A relative path is resolved against baseDir,
// and only when it exists there: the same options take package names
// (-T @vivliostyle/theme-slide) and URLs (--style), which have to pass as
// written. A stylesheet file is copied into the workdir as well, because the
// server vivliostyle loads it through is rooted there and answers 404 for
// anything outside -- an absolute path is not enough. A directory theme is
// installed by vivliostyle itself, so its absolute path is. Each -o in a config
// adds an output to the one merv asks for; it names a file still to be
// written, so it is resolved whether or not it exists, since left relative it
// would land in the workdir and be deleted with it.
//
// A theme value is taken for a local path only when vivliostyle would take it
// for one (localTheme). Probing every value would let a directory that happens
// to be named "@vivliostyle/theme-techbook" in the cwd of a cloned repository
// stand in for merv's default theme unasked. A URL is never a local path
// either.
export function resolvePathArgs(tokens, baseDir, workdir) {
  let copies = 0;
  const resolve = (option, value) => {
    if (option === '--output') return path.resolve(baseDir, value);
    if (/^[a-z][a-z0-9+.-]+:/i.test(value)) return value;
    const abs = option === '--theme' ? localTheme(value, baseDir) : path.resolve(baseDir, value);
    if (abs === null || !fs.existsSync(abs)) return value;
    if (!SERVED_OPTIONS.has(option) || !fs.statSync(abs).isFile()) return abs;
    const dir = path.join(workdir, '_styles');
    fs.mkdirSync(dir, { recursive: true });
    const copy = path.join(dir, `${copies++}-${urlSafe(path.basename(abs))}`);
    fs.copyFileSync(abs, copy);
    return copy;
  };
  const out = [...tokens];
  for (const { option, index, prefix } of optionValues(tokens)) {
    if (option !== '--output' && !PATH_OPTIONS.has(option)) continue;
    out[index] = prefix + resolve(option, tokens[index].slice(prefix.length));
  }
  return out;
}

// Where merv writes the PDF: -o, or the input with .pdf for .md. "-o dist/" or
// an existing directory means a PDF inside it, named after the input; renamed
// over the directory itself, it would fail or replace it.
export function outputPath(input, output) {
  const base = input.endsWith('.md') ? input.slice(0, -3) : input;
  if (!output) return path.resolve(base + '.pdf');
  const pdf = path.resolve(output);
  if (/[\\/]$/.test(output) || fs.statSync(pdf, { throwIfNoEntry: false })?.isDirectory()) {
    return path.join(pdf, path.basename(base) + '.pdf');
  }
  return pdf;
}

// vivliostyle's build options that take no value. With VALUE_OPTIONS they are
// the whole of what `vivliostyle build --help` lists, plus --sandbox, which it
// hides.
export const FLAG_OPTIONS = new Set([
  '--crop-marks',
  '--single-doc',
  '--press-ready',
  '--cmyk',
  '--sandbox',
  '--ignore-https-errors',
  '--no-enable-static-serve',
  '--no-vite-config-file',
  '--version',
]);
const FLAG_SHORT_OPTIONS = { '-m': '--crop-marks', '-d': '--single-doc', '-p': '--press-ready', '-v': '--version' };

// The outputs vivliostyle will write for these build arguments, resolved
// against the cwd it runs in. The guard below rests on this, so it is not
// worked out by hand: commander's reading of a token has corners no copy kept
// up with ("-mm-output=x" is -m, -m, --output=x). The arguments are parsed by
// the commander vivliostyle itself loads, set up with vivliostyle's options;
// the deps test holds the two lists to its --help. Arguments this parse cannot
// read are refused rather than passed on unchecked.
export function vivliostyleOutputs(args, cwd) {
  return parseVivliostyle(args).outputs.map((output) => path.resolve(cwd, output));
}

// The build arguments as vivliostyle's own commander reads them: its options,
// and every -o in order, since a later one adds an output rather than
// replacing the earlier.
function parseVivliostyle(args) {
  const { Command } = requireAsVivliostyle('commander');
  const shortOf = Object.fromEntries(
    Object.entries({ ...SHORT_OPTIONS, ...FLAG_SHORT_OPTIONS }).map(([short, long]) => [long, short])
  );
  const flags = (long) => (shortOf[long] ? `${shortOf[long]}, ${long}` : long);
  const outputs = [];
  const program = new Command()
    .exitOverride()
    .configureOutput({ writeOut() {}, writeErr() {} })
    .arguments('[input]');
  for (const long of VALUE_OPTIONS) {
    const value = MULTI_VALUE_OPTIONS.has(long) ? '<value...>' : '<value>';
    if (long === '--output') program.option(`${flags(long)} ${value}`, '', (v) => outputs.push(v));
    else program.option(`${flags(long)} ${value}`);
  }
  for (const long of FLAG_OPTIONS) program.option(flags(long));
  try {
    program.parse(args, { from: 'user' });
  } catch (err) {
    throw new Error(`could not read the vivliostyle arguments in the config: ${err.message}`);
  }
  return { opts: program.opts(), outputs };
}

// mmdc's options, as `mmdc --help` lists them; the deps test holds the two to
// each other. Only -i, -o and -a are read off them, but finding those takes
// knowing which options swallow the token after them.
export const MMDC_OPTIONS = [
  '-V, --version',
  '-t, --theme <value>',
  '--size <value>',
  '-i, --input <value>',
  '-o, --output <value>',
  '-a, --artefacts <value>',
  '-j, --jobs <value>',
  '-e, --outputFormat <value>',
  '-b, --backgroundColor <value>',
  '-c, --configFile <value>',
  '-C, --cssFile <value>',
  '-I, --svgId <value>',
  '-s, --scale <value>',
  '--no-font-embed',
  '--pdf-paper-format <value>',
  '-q, --quiet',
  '-p, --puppeteerConfigFile <value>',
  '--iconPacks <value...>',
  '--iconPacksNamesAndUrls <value...>',
];

// The input, output and artefacts a config's mermaid tokens name, read by the
// commander mmdc itself loads, so that every spelling it accepts is found.
export function mermaidPaths(tokens) {
  const { Command } = createRequire(resolveBin('@mermaid-js/mermaid-cli', 'mmdc'))('commander');
  const program = new Command().exitOverride().configureOutput({ writeOut() {}, writeErr() {} });
  for (const spec of MMDC_OPTIONS) program.option(spec);
  try {
    program.parse(tokens, { from: 'user' });
  } catch (err) {
    throw new Error(`could not read the mermaid arguments in the config: ${err.message}`);
  }
  const { input, output, artefacts, outputFormat } = program.opts();
  return { input, output, artefacts, outputFormat };
}

// Where a config's mmdc -o or -a sends the second mmdc run, or null when it
// sets neither and there is no second run.
export function mermaidExport(mermaid, input) {
  if (mermaid.output === undefined && mermaid.artefacts === undefined) return null;
  return mermaidExportTarget(mermaid, input);
}

// Refuse config mmdc tokens merv cannot add its own after safely, or an export
// the second mmdc run cannot honour safely. A "--" would turn what merv adds
// -- the -i, -o and -a it repeats after an -o or -a, the -e svg after -e pdf
// -- into stray arguments. And the export must not land on the input or on
// merv's PDF, which would be overwritten before the build is known to succeed.
// mmdc stops on an -o whose directory does not exist with a bare message;
// merv says what to do instead, before anything runs.
export function checkMermaidExport(mermaid, tokens, { input, pdf }) {
  const { output, artefacts, outputFormat } = mermaid;
  const target = mermaidExport(mermaid, input);
  if ((target || outputFormat === 'pdf') && tokens.includes('--')) {
    throw new Error('a "--" in the config\'s "mermaid" cannot be combined with -o, -a or -e pdf');
  }
  if (!target) return;
  if (output === '') throw new Error('the config\'s mermaid -o is empty');
  if (target.markdown && [input, pdf].some((file) => target.out === file || sameFile(target.out, file))) {
    throw new Error(`the config's mermaid -o ${target.out} would overwrite the input or the PDF`);
  }
  const isDiagram = (name) => diagramPattern(target.name, target.ext).test(name);
  if (path.dirname(pdf) === target.dir && isDiagram(path.basename(pdf))) {
    throw new Error(`a diagram the config's mermaid -o or -a exports would overwrite ${pdf}`);
  }
  // A file already there under a diagram's name may be the PDF or the input
  // under another name, which mmdc would write through. A directory that
  // cannot be listed, as one the user may only write into, has none to check.
  let existing = [];
  try {
    existing = fs.readdirSync(target.dir).filter(isDiagram);
  } catch {}
  const linked = [pdf, input].find((file) => existing.some((name) => sameFile(path.join(target.dir, name), file)));
  if (linked) throw new Error(`a diagram the config's mermaid -o or -a exports would overwrite ${linked}`);
  // mmdc creates -a, parents included, before it looks for -o's directory.
  const parent = path.dirname(target.out);
  const created = artefacts && isInside(parent, path.resolve(artefacts));
  if (output && output !== '-' && !created && !fs.existsSync(parent)) {
    throw new Error(`the config's mermaid -o needs ${parent}: create it, or change the -o`);
  }
}

// Whether two paths are one file under different names, as a symbolic or a
// hard link makes them; compared as cp and fs.cp do, by device and inode.
function sameFile(a, b) {
  const [x, y] = [a, b].map((p) => fs.statSync(p, { throwIfNoEntry: false }));
  return Boolean(x && y && x.dev === y.dev && x.ino === y.ino);
}

// Where mmdc puts an export, by its own rules (src/index.js): without -o it
// writes "<input>.<-e or svg>"; diagram n is the -o with "-n" put before its
// extension, which for a Markdown -o then becomes the -e format, or svg; and
// it goes in -a when -a is not empty. Only a Markdown -o is itself written.
export function mermaidExportTarget({ output, artefacts, outputFormat }, input) {
  const format = outputFormat || 'svg';
  const written = output || `${input}.${format}`;
  const [, stem, ext] = written.match(/^([\s\S]*?)(\.(?:md|markdown|png|svg|pdf))?$/);
  const markdown = ext === '.md' || ext === '.markdown';
  const out = path.resolve(written);
  return {
    out,
    dir: artefacts ? path.resolve(artefacts) : path.dirname(out),
    // path.basename, as mmdc uses, except that a stem ending in a separator
    // ("dir/" from "dir/.pdf") names "dir/-1.pdf": an empty name.
    name: stem.endsWith('/') || stem.endsWith(path.sep) ? '' : path.basename(stem),
    ext: markdown ? `.${format}` : ext,
    markdown,
  };
}

// The diagrams mmdc names after an export, in the given extension or, when
// none is given, in any format mmdc writes; the number is group 1 and the
// extension group 2. mmdc counts from 1, with no leading zero.
function diagramPattern(name, ext) {
  return new RegExp(`^${escapeRegExp(name)}-([1-9]\\d*)(${ext ? escapeRegExp(ext) : '\\.(?:svg|png|pdf)'})$`);
}

// Advice for an export that goes ahead but may not be what the user meant,
// worded as what to do about it. configPath is the config found by searching,
// or null for one given with --config.
export function mermaidExportNotes(target, { srcDir, configPath }) {
  const notes = [];
  if (configPath && path.dirname(configPath) !== process.cwd()) {
    notes.push(
      `${configPath} exports diagrams for every document to ${target.dir}, where they may overwrite ` +
        "each other; move its mermaid -o or -a to the project's merv.json"
    );
  }
  if (target.markdown && path.dirname(target.out) !== srcDir) {
    notes.push(
      `${target.out} is not beside the input, so its relative links may not resolve; ` +
        `set the mermaid -o to a path in ${srcDir}`
    );
  }
  return notes;
}

// The files named like the export's diagrams, in any format mmdc writes, each
// with what changes when one is written over, to compare a later call with.
export function diagramSnapshot(target) {
  const pattern = diagramPattern(target.name);
  let names;
  try {
    names = fs.readdirSync(target.dir);
  } catch {
    return {};
  }
  const snapshot = {};
  for (const name of names.filter((n) => pattern.test(n))) {
    const stat = fs.statSync(path.join(target.dir, name), { throwIfNoEntry: false });
    if (stat?.isFile()) snapshot[name] = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  }
  return snapshot;
}

// The diagrams an earlier export left that this one, run since `before` was
// taken, did not write over: mmdc overwrites what it writes and leaves an
// earlier export's extras, including those of another format. Compared with
// the snapshot rather than the clock, whose time a file server may not share.
// mmdc numbers diagrams from 1 without a gap, so a file outside such a run,
// as report-2024.pdf beside report.md is, is not one of its; nor is merv's own
// PDF, which so does not start a run either.
export function staleDiagrams(target, before, pdf) {
  const now = diagramSnapshot(target);
  delete now[path.relative(target.dir, pdf)];
  const pattern = diagramPattern(target.name);
  const inRunFromOne = (name) => {
    const [, n, ext] = name.match(pattern);
    for (let i = 1; i < Number(n); i++) if (!(`${target.name}-${i}${ext}` in now)) return false;
    return true;
  };
  return Object.keys(now)
    .filter((name) => now[name] === before[name] && inRunFromOne(name))
    .sort();
}

// Refuse a config output that would cost the user files. An -o without an
// extension is a webpub directory, which vivliostyle deletes recursively before
// writing, so "-o ." would take the whole project with it: vivliostyle guards
// against an output holding its sources, but merv hands it a copy in the
// workdir, so that guard never fires. And one that is merv's own output would
// be written there directly, overwriting the old PDF before the build has
// succeeded, which is what commitPdf is there to prevent.
// protect holds [what, path] pairs, what naming the path for the message.
export function checkConfigOutputs(outputs, { pdf, protect }) {
  for (const output of outputs) {
    for (const [what, dir] of protect) {
      if (!isInside(output, dir)) continue;
      const where = dir === output ? '' : ` (${dir})`;
      throw new Error(`config output ${output} holds ${what}${where}, which it could delete`);
    }
    if (output === pdf) throw new Error(`config output ${output} is merv's own output; drop it from the config`);
  }
}

// Move the PDF vivliostyle wrote in the workdir to where it was asked for. Up to
// here a failed build has left any earlier PDF at that path alone, and this
// keeps it that way: the copy lands next to the target and is renamed over it,
// so the target is the old file or the whole new one, never a partial write.
// The rename cannot start from the workdir, which may sit on another filesystem.
export function commitPdf(built, target) {
  let pdf;
  try {
    pdf = fs.readFileSync(built);
  } catch {
    throw new Error(`vivliostyle exited 0 but wrote no PDF at ${built}`);
  }
  // A truncated file still opens in some viewers, so check both ends rather
  // than trusting the exit status alone.
  const tail = pdf.subarray(-1024).toString('latin1');
  if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-')) || !/%%EOF\s*$/.test(tail)) {
    throw new Error(`vivliostyle exited 0 but ${built} is not a complete PDF`);
  }
  // Random and created exclusively ("wx"): with a name anyone could predict, a
  // link planted there ahead of time in a shared output directory would be
  // followed, and the file it points at overwritten with the PDF. The target's
  // own name is left out so a name near the length limit still fits; it goes
  // in the message instead, as the staging file means nothing to the user.
  const temp = path.join(path.dirname(target), `.merv-${crypto.randomBytes(6).toString('hex')}.tmp`);
  // Removed on failure only once this run has created it: before that, the
  // name may be another's, or its directory may not be one to remove from.
  let created = false;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const fd = fs.openSync(temp, 'wx');
    created = true;
    try {
      fs.writeFileSync(fd, pdf);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, target);
  } catch (err) {
    if (created) fs.rmSync(temp, { force: true });
    throw new Error(`could not write ${target}: ${err.message}`);
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { theme, input, keepWorkDir } = args;
  verbose = args.verbose;
  const srcDir = path.dirname(path.resolve(input));

  let config;
  // The config found by searching, as opposed to one named with --config.
  let configPath = null;
  try {
    const options = { file: args.configFile, none: args.noConfig };
    if (verbose) console.error(`merv: config: ${locateConfig(process.cwd(), options) ?? 'none'}`);
    if (args.configFile === undefined) configPath = locateConfig(process.cwd(), options);
    config = loadConfig(process.cwd(), options);
  } catch (err) {
    console.error(`merv: ${err.message}`);
    process.exit(1);
  }
  const output = args.output;

  const cacheRoot = path.join(
    process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'),
    'merv'
  );
  // A workdir per run: two merv processes sharing one would overwrite each
  // other's intermediate markdown and each emit the other's document.
  fs.mkdirSync(cacheRoot, { recursive: true });
  const workdir = fs.mkdtempSync(path.join(cacheRoot, 'work-'));
  // Set while a mermaid export is on disk but the PDF it goes with is not.
  let exportAhead = null;
  // runTool exits the process on failure, so clean up from the exit hook.
  process.on('exit', () => {
    if (exportAhead) console.error(`merv: ${exportAhead}`);
    if (keepWorkDir) console.error(`merv: work directory kept at ${workdir}`);
    else fs.rmSync(workdir, { recursive: true, force: true });
  });

  // vivliostyle installs into <cwd>/themes during a build, so the directory
  // cannot be shared live between runs -- two installs racing in it fail with
  // ENOTEMPTY.
  // Seed a private copy from the cache instead, which leaves the install with
  // nothing to fetch, and publish it back below.
  const themes = path.join(cacheRoot, 'themes');
  const stagedThemes = path.join(workdir, 'themes');
  try {
    // A symlink in the cache is a local theme a run in some other directory
    // was given. Carried over, it would be served here too, to a document that
    // vivliostyle run on its own would never show it to; vivliostyle relinks
    // the local themes this run names.
    fs.cpSync(themes, stagedThemes, {
      recursive: true,
      filter: (src) => !fs.lstatSync(src).isSymbolicLink(),
    });
  } catch {
    // No cache yet, or another run was mid-publish: install from scratch.
    // What was copied before the error goes too: vivliostyle took the half
    // copied theme for installed and stopped on the files missing from it.
    fs.rmSync(stagedThemes, { recursive: true, force: true });
  }

  const pdf = outputPath(input, output);
  const outMd = path.join(workdir, `${workName(input)}.md`);
  const builtPdf = path.join(workdir, `${workName(input)}.pdf`);
  // Run from workdir: vivliostyle auto-loads vivliostyle.config.* from its cwd,
  // and such a config would override the entry/output we pass on the command line.
  // That same move would send a relative theme or stylesheet looking in the
  // workdir, so those are resolved first, against the directory mermaid-cli's
  // relative paths are already resolved against.
  const vivliostyleArgs = [
    'build',
    outMd,
    '-s',
    'A4',
    '-o',
    builtPdf,
    ...resolvePathArgs([...themeArgs(theme, config.vivliostyle), ...config.vivliostyle], process.cwd(), workdir),
  ];
  // Checked on the very arguments vivliostyle will get, before either tool runs.
  let mermaid;
  // Where a config's mermaid -o or -a sends a second mmdc run, or null.
  let exportTarget = null;
  try {
    mermaid = mermaidPaths(config.mermaid);
    if (mermaid.input !== undefined) {
      throw new Error('the input comes from the command line; drop -i from the config\'s "mermaid"');
    }
    exportTarget = mermaidExport(mermaid, path.resolve(input));
    // The export is written before vivliostyle runs, so a webpub output
    // holding it would empty it again.
    const protect = [
      ['the current directory', process.cwd()],
      ["the input's directory", srcDir],
      ['the input', path.resolve(input)],
    ];
    if (exportTarget) protect.push(['the mermaid export', exportTarget.dir]);
    if (exportTarget?.markdown) protect.push(['the mermaid export', exportTarget.out]);
    const extra = vivliostyleOutputs(vivliostyleArgs.slice(1), workdir).filter((o) => o !== builtPdf);
    checkConfigOutputs(extra, { pdf, protect });
    checkMermaidExport(mermaid, config.mermaid, { input: path.resolve(input), pdf });
  } catch (err) {
    console.error(`merv: ${err.message}`);
    process.exit(1);
  }

  // Config tokens go last so they can override the arguments merv chose for the
  // options where the child tool lets the last occurrence win.
  const own = [
    '-i',
    // Absolute, so an input named "-x.md" (reachable after --) is not taken
    // for an option.
    path.resolve(input),
    '-o',
    outMd,
    '-a',
    fs.mkdtempSync(path.join(workdir, DIAGRAMS_PREFIX)),
  ];
  // Except for where mmdc writes: the build needs its own copy in the workdir,
  // so merv's paths are repeated after a config that sets -o or -a, and a
  // second run gives the user what those asked for. That run is mmdc's own,
  // so the files, their names and the links between them come out as mmdc
  // alone would write them, rather than as merv would imitate it.
  // Diagrams in PDF format are for the export only: the build's are images in
  // the page, which an <img> cannot show as a PDF.
  const ownFormat = mermaid.outputFormat === 'pdf' ? ['-e', 'svg'] : [];
  runTool('@mermaid-js/mermaid-cli', 'mmdc', [...own, ...config.mermaid, ...(exportTarget ? own : []), ...ownFormat]);
  // Printed once the PDF is in place, after vivliostyle's output rather than
  // lost above it.
  let exportNotes = [];
  if (exportTarget) {
    // Set before the run, which can fail having written part of the export.
    exportAhead =
      `the mermaid export in ${exportTarget.dir} may be updated, but ${pdf} is not; ` +
      'fix the error above and run merv again';
    const before = diagramSnapshot(exportTarget);
    runTool('@mermaid-js/mermaid-cli', 'mmdc', ['-i', path.resolve(input), ...config.mermaid]);
    exportNotes = mermaidExportNotes(exportTarget, { srcDir, configPath });
    const stale = staleDiagrams(exportTarget, before, pdf);
    if (stale.length) {
      exportNotes.push(
        `${exportTarget.dir} has diagrams this export did not write: ${stale.join(', ')}; delete them if unused`
      );
    }
  }
  // A missing image still builds, as Chrome's broken-image icon, so the exit
  // status alone would never tell the user.
  // Only the input's directory, not the cwd as well: vivliostyle building the
  // same document itself loads nothing from outside it, and merv reaches no
  // further than vivliostyle does.
  const { missing, refused } = prepareMarkdown(outMd, srcDir, workdir);
  for (const ref of missing) console.error(`merv: referenced file not found: ${ref} (looked in ${srcDir})`);
  for (const { ref, link } of refused) {
    const leads = link ? `, a link to ${link}` : '';
    console.error(`merv: referenced file is outside ${srcDir}, so not included: ${ref}${leads}`);
  }
  runTool('@vivliostyle/cli', 'vivliostyle', vivliostyleArgs, workdir);
  try {
    commitPdf(builtPdf, pdf);
  } catch (err) {
    console.error(`merv: ${err.message}`);
    process.exit(1);
  }
  exportAhead = null;
  // The tools above name the copy in the workdir; this is the file the user
  // gets.
  console.error(`merv: wrote ${pdf}`);
  for (const note of exportNotes) console.error(`merv: ${note}`);

  // Swap the freshly installed themes in so the next run starts from them. The
  // gap where no cache exists is a rename apart, and a run that hits it just
  // installs from scratch.
  try {
    const replaced = `${themes}-replaced-${process.pid}`;
    if (fs.existsSync(themes)) fs.renameSync(themes, replaced);
    fs.renameSync(stagedThemes, themes);
    fs.rmSync(replaced, { recursive: true, force: true });
  } catch {
    // Losing the cache update only costs the next run an install.
  }
}

// Importing this file (the tests do) must not start a build. The bin entry is a
// symlink, so compare against what it resolves to.
const entry = process.argv[1] && fs.existsSync(process.argv[1]) ? fs.realpathSync(process.argv[1]) : '';
if (entry === __filename) {
  // An exception that escapes -- a missing dependency, an unwritable cache --
  // is reported as a message, not a stack trace.
  try {
    main();
  } catch (err) {
    console.error(`merv: ${err.message}`);
    process.exit(1);
  }
}
