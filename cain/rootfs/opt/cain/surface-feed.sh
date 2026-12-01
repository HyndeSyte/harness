#!/bin/bash
# Cain's view of the surface feed (Cain 0.21.0), which uploads a signed snapshot of his open list to
# Dane's site after each change (feed/main.ts).
#   surface-feed.sh status   one line: the last good upload, the last refusal's class, the next due
#   surface-feed.sh rerun    commits /data/cain/surface/private-terms.txt and exporter.json as they are
#                            now and asks for an upload now (still at most once a minute)
# After a refusal, /data/cain/surface/last-run.txt names the places refused (file, line, field), never
# a word. Never relay a word, a row or a snapshot anywhere.
set -u
case "${1:-}" in
  status) cat /data/surface-feed/status.txt 2>/dev/null || echo "surface feed: no status yet (the App hasn't started it)" ;;
  rerun) exec bun /opt/cain/feed/side.ts rerun ;;
  *) echo "usage: surface-feed.sh status | rerun" >&2; exit 2 ;;
esac
