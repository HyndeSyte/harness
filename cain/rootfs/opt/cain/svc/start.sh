# Sourced at the top of each of Cain's background services' run scripts (services.d/cain-*/run, Cain
# 0.19.4), at the top level, after it sets SVC_NAME (its service's name), SVC_GATE (the step of Cain's
# start it waits for: context, late or checkins) and SVC_BASE (seconds before it starts again after an
# exit, as the old loop slept), and optionally SVC_MAX (the longest back-off, seconds: 300 unless set)
# and SVC_DEADLINE (how long it waits for its step, seconds: 600 unless set). Each service is its own s6
# longrun: s6 starts it again whenever it exits, and stops it with the App. No bash loop restarts
# anything here.
#
# What it does, in order:
#   - the Supervisor's token, and the two outside heartbeat URLs, out of this environment (bashio keeps
#     its own unexported copy, so the option reads in the run script still work), as Cain's start does;
#   - no xtrace (a trace would print the options the run script reads), umask 027, cd /;
#   - the stop: a TERM (s6 stopping or restarting it) ends the child the service is running, its whole
#     process group (svc_run, svc_nap), so no bun child is left behind, then the service itself;
#   - the back-off the finish script set (svc/finish.sh), slept once, before anything starts;
#   - waits until Cain's start has written its context (CAIN_SVC_ROOT/context: the named, non-secret
#     variables each way of running reads, never a key, a token or a URL) and reached this service's
#     step, both stamped with the current start's generation (CAIN_SVC_ROOT/generation, a fresh id at
#     each of Cain's starts, round 1): a context or step of an earlier start is refused and it waits on;
#   - past its deadline it stops with one log line and exit 1, so s6 shows it down and backs it off;
#   - reads that context, so the service gets the environment it had as the start's child, and keeps
#     its start time for the finish script.
unset SUPERVISOR_TOKEN HASSIO_TOKEN HEARTBEAT_URL PROBE_PING_URL
{ set +x; } 2>/dev/null
umask 027
cd /
SVC_ROOT="${CAIN_SVC_ROOT:-/run/cain-svc}"
svc_log() { if declare -F bashio::log.error >/dev/null; then bashio::log.error "$1"; else printf '%s\n' "$1" >&2; fi; }
# The child a periodic service runs now: its own process group (setsid), so a stop ends all of it.
svc_child=""
svc_stop() {
  trap - TERM INT HUP
  local i=0
  if [ -n "$svc_child" ]; then
    kill -TERM -- "-$svc_child" 2>/dev/null || kill -TERM "$svc_child" 2>/dev/null || true
    while [ "$i" -lt 30 ] && kill -0 -- "-$svc_child" 2>/dev/null; do sleep 0.1; i=$(( i + 1 )); done
    kill -KILL -- "-$svc_child" 2>/dev/null || true
  fi
  exit 0
}
trap svc_stop TERM INT HUP
# svc_run <command...>: one pass's child, in its own process group, waited for; its exit code is the answer.
svc_run() {
  local rc=0
  setsid "$@" & svc_child=$!
  wait "$svc_child" || rc=$?
  svc_child=""
  return "$rc"
}
svc_nap() { svc_run sleep "$1" || true; }
mkdir -p -m 0700 "$SVC_ROOT/$SVC_NAME"
printf '%s\n' "$SVC_BASE" > "$SVC_ROOT/$SVC_NAME/base"
printf '%s\n' "${SVC_MAX:-300}" > "$SVC_ROOT/$SVC_NAME/max"
svc_wait="$(head -c 8 "$SVC_ROOT/$SVC_NAME/delay" 2>/dev/null | tr -cd '0-9' || true)"
if [ -n "$svc_wait" ] && [ "$svc_wait" -gt 0 ]; then svc_nap "$svc_wait"; fi
unset svc_wait
date +%s > "$SVC_ROOT/$SVC_NAME/started"
svc_t0="$(date +%s)"
svc_deadline="${SVC_DEADLINE:-${CAIN_SVC_DEADLINE_S:-600}}"
svc_ctx=""
while true; do
  svc_gen="$(head -c 64 "$SVC_ROOT/generation" 2>/dev/null | tr -cd '0-9a-f' || true)"
  # The step "context" is the context itself (its first line); any other is a file holding the generation.
  if [ -n "$svc_gen" ] && [ -s "$SVC_ROOT/context" ] && { [ "$SVC_GATE" = context ] \
     || [ "$(head -c 64 "$SVC_ROOT/$SVC_GATE" 2>/dev/null | tr -cd '0-9a-f' || true)" = "$svc_gen" ]; }; then
    # Read once into memory (the start replaces it by a rename, so this is one whole version), then judged.
    svc_ctx="$(cat "$SVC_ROOT/context" 2>/dev/null || true)"
    [ "$(printf '%s\n' "$svc_ctx" | head -n 1)" = "CAIN_SVC_GEN=$svc_gen" ] && break
  fi
  if [ $(( $(date +%s) - svc_t0 )) -ge "$svc_deadline" ]; then
    svc_log "Cain's service $SVC_NAME waited ${svc_deadline} seconds for Cain's start (its step $SVC_GATE, of the current start) and stops: s6 starts it again"
    exit 1
  fi
  sleep "${CAIN_SVC_POLL_S:-2}"
done
eval "$svc_ctx"
unset svc_ctx svc_t0 svc_deadline
date +%s > "$SVC_ROOT/$SVC_NAME/started"
