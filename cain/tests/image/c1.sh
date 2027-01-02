#!/bin/bash
# The C1 image test (projects/org-v2/c1-plan.md, section 4), run by the required `bun` check
# (.github/workflows/tests.yml) on Cain's real image, built there. A fake /data in 0.11.0's
# layout, with made-up secrets planted in a transcript, a scratch file and an attachment,
# goes through the switch to his own user:
#   - killed at every point of the switch (cutover.sh points), in one container, and checked
#     there: no planted secret readable by uid 1000, no process of his outliving the
#     validation, the old tree as it was before the commit (in.sh switch);
#   - then started again in new containers (a new PID namespace, as after the Supervisor's
#     restart) until it settles, and checked: cut over, the secrets quarantined, his folders
#     his, the start's own checks passing and catching a planted root file (in.sh final);
#   - the three paths every day's work goes through (record-write, build-hook, ship-card, below);
#   - and the named cases: kills inside an undo, a detached process of his, a failed smoke
#     test, a failed Discord login, a connector that wouldn't load, his connectors not listed
#     yet, no room for the copies, three failures in a row, and the old session's container.
# The real Discord login and a real Claude Code session aren't here (CI has neither sign-in):
# stand-ins take their place (stub-plugin, fake-claude.ts), and the first start on the Pi does
# them for real.
# The scenarios run first, one after another, so a break shows at once. The other cases share nothing (each
# has its own /data and its own containers) and mostly wait for programs to start, so as many run at once
# as there are processors (at-once.sh); each case's output is printed whole when it ends.
#   c1.sh <image>
set -euo pipefail
IMG="${1:?usage: c1.sh <image>}"
T="$(cd "$(dirname "$0")" && pwd)"
. "$T/at-once.sh"
LABEL="cain-c1-run=$$"   # on every container, so a case that hangs can be ended with its own
left_running() { local c; c="$(docker ps -aq --filter "label=$LABEL")"; [ -z "$c" ] || docker rm -f $c; }
die() { echo "FAIL: $*" >&2; exit 1; }
step() {   # step [VAR=value ...] -- <in.sh args...>: one new container on this case's /data
  local env=()
  while [ "$1" != -- ]; do env+=(-e "$1"); shift; done; shift
  docker run --label "$LABEL" --rm --entrypoint /bin/bash -v "$d:/data" -v "$fp:/fp" -v "$T:/t:ro" ${env[@]+"${env[@]}"} "$IMG" /t/in.sh "$@"
}
fresh() { d="$(mktemp -d)"; fp="$(mktemp -d)"; chmod 0755 "$d" "$fp"; step -- template; }
rc_of() { tail -n 1 | sed -n 's/^rc=//p'; }
settle() {   # new containers until the switch is done
  local i rc=""
  for i in 1 2 3 4; do rc="$(step -- switch | rc_of)"; [ "$rc" = 0 ] && return 0; done
  die "the switch didn't settle (last rc=$rc); its log: $(tail -n 5 "$fp/switch.log" 2>/dev/null | tr '\n' ' ')"
}
finish() { step -- final; sudo rm -rf "$d" "$fp"; }

