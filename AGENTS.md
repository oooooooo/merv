# Merv

`merv` is a single-file ESM CLI (`merv.js`) that runs `mmdc` and then
`vivliostyle build` as child processes. Everything except the tests lives in
that one file. See README.md for what the tool does; this file is only for
what is not obvious from reading the code.

## Tests

Run `npm test`. The script globs `"test/*.test.mjs"` deliberately — a bare
`node --test test/` fails with MODULE_NOT_FOUND here.

Each test file is a plain top-level script, not a suite of `test()` blocks: it
asserts, prints `<name> test passed`, and cleans up in a `finally`. Follow that
shape. Files named `*.mjs` without `.test` (`test/pdf.mjs`) are helpers and are
not picked up by the glob.

Most of the suite's runtime is real PDF builds at roughly 4s each, so add one
only when a unit assertion genuinely cannot show the same thing — and make it
assert an *effect*. A build that merely exits 0 proves almost nothing: dropped
arguments and unrendered images both still exit 0.

There are no poppler tools in this environment. Read PDFs through
`test/pdf.mjs` (`readPdf`, `pageCount`, `pageWidth`, `imageSizes`). Note that
object dictionaries sit in the file uncompressed while the page tree is inside
a compressed object stream, which is why `readPdf` returns both. Where raster
images are drawn on a page, which a page count does not show, `imageBounds`
reads through the mupdf that `@vivliostyle/cli` depends on.

## Invariants that look like cruft but are not

Each of these was a bug once. Confirm you understand the failure before
undoing any of them.

- **The page break CSS travels inside the document** as a `<style>` appended by
  `prepareMarkdown`, not via vivliostyle's `--css`. `--css` holds a single
  value, so a `merv.json` passing its own would silently replace the rules.
  It is appended, never prepended, so YAML frontmatter stays on line 1.
- **The `:has(> .merv-pagebreak)` rule** exists for themes that lay a section
  out as a fixed-height flex box (theme-slide): a break inside one is never
  taken. Test any page break change against theme-slide, not just the default.
- **Each run gets its own `mkdtemp` workdir, and the theme cache is staged into
  it and swapped back by rename.** vivliostyle installs into `<cwd>/themes`
  during a build, so a shared directory makes concurrent runs race. Cleanup
  hangs off `process.on('exit')` because `runTool` calls `process.exit`.
  Symlinks in the cache are not staged: they are local themes from runs in
  other directories, and a document there could load files through them.
- **Config tokens are appended after merv's own arguments** so they win where
  the child tool lets the last occurrence win.
- **Except mmdc's `-i`, `-o` and `-a`, which merv repeats after a config that
  sets `-o` or `-a`, then runs mmdc again with the config as written.** The
  build needs mmdc's output in the workdir; the second run gives the user what
  they asked for, named and linked by mmdc itself. Copying the files out and
  relinking them in merv was considered and dropped: it would have to track
  mmdc's naming, its image-only mode for `-o x.png`, `-e`, `-o -` and more.
  `MMDC_OPTIONS` is what finds those options, and `test/deps.test.mjs` holds it
  to `mmdc --help`.
- **A document's scripts are allowed, because math needs them.** VFM typesets
  `$...$` by adding a `<script>` that loads MathJax from cdnjs, and
  vivliostyle's `allowScripts=false` stops every document script, MathJax
  included, so math comes out as raw TeX with the build still exiting 0.
  Passing it by default was tried and reverted for that reason. The cost is
  that a document's own scripts run in a Chrome started with
  `--disable-web-security`; README says to convert only documents you trust,
  or to set `allowScripts=false` in `merv.json` for one you do not.
- **Assets are copied only from under the input's directory, checked on the
  real path.** A copied file is served to the page and, if an image, embedded
  in the PDF, so without the check a document could pull in any file the user
  can read via `../`, an absolute path or a symlink. Not the cwd as well:
  vivliostyle building the same document itself loads nothing from outside the
  input's directory, cwd or not, and merv reaches no further than vivliostyle.
  `file://` references need no handling: Chrome refuses them.
- **A config's `-T` replaces merv's, by dropping merv's.** `--theme` is
  variadic, so a second `-T` adds a theme instead of replacing the first.
