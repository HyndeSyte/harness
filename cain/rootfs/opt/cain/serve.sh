#!/bin/bash
# One supervisor for one long-running part of the App (Cain 0.35.5): it starts the part, starts it again each
# time it ends, and nothing else ever starts it.
#   serve.sh <name> <what it is, in plain words> <seconds before a restart> <command...>
# One copy only, kept by two kernel locks (flock) in /run/cain/serve, which go when their holders do:
#   <name>.sup  this supervisor's alone. A second one for the same part waits 30 seconds (an earlier one may
#               still be stopping), then leaves.
#   <name>.run  taken before each start, on a descriptor the part and everything it starts inherit, so it is
#               held until every process of a copy is gone. Whoever still holds it 20 seconds later belongs to
#               a supervisor that is dead (this one holds .sup), and is killed.
# The run script starts it under setpriv --pdeathsig TERM, and it starts the part the same way: when the run
# script dies, however it dies, the kernel sends this the TERM, and when this dies the part gets it.
# Every end counts. In a row: ends of runs shorter than 10 minutes. In a window: ends in the last 4 hours,
# however long each ran. At 3 in a row or 5 in the window he is told once (notice.sh tell service), tried
# again at each later end until notice.sh has kept it. The first 3 restarts wait the part's own seconds,
# then the wait doubles up to 10 minutes, and it keeps trying for ever. Times come from /proc/uptime, which a
# change of the clock doesn't move. notice.sh's tick takes the alarm down after an hour with no end (the .bad
# mark, touched at each one). A part that hangs without ending isn't seen here.
set -u
name="${1:?name}"; label="${2:?label}"; base="${3:?seconds}"; shift 3
DIR="${SERVE_DIR:-/run/cain/serve}"; NOTICE="${SERVE_NOTICE:-/opt/cain/notice.sh}"
ROW_MAX=3; WIN_MAX=5; WIN_S="${SERVE_WIN_S:-14400}"; OK_S="${SERVE_OK_S:-600}"; SLOW_S="${SERVE_SLOW_S:-600}"
STOP_S="${SERVE_STOP_S:-5}"; OLD_S="${SERVE_OLD_S:-20}"; SUP_S="${SERVE_SUP_S:-30}"
sup="$DIR/$name.sup"; run="$DIR/$name.run"; bad="$DIR/$name.bad"
say() { echo "[cain] $label: $*"; }
now() { local u=""; { read -r u _ < /proc/uptime; } 2>/dev/null || u="$SECONDS"; echo "${u%%.*}"; }
# Started by a run script that died before the kernel could be asked for its death signal: leave.
[ -z "${SERVE_PARENT:-}" ] || [ "$PPID" = "$SERVE_PARENT" ] || exit 0
unset SERVE_PARENT

child=""; nap=""
stop() {
  local i
  trap '' TERM
  [ -z "$nap" ] || kill "$nap" 2>/dev/null
  if [ -n "$child" ]; then
    kill -TERM "$child" 2>/dev/null
    for ((i = 0; i < STOP_S * 5; i++)); do kill -0 "$child" 2>/dev/null || break; sleep 0.2; done
    [ "$i" -lt $(( STOP_S * 5 )) ] || kill -KILL "$child" 2>/dev/null
  fi
  exit 0
}
trap stop TERM

mkdir -p -m 0700 "$DIR" 2>/dev/null
{ : >> "$sup" && exec 7< "$sup"; } 2>/dev/null \
  || { say "its lock can't be made in $DIR, so it isn't started: nothing else keeps it to one copy"; exit 1; }
flock -w "$SUP_S" 7 || exit 0

# The .run lock for the next copy; 1 when it can't be had.
take() {
  local f p
  { : >> "$run" && exec 8< "$run"; } 2>/dev/null || return 1
  flock -w "$OLD_S" 8 && return 0
  for f in /proc/[0-9]*/fd/*; do
    [ "$f" -ef "$run" ] || continue
    p="${f#/proc/}"; p="${p%%/*}"
    [ "$p" = "$$" ] || { say "ending process $p, left by an earlier copy"; kill -KILL "$p" 2>/dev/null; }
  done
  flock -w 5 8 && return 0
  exec 8<&-
  return 1
}

row=0; ends=(); told=""; raised=""
while :; do
  rc="no lock"; t0="$(now)"
  if take; then
    setpriv --pdeathsig TERM "$@" 7<&- 2>&1 &
    child=$!
    wait "$child"; rc=$?
    child=""
    exec 8<&-
  fi
  t1="$(now)"; ran=$(( t1 - t0 ))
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
    [ -n "$told" ] || { "$NOTICE" tell service "$label" 7<&- < /dev/null && told=1; } || say "the alarm couldn't be kept yet: raised again at its next end"
  fi
  sleep "$d" 7<&- &
  nap=$!
  wait "$nap"
  nap=""
done
