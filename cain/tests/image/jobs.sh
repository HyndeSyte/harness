#!/bin/bash
# (Cain 0.35.14) The App's repeating jobs with real processes, run in the image by c1.sh: the run script's own job(), the
# probe's own check, real kills. One job is killed from outside, one hangs with a child and is deaf to a plain stop, one
# dies at once every time. Each runs again; Cain gets one line for those that are late, and Dane none before his 2 hours.
set -euo pipefail
W="$(mktemp -d)"; DUE=/run/cain/due DUE_KEPT=/data/due Q=/data/relay.queue
die() { echo "FAIL: $*" >&2; tail -n 30 "$W/log" "$Q" >&2 || true; exit 1; }
soon() { local _; for _ in $(seq 100); do "$@" && return 0; sleep 0.2; done; return 1; }
runs() { [ "$(cat "$W/$1" 2>/dev/null | wc -l)" -ge "$2" ]; }   # the job was started so often
gone() { ! [ -e "/proc/$1" ] || grep -q ') Z' "/proc/$1/stat" 2>/dev/null; }
bashio::log.warning() { echo "$*"; }
mkdir -p -m 700 "$DUE" "$DUE_KEPT"
. <(sed -n '/^mark() {/,/^turn() /p' /etc/services.d/cain/run)
( job killed 3600 1 "a first thing" bash -c 'echo $$ >> "$0"; exec sleep 900' "$W/killed" ) >> "$W/log" 2>&1 &
( job hung 4 1 "a second thing" bash -c 'trap "" TERM; sleep 900 & echo $! >> "$0.child"; echo $$ >> "$0"; wait' "$W/hung" ) >> "$W/log" 2>&1 &
( job dies 4 1 "a third thing" bash -c 'echo $$ >> "$0"; exit 3' "$W/dies" ) >> "$W/log" 2>&1 &
# One look of the probe, in a zone where it is about noon, so that no night keeps Dane's line back.
look() {
  W="$W" CAIN_JOB=probe bun -e 'const { checkDue, paths } = await import("/opt/cain/probe/main.ts"), h = 12 - new Date().getUTCHours();
    checkDue(paths(), Date.now(), `Etc/GMT${h > 0 ? "-" : "+"}${Math.abs(h)}`, "own", (...a) => { require("node:fs").appendFileSync(process.env.W + "/dane", a.join(" ") + "\n"); return 0; });' || die "a look of the probe failed"
}

soon runs killed 1 && soon runs hung 1 && soon runs dies 2 || die "the jobs didn't start"
kill -9 "$(cat "$W/killed")"
soon runs killed 2 || die "a killed job wasn't started again"
grep -q '^\[cain\] the job killed ended (exit 137) after ' "$W/log" || die "the log doesn't name the kill"
sleep 5
h="$(cat "$W/hung")" c="$(cat "$W/hung.child")"
look; sleep 1
! gone "$h" && ! gone "$c" || die "the hung job wasn't deaf to a plain stop, so this proves nothing"
look
soon gone "$h" && soon gone "$c" || die "the hung job, or its child, outlived the second try"
soon runs hung 2 || die "the hung job wasn't started again"
for _ in 1 2 3; do look; done
sleep 1
[ "$(wc -l < "$W/hung")" = 2 ] || die "the job started again was stopped too"
[ "$(wc -l < "$W/killed")" = 2 ] || die "a job in its time was stopped"
soon runs dies 4 || die "the job that dies at once isn't started again"
[ "$(grep -c '^\[cain\] the job dies ended (exit 3) after ' "$W/log")" -ge 3 ] || die "the log doesn't name each end"
[ "$(wc -l < "$Q")" = 1 ] || die "Cain didn't get one line"
grep -q 'Late in your App: dies (never finished yet; the App started it again.*, hung (never finished yet; the App started it again' "$Q" || die "Cain's line isn't as it should be"
! [ -e "$W/dane" ] || die "Dane was told before his 2 hours: $(cat "$W/dane")"
echo "the App's repeating jobs: killed, hung and dying at once, each started again; one line to Cain, none to Dane"
