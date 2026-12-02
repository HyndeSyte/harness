#!/bin/bash
# Cain's view of the site feed (feed/main.ts, root's; 0.22.0), which uploads his open list to Dane's site
# after each change, as its own user, never as cain.
#   surface-feed.sh status       its one status line: counts, the key-list line, the rotation, the last upload
#   surface-feed.sh add <term>   proposes a private term: appended to /data/cain/surface/pending-terms.txt;
#                                root adds plain words only (letters, spaces, ' and -, up to 48), additions only
# The filter itself, the dry run and the enable flag are root's and the owner's: nothing here reads them.
set -u
D=/data/cain/surface
case "${1:-}" in
  status) cat /data/surface-feed/status.txt 2>/dev/null || echo "surface feed: no status yet" ;;
  add) shift; t="$*"
       [[ "$t" =~ ^[A-Za-z][A-Za-z\'\ -]{1,47}$ ]] || { echo "usage: surface-feed.sh add <plain words, letters, spaces, ' and - only>" >&2; exit 2; }
       mkdir -p "$D" && printf '%s\n' "$t" >> "$D/pending-terms.txt" && echo "proposed; the feed adds it within a minute" ;;
  *) echo "usage: surface-feed.sh status | add <term>" >&2; exit 2 ;;
esac