# The three paths every day's work goes through, each in a new container on an empty /data, as the App
# runs them on the device: its users and file modes, its real processes, nothing called inline (a crash
# once passed thousands of unit tests that ran the worker inline). First, so a break fails fast.
#   record-write  the record keeper takes a laptop's take, note and pass from a scratch record's inbox,
#                 refuses a malformed request with its reason, and answers Cain's record.sh as his user
#   build-hook    the RemoteTrigger hook, run as Claude Code runs it as his user, lets a well-formed Build
#                 run through and refuses malformed ones and a Ship run without his tap
#   ship-card     the link builds a Ship card from a stand-in GitHub served inside the container (no
#                 network, no token), and refuses one for a pull request with a failing check
tls() {   # tls <dir>: a throwaway CA, and a certificate from it for the stand-ins' names (ship-card)
  mkdir -p "$1"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout "$1/ca.key" -out "$1/ca.pem" -days 1 \
    -subj "/CN=cain-image-test-ca" -addext "basicConstraints=critical,CA:TRUE" 2>/dev/null
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout "$1/srv.key" -out "$1/srv.csr" -subj "/CN=stand-ins" 2>/dev/null
  printf 'subjectAltName=DNS:discord.com,DNS:gateway.discord.gg,DNS:api.github.com\nbasicConstraints=CA:FALSE\n' > "$1/ext"
  openssl x509 -req -in "$1/srv.csr" -CA "$1/ca.pem" -CAkey "$1/ca.key" -CAcreateserial -out "$1/srv.pem" -days 1 -extfile "$1/ext" 2>/dev/null
  rm -f "$1/ca.key"
  [ -s "$1/srv.pem" ] || die "couldn't make the stand-ins' certificate"
}
scenarios=0
for S in record-write build-hook ship-card surface-feed signin-restart; do
  d="$(mktemp -d)"; fp="$(mktemp -d)"; chmod 0755 "$d" "$fp"
  [ "$S" != ship-card ] || tls "$fp/tls"
  # The site feed's scenario takes the exporter's made-up fixtures (Cain 0.21.0), the plain lines too
  # (Cain 0.25.0: a version 4 export reads state/surface.md beside the open list).
  [ "$S" != surface-feed ] || cp "$T/../../../surface/export/fixtures/"{exporter.json,private-terms.txt} "$T/../../../surface/export/fixtures/synthetic/state/"{PENDING.md,surface.md} "$fp/"
  step -- "$S" || die "the $S scenario failed (above)"
  sudo rm -rf "$d" "$fp"; scenarios=$((scenarios + 1))
  echo "$S: passed in the image"
done

# Every kill point of a switch that would succeed (the undo's own points come below).
kill_point() {   # kill_point <point>
  fresh
  rc="$(step -- switch "$1" | rc_of)"
  settle; finish
  echo "killed at $1 (rc=$rc): recovered, nothing secret readable at any point"
  finished
}

# Kills inside the undo: a failing smoke test makes the switch undo itself.
undo_point() {   # undo_point <point>
  fresh
  rc="$(step SMOKE_FAIL=1 -- switch "$1" | rc_of)"
  settle; finish
  echo "killed in the undo at $1 (rc=$rc): recovered"
  finished
}

# A process of his that detaches (double-forked, its parent gone): ended before "validated".
detached() {
  fresh
  rc="$(step SMOKE_DETACH=1 -- switch quiesce-1 | rc_of)"
  settle; finish
  echo "a detached process of his was ended before the journal moved on"
  finished
}

# The same with the smoke test failing: undone, and nothing of Cain's runs in that container
# (exit 4: the old way waits for a new one); a new container is clean and switches.
failed_validation() {
  fresh
  rc="$(step SMOKE_DETACH=1 SMOKE_FAIL=1 -- switch | rc_of)"
  [ "$rc" = 4 ] || die "a failed validation after his processes ran gave rc=$rc, not 4"
  settle; finish
  echo "a failed validation waited for a new container"
  finished
}

# The plugin's login fails: undone (the old tree checked whole in in.sh), then switches.
failed_login() {
  fresh
  rc="$(step STUB_LOGIN_FAIL=1 -- switch | rc_of)"
  [ "$rc" = 4 ] || die "a failed Discord login gave rc=$rc, not 4"
  settle; finish
  echo "a failed Discord login undid the switch"
  finished
}

# A claude.ai connector of his that wouldn't load under his new rules: undone (rc 4), so he never
# loses his mail or calendars to the switch; without it, the switch goes through.
bad_connector() {
  fresh
  step -- plant-connector
  rc="$(step -- switch | rc_of)"
  [ "$rc" = 4 ] || die "a connector that wouldn't load gave rc=$rc, not 4"
  grep -q "his connectors wouldn't all load" "$fp/switch.log" || die "the undo didn't say it was the connectors"
  step -- unplant-connector
  settle; finish
  echo "a connector that wouldn't load undid the switch"
  finished
}

# Not enough free space for the switch's copies: it waits (rc 1) and begins nothing.
no_room() {
  fresh
  rc="$(step C1_FREE_KB=1 -- switch | rc_of)"
  [ "$rc" = 1 ] || die "a switch without room for its copies gave rc=$rc, not 1"
  [ "$(step -- journal-there)" = no ] || die "a switch without room for its copies began a journal"
  grep -q "not enough free space" "$fp/switch.log" || die "the wait didn't say it was the space"
  settle; finish
  echo "the switch waits for room for its copies"
  finished
}