- **A `-T` value is a local path only when vivliostyle would read it as one**:
  `localTheme` takes vivliostyle's steps, a `.css` file and then the
  `npm-package-arg` vivliostyle loads, which reads the value alone. Probing
  the file system let a cwd directory named `@vivliostyle/theme-techbook`
  replace the default theme; accepting only `./`, `../` and absolute paths
  broke `-T themes/mine`.
- **merv's own mmdc run writes into `<workdir>/_diagrams-<random>`**, and only
  references into it are taken for mmdc's. Next to the intermediate Markdown,
  a diagram named `chapter-1.svg` hid the document's own `chapter-1.svg`, and
  a fixed name would let a document's own folder by that name do the same.
  A config's `-e pdf` is overridden with `-e svg` for that run only, since an
  `<img>` cannot show a PDF.
- **`commitPdf`'s staging file has a random name and is created with `wx`.** A
  pid-based name let a link planted in a shared output directory be followed.
- **A document cannot choose its theme, and `test/paths.test.mjs` pins that.**
  vivliostyle honours a frontmatter `vfm.theme` only for entries listed in a
  vivliostyle config, not for the single input merv passes. If a vivliostyle
  update makes that test fail, a document could name a package for vivliostyle
  to install, overriding `-T`: strip the key in `prepareMarkdown` before
  bumping.
- **Local stylesheets are copied into the workdir, not just made absolute.**
  vivliostyle serves the document from a server rooted at its cwd and answers
  404 for anything outside, so an absolute path to a CSS theme builds with the
  theme silently missing.
- **`@vivliostyle/vfm` is a direct dependency pinned to the version
  `@vivliostyle/cli` pins.** merv asks it what is code so that it agrees with
  the renderer; `test/deps.test.mjs` fails when a CLI bump leaves them apart.
- **`npm-shrinkwrap.json` is a hand-kept copy of `package-lock.json`, and
  releases are published with npm 11.** The `overrides` that pin patched
  transitive dependencies only apply in this repository; users get them
  through the shrinkwrap. npm 12 neither writes the file nor packs it, so
  after any dependency change run `cp package-lock.json npm-shrinkwrap.json`
  (`test/deps.test.mjs` fails until you do).
- **Publish from a fresh clone, with npm 11:**

  ```sh
  git clone . /tmp/merv-release && cd /tmp/merv-release
  npm ci && npm test && npx npm@11 publish
  ```

  npm packs any `README.*` whatever `files` or `.npmignore` say, so the
  gitignored `README.pdf` a local `merv README.md` leaves behind would ship
  from a working copy. Where npm is set to `ignore-scripts`, as on the
  maintainer's machine, `prepublishOnly` does not run, hence the explicit
  `npm test`.
- **`npm run install:bin` installs the committed `HEAD` into `~/bin`**, or
  the bin directory given after `--`, the same way: from a fresh clone,
  packed by npm 11. It unpacks the tarball and
  runs `npm ci` there (`scripts/install-bin.sh`) rather than
  `npm install -g ./merv.tgz`: npm reads no shrinkwrap from a local tarball or
  directory, so that resolved the tree afresh, installing the `trim` 0.0.1 the
  overrides keep out, and failing when a fresh pick was newer than the
  machine's `min-release-age`. A registry install does honour the shrinkwrap.
  The script must not be named `install`, a lifecycle script that would run
  whenever anyone installs the package, and recursively on `npm install` here.
  The command is linked by absolute path, since a relative link is read from
  where it really is and `~/bin` may be a link. An existing `merv` that is not
  a link into this package is refused, read as npm's `bin-links` reads one.
- **`bin` is `merv.js`, not `./merv.js`.** npm strips a `./` target while
  publishing, which would ship a package with no command.

## Conventions

- Chat in Japanese; code, comments, docs and commit messages in English.
- Commits follow the repo's `conventional-commits` skill: the body must say
  *why*, and asking beats guessing.
- Comments explain why, not what — see the `code-comments` skill.
- Run `markdownlint` on any Markdown you touch.
- `git diff` here opens an external side-by-side viewer; use
  `git --no-pager diff --no-ext-diff` for output you need to read. `git add -p`
  is unavailable, and `du` is aliased to `dust`.
