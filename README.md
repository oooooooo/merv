# Merv

Markdown with Mermaid → themed PDF, via
[`@mermaid-js/mermaid-cli`](https://github.com/mermaid-js/mermaid-cli) and
[`@vivliostyle/cli`](https://github.com/vivliostyle/vivliostyle-cli).
Layout is automatic; write `<!-- pagebreak -->` for a manual page break.

`merv` = `mer`maid + `v`ivliostyle.

## Usage

```sh
npx @noooooooode/merv input.md && open input.pdf
```

Or

```sh
npm install -g @noooooooode/merv
merv input.md && open input.pdf
```

Needs Node.js **>= 22.13.0**. The first run is slow: Puppeteer downloads a
headless Chrome, around 650 MB, into `~/.cache/puppeteer`, shared and reused
after that.

### Options

```text
Usage: merv [options] [--] input.md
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
```

- A failed build leaves the previous PDF untouched.
- A local file referenced as an image (`![]()`, `<img src>`) or by a link
  reference definition that `merv` cannot find, or leaves out (see
  [Security](#security)), is reported on stderr; the build still succeeds.
  Other local files, such as a stylesheet named in frontmatter `link:` or by
  `<link href>`, are not loaded, and not reported.
- `--keep-work-dir` keeps the intermediate Markdown, diagrams and copied
  images, for when a PDF comes out wrong.

### Page breaks

```md
The end of one page.

<!-- pagebreak -->

The start of the next.
```

The marker works with any theme, in upper or lower case, and is ignored inside
code. One that would leave a blank page is dropped.

### Diagrams

A diagram taller than a page is shrunk to fit on one.

### Themes

| `-T` value                       | Meaning                                |
| -------------------------------- | -------------------------------------- |
| `@vivliostyle/theme-slide`       | A package                              |
| `my-theme`                       | A package, even if `./my-theme` exists |
| `./my-theme`, `themes/my-theme`  | A theme directory with `package.json`  |
| `./style.css`, `style.css`       | A stylesheet                           |

A value is a package or a directory as `vivliostyle` reads it. Local paths are
resolved against the current directory. A stylesheet is copied
on its own, so files it pulls in by relative path — `@import`, fonts, images —
are lost; use a theme directory for those.

## Configuration

A `merv.json` or `.merv.json` passes arguments straight to the two tools
underneath. A config can run code; see [Security](#security).

### Which file is used

| Order | Where `merv` looks                                    |
| ----- | ----------------------------------------------------- |
| 1     | Current directory                                     |
| 2     | `$XDG_CONFIG_HOME/merv/` (default: `~/.config/merv/`) |
| 3     | `$HOME`                                               |

- In each place, `merv.json` is looked for before `.merv.json`.
- The first file found is used; the others are not merged. None found means
  no config. The input's directory is not searched.
- `--config <file>` uses only that file, and a missing one is an error.
  `--no-config` uses none. The two cannot be combined.
- `--verbose` prints which config was used.

### What goes in it

```json
{
  "mermaid": ["-t", "dark", "-b", "transparent"],
  "vivliostyle": ["--press-ready", "-s", "B5"]
}
```

A JSON object with up to two keys, `mermaid` and `vivliostyle`, each an array
of strings. Each string is one argument, not a shell command line. Any other
key, a value of another type, or invalid JSON stops the build with an error.

### How arguments combine

A config's arguments come after `merv`'s own, so where a tool takes the last
occurrence, the config wins: `"-s", "B5"` overrides `merv`'s A4. `-T` is
different: `vivliostyle` would add a second theme, so `merv` drops its own,
and a config's `-T` replaces both the default and one on the command line.
`--verbose` prints each tool's arguments.

### Paths

`mermaid-cli` runs in the current directory, so its paths are read from
there. `vivliostyle` does not, so for its `-T`, `--style`, `--user-style`,
`--config`, `--executable-browser` and `--vite-config-file`, `merv` resolves a
value against the current directory when a file is there, and passes a
package name or URL as written; `-o` is always resolved. A config in `$HOME`
or `$XDG_CONFIG_HOME` should name files by absolute path.

### Outputs

A `-o` or `-a` for `mermaid` is honoured as `mmdc` alone would honour it — the
Markdown and its diagrams for `-o x.md`, the diagrams alone for `-a` or
`-o x.png` — by a second run of `mmdc`; the PDF is built from `merv`'s own.
Refused: a `-i` for `mermaid`, an export that would overwrite the input or the
PDF, under its own name or another, and a `--` alongside `-o` or `-a`. With
`-e pdf`, the PDF's own diagrams are still SVG, as an image in a page cannot
be a PDF.

A `-o` for `vivliostyle` writes an extra output in addition to `merv`'s PDF,
and is not kept safe if the build fails. `merv` refuses one that is its own
PDF, or that holds the current directory, the input's directory, the input or
the `mermaid` export: an output without an extension is a webpub directory,
which `vivliostyle` empties first. The check compares paths as written, so it
does not see through a symlink.

## Security

`merv` gives a document no more reach than `vivliostyle` and `mermaid-cli`
do, and a little less: a local file is checked on its real path, so a
symlink in the input's directory that leads out of it is left out, where
`vivliostyle` would follow it.
**Only convert documents you trust.**

| What                          | Behavior                                   |
| ----------------------------- | ------------------------------------------ |
| Scripts in the document       | Run, as in `vivliostyle`; math needs them  |
| Remote images and stylesheets | Fetched                                    |
| Local files                   | Only from the input's directory, real path |
| `vfm.theme` in frontmatter    | Ignored                                    |
| A `merv.json`                 | Can run code; treat one as executable      |

Scripts run in a Chrome with web security off, so they, like remote images,
can request any URL your machine can reach. For a document you do not trust,
turn scripts off; its math then shows as raw TeX:

```json
{"vivliostyle": ["--viewer-param", "allowScripts=false"]}
```

Only the last `--viewer-param` counts, so join other viewer settings into it:
`"allowScripts=false&pixelRatio=2"`.

## Troubleshooting

### Chrome fails to start on Linux

Ubuntu 23.10 and later restrict the unprivileged user namespaces Chrome's
sandbox needs; the error usually mentions `No usable sandbox!`. The fix needs
root, such as an AppArmor profile for Puppeteer's Chrome; see
[Puppeteer's troubleshooting guide](https://pptr.dev/troubleshooting).

## How it works

Each run works in a private directory. The PDF replaces the one at the output
path only if it starts with a PDF header and ends with an end-of-file marker,
which catches a missing or truncated file:

```mermaid
flowchart TD
    input["input.md"] --> mmdc["mmdc<br/>Mermaid blocks → SVG"]
    mmdc --> prepare["merv<br/>copy images, page breaks, diagram sizing"]
    prepare --> viv["vivliostyle build<br/>theme, page layout"]
    viv --> check{"PDF header<br/>and end marker?"}
    check -- yes --> output["input.pdf"]
    check -- no --> keep["previous input.pdf kept"]
```

## License

[MIT](LICENSE)