# His connectors not listed the old way yet (the listing failed, or hasn't run): the switch
# waits (rc 1) and begins nothing; once a listing went through, it switches.
unlisted() {
  fresh
  step -- unlist-connectors
  rc="$(step -- switch | rc_of)"
  [ "$rc" = 1 ] || die "a switch before his connectors were listed gave rc=$rc, not 1"
  [ "$(step -- journal-there)" = no ] || die "a switch before his connectors were listed began a journal"
  grep -q "his connectors haven't been listed" "$fp/switch.log" || die "the wait didn't say it was the listing"
  step -- unplant-connector
  settle; finish
  echo "the switch waits for his connectors to be listed"
  finished
}

# Three failures in a row: the next start doesn't try (6 hours), and nothing is begun.
three_failures() {
  fresh
  for i in 1 2 3; do
    rc="$(step SMOKE_FAIL=1 -- switch | rc_of)"
    [ "$rc" = 4 ] || die "failure $i gave rc=$rc"
  done
  rc="$(step -- switch | rc_of)"
  [ "$rc" = 1 ] || die "a fourth try within 6 hours gave rc=$rc, not 1"
  [ "$(step -- journal-there)" = no ] || die "a fourth try began a journal"
  sudo rm -rf "$d" "$fp"
  echo "three failures wait 6 hours"
  finished
}

# The App's alarms with Discord down (C1 second review): a check of his own user that can't
# finish holds his session and Home Assistant hears it, a breach's alarm replaces it, his return
# takes it down, and the webhook's id is on no command line (in.sh alarm).
alarms() {
  fresh
  settle
  step -- alarm
  finish
  echo "a check that can't finish holds him, and the alarms reach Home Assistant with Discord down"
  finished
}

# The old root session ran in this container: the switch doesn't begin (exit 3).
old_session() {
  fresh
  rc="$(step -- legacy-here | rc_of)"
  [ "$rc" = 3 ] || die "a switch in the old session's container gave rc=$rc, not 3"
  settle; finish
  echo "the old session's container never switches"
  finished
}

