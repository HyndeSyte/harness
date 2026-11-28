#!/usr/bin/env bashio
# The finish of each of Cain's background services (services.d/cain-*/finish, Cain 0.19.4):
#   finish.sh <service> <what, in words> <exit code> <signal>
# s6 runs it each time the service's run script ends (256 and the signal when a signal ended it), then
# starts the service again, unless the App is stopping. It logs how the service ended, once, and sets
# the back-off its next start sleeps first (svc/start.sh): the service's own wait (as the old loop
# slept) after a run of a minute or more or a clean exit, and while it keeps ending on an error within
# a minute of its start, that wait (a second at least) doubling each time, up to its cap (round 1: 60
# seconds for the link and the check-ins, 5 minutes for the rest, kept by svc/start.sh in "max"), so a
# crash loop doesn't spin. Each of Cain's starts resets the streak (svc_new_start in his run script).
# Never more than a second or so:
# s6 kills a finish that runs past 5 seconds (the Dockerfile's S6_KILL_FINISH_MAXTIME).
name="${1:-}"; what="${2:-service}"; code="${3:-}"; sig="${4:-}"
SVC_ROOT="${CAIN_SVC_ROOT:-/run/cain-svc}"
d="$SVC_ROOT/$name"
case "$name" in cain-[a-z]*) ;; *) exit 0 ;; esac
mkdir -p -m 0700 "$d" 2>/dev/null || exit 0
keep() { { printf '%s\n' "$2" > "$d/$1.tmp" && mv -f "$d/$1.tmp" "$d/$1"; } 2>/dev/null || true; }
# Cain's start restarting it (a new start in the same container): no back-off, one plain line.
if [ -e "$d/restart" ]; then
  rm -f "$d/restart" 2>/dev/null || true
  keep delay 0; keep quick 0
  bashio::log.info "Cain's $what starts again with Cain's new start"
  exit 0
fi
# The App stopping (s6 wants it down): nothing to log, nothing to wait for.
want="$( { s6-svstat -o wantedup . || /command/s6-svstat -o wantedup . ; } 2>/dev/null || true)"
[ "$want" != false ] || exit 0
base="$(head -c 8 "$d/base" 2>/dev/null | tr -cd '0-9' || true)"; [ -n "$base" ] || base=10
streak="$(head -c 8 "$d/quick" 2>/dev/null | tr -cd '0-9' || true)"; [ -n "$streak" ] || streak=0
started="$(head -c 16 "$d/started" 2>/dev/null | tr -cd '0-9' || true)"
now="$(date +%s)"
ran=""; [ -z "$started" ] || ran=$(( now - started ))
if [ "$code" = 256 ]; then how="ended by signal ${sig:-unknown}"; else how="ended with exit code ${code:-unknown}"; fi
max="$(head -c 8 "$d/max" 2>/dev/null | tr -cd '0-9' || true)"; [ -n "$max" ] && [ "$max" -gt 0 ] || max="${CAIN_SVC_MAX_S:-300}"
if [ "$code" != 0 ] && [ -n "$ran" ] && [ "$ran" -lt "${CAIN_SVC_QUICK_S:-60}" ]; then
  # The n-th quick failure in a row waits its base (a second at least) times 2 to the n-1, capped.
  [ "$streak" -lt 20 ] && streak=$(( streak + 1 ))
  delay="$base"; [ "$delay" -gt 0 ] || delay=1
  i=1; while [ "$i" -lt "$streak" ] && [ "$delay" -lt "$max" ]; do delay=$(( delay * 2 )); i=$(( i + 1 )); done
  [ "$delay" -le "$max" ] || delay="$max"
else
  streak=0; delay="$base"
fi
keep quick "$streak"
keep delay "$delay"
bashio::log.warning "Cain's $what $how${ran:+ after $ran seconds}; s6 starts it again in $delay seconds"
exit 0
