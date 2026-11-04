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
bin=${bin%/}
prefix=$(dirname "$bin")
work=$(mktemp -d)
stage=
trap 'rm -rf "$work" ${stage:+"$stage"}' EXIT

git clone -q . "$work/src"
(cd "$work/src" && npx -y npm@11 pack -q --pack-destination "$work" >/dev/null)
name=$(node -p "require('$work/src/package.json').name")

# Staged beside the install, so the swap below is a rename on one file system.
pkg="$prefix/lib/node_modules/$name"
stage="$pkg.new.$$"
mkdir -p "$stage"
tar -xzf "$work"/*.tgz -C "$stage" --strip-components=1
(cd "$stage" && npx -y npm@11 ci --omit=dev --no-audit --no-fund)

rm -rf "$pkg"
mv "$stage" "$pkg"
stage=
chmod +x "$pkg/merv.js"
mkdir -p "$bin"
ln -sfn "../lib/node_modules/$name/merv.js" "$bin/merv"
echo "installed $(node -p "require('$pkg/package.json').version") at $bin/merv"
