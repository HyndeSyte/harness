# Sourced at the top of each of Cain's background services' run scripts (services.d/cain-*/run, Cain
# 0.19.4), at the top level, after it sets SVC_NAME (its service's name), SVC_GATE (the step of Cain's
# start it waits for: context, late or checkins) and SVC_BASE (seconds before it starts again after an
# exit, as the old loop slept). Each service is its own s6 longrun: s6 starts it again whenever it
# exits, and stops it with the App. No bash loop restarts anything here.
#
# What it does, in order:
#   - the Supervisor's token, and the two outside heartbeat URLs, out of this environment (bashio keeps
#     its own unexported copy, so the option reads in the run script still work), as Cain's start does;
#   - no xtrace (a trace would print the options the run script reads), umask 027, cd /;
#   - the back-off the finish script set (svc/finish.sh), slept once, before anything starts;
#   - waits until Cain's start has written its context (CAIN_SVC_ROOT/context: what each way of running
#     reads where, never a key, a token or a URL) and reached this service's step;
#   - reads that context, so the service gets the environment it had as the start's child, and keeps
#     its start time for the finish script.
unset SUPERVISOR_TOKEN HASSIO_TOKEN HEARTBEAT_URL PROBE_PING_URL
{ set +x; } 2>/dev/null
umask 027
cd /
SVC_ROOT="${CAIN_SVC_ROOT:-/run/cain-svc}"
mkdir -p -m 0700 "$SVC_ROOT/$SVC_NAME"
printf '%s\n' "$SVC_BASE" > "$SVC_ROOT/$SVC_NAME/base"
svc_wait="$(head -c 8 "$SVC_ROOT/$SVC_NAME/delay" 2>/dev/null | tr -cd '0-9' || true)"
if [ -n "$svc_wait" ] && [ "$svc_wait" -gt 0 ]; then sleep "$svc_wait"; fi
unset svc_wait
until [ -s "$SVC_ROOT/context" ] && [ -e "$SVC_ROOT/$SVC_GATE" ]; do sleep "${CAIN_SVC_POLL_S:-2}"; done
# shellcheck source=/dev/null
. "$SVC_ROOT/context"
date +%s > "$SVC_ROOT/$SVC_NAME/started"
