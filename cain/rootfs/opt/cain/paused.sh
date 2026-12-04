# A backup's pause (Cain 0.25.1 round 1), for the run script's channel watchdog, watch.sh and unstick.sh:
# sourced, it defines two functions over backup.ts's marks, root's, in its folder under /run/cain:
#   backup_quiet [now]     0 while a pause stands (its "paused" mark, at most 3 hours 5 minutes old: a pause never
#                          outlasts its watcher) or for 10 minutes after its resume ("resumed"): nothing a pause
#                          left stale raises an alarm or asks a restart meanwhile (probe/core.ts backupQuiet)
#   backup_resumed_at      when the last pause ended, or 0: a stretch that began before it counts from it
# Only a mark in a folder of root's (or the caller's own user's, in the tests), mode 0700, not a link, and a
# plain file of the same owner counts. Anything else reads as no pause.
BACKUP_MARKS="${BACKUP_DIR:-/run/cain/backup}"
BACKUP_QUIET_S="${BACKUP_QUIET_S:-600}"
BACKUP_PAUSE_MAX_S=11100   # backup.ts FREEZE_CAP_S and BUSY_MARGIN_S (round 2)
_backup_mark() {   # _backup_mark <name>: its numbers, on one line
  local d="$BACKUP_MARKS" f="$BACKUP_MARKS/$1" me
  me="$(id -u)"
  [ -d "$d" ] && [ ! -L "$d" ] && [ -f "$f" ] && [ ! -L "$f" ] || return 1
  case "$(stat -c '%u %a' "$d" 2>/dev/null)" in "0 700"|"$me 700") ;; *) return 1 ;; esac
  case "$(stat -c '%u' "$f" 2>/dev/null)" in 0|"$me") ;; *) return 1 ;; esac
  head -c 64 "$f" 2>/dev/null | head -n 1 | tr -cd '0-9 '
}
backup_resumed_at() {
  local l s a
  l="$(_backup_mark resumed)" || { echo 0; return 0; }
  read -r s a _ <<< "$l"
  case "$s$a" in ''|*[!0-9]*) echo 0 ;; *) if [ "$a" -ge "$s" ]; then echo "$a"; else echo 0; fi ;; esac
}
backup_quiet() {
  local now="${1:-$(date +%s)}" s r
  s="$(_backup_mark paused)" && s="${s%% *}" && [ -n "$s" ] && [ "$now" -ge "$s" ] && [ $((now - s)) -lt "$BACKUP_PAUSE_MAX_S" ] && return 0
  r="$(backup_resumed_at)"
  [ "$r" -gt 0 ] && [ "$now" -ge "$r" ] && [ $((now - r)) -lt "$BACKUP_QUIET_S" ]
}