# The Supervisor's health check (Cain 0.15.0, second round): the shipped terminal service starts the
# shipped nginx in the image, and /health, asked from the Supervisor's own address (172.30.32.2, on a
# network laid out as Home Assistant's), answers 200, then 503 once the run script's mark is there, and
# 200 again without it; on any other path, 404 (in.sh health-serve). Third round: any other address on
# the hassio network (172.30.32.0/23) gets the same answer, an address outside it gets 404 (a second
# network, 172.30.40.0/24, joined to the same container), and each 404 shows in the App's log with its
# address within about a minute.
health() {
  hnet="cain-health-$$"; hout="cain-health-out-$$"; hc="cain-health-$$"
  hd=""
  cleanup_health() { docker rm -f "$hc" >/dev/null 2>&1 || true; docker network rm "$hnet" "$hout" >/dev/null 2>&1 || true; [ -z "$hd" ] || sudo rm -rf "$hd"; }
  trap cleanup_health EXIT
  docker network create --subnet 172.30.32.0/23 "$hnet" >/dev/null
  docker network create --subnet 172.30.40.0/24 "$hout" >/dev/null
  hd="$(mktemp -d)"; chmod 0755 "$hd"
  docker run --label "$LABEL" -d --name "$hc" --network "$hnet" --ip 172.30.33.10 --entrypoint /bin/bash -v "$hd:/data" -v "$T:/t:ro" "$IMG" /t/in.sh health-serve >/dev/null
  docker network connect --ip 172.30.40.10 "$hout" "$hc"
  ask() {   # ask <from address> <path>: the status code nginx answers
    local net="$hnet" to=172.30.33.10
    case "$1" in 172.30.40.*) net="$hout"; to=172.30.40.10 ;; esac
    docker run --label "$LABEL" --rm --network "$net" --ip "$1" --entrypoint curl "$IMG" -s -o /dev/null -m 5 -w '%{http_code}' "http://$to:8098$2" || true
  }
  # Cain 0.19.0 (first review fix): /health is liveness (200 with no link running here), and /ready, beside it, answers
  # 503 until the link's gateway mark is there, then 200 once it is, written as the link writes it
  # (link/health-gate.ts).
  up=""
  for _ in $(seq 1 60); do
    [ "$(ask 172.30.32.2 /health)" = 200 ] && { up=1; break; }
    docker inspect -f '{{.State.Running}}' "$hc" 2>/dev/null | grep -q true || break
    sleep 1
  done
  [ -n "$up" ] || die "nginx, started by the terminal service, didn't answer /health with 200: $(docker logs "$hc" 2>&1 | tail -n 15 | tr '\n' ' ')"
  [ "$(ask 172.30.32.2 /ready)" = 503 ] || die "/ready didn't answer 503 while the link's gateway mark is missing"
  docker exec "$hc" sh -c 'echo 1 > /run/cain-web/www/health-gateway && chgrp nogroup /run/cain-web/www/health-gateway && chmod 0640 /run/cain-web/www/health-gateway'
  [ "$(ask 172.30.32.2 /ready)" = 200 ] || die "nginx didn't answer /ready with 200 once the link's gateway mark was there"
  [ "$(ask 172.30.40.5 /ready)" = 404 ] || die "/ready answered an address outside the hassio network"
  docker logs "$hc" 2>&1 | grep -q "nginx did not start" && die "the terminal service says nginx did not start"
  docker exec "$hc" sh -c ': > /run/cain-web/www/health-down && chgrp nogroup /run/cain-web/www/health-down && chmod 0640 /run/cain-web/www/health-down'
  [ "$(ask 172.30.32.2 /health)" = 503 ] || die "/health didn't answer 503 with the self-restart mark there"
  [ "$(ask 172.30.33.20 /health)" = 503 ] || die "/health didn't answer another address on the hassio network as it answers the Supervisor"
  docker exec "$hc" rm -f /run/cain-web/www/health-down
  [ "$(ask 172.30.32.2 /health)" = 200 ] || die "/health didn't go back to 200 once the mark was gone"
  [ "$(ask 172.30.32.3 /health)" = 200 ] || die "/health didn't answer 200 to another address in 172.30.32.0/23"
  [ "$(ask 172.30.40.5 /health)" = 404 ] || die "/health answered an address outside 172.30.32.0/23 with something other than 404"
  for path in / /status /signin /tty/ /healthz; do
    [ "$(ask 172.30.32.2 "$path")" = 404 ] || die "the health port answered $path with something other than 404"
  done
  docker exec "$hc" grep -qx 172.30.40.5 /run/cain-web/health-miss.log \
    || die "nginx didn't note the address of the refused /health in health-miss.log"
  cleanup_health; trap - EXIT
  echo "the Supervisor's health check: /health 200 to the hassio network, 503 with the self-restart mark; /ready 503 without the gateway mark, 200 with it; 404 outside it and on any other path, each 404 noted"
  finished
}

# (Cain 0.35.8) Claude Code's renewal notice, through renewal-drop.sh with the image's own perl and the locale the run
# script sets (renewal.sh): no sign-out in any shape, a wrap anywhere included, and a real sign-out kept.
renewal() {
  docker run --label "$LABEL" --rm --entrypoint /bin/bash -e LANG=C.UTF-8 -e LC_ALL=C.UTF-8 -v "$T:/t:ro" "$IMG" /t/renewal.sh /opt/cain \
    || die "renewal-drop.sh, in the image, read Claude Code's renewal notice wrong (above)"
  finished
}

points="$(docker run --label "$LABEL" --rm --entrypoint /bin/bash "$IMG" /opt/cain/c1/cutover.sh points)"
kills="$(grep -v '^abort-' <<< "$points")" || die "cutover.sh listed no kill points"
mapfile -t cases <<< "$kills"; cases=("${cases[@]/#/kill_point }")   # bash alone: no program whose end goes unseen
cases+=("undo_point abort-0" "undo_point abort-1" "undo_point abort-2" detached failed_validation failed_login bad_connector
  no_room unlisted three_failures alarms old_session health renewal)
at_once "${C1_AT_ONCE:-$(nproc)}" "${cases[@]}"
echo "C1 image test: $((scenarios + at_once_passed)) cases passed"
