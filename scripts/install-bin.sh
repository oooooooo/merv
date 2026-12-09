#!/bin/sh
# Usage: npm run install:bin [-- <bin directory>]    (default: ~/bin)
#
# Install the committed HEAD as the merv command in a bin directory, the way
# a release installs: from a fresh clone, packed by npm 11, with the
# dependency tree npm-shrinkwrap.json records. The package goes in
# <bin directory>/../lib/node_modules, the layout npm uses for a prefix, so
# installs into different directories stay apart.
#
# Not "npm install -g ./merv.tgz": npm reads no shrinkwrap from a local
# tarball or directory, so it resolved the tree afresh. That installed what
# the overrides exist to keep out (trim 0.0.1, an old minimatch), and failed
# outright when a fresh resolution picked a version newer than the machine's
# min-release-age allows. "npm ci" in the unpacked package does honour it.
set -eu

if [ $# -gt 1 ]; then
  echo 'usage: npm run install:bin [-- <bin directory>]' >&2
  exit 2
fi
bin=${1:-$HOME/bin}
# npm runs a script from the package root, so a relative path is taken from
# where npm was run, which npm passes as INIT_CWD.
case $bin in
  /*) ;;
  *) bin=${INIT_CWD:-$PWD}/$bin ;;
esac
# Spelled out absolute, without "." or "..", but with a link to a directory
# (~/bin -> dotfiles/bin) kept as written, so the package goes beside the bin
# directory as the user sees it.
bin=$(node -p 'require("path").resolve(process.argv[1])' "$bin")
prefix=$(dirname "$bin")
# From HEAD, which is what gets installed.
name=$(git show HEAD:package.json | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).name')
pkg="$prefix/lib/node_modules/$name"
link="$pkg/merv.js"

# A merv that is not this package's, such as a script of the user's own, is
# left alone. This package's is a link into it, read from where the link sits
# as npm's bin-links reads it, however the link is spelled: absolute as below,
# or relative as npm and earlier versions of this script made it; and in any
# case, as a case-insensitive file system reads it.
if [ -e "$bin/merv" ] || [ -L "$bin/merv" ]; then
  if ! node -e '
    const fs = require("fs"), path = require("path");
    const [at, pkg] = process.argv.slice(1);
    let to;
    try { to = path.resolve(path.dirname(at), fs.readlinkSync(at)); } catch { process.exit(1); }
    process.exit(to.toLowerCase().startsWith(pkg.toLowerCase() + path.sep) ? 0 : 1);
  ' "$bin/merv" "$pkg"; then
    echo "install-bin: $bin/merv exists and is not this package's merv: remove it, or install into another directory" >&2
    exit 1
  fi
fi

work=$(mktemp -d)
stage=
trap 'rm -rf "$work" ${stage:+"$stage"}' EXIT

git clone -q . "$work/src"
(cd "$work/src" && npx -y npm@11 pack -q --pack-destination "$work" >/dev/null)

# Staged beside the install, so the swap below is a rename on one file system.
stage="$pkg.new.$$"
mkdir -p "$stage"
tar -xzf "$work"/*.tgz -C "$stage" --strip-components=1
(cd "$stage" && npx -y npm@11 ci --omit=dev --no-audit --no-fund)

rm -rf "$pkg"
mv "$stage" "$pkg"
stage=
chmod +x "$link"
mkdir -p "$bin"
# Absolute: a relative link is read from where the link really is, which for
# a bin directory reached through a link is not beside the package.
ln -sfn "$link" "$bin/merv"
echo "installed $(node -p 'require(process.argv[1]).version' "$pkg/package.json") at $bin/merv"
