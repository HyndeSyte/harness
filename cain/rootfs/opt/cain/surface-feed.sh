#!/bin/bash
# Cain's view of the surface feed (Cain 0.21.0), which uploads a signed snapshot of his open list to
# Dane's site after each change (feed/main.ts, root; the upload runs as its own user, surface).
#   surface-feed.sh status     one line: the last good upload, the last refusal's class, the next due,
#                              or why it is off
#   surface-feed.sh rerun      asks for an upload now (still at most once a minute, and not while a
#                              refusal waits for a change to the record or the filter config)
#   surface-feed.sh add <term> proposes a private term: appended to /data/cain/surface/pending-terms.txt,
#                              which the feed merges into the terms by itself (additions only)
#   surface-feed.sh words      a word refusal's words alone (/data/surface-feed/diag/rejected-tokens.txt)
#   surface-feed.sh places     the last run's places and reasons, never a word (diag/last-run.txt)
#   surface-feed.sh merged     what the last merge of pending terms did (diag/pending-result.txt)
# The filter config itself (/data/surface-policy) is root's: removing a term, or adding allow words,
# names or areas, is the owner's step. Never relay a word, a row or a snapshot anywhere.
set -u
D=/data/cain/surface
G=/data/surface-feed/diag
case "${1:-}" in
  status) cat /data/surface-feed/status.txt 2>/dev/null || echo "surface feed: no status yet (the App hasn't started it)" ;;
  rerun) [ -d "$D" ] && [ ! -L "$D" ] || { echo "no $D yet" >&2; exit 1; }
         date -u +%FT%TZ > "$D/.rerun" && echo "asked the surface feed for an upload now; status shows when it ran" ;;
  add) shift; t="$*"
       case "$t" in ""|*$'\n'*) echo "usage: surface-feed.sh add <one term>" >&2; exit 2 ;; esac
       [ -d "$D" ] && [ ! -L "$D" ] || { echo "no $D yet" >&2; exit 1; }
       printf '%s\n' "$t" >> "$D/pending-terms.txt" && echo "proposed; the feed merges it within a few seconds (merged says how it went)" ;;
  words) cat "$G/rejected-tokens.txt" 2>/dev/null || echo "no refused words from the last run" ;;
  places) cat "$G/last-run.txt" 2>/dev/null || echo "no run yet" ;;
  merged) cat "$G/pending-result.txt" 2>/dev/null || echo "no pending terms merged yet" ;;
  *) echo "usage: surface-feed.sh status | rerun | add <term> | words | places | merged" >&2; exit 2 ;;
esac
