#!/bin/sh
# Install the committed HEAD into $PREFIX/bin (default ~/bin) the way a
# release installs: from a fresh clone, packed by npm 11, with the
# dependency tree npm-shrinkwrap.json records.
#
# Not "npm install -g ./merv.tgz": npm reads no shrinkwrap from a local
# tarball or directory, so it resolved the tree afresh. That installed what
# the overrides exist to keep out (trim 0.0.1, an old minimatch), and failed
# outright when a fresh resolution picked a version newer than the machine's
# min-release-age allows. "npm ci" in the unpacked package does honour it.
set -eu

prefix=${PREFIX:-$HOME}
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
mkdir -p "$prefix/bin"
ln -sfn "../lib/node_modules/$name/merv.js" "$prefix/bin/merv"
echo "installed $(node -p "require('$pkg/package.json').version") at $prefix/bin/merv"
