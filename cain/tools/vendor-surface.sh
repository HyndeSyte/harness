#!/bin/bash
# Copies the surface exporter into Cain's image (cain/rootfs/opt/cain/surface), so his App's feed runs
# the same code from a git work tree of its own (the Dockerfile commits it at build). Run after any
# change to surface/export or surface/shared; cain/tests/surface-feed.test.ts fails while the copy differs.
#   cain/tools/vendor-surface.sh
set -eu
root="$(cd "$(dirname "$0")/../.." && pwd)"
src="$root/surface"; dst="$root/cain/rootfs/opt/cain/surface"
rm -rf "$dst/export" "$dst/shared" "$dst/starter"
mkdir -p "$dst/export/names" "$dst/shared" "$dst/starter"
for f in index.ts lib.ts common-words.txt name-words.txt vocabulary.txt; do cp "$src/export/$f" "$dst/export/$f"; done
cp "$src/export/names/"*.txt "$dst/export/names/"
cp "$src/shared/canonical.ts" "$src/shared/snapshot.ts" "$dst/shared/"
cp "$src/export/fixtures/exporter.json" "$src/export/fixtures/private-terms.txt" "$dst/starter/"
echo "copied the exporter into $dst"
