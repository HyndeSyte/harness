#!/bin/bash
# Copies the surface exporter and the key list into Cain's image (cain/rootfs/opt/cain/surface), so his
# App's feed runs that code from a git work tree of its own (the Dockerfile commits it at build). Run after
# any change to surface/export, surface/shared or surface/public-keys.txt; cain/tests/surface-feed.test.ts
# fails while the copy differs. Everything under that folder is a copy: generated, never edited by hand.
#   cain/tools/vendor-surface.sh
set -eu
root="$(cd "$(dirname "$0")/../.." && pwd)"
src="$root/surface"; dst="$root/cain/rootfs/opt/cain/surface"
rm -rf "$dst"
mkdir -p "$dst/export/names" "$dst/shared"
for f in index.ts lib.ts link-records.ts common-words.txt name-words.txt vocabulary.txt; do cp "$src/export/$f" "$dst/export/$f"; done
cp "$src/export/names/"*.txt "$dst/export/names/"
cp "$src/shared/canonical.ts" "$src/shared/snapshot.ts" "$src/shared/v4.ts" "$src/shared/v5.ts" "$src/shared/v6.ts" "$src/shared/v7.ts" "$src/shared/v8.ts" "$src/shared/talk.ts" "$src/shared/tap.ts" "$src/shared/act.ts" "$src/shared/answer.ts" "$src/shared/calendar.ts" "$src/shared/moments.ts" "$src/shared/due.ts" "$src/shared/sealed.ts" "$src/shared/instant.ts" "$src/shared/plain.ts" "$src/shared/life.ts" "$src/shared/house.ts" "$src/shared/money.ts" "$dst/shared/"
cp "$src/public-keys.txt" "$dst/public-keys.txt"
echo "copied the exporter and the key list into $dst"
