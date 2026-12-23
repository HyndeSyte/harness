#!/bin/bash
# One supervisor for one long-running part of the App (Cain 0.35.5): it starts the part, starts it again each
# time it ends, and nothing else ever starts it.
#   serve.sh <name> <what it is, in plain words> <seconds before a restart> <command...>
# One copy only, by two things:
#   One supervisor: it holds the kernel lock <name>.sup (flock, /run/cain/serve), which goes when it does. A second
#   one waits 30 seconds (the first may be stopping), then leaves.
#   A mark on the part: a number of its own as its limit on POSIX message queues (prlimit), which nothing here uses.
#   The kernel gives it to every process the part starts, theirs too, whatever user, group or session they move to,
#   and shows it to everyone (/proc/<pid>/limits; other users' open files and environment root can't read here). At
#   each end of the part, before each start and at a stop, all that carry it get a TERM, 5 seconds, then a KILL, and
#   nothing starts while one is left. Not found: a process that changed this limit of its own, and work handed to a
#   program outside the part. Nothing else in the App carries it.
# The run script starts this under setpriv --pdeathsig TERM, and this starts the part the same way: when either
# dies, however it dies, the kernel sends what it started a TERM.
# 3 ends in a row (runs under 10 minutes) or 5 in 4 hours tell him once (notice.sh tell service, tried again at
# each end until kept). Three restarts wait the part's own seconds, then the wait doubles up to 10 minutes, for
# ever. Times are /proc/uptime. notice.sh's tick takes the alarm down after an hour with no end (the .bad mark).
# A part that hangs without ending isn't seen.
set -u
name="${1:?name}"; label="${2:?label}"; base="${3:?seconds}"; shift 3
DIR="${SERVE_DIR:-/run/cain/serve}"; NOTICE="${SERVE_NOTICE:-/opt/cain/notice.sh}"
ROW_MAX=3; WIN_MAX=5; WIN_S="${SERVE_WIN_S:-14400}"; OK_S="${SERVE_OK_S:-600}"; SLOW_S="${SERVE_SLOW_S:-600}"
STOP_S="${SERVE_STOP_S:-5}"; SUP_S="${SERVE_SUP_S:-30}"
sup="$DIR/$name.sup"; bad="$DIR/$name.bad"
mark=$(( 10000 + $(printf %s "$name" | cksum | cut -d ' ' -f 1) % 50000 ))   # lowered from 819200; serve.test.ts: no two parts share one
say() { echo "[cain] $label: $*"; }
now() { local u=""; { read -r u _ < /proc/uptime; } 2>/dev/null || u="$SECONDS"; echo "${u%%.*}"; }
# Started by a run script that died before the kernel could be asked for its death signal: leave.
[ -z "${SERVE_PARENT:-}" ] || [ "$PPID" = "$SERVE_PARENT" ] || exit 0
unset SERVE_PARENT

child=""; nap=""
# The living processes of the part (a zombie is gone), its first one even before it has its mark.
ours() {
  local f p
  {
    for f in $(grep -lsE "^Max msgqueue size +$mark +$mark " /proc/[0-9]*/limits); do
      p="${f//[!0-9]/}"
      grep -qs '^State:[[:space:]]*[ZX]' "/proc/$p/status" || echo "$p"
    done
    [ -z "$child" ] || ! kill -0 "$child" 2>/dev/null || echo "$child"
  } | sort -u
}
gone() { [ -z "$(ours)" ] && [ -z "$(ours)" ]; }   # twice: one look can miss a process whose parent ends meanwhile
# Ends them all: 0 once none is left. With a word, what it ends is said in the log.
end_all() {
  local pids t0 i
  gone && return 0
  pids="$(ours | tr '\n' ' ')"
  [ -z "${1:-}" ] || say "ending what an earlier copy left running (process ${pids% })"
  kill -TERM $pids 2>/dev/null
  t0="$(now)"
  while [ $(( $(now) - t0 )) -lt "$STOP_S" ]; do sleep 0.2 7<&-; gone && return 0; done
  for ((i = 0; i < 10; i++)); do kill -KILL $(ours) 2>/dev/null; sleep 0.2 7<&-; gone && return 0; done
  return 1
}
stop() {
  trap '' TERM
  [ -n "$child" ] || child="${!:-}"   # a TERM that came right between a start and its pid being kept
  [ -z "$nap" ] || kill "$nap" 2>/dev/null
  end_all
  exit 0
}
trap stop TERM

mkdir -p -m 0700 "$DIR" 2>/dev/null
{ : >> "$sup" && exec 7< "$sup"; } 2>/dev/null \
  || { say "its lock can't be made in $DIR, so it isn't started: nothing else keeps it to one copy"; exit 1; }
flock -w "$SUP_S" 7 || exit 0

# notice.sh gets none of the part's environment (its keys are in there), only what it needs.
tell() {
  local v keep=()
  for v in PATH HOME LANG LC_ALL TMPDIR CAIN_AS; do [ -z "${!v:-}" ] || keep+=("$v=${!v}"); done
  env -i "${keep[@]}" "$NOTICE" tell service "$label" 7<&- < /dev/null
}

row=0; ends=(); told=""; raised=""
while :; do
  rc="none: an earlier copy can't be ended, so it wasn't started"; t0="$(now)"
  if end_all left; then
    t0="$(now)"
    prlimit --msgqueue="$mark:$mark" setpriv --pdeathsig TERM "$@" 7<&- 2>&1 &
    child=$!
    wait "$child"; rc=$?
    child=""
  fi
  t1="$(now)"; ran=$(( t1 - t0 ))
  end_all left || true
  # The tick took the alarm down (an hour with no end): the counts start over, and it may be raised again.
  if [ -n "$raised" ] && [ ! -e "$bad" ]; then raised=""; told=""; row=0; ends=(); fi
  [ "$ran" -lt "$OK_S" ] || row=0
  row=$(( row + 1 )); ends+=("$t1")
  while [ $(( t1 - ends[0] )) -gt "$WIN_S" ]; do ends=("${ends[@]:1}"); done
  d="$base"
  for ((i = ROW_MAX; i < row && d < SLOW_S; i++)); do d=$(( d * 2 )); done
  [ "$d" -le "$SLOW_S" ] || d="$SLOW_S"
  say "ended (exit $rc) after $ran seconds, $row in a row, ${#ends[@]} in the last $(( WIN_S / 3600 )) hours; started again in $d seconds"
  if [ "$row" -ge "$ROW_MAX" ] || [ "${#ends[@]}" -ge "$WIN_MAX" ]; then
    touch "$bad" 2>/dev/null && raised=1
    [ -n "$told" ] || { tell && told=1; } || say "the alarm couldn't be kept yet: raised again at its next end"
  fi
  sleep "$d" 7<&- &
  nap=$!
  wait "$nap"
  nap=""
done
