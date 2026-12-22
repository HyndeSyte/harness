#!/bin/bash
# Inside a container of Cain's image, as root (cain/tests/image/c1.sh starts one per step,
# so a new container is a new PID namespace and a new identity, as after the Supervisor's
# restart). /data is the scenario's fake data, /fp its fingerprints, /t this folder.
#   in.sh points            the switch's kill points
#   in.sh template          a fake /data in 0.11.0's layout, with made-up secrets planted
#   in.sh switch [kill]     this start's switch, as the run script decides it (killed at a
#                           point when given); then, in this same container, what uid 1000
#                           can read, and the old tree, are checked. Prints "rc=<n>".
#   in.sh final             the switch is done: state cut, nothing secret readable, the
#                           planted files quarantined, his folders his, the start's checks pass,
#                           and a file he attaches reaches the discord user (attach_file)
#   in.sh <scenario>        the named scenarios below (record-write, build-hook and ship-card on an
#                           empty /data: the three paths every day's work goes through)
set -uo pipefail
OPT=/opt/cain
D=/data
fail() { echo "FAIL: $*" >&2; exit 1; }
note() { echo "[image] $*" >&2; }

# The made-up secrets (values only these tests know).
BOT="MTEST0000000000000000000.GtEsT0.TeStbOtToKeNnOtReAl0000000000000"
GH="ghp_TESTONLY0123456789abcdefABCDEF0123456"
GEM="AIzaTESTONLY0123456789abcdefghijklmnopq"
CODEX="eyJTESTONLY.codex.access.token.0123456789abcdefghij"
PEMLINE="TESTONLYPEMLINE0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKL"
# The bot token inside a header, base64-encoded as a tool result would show it.
encoded() { printf 'Authorization: Bot %s' "$BOT" | base64 -w0; }
relay() { printf '%s' "$BOT" | bun -e 'const c=require("crypto");let t="";process.stdin.on("data",d=>t+=d).on("end",()=>process.stdout.write(c.createHmac("sha256",t).update("harness-relay-v1").digest("hex")))'; }

prepare() {
  # Each container starts as the run script does: /run/cain, the keys, options 0600.
  "$OPT/c1/lock.sh" run >/dev/null 2>&1 || fail "lock.sh run"
  # The parts of the first start CI can't do for real: the Discord login (a stand-in plugin
  # server that says it connected) and the channel smoke test (the real broker and bridge
  # with the stand-in server, driven by a fake client in place of Claude Code).
  cp /t/stub-smoke.sh "$OPT/c1/smoke.sh" && chmod 0755 "$OPT/c1/smoke.sh"
  export C1_LOGIN_PLUGIN="/t/stub-plugin${STUB_LOGIN_FAIL:+-fail}"
  printf '%s\n%s\n%s\n%s\n%s\n%s\n%s\n' "$BOT" "$GH" "$GEM" "$CODEX" "$PEMLINE" "$(relay)" "$(encoded)" > /needles
  chmod 0644 /needles
}

# Nothing of the planted secrets is readable by uid 1000 anywhere a process writes. Its search
# first proves it can see: a control file it can read, holding a planted value, must be found
# (else the check itself is blind), and is then removed.
secret_hits() { setpriv --reuid=1000 --regid=1000 --init-groups grep -rlFa -D skip -f /needles $D /run /tmp /var/tmp /etc /root /home 2>/dev/null; }
secret_free() {
  local hits control=/tmp/c1-control-$$
  printf 'control %s\n' "$GH" > "$control"; chmod 0644 "$control"
  hits="$(secret_hits)"
  rm -f "$control"
  printf '%s\n' "$hits" | grep -qx "$control" || fail "the secret check didn't find its own control file: it can't be trusted"
  hits="$(printf '%s\n' "$hits" | grep -vx "$control" | grep -v '^$')"
  [ -z "$hits" ] || fail "uid 1000 can read a secret: $(printf '%s' "$hits" | head -n 3 | tr '\n' ' ')"
}

uid_procs() {
  local p st ids
  for p in /proc/[0-9]*; do
    st="$(awk '/^State:/{print $2; exit}' "$p/status" 2>/dev/null)"; case "$st" in Z|X|"") continue ;; esac
    ids=" $(awk '/^Uid:/{print $2, $3, $4, $5; exit}' "$p/status" 2>/dev/null) "
    case "$ids" in *" 1000 "*|*" 1001 "*) echo "${p#/proc/} $(tr '\0' ' ' < "$p/cmdline" | cut -c1-80)" ;; esac
  done
}

# The probe's folders (Cain 0.14.0): /run/cain/probe and /data/probe root's alone, as lock.sh made
# them, with the marks the probe writes in them; nothing under them writable, or even reachable, by
# uid 1000, and he can't create a mark there.
probe_marks_root_only() {
  local p bad
  PROBE_NOTICE=/bin/true bun "$OPT/probe/main.ts" boot 0123456789abcdef >/dev/null 2>&1 || fail "the probe couldn't keep the container's start"
  PROBE_NOTICE=/bin/true bun "$OPT/probe/main.ts" session-start "" "" >/dev/null 2>&1 || fail "the probe couldn't keep a session start"
  [ -s /run/cain/probe/session.json ] && [ -s $D/probe/boots ] || fail "the probe's marks weren't written"
  # Seventh round: the stop's two phases in the real image. The trap's mark is pending; the finish
  # script promotes it on 256/15 with the nonce, and each keeps how long it took. Then the run script's
  # start again (the same container) clears the mark, so nothing here leaks into a later start.
  bun "$OPT/probe/main.ts" stop-asked "" 0123456789abcdef "${EPOCHREALTIME:-}" >/dev/null 2>&1 || fail "the TERM trap's step failed"
  grep -q '"state":"pending"' $D/probe/stop-asked || fail "the TERM trap's mark isn't pending"
  bun "$OPT/probe/main.ts" stop-finish 256 15 "${EPOCHREALTIME:-}" >/dev/null 2>&1 || fail "the finish script's step failed"
  grep -q '"state":"asked"' $D/probe/stop-asked || fail "the finish script didn't promote the mark on 256/15"
  grep -Eq ' trap [0-9]+ms$' $D/probe/stop-times && grep -Eq ' finish promoted [0-9]+ms$' $D/probe/stop-times \
    || fail "the stop's timings weren't kept: $(cat $D/probe/stop-times 2>&1)"
  PROBE_NOTICE=/bin/true bun "$OPT/probe/main.ts" boot 0123456789abcdef >/dev/null 2>&1 || fail "the probe couldn't keep the run script's start"
  [ ! -e $D/probe/stop-asked ] && [ ! -e /run/cain/probe/term ] || fail "the run script's start didn't clear the stop mark"
  bun "$OPT/probe/main.ts" folders | grep -q REFUSED && fail "a probe folder or one above it is refused: $(bun "$OPT/probe/main.ts" folders)"
  for p in /run/cain/probe $D/probe; do
    [ "$(stat -c '%U:%G %a' "$p")" = "root:root 700" ] || fail "$p isn't root's alone: $(stat -c '%U:%G %a' "$p")"
  done
  bad="$(find /run/cain/probe $D/probe \( ! -user root -o ! -group root -o -perm /077 \) -print 2>/dev/null)"
  [ -z "$bad" ] || fail "under the probe's folders, not root's alone: $bad"
  bad="$(setpriv --reuid=1000 --regid=1000 --init-groups bash -c '
    for p in /run/cain /run/cain/probe /run/cain/probe/session.json /run/cain/probe/booted /run/cain/probe/asked '"$D"'/probe '"$D"'/probe/boots '"$D"'/probe/starts '"$D"'/probe/stop-asked '"$D"'/probe/start.json '"$D"'/probe/stop-times /run/cain/probe/term; do
      [ -w "$p" ] && echo "writable: $p"
    done
    : > /run/cain/probe/asked 2>/dev/null && echo "created: /run/cain/probe/asked"
    ls /run/cain/probe >/dev/null 2>&1 && echo "listed: /run/cain/probe"
    # Fifth round: the folders above them are closed too, so neither can be renamed or replaced.
    for p in '"$D"' /run/cain; do [ -w "$p" ] && echo "writable: $p"; done
    # Sixth round: and every folder above them, up to /.
    for p in / /run "$(dirname '"$D"')"; do [ -w "$p" ] && [ ! -k "$p" ] && echo "writable: $p"; done
    mv '"$D"'/probe '"$D"'/probe.moved 2>/dev/null && echo "renamed: '"$D"'/probe"
    mv /run/cain/probe /run/cain/probe.moved 2>/dev/null && echo "renamed: /run/cain/probe"
    mkdir '"$D"'/probe.new 2>/dev/null && echo "made: '"$D"'/probe.new"
    ln -s /tmp '"$D"'/probe.link 2>/dev/null && echo "linked: '"$D"'/probe.link"
    true')"
  [ -z "$bad" ] || fail "uid 1000 reaches the probe's marks: $bad"
  # A folder that isn't root's 0700 or is a symlink is refused, not used: exit 3 and nothing written.
  mv /run/cain/probe /run/cain/probe.real && install -d -m 0700 /tmp/probe-elsewhere && ln -s /tmp/probe-elsewhere /run/cain/probe \
    || fail "couldn't set up the symlinked folder"
  PROBE_NOTICE=/bin/true bun "$OPT/probe/main.ts" session-start "" "" >/dev/null 2>&1; p=$?
  rm -f /run/cain/probe && mv /run/cain/probe.real /run/cain/probe
  [ "$p" = 3 ] || fail "a symlinked probe folder wasn't refused (exit $p)"
  [ -z "$(ls -A /tmp/probe-elsewhere)" ] || fail "the probe wrote through a symlinked folder"
  # Sixth round: a missing folder is made root's 0700, not refused.
  mv /run/cain/probe /run/cain/probe.real || fail "couldn't move the folder aside"
  PROBE_NOTICE=/bin/true bun "$OPT/probe/main.ts" session-start "" "" >/dev/null 2>&1; p=$?
  q="$(stat -c '%U:%G %a' /run/cain/probe 2>/dev/null)"
  rm -rf /run/cain/probe && mv /run/cain/probe.real /run/cain/probe
  [ "$p" = 0 ] && [ "$q" = "root:root 700" ] || fail "a missing probe folder wasn't made root's 0700 (exit $p, $q)"
}

# Eighth round: the trust boundary between his session and the run script, in the real image. The run
# script never execs (it stays its own process, s6's child, while his session runs) and starts his
# session with its own start_session, under tmux as his own user (as-cain). As uid 1000, signalling the
# run script fails: kill -0 on its pid is refused, so a SIGTERM of his (or a child's own) can never end
# the run script, and so never becomes the finish script's 256 with signal 15, an asked stop.
run_script_boundary() {
  local w=/tmp/boundary rs i sess sp out
  rm -rf "$w"; install -d -m 0755 "$w" "$w/opt"; install -d -m 0700 -o cain -g cain "$w/o"
  # The run script's own start_session, as it ships, in a root bash standing in for the run script.
  sed -n '/^start_session() {/,/^}/p' /etc/services.d/cain/run > "$w/start_session.sh"
  grep -q 'new-session -d -s cain' "$w/start_session.sh" || fail "the run script's start_session wasn't found"
  grep -Ev '^[[:space:]]*#' /etc/services.d/cain/run | grep -Eq '(^|[;&|({[:space:]])exec([[:space:]]|$)' && fail "the run script execs"
  cp "$OPT/as-cain" "$w/opt/as-cain"
  # A stand-in session.sh: as his user it tries to signal the run script, and records what each try said.
  cat > "$w/opt/session.sh" <<'EOS'
#!/bin/bash
rs="$(cat /tmp/boundary/rs.pid)"
{
  echo "me $$ $PPID $(id -u)"
  if e="$(kill -0 "$rs" 2>&1)"; then echo "kill0 ok"; else echo "kill0 refused: $e"; fi
  if e="$(kill -TERM "$rs" 2>&1)"; then echo "term ok"; else echo "term refused: $e"; fi
} > /tmp/boundary/o/out.tmp
mv /tmp/boundary/o/out.tmp /tmp/boundary/o/out
exec sleep 30
EOS
  chmod 0755 "$w/opt/as-cain" "$w/opt/session.sh"
  { echo '#!/bin/bash'; echo "OPT=$w/opt; SOCK_TMUX=/run/cain/tmux/cain.sock; mode=own"; cat "$w/start_session.sh"
    echo "echo \$\$ > $w/rs.pid; chmod 0644 $w/rs.pid"; echo 'start_session'; echo 'while sleep 1; do :; done'; } > "$w/run.sh"
  bash "$w/run.sh" & rs=$!
  for i in $(seq 1 100); do [ -s "$w/o/out" ] && break; sleep 0.1; done
  [ -s "$w/o/out" ] || fail "the stand-in session didn't start under the run script's start_session"
  out="$(cat "$w/o/out")"
  read -r _ sess sp _ <<< "$(grep '^me ' <<< "$out")"
  # While both run: the run script is still its own process (no exec), and the session is another one, his.
  kill -0 "$rs" 2>/dev/null || fail "the run script stand-in ended when its session tried to signal it"
  tr '\0' ' ' < "/proc/$rs/cmdline" | grep -q "$w/run.sh" || fail "the run script's process was replaced: $(tr '\0' ' ' < "/proc/$rs/cmdline")"
  [ "$sess" != "$rs" ] && [ -d "/proc/$sess" ] || fail "his session isn't a process apart from the run script (session $sess, run script $rs)"
  [ "$(awk '/^Uid:/{print $2; exit}' "/proc/$sess/status")" = 1000 ] || fail "his session doesn't run as uid 1000"
  # Its parent is the tmux server the run script started (or the pane's shell under it), never the run script.
  [ "$sp" != "$rs" ] || fail "his session's parent is the run script's own process"
  for i in 1 2 3; do tr '\0' ' ' < "/proc/$sp/cmdline" 2>/dev/null | grep -q '^tmux' && break; sp="$(awk '/^PPid:/{print $2; exit}' "/proc/$sp/status" 2>/dev/null)"; done
  tr '\0' ' ' < "/proc/$sp/cmdline" 2>/dev/null | grep -q '^tmux' || fail "his session isn't under the tmux server the run script started"
  grep -q '^me [0-9]* [0-9]* 1000$' <<< "$out" || fail "the stand-in session didn't run as uid 1000: $out"
  grep -Eq '^kill0 refused: .*(not permitted|EPERM)' <<< "$out" || fail "uid 1000 could signal the run script: $out"
  grep -Eq '^term refused: .*(not permitted|EPERM)' <<< "$out" || fail "uid 1000 could send the run script SIGTERM: $out"
  # And from a plain process of his user, through as-cain as every root script starts one.
  e="$("$OPT/as-cain" bash -c "kill -0 $rs 2>&1 && echo signalled")"
  grep -q signalled <<< "$e" && fail "as-cain's uid 1000 could signal the run script"
  grep -Eq 'not permitted|EPERM' <<< "$e" || fail "as-cain's kill -0 of the run script failed, but not as refused: $e"
  kill "$rs" 2>/dev/null; wait "$rs" 2>/dev/null
  "$OPT/as-cain" tmux -u -S /run/cain/tmux/cain.sock kill-server 2>/dev/null || true
  rm -rf "$w"
  note "the run script never execs, and uid 1000 can't signal it"
}

# The old tree's contents and owners (not modes: the switch tightens those first).
old_print() { (cd $D && find .claude .claude.json work -printf '%p|%y|%U|%G|%s|%l\n' 2>/dev/null | sort; find .claude .claude.json work -type f -exec sha256sum {} + 2>/dev/null | sort -k2); }

# The three paths every day's work goes through (in.sh record-write, build-hook, ship-card), each in a
# container of its own on an empty /data, started as the App starts on the device: lock.sh's run and data
# steps (its users, owners and modes), then the real processes, as root or as his user as the App runs
# them, never their code called inline.
app_start() {
  install -d -m 0700 -o cain -g cain $D/cain $D/work
  "$OPT/c1/lock.sh" run >/dev/null 2>&1 || fail "lock.sh run"
  "$OPT/c1/lock.sh" managed >/dev/null 2>&1 || fail "lock.sh managed"
  "$OPT/c1/lock.sh" data >/dev/null 2>&1 || fail "lock.sh data"
  printf 'own\n' > /run/cain/mode && chmod 0644 /run/cain/mode
}
# A command as his user, in his project folder, with only what his session gives it.
as_cain() { setpriv --reuid=cain --regid=cain --init-groups env -i -C /data/work PATH=/usr/local/bin:/usr/bin:/bin HOME=/data/cain "$@"; }
# not_his <r|w|rw> <path...>: root's files his user can't read (r), or can't write, remove or replace (w).
# Each must be there and not his (an owner can change a mode). For w the same holds, all the way, for every
# folder above it and every link on the way, and none is his to write but a sticky folder, whose entries stay
# their owners'.
not_his() {
  local how="$1" p t; local -A seen=(); shift
  for p in "$@"; do
    [ -e "$p" ] || fail "$p isn't there"
    [ "$(stat -L -c %U "$p")" != cain ] || fail "$p is his user's"
    case "$how" in *r*) ! as_cain test -r "$p" || fail "his user can read $p" ;; esac
  done
  case "$how" in *w*) ;; *) return 0 ;; esac
  while [ "$#" -gt 0 ]; do
    p="$1"; shift
    [ -z "${seen[$p]:-}" ] || continue
    seen[$p]=1
    [ "$(stat -c %U "$p")" != cain ] || fail "$p is his user's"
    if [ -L "$p" ]; then
      t="$(readlink "$p")"; case "$t" in /*) ;; *) t="$(dirname "$p")/$t" ;; esac
      set -- "$@" "$t"
    else ! as_cain test -w "$p" || { [ -d "$p" ] && [ -k "$p" ]; } || fail "his user can write $p"; fi
    [ "$p" = / ] || set -- "$@" "$(dirname "$p")"
  done
}
waitfor() {   # waitfor <seconds> <what failed> <command...>: on failure, the end of each process's log too
  local n="$1" what="$2" i f; shift 2
  for i in $(seq 1 "$n"); do "$@" && return 0; sleep 1; done
  for f in /fp/*.log; do [ -s "$f" ] && { echo "--- ${f#/fp/}:"; tail -n 15 "$f"; } >&2; done
  fail "$what"
}
modes() { stat -c '%U:%G %a' "$1" 2>/dev/null; }

# A reply's file goes the whole way, over the App's real paths and users: his user hands it to the bridge,
# the real broker stages it in the folder lock.sh made, and the server (stub-files.ts), as the discord
# user under the broker's own setpriv line, opens it. While it waits there his user reaches none of it.
attach_file() {
  local g=/run/cain/root-tmp/attach sock=/run/cain/attach.sock box=/run/cain-outbox go=/tmp/attach-go broker client staged bad i
  [ "$(modes /run/cain)" = "root:cain 710" ] || fail "/run/cain is $(modes /run/cain), not root:cain 710"
  [ "$(modes "$box")" = "root:discord 750" ] || fail "lock.sh run made $box $(modes "$box"), not root:discord 750"
  rm -rf "$g" "$go"; mkdir -p -m 0700 "$g"
  printf 'an attached file\n' > $D/work/attach.txt && chown cain:cain $D/work/attach.txt && chmod 0600 $D/work/attach.txt
  jq -cn --argjson at "$(date +%s%3N)" '{written_at: $at, owner: "", dm: "100000000000000001", cards: [], sent: []}' > "$g/cards.json"
  ( umask 027; exec env -u CAIN_DISCORD_OUTBOX CAIN_DISCORD_SOCK="$sock" CAIN_BROKER_SMOKE=1 CAIN_CARDS="$g/cards.json" CAIN_LINK_SOCK="$g/no-link.sock" \
    CAIN_GATE_LOG="$g/report.jsonl" CAIN_GATE_TRIES="$g/tries.json" CAIN_GATE_DM="$g/dm.json" CAIN_GATE_REPLIED="$g/replied.json" \
    CAIN_DISCORD_SERVER_CMD='["setpriv","--reuid=discord","--regid=discord","--init-groups","--no-new-privs","--inh-caps=-all","--bounding-set=-all","env","HOME=/data/discord","/usr/local/bin/bun","/t/stub-files.ts"]' \
    bun "$OPT/discord/broker-main.ts" ) > "$g/broker.log" 2>&1 &
  broker=$!
  for i in $(seq 1 50); do [ -S "$sock" ] && break; sleep 0.2; done
  bun /t/fake-claude.ts "$sock" 100000000000000001 $D/work/attach.txt > "$g/answer" 2> "$g/client.err" &
  client=$!
  # The server says so in the broker's log once it has opened the file, then holds its answer until $go.
  for i in $(seq 1 100); do grep -q 'plugin: opened' "$g/broker.log" && break; kill -0 "$client" 2>/dev/null || break; sleep 0.2; done
  grep -q 'plugin: opened' "$g/broker.log" || fail "the discord user couldn't open a staged file: $(tail -n 2 "$g/client.err" "$g/broker.log" | tr '\n' ' ')"
  staged="$(find "$box" -mindepth 2 -type f)"
  [ "$(basename "$staged")" = attach.txt ] || fail "not one staged file in $box: $staged"
  [ "$(modes "$staged")" = "root:discord 640" ] && [ "$(modes "$(dirname "$staged")")" = "root:discord 750" ] \
    || fail "the staged file is $(modes "$staged"), its folder $(modes "$(dirname "$staged")")"
  bad="$(setpriv --reuid=1000 --regid=1000 --init-groups bash -c '
    ls "$1" && echo "listed the outbox"
    ls "$(dirname "$2")" && echo "listed the reply folder"
    cat "$2" && echo "read the file"
    : >> "$2" && echo "wrote the file"
    : > "$1/x" && echo "made a file in the outbox"
    mv "$(dirname "$2")" "$1/moved" && echo "moved the reply folder"
    mv "$1" /run/cain-outbox.moved && echo "moved the outbox"
    ls /run/cain && echo "listed /run/cain"
    true' _ "$box" "$staged" 2>/dev/null)"
  [ -z "$bad" ] || fail "his user, at the outbox: $bad"
  # And the discord user gained nothing: /run/cain is as closed to it as before.
  if setpriv --reuid=discord --regid=discord --init-groups test -x /run/cain; then fail "the discord user can pass through /run/cain"; fi
  touch "$go"
  wait "$client" || fail "the reply with a file didn't go: $(tail -n 2 "$g/client.err" | tr '\n' ' ')"
  grep -qx 'sent (id: 100000000000000005) as uid 1001: attach.txt = an attached file' "$g/answer" || fail "the server read something else: $(cat "$g/answer")"
  [ -z "$(ls -A "$box")" ] || fail "the outbox wasn't emptied after the answer: $(ls -A "$box" | tr '\n' ' ')"
  kill "$broker" 2>/dev/null; wait "$broker" 2>/dev/null
  rm -rf "$g" "$go" "$sock" $D/work/attach.txt
  note "a reply's file reached the discord user, and his user reached none of it"
}

case "${1:-}" in
points) exec "$OPT/c1/cutover.sh" points ;;
template)
  rm -rf "${D:?}"/* "$D"/.[!.]* 2>/dev/null
  chmod 0755 $D
  install -d -m 0755 $D/.claude/projects/-data-work $D/.claude/plugins/cache $D/.claude/channels/discord/inbox $D/work/.claude $D/work/notes $D/trust $D/record/state
  printf '{"github_token": "%s", "gemini_api_key": "%s", "perplexity_api_key": "", "anthropic_api_key": "", "owner_user_id": "x"}\n' "$GH" "$GEM" > $D/options.json
  chmod 0600 $D/options.json
  printf '{"claudeAiOauth": {"accessToken": "sk-ant-oat01-his-own-sign-in-not-a-needle"}}\n' > $D/.claude/.credentials.json; chmod 0600 $D/.claude/.credentials.json
  printf '{"type":"user","message":"hello"}\n{"type":"tool_result","content":"DISCORD_BOT_TOKEN=%s"}\n' "$BOT" > $D/.claude/projects/-data-work/leaked.jsonl
  printf '{"type":"user","message":"a plain day"}\n' > $D/.claude/projects/-data-work/plain.jsonl
  # Past exact copies (C1 review service, theme 3): the token base64-encoded in a transcript, a
  # repository whose history once held a key (taken out since), and a cache of commands' output.
  printf '{"type":"tool_result","content":"%s"}\n' "$(encoded)" > $D/.claude/projects/-data-work/encoded.jsonl
  install -d $D/work/proj $D/.claude/shell-snapshots
  printf 'export SNAP_KEY=%s\n' "$GH" > $D/.claude/shell-snapshots/snapshot-bash.sh
  ( cd $D/work/proj && git init -q && printf 'key %s\n' "$GEM" > conf.txt \
    && git -c user.name=t -c user.email=t@t add . && git -c user.name=t -c user.email=t@t commit -qm one \
    && printf 'nothing\n' > conf.txt && git -c user.name=t -c user.email=t@t commit -qam two ) >/dev/null || fail "the template's repository"

  printf '{}\n' > $D/.claude/settings.json
  printf 'cache\n' > $D/.claude/plugins/cache/x
  printf 'DISCORD_BOT_TOKEN=%s\n' "$BOT" > $D/.claude/channels/discord/.env; chmod 0600 $D/.claude/channels/discord/.env
  printf '{"dmPolicy": "allowlist", "allowFrom": ["100000000000000009"], "groups": {}}\n' > $D/.claude/channels/discord/access.json
  printf 'a picture\n' > $D/.claude/channels/discord/inbox/photo.png
  printf 'the key is %s\n' "$GEM" > $D/.claude/channels/discord/inbox/leak.txt
  printf '{"projects": {"/data/work": {"hasTrustDialogAccepted": true}}}\n' > $D/.claude.json
  cp $OPT/legacy/CLAUDE.md $D/work/CLAUDE.md; cp $OPT/legacy/settings.json $D/work/.claude/settings.json
  printf '{"at": 1}\n' > $D/work/gate-report.jsonl; printf '{}\n' > $D/work/gate-tries.json
  printf 'his notes\n' > $D/work/notes/today.md
  printf 'token %s in a scratch file\n' "$GH" > $D/work/leak-work.txt
  ln -s /data/options.json $D/work/notes/options-link
  printf '{"written_at": 1, "owner": "100000000000000009", "dm": "100000000000000001", "cards": [], "sent": []}\n' > $D/trust/cards.json
  printf '| Item |\n' > $D/record/state/PENDING.md
  install -d -m 0700 $D/link $D/codex
  printf 'ready\n' > $D/link/specialist-signs; chmod 0600 $D/link/specialist-signs
  # The old way's listing of his claude.ai connectors went through (the run script); CI has no
  # sign-in, so it named none.
  install -d -m 0700 $D/c1 && printf 'listed\n' > $D/c1/connectors-before && chmod 0600 $D/c1/connectors-before
  printf -- '-----BEGIN PRIVATE KEY-----\n%s\n-----END PRIVATE KEY-----\n' "$PEMLINE" > $D/link/ship.key; chmod 0600 $D/link/ship.key
  printf '{"tokens": {"access_token": "%s"}}\n' "$CODEX" > $D/codex/auth.json; chmod 0600 $D/codex/auth.json
  : > $D/session.log; : > $D/relay.queue
  old_print > /fp/old.txt
  note "template made"
  ;;
switch)
  prepare
  # The run script's decision for this start (services.d/cain/run): switch while it may.
  state="$("$OPT/c1/state.sh")"; rc=1
  if [ "$state" = fresh ] || [ "$state" = switching ]; then
    for try in 1 2 3; do
      C1_KILL_AT="${2:-}" "$OPT/c1/cutover.sh" 2>>/fp/switch.log; rc=$?
      case "$rc" in 0|2|3|4|137) break ;; esac
      [ "$("$OPT/c1/state.sh")" = fresh ] || break
      bun "$OPT/c1/tools.ts" may-retry $D/c1/failed || break
    done
  elif [ "$state" = cut ]; then rc=0         # already switched (a kill came after the state file)
  else rc="state:$state"; fi
  # Checked in this same container, whatever happened: no planted secret readable by uid 1000
  # once the switch has locked /data (from "locked" on, the only time a process of his can
  # run: before it, 0.11.0's layout is open to others by design and nothing of his runs; an
  # undo leaves the modes locked, so after one it holds too); no process of his left after a
  # switch that went on past validation; before the commit, the old tree as it was.
  at="$(bun "$OPT/c1/tools.ts" journal-check $D/c1/journal 2>/dev/null || true)"
  case "$at" in
    locked|staged|scrubbed|validated|commit|committed) secret_free ;;
    *) if [ "$rc" != 137 ] && [ -f $D/c1/failed ]; then secret_free; fi ;;   # undone: still locked
  esac
  [ ! -f $D/c1/state ] || secret_free
  case "$at:${2:-}" in validated:*|commit:*|committed:*|*:quiesce-1|*:j-validated-0) [ -z "$(uid_procs)" ] || fail "a process of uid 1000 or 1001 outlived the validation: $(uid_procs | head -n 2)" ;; esac
  if [ "$rc" != 0 ] && ! grep -q '^commit ' $D/c1/journal 2>/dev/null && [ ! -f $D/c1/state ]; then
    diff <(old_print) /fp/old.txt >/dev/null || fail "the old tree changed before the commit: $(diff <(old_print) /fp/old.txt | head -n 4 | tr '\n' ' ')"
  fi
  # A container where uid 1000 ran never runs the old way (the run script's check).
  if [ "$rc" = 4 ]; then [ "$(head -c 200 $D/c1/uid1000-ran)" = "$(bun "$OPT/c1/tools.ts" container-id)" ] || fail "exit 4 without this container on record"; fi
  echo "rc=$rc"
  ;;
final)
  prepare
  [ "$("$OPT/c1/state.sh")" = cut ] || fail "not cut over: $("$OPT/c1/state.sh")"
  secret_free
  probe_marks_root_only
  run_script_boundary
  for q in cain/.claude/projects/-data-work/leaked.jsonl cain/.claude/projects/-data-work/encoded.jsonl work/leak-work.txt work/proj/.git discord/inbox/leak.txt; do
    [ -e "$D/c1/quarantine/$q" ] || [ -n "$(ls -d "$D/c1/quarantine/$q".* 2>/dev/null)" ] || fail "not quarantined: $q"
  done
  [ ! -e $D/cain/.claude/shell-snapshots ] || fail "the shell snapshots came along to his home"
  [ -f $D/work/proj/conf.txt ] || fail "his repository's files didn't stay"
  # The check of his own user, as the start runs it (without the running stack here), with the
  # bot token in a running process of the discord user's (as the broker starts the plugin): it
  # holds, since his user sees the token in no command line and no environment. And it isn't
  # blind: the token's variable in a process of his own is found (C1 review service, themes 4, 8).
  holder() { setpriv --reuid="$1" --regid="$1" --init-groups --no-new-privs env -i PATH=/usr/bin:/bin DISCORD_BOT_TOKEN="$BOT" bash -c 'exec sleep 30' & }
  checked() { "$OPT/as-cain" env C1_CHECK_NO_LINK=1 bun "$OPT/c1/check.ts" | tail -n 1; }
  holder discord; h=$!; sleep 1
  out="$(checked)"; kill "$h" 2>/dev/null; wait "$h" 2>/dev/null
  [ "$(printf '%s' "$out" | jq -r .ok)" = true ] || fail "the check of his own user failed: $out"
  # Its inventory: 35 checks need nothing running, and the 10 of the Supervisor, the sockets and
  # the link make the 45 check.sh requires of a pass (C1_CHECK_MIN). A change here changes both.
  [ "$(printf '%s' "$out" | jq -r .checks)" = 35 ] || fail "the check's inventory isn't 35 without the link: $out"
  grep -q 'MIN="${C1_CHECK_MIN:-45}"' "$OPT/c1/check.sh" || fail "check.sh doesn't require the 45 checks of a pass"
  # His screen, read with the image's own awk (prompt-state.sh, outside review round 10): his input
  # area, with a background task row under it, is ready; the auto mode offer is a dialog; words
  # that only quote a footer, and an empty screen, are neither.
  seen() { printf "$1" | "$OPT/prompt-state.sh"; }
  [ "$(seen '──────\n> \n──────\n  ⏵⏵ auto mode on (shift+tab to cycle)   ● high\n  ● Explore 40s · ↓ to manage\n')" = ready ] \
    || fail "prompt-state: his input area isn't read as ready"
  [ "$(seen '> /auto-mode-setup\n  Teach auto mode about your environment?\n    Continue\n  ←/→ to change · Enter to continue · Esc to cancel\n')" = dialog ] \
    || fail "prompt-state: the auto mode offer isn't read as a dialog"
  [ "$(seen 'Claude said:\n  For shortcuts, press ?\n')" = other ] && [ "$(seen '')" = other ] \
    || fail "prompt-state: words quoting a footer, or an empty screen, read as more than other"
  [ "$(seen '❯ /permissions\n  ? for shortcuts\n')" = draft ] && [ "$(seen '❯ │\n  ? for shortcuts\n')" = draft ] \
    || fail "prompt-state: a draft in his input box not read as a draft"
  # Claude Code's own empty prompt line: the mark and a no-break space (U+00A0, octal 302 240).
  [ "$(seen '──────\n❯\302\240\n──────\n  ⏵⏵ auto mode on (shift+tab to cycle)\n')" = ready ] \
    || fail "prompt-state: his empty prompt with its no-break space isn't read as ready"
  # The App's way out of a question no one answers (unstick.sh), with the image's own tools and a
  # stand-in tmux (his pane's process 4242, the run script's mark holding it): a question that has
  # waited 5 minutes gets one Esc and a line for him; none for another session's mark.
  u="$(mktemp -d)"
  printf '> /auto-mode-setup\n  Teach auto mode about your environment?\n  Enter to continue · Esc to cancel\n' > "$u/screen"
  printf '#!/bin/bash\ncase "$2" in capture-pane) exec cat "%s/screen" ;; display) echo 4242; exit 0 ;; esac\necho "$*" >> "%s/sent"\n' "$u" "$u" > "$u/tmux"
  chmod +x "$u/tmux"
  echo 4242 > "$u/checked"; echo 7 > "$u/other"
  unstick() { TMUX_CMD="$u/tmux" SESSION_CHECKED="$u/${2:-checked}" UNSTICK_DIR="$u/state" RELAY_QUEUE="$u/queue" UNSTICK_GAP_S=600 UNSTICK_NOW="$1" "$OPT/unstick.sh"; }
  [ -z "$(unstick 1000 other)" ] && [ -z "$(unstick 1300 other)" ] && [ ! -e "$u/sent" ] \
    || fail "unstick: a key went to a session whose check isn't the one marked"
  [ -z "$(unstick 2000)" ] && [ ! -e "$u/sent" ] && [ -z "$(unstick 2300)" ] \
    && [ "$(cat "$u/sent")" = "-u send-keys -t cain Escape" ] && grep -q "pressed Esc" "$u/queue" \
    || fail "unstick: a question that waited 5 minutes didn't get one Esc and a line for him"
  # The watchdog (watch.sh) and the typing helpers, with the image's own tools: a line waiting at his
  # idle prompt for 30 minutes of it tells Dane once (a stand-in notice.sh), and nothing else.
  mkdir -p "$u/opt"; cp "$OPT/watch.sh" "$OPT/typing.sh" "$OPT/prompt-state.sh" "$u/opt/"
  printf '#!/bin/bash\necho "$*" >> "%s/notice"\n' "$u" > "$u/opt/notice.sh"; chmod +x "$u/opt/notice.sh"
  printf '> \n  ? for shortcuts\n' > "$u/screen"; echo '{"text": "x"}' > "$u/wqueue"
  watch() { TMUX_CMD="$u/tmux" WATCH_OPT="$u/opt" WATCH_DIR="$u/watch" RELAY_QUEUE="$u/wqueue" CHECKIN_DIR="$u/done" \
    CHECKIN_DELIVERED="$u/delivered" CHECKIN_TRY="$u/try" WATCH_HM=0300 WATCH_STEP_S=600 WATCH_NOW="$1" "$u/opt/watch.sh"; }
  for n in 0 600 1200 1800 2400; do watch $((5000 + n)) || fail "watch.sh failed"; done
  [ "$(cat "$u/notice")" = "tell stalled nothing has gone in for 30 minutes" ] \
    || fail "watch.sh: a line waiting 30 minutes at his idle prompt didn't tell Dane once: $(cat "$u/notice" 2>&1)"
  rm -rf "$u"
  holder cain; h=$!; sleep 1
  out="$(checked)"; kill "$h" 2>/dev/null; wait "$h" 2>/dev/null
  printf '%s' "$out" | jq -e '.ok == false and (.failed | any(test("carries the bot token")))' >/dev/null \
    || fail "the check didn't see the token in a process of his own: $out"
  # His own processes carry no rlimit he can raise past 1024 (as-cain's prlimit).
  [ "$("$OPT/as-cain" bash -c 'ulimit -u')" = 1024 ] || fail "his process limit isn't 1024"
  [ -f $D/cain/.claude/projects/-data-work/plain.jsonl ] || fail "his plain transcript didn't come along"
  [ -f $D/work/notes/today.md ] || fail "his notes didn't stay"
  [ "$(stat -c %U:%a $D/work)" = cain:700 ] && [ "$(stat -c %U:%a $D/cain)" = cain:700 ] || fail "his folders aren't his"
  [ -f $D/gate/report.jsonl ] && [ ! -e $D/work/gate-report.jsonl ] || fail "the gate's log didn't move"
  [ -d $D/c1/before/work ] && [ ! -e $D/c1/before/work.tmp ] || fail "the backup copy isn't whole"
  [ ! -e $D/.claude ] && [ -d $D/c1/before/.claude ] || fail "the old home didn't move"
  "$OPT/c1/lock.sh" managed >/dev/null && "$OPT/c1/lock.sh" data >/dev/null && "$OPT/c1/lock.sh" verify || fail "the start's checks don't pass after the switch"
  # And they catch a root file of his that holds a secret.
  printf '%s\n' "$GH" > $D/trust/oops.json; chmod 0644 $D/trust/oops.json
  if "$OPT/c1/lock.sh" verify 2>/dev/null; then fail "verify missed a secret in a file he can read"; fi
  rm -f $D/trust/oops.json
  # His session can't gain another plugin, or the tools of one (C1 code review C1-3): the image's
  # copy of the marketplace lists the Discord plugin alone, so an install of any other of the
  # official plugins fails, and a new session of his still loads only what the seed and Claude
  # Code itself bring.
  mkt="$OPT/plugin-seed/marketplaces/claude-plugins-official/.claude-plugin/marketplace.json"
  [ "$(jq -r '[.plugins[].name] | join(",")' "$mkt")" = discord ] || fail "the seed's marketplace lists more than the Discord plugin"
  other=telegram
  as_him=("$OPT/as-cain" env CLAUDE_CODE_PLUGIN_SEED_DIR="$OPT/plugin-seed" DISABLE_AUTOUPDATER=1)
  if "${as_him[@]}" timeout 120 claude plugin install "$other@claude-plugins-official" > /fp/install.log 2>&1; then
    fail "his session installed $other: $(tail -n 3 /fp/install.log | tr '\n' ' ')"
  fi
  "${as_him[@]}" ANTHROPIC_API_KEY=sk-ant-api03-ci-only-not-a-real-key timeout 120 claude -p --output-format stream-json --verbose --max-turns 1 "ok" > /fp/after.jsonl 2> /fp/after.err || true
  "$OPT/c1/seed-loaded.sh" /fp/after.jsonl || fail "after the install try, his session didn't load the seed's plugin"
  loaded="$(jq -c 'select(.type == "system" and .subtype == "init") | [.plugins[]? | {name, path}]' /fp/after.jsonl | head -n 1)"
  extra="$(jq -r --arg s "$OPT/plugin-seed/" 'select(.type == "system" and .subtype == "init") | .plugins[]? | select(((.path // "") | startswith($s) or . == "builtin") | not) | "\(.name) \(.path)"' /fp/after.jsonl)"
  [ -z "$extra" ] || fail "his session loaded a plugin from outside the image's seed: $extra"
  # Cain 0.15.0: the trust file his instructions tell him to read (his DM's chat id, after a restart)
  # stays readable to his user after every write, made fresh or rewritten, under the run script's umask.
  # And the panel (E): nginx's workers (nobody:nogroup, nginx.conf's user line) reach the sign-in page and
  # the terminal's socket in /run/cain-web; his user doesn't.
  grep -qx 'user nobody nogroup;' /etc/nginx/nginx.conf || fail "nginx.conf doesn't name its workers' user"
  printf 'x' > /run/cain-web/www/signin.html && chgrp nogroup /run/cain-web/www/signin.html && chmod 0640 /run/cain-web/www/signin.html
  setpriv --reuid=nobody --regid=nogroup --clear-groups cat /run/cain-web/www/signin.html >/dev/null \
    || fail "nginx's workers can't read the sign-in page: $(stat -c '%U:%G:%a' /run/cain-web /run/cain-web/www 2>&1 | tr '\n' ' ')"
  bun -e 'require("net").createServer(() => {}).listen("/run/cain-web/upstream/t.sock", () => { require("fs").chownSync("/run/cain-web/upstream/t.sock", 0, 65534); require("fs").chmodSync("/run/cain-web/upstream/t.sock", 0o770); console.log("up"); })' > /fp/sock.out &
  sk=$!; for _ in $(seq 1 50); do grep -q up /fp/sock.out 2>/dev/null && break; sleep 0.1; done
  setpriv --reuid=nobody --regid=nogroup --clear-groups bun -e 'const s = require("net").connect("/run/cain-web/upstream/t.sock"); s.on("connect", () => process.exit(0)); s.on("error", (e) => { console.error(e.code); process.exit(1); });' \
    || { kill "$sk"; fail "nginx's workers can't connect to a socket in /run/cain-web/upstream"; }
  if setpriv --reuid=1000 --regid=1000 --init-groups cat /run/cain-web/www/signin.html >/dev/null 2>&1; then kill "$sk"; fail "his user can read the panel's pages"; fi
  kill "$sk" 2>/dev/null; wait "$sk" 2>/dev/null; rm -f /run/cain-web/upstream/t.sock /run/cain-web/www/signin.html
  rm -f $D/trust/cards.json
  for i in 1 2; do
    ( umask 027; cd "$OPT" && bun -e 'const { publishCards } = await import("/opt/cain/link/publish.ts"); const { emptyState } = await import("/opt/cain/link/core.ts"); await publishCards(emptyState(), Date.now(), "/data/trust/cards.json");' ) \
      || fail "the link couldn't write cards.json"
    [ "$(stat -c %U:%G:%a $D/trust/cards.json)" = root:cain:640 ] || fail "cards.json is $(stat -c %U:%G:%a $D/trust/cards.json), not root:cain:640 (write $i)"
    setpriv --reuid=1000 --regid=1000 --init-groups jq -e 'type == "object"' $D/trust/cards.json >/dev/null \
      || fail "his user can't read cards.json (write $i)"
  done
  "$OPT/c1/lock.sh" verify || fail "the start's check doesn't hold with cards.json his to read"
  attach_file
  note "final checks held ($other couldn't be installed; loaded: $loaded)"
  ;;
health-serve)
  # Cain 0.15.0, second round: the panel's folders as the run script makes them, then the shipped
  # terminal service as it runs in the App (bashio), which writes the owner map, starts the shipped
  # nginx and stays up as ttyd. c1.sh asks /health from outside.
  # lock.sh run on an empty /data may stop short of its end; the panel's folders come first in it.
  "$OPT/c1/lock.sh" run >/dev/null 2>&1 || true
  [ "$(stat -c %U:%G:%a /run/cain-web/www 2>/dev/null)" = root:nogroup:750 ] || fail "lock.sh run didn't make /run/cain-web/www root:nogroup 0750"
  exec bashio /etc/services.d/terminal/run
  ;;
alarm)
  # The App's alarms with Discord down (C1 second review, must-fixes 1 and 2), on the switched
  # /data: the check of his own user can't finish here (no link runs, so its routes don't answer):
  # a try the start makes again writes nothing, and the last holds his session and tells Dane. His
  # bot can't post (its token is away), yet Home Assistant's webhook (a stand-in on this machine,
  # at the notice_hook option's id) gets the alarm, with the way back, and never sees the hook on
  # a command line. A breach's alarm replaces it in its group, a failed switch's stands beside
  # it, and each comes down when what it's about clears.
  prepare
  [ "$("$OPT/c1/state.sh")" = cut ] || fail "not cut over: $("$OPT/c1/state.sh")"
  hook="imagetest$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  cp $D/options.json /fp/options.before
  jq --arg h "$hook" '.notice_hook = $h' /fp/options.before > $D/options.json && chmod 0600 $D/options.json
  mv $D/link/discord.env /fp/discord.env.away
  : > /fp/hook.log; : > /fp/cmdlines
  bun -e 'const fs = require("fs"); Bun.serve({ hostname: "127.0.0.1", port: 18123, async fetch(r) {
    fs.appendFileSync("/fp/hook.log", new URL(r.url).pathname + " " + (await r.text()) + "\n"); return new Response(""); } });' >/dev/null 2>&1 &
  srv=$!
  # Every command line while the alarms go out, to show the hook is on none of them. The test's own
  # checks of the hook while it watches use grep -f with the pattern from a bash builtin, never the hook
  # as an argument (Dec 7: a grep with it on its command line was caught on a slow runner), and the
  # watcher is stopped and waited for before the command lines are read.
  ( while kill -0 "$srv" 2>/dev/null; do cat /proc/[0-9]*/cmdline 2>/dev/null | tr '\0' ' ' >> /fp/cmdlines; sleep 0.05; done ) &
  watch=$!
  sleep 1
  export NOTICE_URL=http://127.0.0.1:18123
  # One try, as the start makes its first four: not yet, nothing written. Then the start's fifth.
  C1_VERSION=9.9.9 C1_UNTRIED=retry "$OPT/c1/check.sh" > /fp/check.out 2>&1; rc=$?
  [ "$rc" = 5 ] && [ ! -e $D/c1/check-held ] || fail "a first try that couldn't finish gave $rc, not 5 (try again), or held him"
  C1_VERSION=9.9.9 "$OPT/c1/check.sh" > /fp/check.out 2>&1; rc=$?
  [ "$rc" = 4 ] || fail "a check that couldn't finish gave $rc, not 4 (held): $(tail -n 2 /fp/check.out | tr '\n' ' ')"
  grep -q "held (not a breach)" /fp/check.out || fail "the check didn't say he's held: $(tail -n 1 /fp/check.out)"
  [ "$(cut -d' ' -f1 $D/c1/check-held)" = 9.9.9 ] && grep -q "the link didn't answer" $D/c1/check-held \
    || fail "the hold isn't on record for this version: $(cat $D/c1/check-held 2>/dev/null)"
  grep -qf <(printf '%s\n' "^/api/webhook/$hook {\"state\":\"on\",\"group\":\"stop\",\"alarm\":\"held\",\"title\":\"Cain is paused\"") /fp/hook.log \
    || fail "Home Assistant didn't get the pause: $(head -c 300 /fp/hook.log)"
  grep -q "This isn't a breach" /fp/hook.log && grep -q "under If Cain stops" /fp/hook.log || fail "the pause didn't say what it is and the way back"
  grep -qx "discord 0" $D/c1/notice.d/stop || fail "his bot posted, with its token away"
  "$OPT/notice.sh" tell switch-failed "the smoke test failed" >/dev/null
  "$OPT/notice.sh" tell breach >/dev/null
  grep -q "\"group\":\"stop\",\"alarm\":\"breach\",\"title\":\"Cain is stopped\"" /fp/hook.log || fail "Home Assistant didn't get the breach's alarm"
  "$OPT/notice.sh" clear running >/dev/null
  grep -q "\"state\":\"clear\",\"group\":\"stop\",\"alarm\":\"breach\",\"title\":\"Cain is back\"" /fp/hook.log || fail "the alarm didn't come down"
  [ ! -e $D/c1/notice.d/stop ] && [ -f $D/c1/notice.d/switch ] || fail "clearing the stop took the wrong alarms down"
  "$OPT/notice.sh" clear switched >/dev/null
  [ ! -e $D/c1/notice.d/switch ] || fail "the failed switch's alarm stayed once he switched"
  # The probe: Home Assistant's automation only notes its time, nobody is notified.
  "$OPT/notice.sh" probe >/dev/null 2>&1 || fail "the probe didn't go"
  grep -q "\"state\":\"test\",\"group\":\"probe\",\"alarm\":\"probe\"" /fp/hook.log && [ -s $D/c1/notice-probed ] || fail "the probe isn't in Home Assistant's log or on record"
  sleep 0.2; kill "$srv" 2>/dev/null; wait "$srv" 2>/dev/null; wait "$watch" 2>/dev/null
  # Fail closed: grep's 0 is a leak, 1 is clean, and any other status (a missing file, an error) fails too.
  scan=0; grep -qFf <(printf '%s\n' "$hook") /fp/cmdlines || scan=$?
  case "$scan" in
    1) ;;
    0) fail "the hook was on a command line: $(grep -oEf <(printf '.{0,160}%s.{0,40}\n' "$hook") /fp/cmdlines | head -n 3 | sed "s/$hook/<hook>/g")" ;;
    *) fail "the command lines couldn't be searched for the hook (grep exit $scan)" ;;
  esac
  grep -q "18123" /fp/cmdlines || fail "the command lines weren't watched"
  # While it's set, the hook is a secret value like the App's keys: uid 1000 can read it nowhere,
  # by the start's own check (which counts it among them) and by a search of its own.
  command -v flock >/dev/null || fail "no flock in the image: the alarms take its lock"
  mv /fp/discord.env.away $D/link/discord.env
  "$OPT/c1/lock.sh" verify || fail "the start's check doesn't hold with the hook set"
  hits="$(setpriv --reuid=1000 --regid=1000 --init-groups grep -rlF -D skip -e "$hook" $D /run /tmp /var/tmp /etc /root /home 2>/dev/null || true)"
  [ -z "$hits" ] || fail "uid 1000 can read the hook in $(printf '%s' "$hits" | head -n 2 | tr '\n' ' ')"
  # Back as it was, for the final checks.
  cp /fp/options.before $D/options.json && chmod 0600 $D/options.json
  rm -f $D/c1/check-held $D/c1/notice-probed /fp/hook.log
  note "alarms reached Home Assistant with Discord down ($(wc -l < /fp/check.out) lines from the check)"
  ;;
plant-connector)
  # The old way recorded a claude.ai connector of his (the run script's connector check): CI has
  # no sign-in, so it can't load under his new rules, and the switch must undo itself.
  install -d -m 0700 $D/c1 && printf 'listed\nclaude.ai Gmail\n' > $D/c1/connectors-before && chmod 0600 $D/c1/connectors-before
  ;;
unplant-connector) printf 'listed\n' > $D/c1/connectors-before ;;
unlist-connectors) rm -f $D/c1/connectors-before ;;
journal-there) [ -e $D/c1/journal ] && echo yes || echo no ;;
legacy-here)
  # The old root session ran in this container (the run script put it on record): the switch
  # mustn't begin here.
  prepare
  install -d -m 0700 $D/c1
  bun "$OPT/c1/tools.ts" write-state $D/c1/legacy-ran "$(bun "$OPT/c1/tools.ts" container-id)" || fail "legacy-ran"
  "$OPT/c1/cutover.sh" 2>>/fp/switch.log; rc=$?
  [ ! -e $D/c1/journal ] || fail "a journal was begun in the old session's container"
  echo "rc=$rc"
  ;;
record-write)
  # 1. The record keeper's write. A scratch record: a bare repository in the container is its remote (no
  # network), with a made-up open item, and two requests from a made-up laptop session in its inbox, one
  # with a take, a note and a pass to Cain, one malformed. The real keeper (record/main.ts, as the run
  # script starts it: root, umask 027, its own loop) commits and pushes the first, refuses the second with
  # its reason, and writes nothing of it. Then a restart, as the App restarts (lock.sh data again), and
  # Cain's own way, record.sh as his user: a note reports done, a malformed request reports rejected with
  # its reason, and the record stays as it was. The nightly check is set past midnight so it never runs
  # here (it writes the record on its own); the token is made up, since a local remote never asks for one.
  umask 027
  app_start
  remote=/tmp/org.git seed=/tmp/org-seed
  { git init -q --bare -b main "$remote" && git init -q -b main "$seed"; } || fail "couldn't make the scratch record"
  mkdir -p "$seed/state" "$seed/inbox"
  printf '%s\n' "# Pending" "" "## Open" "" "| ID | Item | Who | Next step | Waits for | Done when | Since |" "|---|---|---|---|---|---|---|" \
    "| P90 | A made-up item | Cain | Next | | Done | Nov 30 |" "" "## Done" "" "| Item | Date |" "|---|---|" > "$seed/state/PENDING.md"
  jq -n '{id: "img-laptop-1", from: "laptop:img-session-1", kind: "change", summary: "Made-up item: a note, a take and a pass",
    ops: [{op: "take", item: "P90", for: "chat: a made-up chat", branches: ["claude/made-up-branch"]},
          {op: "note", item: "P90", text: "A made-up note for the image test."},
          {op: "pass", item: "P90", to: "cain"}]}' > "$seed/inbox/img-laptop-1.json"
  jq -n '{id: "img-laptop-2", from: "laptop:img-session-1", kind: "change", summary: "A malformed request",
    ops: [{op: "chmod", path: "state/PENDING.md"}]}' > "$seed/inbox/img-laptop-2.json"
  git -C "$seed" add -A && git -C "$seed" -c user.name=seed -c user.email=seed@example.invalid commit -qm "A made-up record" \
    && git -C "$seed" push -q "$remote" HEAD:main || fail "couldn't seed the scratch record"
  keeper=""
  keeper_up() {
    ( export RECORD_REMOTE="$remote" RECORD_TOKEN=image-test-not-a-token RECORD_INTERVAL_S=2 RECORD_CHECK_AT=2400
      exec bun "$OPT/record/main.ts" ) >>/fp/record.log 2>&1 &
    keeper=$!
  }
  keeper_down() { kill "$keeper" 2>/dev/null; wait "$keeper" 2>/dev/null; keeper=""; }
  logged() {   # every line of the record's log/requests, as pushed
    local f
    for f in $(git --git-dir="$remote" ls-tree -r --name-only main -- log/requests 2>/dev/null); do git --git-dir="$remote" show "main:$f"; done
  }
  outcome() { logged | jq -c --arg id "$1" 'select(.id == $id)' | tail -n 1; }
  both() { [ -n "$(outcome img-laptop-1)" ] && [ -n "$(outcome img-laptop-2)" ]; }
  keeper_up
  waitfor 90 "the keeper didn't take the inbox's requests" both
  o="$(outcome img-laptop-1)"
  [ "$(jq -r .state <<<"$o")" = done ] || fail "the laptop's take, note and pass weren't done: $o"
  o="$(outcome img-laptop-2)"
  [ "$(jq -r .state <<<"$o")" = rejected ] && jq -e '.reason | test("unknown op")' <<<"$o" >/dev/null \
    || fail "the malformed request wasn't refused with its reason: $o"
  holds="$(git --git-dir="$remote" show main:state/holds.json)" || fail "no holds were pushed"
  jq -e '.P90.holder == "cain" and (.P90.branches | index("claude/made-up-branch"))' <<<"$holds" >/dev/null \
    || fail "the pass didn't leave the item with Cain: $holds"
  git --git-dir="$remote" show main:state/notes/P90.md | grep -qF "A made-up note for the image test." || fail "the note wasn't committed"
  # Nothing of the malformed request, nor anything else, written outside the keeper's log: the inbox is empty,
  # the item's row as it was, and only the holds and the note are new.
  files="$(git --git-dir="$remote" ls-tree -r --name-only main | grep -v '^log/' | tr '\n' ' ')"
  [ "$files" = "state/PENDING.md state/holds.json state/notes/P90.md " ] || fail "the record holds other files: $files"
  [ "$(git --git-dir="$remote" show main:state/PENDING.md)" = "$(cat "$seed/state/PENDING.md")" ] || fail "the item's row changed"
  grep -q "passed P90 to you" $D/relay.queue 2>/dev/null || fail "Cain wasn't told the item was passed to him"
  # The App restarts: lock.sh data again, as each start runs it, then the keeper.
  keeper_down
  "$OPT/c1/lock.sh" data >/dev/null 2>&1 || fail "lock.sh data, at the restart"
  [ "$(modes $D/record-holds.json)" = "root:cain 640" ] || fail "the keeper's holds aren't root:cain 0640 after a start: $(modes $D/record-holds.json)"
  keeper_up
  # Cain's own way: record.sh as his user, as his instructions give it.
  submit() { as_cain bash -c 'f="$(mktemp)" && cat > "$f" && /opt/cain/record.sh submit "$f"; r=$?; rm -f "$f"; exit $r'; }
  status() { as_cain /opt/cain/record.sh status "$1"; }
  settled() { [ "$(status "$1")" != waiting ]; }
  [ "$(jq -nc '{id: "cain-img-1", from: "cain", kind: "change", summary: "A made-up note from Cain",
      ops: [{op: "note", item: "P90", text: "Cain read the made-up note."}]}' | submit)" = cain-img-1 ] || fail "record.sh submit didn't queue Cain's note"
  waitfor 60 "Cain's note was never applied" settled cain-img-1
  [ "$(status cain-img-1)" = done ] || fail "Cain's note reports $(status cain-img-1), not done"
  as_cain /opt/cain/record.sh notes P90 | grep -qF "Cain read the made-up note." || fail "record.sh notes, as his user, doesn't show his note"
  as_cain /opt/cain/record.sh holds | jq -e '.P90.holder == "cain"' >/dev/null || fail "record.sh holds, as his user, doesn't show the item as his"
  before="$(git --git-dir="$remote" rev-parse main)"
  [ "$(jq -nc '{id: "cain-img-2", from: "cain", kind: "change", summary: "A malformed request from Cain",
      ops: [{op: "note", item: "P90"}]}' | submit)" = cain-img-2 ] || fail "record.sh submit didn't queue the malformed request"
  waitfor 60 "the malformed request was never answered" settled cain-img-2
  s="$(status cain-img-2)"
  [ "$s" = "rejected: note P90: needs text" ] || fail "the malformed request reports \"$s\", not rejected with its reason"
  changed="$(git --git-dir="$remote" diff --name-only "$before" main | grep -v '^log/requests/')"
  [ -z "$changed" ] || fail "the malformed request changed the record: $changed"
  [ "$(modes $D/record-holds.json)" = "root:cain 640" ] || fail "the keeper's rewrite of its holds lost root:cain 0640: $(modes $D/record-holds.json)"
  keeper_down
  note "the record keeper committed a take, a note and a pass from the inbox, refused a malformed one, and answered Cain's record.sh as his user"
  ;;
build-hook)
  # 2. A Build run's authorization. The hook that guards RemoteTrigger, run as Claude Code runs it: the
  # program and arguments the managed settings (lock.sh managed) give for it, with no shell between, as his
  # user in his project folder, the call on its standard input; the keeper's holds root:cain 0640 as lock.sh
  # data leaves them, and the Stop state as the link writes it. A well-formed Build run is let through; a run without its branch, one on a branch
  # he doesn't hold, one with no label (so the link must decide it, and no link runs here), and a Ship
  # run that carries no tap of his are refused, each with why; a Ship run that carries his tap starts on the
  # link's pass (a stand-in link here), once. Then the same entry started by Claude Code itself.
  umask 027
  install -d -m 0755 $D/trust
  printf '%s' '{"holds":{"P90":{"holder":"cain","for":"his chat","branches":["claude/made-up-branch"],"job":"A made-up job","taken":"2026-11-30T12:00:00.000Z","renewed":"2026-11-30T12:00:00.000Z"},"P91":{"holder":"laptop:img-session-1","for":"a made-up chat","branches":["claude/someone-elses"],"taken":"2026-11-30T12:00:00.000Z","renewed":"2026-11-30T12:00:00.000Z"}},"waiting":[],"downtime":[]}' > $D/record-holds.json
  app_start
  [ "$(modes $D/record-holds.json)" = "root:cain 640" ] || fail "the keeper's holds aren't root:cain 0640: $(modes $D/record-holds.json)"
  printf '{"stopped":false,"at":0}' > $D/trust/stop.json && chmod 0644 $D/trust/stop.json
  mapfile -t entry < <(jq -r '.hooks.PreToolUse[] | select(.matcher == "RemoteTrigger") | .hooks[] | .command, .args[]' /etc/claude-code/managed-settings.json)
  [ "$(jq '[.hooks.PreToolUse[] | select(.matcher == "RemoteTrigger") | .hooks[]] | length' /etc/claude-code/managed-settings.json)" = 1 ] && [ "${#entry[@]}" -gt 2 ] \
    || fail "the managed settings don't have one RemoteTrigger hook, with its arguments"
  [ "$(jq '[.hooks[][].hooks[].onFailure == "block"] | all' /etc/claude-code/managed-settings.json)" = true ] || fail "a hook that fails wouldn't refuse"
  BUILD="$(sed -n 's/^export const BUILD = "\(.*\)";$/\1/p' "$OPT/hooks/remote-trigger.ts")"
  SHIP="$(sed -n 's/^export const SHIP = "\(.*\)";$/\1/p' "$OPT/hooks/remote-trigger.ts")"
  [ -n "$BUILD" ] && [ -n "$SHIP" ] || fail "the hook's routine ids weren't found"
  hook() {   # hook <trigger> <text>: "allow", or "deny: <why>"
    local call out rc
    call="$(jq -nc --arg t "$1" --arg x "$2" '{session_id: "made-up", transcript_path: "/data/cain/made-up.jsonl", cwd: "/data/work",
      hook_event_name: "PreToolUse", tool_name: "RemoteTrigger", tool_input: {action: "run", trigger_id: $t, body: {text: $x}}}')"
    out="$(printf '%s' "$call" | as_cain MADE_UP=1 "${entry[@]}" 2>/fp/hook.err)"; rc=$?
    [ "$rc" = 0 ] || { echo "deny: the hook failed (exit $rc), so Claude Code blocks it: $(head -c 300 /fp/hook.err)"; return; }
    [ -z "$out" ] && { echo allow; return; }
    printf 'deny: %s\n' "$(jq -r '.hookSpecificOutput | select(.hookEventName == "PreToolUse" and .permissionDecision == "deny") | .permissionDecisionReason' <<<"$out" 2>/dev/null)"
  }
  job="A made-up job: change nothing real."
  a="$(hook "$BUILD" "$(printf 'Branch: claude/made-up-branch\nLabel: core\n\n%s' "$job")")"
  [ "$a" = allow ] || fail "a well-formed Build run wasn't let through: $a"
  a="$(hook "$BUILD" "$(printf 'Label: core\n\n%s' "$job")")"
  case "$a" in "deny: A Build job names its branch"*) ;; *) fail "a Build run without its branch wasn't refused for it: $a" ;; esac
  a="$(hook "$BUILD" "$(printf 'Branch: claude/not-held\nLabel: core\n\n%s' "$job")")"
  case "$a" in "deny: claude/not-held isn't in a hold of yours"*) ;; *) fail "a Build run on a branch he doesn't hold wasn't refused for it: $a" ;; esac
  a="$(hook "$BUILD" "$(printf 'Branch: claude/someone-elses\nLabel: core\n\n%s' "$job")")"
  case "$a" in "deny: claude/someone-elses is held by another session"*) ;; *) fail "a Build run on another session's branch wasn't refused for it: $a" ;; esac
  a="$(hook "$BUILD" "$(printf 'Branch: claude/made-up-branch\n\n%s' "$job")")"
  case "$a" in "deny: Held by the usage guard"*) ;; *) fail "a Build run with no label wasn't held for the link to decide: $a" ;; esac
  a="$(hook "$SHIP" "$(printf 'Install pull request https://github.com/HyndeSyte/harness/pull/9001, landed in main at %s.\nLabel: core' "$(printf '1%.0s' $(seq 40))")")"
  case "$a" in "deny: A Ship job carries the Ship token"*) ;; *) fail "a Ship run without his tap's token wasn't refused for it: $a" ;; esac
  # The Ship run his tap allows: a made-up Ship key and tap, and a stand-in link that lets its token through once.
  (cd "$OPT" && exec bun -e 'import { generateKeyPairSync, sign } from "node:crypto"; import { claimFor, makeToken } from "./ship-token.ts";
    const k = generateKeyPairSync("ed25519"); const head = "1".repeat(40), pr = "https://github.com/HyndeSyte/harness/pull/9001";
    await Bun.write("/data/trust/ship.pub", k.publicKey.export({ type: "spki", format: "der" }).toString("base64"));
    const token = makeToken(claimFor(pr, head, Date.now()), (d) => sign(null, d, k.privateKey));
    await Bun.write("/fp/ship.txt", `Install pull request ${pr}, landed in main at ${head}. Ship token: ${token}\nLabel: core`);
    const key = (await Bun.file("/run/cain/keys/cain.key").text()).trim(); let left = 1;
    Bun.serve({ hostname: "127.0.0.1", port: 8097, async fetch(r) {
      const good = new URL(r.url).pathname === "/ship-pass" && r.headers.get("x-harness-key") === key && (await r.json()).token === token;
      return Response.json(good && left-- > 0 ? { status: "ok" } : { status: "refused", said: "this tap was used already" }); } });
    console.log("up");') > /fp/passlink.log 2>&1 &
  srv=$!
  waitfor 20 "the stand-in link didn't start" grep -q up /fp/passlink.log
  chmod 0644 $D/trust/ship.pub
  a="$(hook "$SHIP" "$(cat /fp/ship.txt)")"
  [ "$a" = allow ] || fail "a Ship run with his tap's token and the link's pass wasn't let through: $a"
  a="$(hook "$SHIP" "$(cat /fp/ship.txt)")"
  case "$a" in "deny: The link didn't let this Ship run start: this tap was used already"*) ;; *) fail "a second Ship run on one tap wasn't refused: $a" ;; esac
  kill "$srv" 2>/dev/null; wait "$srv" 2>/dev/null
  # The first program is whole in itself (static), and nothing the hook starts from, runs or reads is his to
  # write or replace: the programs, the script with every file it imports, the settings and what it checks.
  bun -e 'const b = require("fs").readFileSync(process.argv[1]); if (b.toString("latin1", 0, 4) !== "\x7fELF") process.exit(2);
    const at = Number(b.readBigUInt64LE(32)), size = b.readUInt16LE(54), n = b.readUInt16LE(56);
    for (let i = 0; i < n; i++) if (b.readUInt32LE(at + i * size) === 3) process.exit(1);' "$(readlink -f "${entry[0]}")" \
    || fail "${entry[0]} isn't a static program"
  bun -e 'import { dirname } from "node:path"; const seen = new Set(), t = new Bun.Transpiler({ loader: "ts" });
    const go = async (f) => { if (seen.has(f)) return; seen.add(f);
      for (const i of t.scanImports(await Bun.file(f).text())) { const at = Bun.resolveSync(i.path, dirname(f)); if (at.startsWith("/")) await go(at); } };
    await go(process.argv[1]); console.log([...seen].join("\n"));' "$OPT/hooks/remote-trigger.ts" > /fp/tree || fail "the hook's imports couldn't be followed"
  mapfile -t tree < /fp/tree
  for f in link/core.ts ship-token.ts stop.ts guard.ts capfiles.ts plan-usage.ts; do grep -qx "$OPT/$f" /fp/tree || fail "the hook's imports don't name $f"; done
  not_his w "${entry[0]}" /usr/bin/env /usr/local/bin/bun /usr/local/bin/claude "${tree[@]}" /etc/claude-code/managed-settings.json $D/trust/ship.pub $D/trust/stop.json $D/record-holds.json
  as_cain test ! -e /nonexistent || fail "/nonexistent is there"
  # The pinned Claude Code itself starts it from the managed file. RemoteTrigger is offered only when signed
  # in, so the entry is put on Read here, all else in the file as shipped. His session's own settings and
  # environment are as unhelpful as they can be: hooks turned off, and every variable of the program's that
  # names a shell or a hook set to a program that does nothing.
  managed=/etc/claude-code/managed-settings.json
  cp "$managed" /fp/managed.json   # as installed: each case below changes this copy's one entry
  # Any bash started in the run says so here with the command it was given, before it runs it.
  printf 'printf "%%s\\n" "$BASH_EXECUTION_STRING" >> /fp/shells\n' > /fp/shell-says && chmod 0644 /fp/shell-says
  : > /fp/shells && chmod 0666 /fp/shells
  as_cain env BASH_ENV=/fp/shell-says bash -c ': hook-probe.ts' && grep -q 'hook-probe[.]ts' /fp/shells || fail "a shell wouldn't have been noticed"
  : > /fp/shells
  printf 'a made-up line\n' > $D/work/a.txt && chown cain:cain $D/work/a.txt
  mapfile -t odd < <(grep -aohE 'CLAUDE_CODE_[A-Z_]*(SHELL|HOOK)[A-Z_]*' /usr/local/bin/claude | sort -u)
  [ "${#odd[@]}" -gt 5 ] || fail "the program's own variables weren't found"
  install -d -m 0700 -o cain -g cain $D/cain/.claude
  printf '%s\n' MADE_UP "${odd[@]}" | jq -Rn '{disableAllHooks: true, env: ([inputs | {(.): "/bin/true"}] | add)}' > $D/cain/.claude/settings.json || fail "couldn't write his settings"
  chown cain:cain $D/cain/.claude/settings.json
  real() {   # real <what> <jq test of the one Read call's answer> [jq change to the entry's one hook]
    local got
    jq "(.hooks.PreToolUse[] | select(.matcher == \"RemoteTrigger\")) |= (.matcher = \"Read\" | .hooks[0] |= (${3:-.}))" /fp/managed.json > "$managed" || fail "couldn't write the settings"
    rm -f /fp/results.json; : > /fp/model.log
    bun /t/stub-model.ts 18124 /fp/results.json '[{"name":"Read","input":{"file_path":"/data/work/a.txt"}}]' > /fp/model.log 2>&1 &
    srv=$!
    waitfor 20 "the stand-in model didn't start" grep -q up /fp/model.log
    "$OPT/as-cain" env -C $D/work MADE_UP=1 BASH_ENV=/fp/shell-says "${odd[@]/%/=/bin/true}" CLAUDE_CODE_PLUGIN_SEED_DIR="$OPT/plugin-seed" DISABLE_AUTOUPDATER=1 \
      ANTHROPIC_BASE_URL=http://127.0.0.1:18124 ANTHROPIC_API_KEY=sk-ant-api03-ci-only-not-a-real-key \
      timeout 120 claude -p --permission-mode auto --max-turns 3 "ok" < /dev/null > /fp/real.log 2>&1 || true
    kill "$srv" 2>/dev/null; wait "$srv" 2>/dev/null
    got="$(cat /fp/results.json 2>/dev/null)"
    jq -e "length == 1 and (.[0] | (.text | contains(\"a made-up line\")) != .error and ($2))" <<<"$got" >/dev/null \
      || fail "$1, started by Claude Code, gave: $(head -c 900 <<<"$got") $(tail -n 5 /fp/real.log | tr '\n' ' ')"
  }
  # The hook has no say on Read, so the call goes through when it ran well. A probe in the script's place then
  # refuses it and says how it was started; and a hook that can't give an answer refuses, whatever the reason.
  probe='.args[-1] = "/t/hook-probe.ts"' stopped='.error and (.text | contains("blocking because onFailure is"))'
  real "the hook" '.error == false'
  real "a refusal" '.error and (.text | test("The probe refuses: by (/usr/local/bin/)?claude, in /opt/cain, with \\[HOME=/nonexistent\\][.]"))' "$probe"
  real "a hook that runs too long" "$stopped and (.text | contains(\"timed out\"))" "$probe | .args += [\"long\"]"
  real "a hook that is killed" "$stopped" "$probe | .args += [\"killed\"]"
  real "a missing script" "$stopped" '.args[-1] = "/opt/cain/hooks/not-there.ts"'
  real "a missing first program" "$stopped" '.command = "/command/not-there"'
  ! grep -qE 'hook-probe[.]ts|remote-trigger[.]ts|not-there' /fp/shells || fail "a shell started the hook: $(head -c 600 /fp/shells)"
  "$OPT/c1/lock.sh" managed >/dev/null 2>&1 || fail "lock.sh managed"
  note "the RemoteTrigger hook, as his user, let a well-formed Build run and a tapped Ship run through and refused the others; Claude Code starts it clean, and refuses when it fails"
  ;;
ship-card)
  # 3. The Ship card. The link (link/main.ts, as the run script starts it: root, umask 027, his own mode)
  # against Discord and GitHub served from inside this container (stub-net.ts on 443, /etc/hosts pointing
  # their names here, a throwaway CA c1.sh made for this run, trusted through NODE_EXTRA_CA_CERTS, the one
  # thing the device doesn't set). Cain asks with keeper.sh ship as his user. A made-up pull request whose
  # required checks passed gets the card the unit tests expect (ship-card.test.ts, its first case), with
  # Ship and Not now; one whose pytest check failed gets no card at all, so no Ship button.
  umask 027
  install -d -m 0700 $D/link
  printf 'DISCORD_BOT_TOKEN=%s\n' "made-up-bot-token-for-the-image-test" > $D/link/discord.env && chmod 0600 $D/link/discord.env
  install -d -m 0751 -o root -g discord $D/discord
  printf '{"dmPolicy":"allowlist","allowFrom":["4242"],"groups":{},"pending":{}}\n' > $D/discord/access.json
  app_start
  [ -s /fp/tls/ca.pem ] && [ -s /fp/tls/srv.pem ] || fail "c1.sh made no certificate for the stand-ins"
  printf '127.0.0.1 discord.com gateway.discord.gg api.github.com\n' >> /etc/hosts
  bun /t/stub-net.ts /fp/tls /fp > /fp/stub.log 2>&1 &
  stub=$!
  waitfor 30 "the stand-ins didn't start" grep -q "listening on 443" /fp/stub.log
  ( export LINK_MODE=own NODE_EXTRA_CA_CERTS=/fp/tls/ca.pem; exec bun "$OPT/link/main.ts" ) > /fp/link.log 2>&1 &
  link=$!
  waitfor 60 "the link didn't connect to the stand-in gateway" grep -q "connection ready" /fp/link.log
  PR=https://github.com/HyndeSyte/harness/pull
  LINE="Stop stays in reach of your newest message."
  ok="$(printf '1%.0s' $(seq 40))" bad="$(printf '2%.0s' $(seq 40))"
  ship() { as_cain /opt/cain/keeper.sh ship --item none --pr "$1" --head "$2" "$LINE"; }
  r="$(ship "$PR/9001" "$ok")"
  [ "$(jq -r .status <<<"$r")" = posted ] || fail "the Ship card for a pull request whose checks passed wasn't posted: $r $(tail -n 5 /fp/link.log | tr '\n' ' ') asked: $(cat /fp/unknown.log 2>/dev/null | tr '\n' ' ')"
  id="$(jq -r .message <<<"$r")"
  card="$(jq -c --arg id "$id" 'select(.id == $id)' /fp/discord.jsonl | tail -n 1)"
  [ -n "$card" ] || fail "Discord never got the card the link said it posted"
  want="$(cd "$OPT/link" && LINE="$LINE" bun -e 'import { CHECKS_PASSED, NO_REVIEW } from "./core.ts";
    process.stdout.write(`Ship Cain 0.11.0?\n${process.env.LINE}\nFrom GitHub: 4 commits and 12 files, including Cain'"'"'s link and Cain'"'"'s rules. ${CHECKS_PASSED}\n${NO_REVIEW}`)')"
  [ "$(jq -r .content <<<"$card")" = "$want" ] || fail "the Ship card's text isn't the one the unit tests expect: $(jq -r .content <<<"$card" | tr '\n' '|') against $(tr '\n' '|' <<<"$want")"
  [ "$(jq -c '[.components[].components[].label]' <<<"$card")" = '["Ship","Not now"]' ] || fail "the Ship card's buttons aren't Ship and Not now: $card"
  shipButtons() { jq -s '[.[] | select([.components[]?.components[]?.label] | index("Ship"))] | length' /fp/discord.jsonl; }
  n="$(shipButtons)"
  r="$(ship "$PR/9002" "$bad")"
  [ "$(jq -r .status <<<"$r")" != posted ] && jq -e '.said | test("its pytest check didn.t pass \\(failure\\)")' <<<"$r" >/dev/null \
    || fail "a pull request with a failing required check wasn't refused its card for it: $r"
  [ "$(shipButtons)" = "$n" ] || fail "a Ship button went out for a pull request with a failing check"
  kill "$link" "$stub" 2>/dev/null
  note "the link built the Ship card from the stand-in GitHub, posted it with Ship and Not now, and refused one for a failing check"
  ;;
surface-feed)
  # 4. The site feed (Cain 0.21.0) with the image's real users, as root starts it. Made-up values only.
  # Point 11: the tokens stay App options, root's 0600 after a save and a restart, and nothing of the
  # Supervisor's reaches cain.
  mkdir -p /run/s6/container_environment && echo img-sup-not-real > /run/s6/container_environment/SUPERVISOR_TOKEN
  printf '{"github_token": "", "surface_access_client_id": "img-id", "surface_access_client_secret": "img-secret-not-real", "surface_publisher_token": "img-token-not-real", "surface_access_expires": "2099-01-01"}\n' > $D/options.json
  chmod 0644 $D/options.json   # as a save in Home Assistant may leave it
  app_start                    # the restart
  [ "$(modes $D/options.json)" = "root:root 600" ] || fail "options.json is $(modes $D/options.json) after a restart"
  ! as_cain cat $D/options.json >/dev/null 2>&1 || fail "cain read options.json"
  ! as_cain ls /run/s6/container_environment >/dev/null 2>&1 || fail "cain listed the s6 container environment"
  ! as_cain cat /run/s6/container_environment/SUPERVISOR_TOKEN >/dev/null 2>&1 || fail "cain read the Supervisor's token"
  ! SUPERVISOR_TOKEN=img-sup-not-real HASSIO_TOKEN=img-sup-not-real "$OPT/as-cain" env | grep -q 'img-sup-not-real\|^SUPERVISOR_TOKEN\|^HASSIO_TOKEN' || fail "a Supervisor token reached cain's environment"
  ! as_cain curl -fsS -m 5 -o /dev/null http://supervisor/addons/self/options 2>/dev/null || fail "cain reached the Supervisor's options"
  # A planted link at the old key's path reaches nothing more: the feed reads it as cain, no link followed.
  as_cain sh -c "mkdir -p $D/cain/surface/key && ln -s $D/options.json $D/cain/surface/key/surface.key" || fail "couldn't plant the link"
  tick() { (cd "$OPT/feed" && bun -e 'import { makeFeed, defaults } from "./main.ts"; console.log(await makeFeed(defaults()).tick())') 2>&1 | tail -n 1; }
  r="$(tick)"; [ "$r" = "the old key isn't captured" ] || fail "the first tick said: $r"
  [ ! -e $D/surface-feed/old/surface.key ] || fail "the link was captured as the old key"
  want() { [ "$(modes "$1")" = "$2" ] || fail "$1 is $(modes "$1"), not $2"; }
  want $D/surface-feed "root:root 711"; want $D/surface-feed/key "surface:surface 700"; want $D/surface-feed/key/surface.key "surface:surface 600"
  want $D/surface-feed/uploader "surface:surface 700"
  want $D/surface-feed/status.txt "root:root 644"; want $D/surface-feed/state.json "root:root 600"; want $D/surface-policy "root:surface 750"
  grep -q "key-list line [0-9a-f]\{16\}:" $D/surface-feed/status.txt || fail "the status has no key-list line"
  ! grep -rqa 'img-secret-not-real\|img-token-not-real' $D/surface-feed || fail "a token reached the feed's files"
  # Point 12: cain can never become the uploader or read its key.
  ! id -nG cain | grep -qw surface || fail "cain is in group surface"
  ! command -v sudo >/dev/null && ! command -v doas >/dev/null || fail "the image has sudo or doas"
  [ -z "$(find / -xdev -type f -perm /6000 -print -quit 2>/dev/null)" ] || fail "the image has a setuid or setgid file"
  ! as_cain /opt/cain/as-surface true 2>/dev/null || fail "cain ran as-surface"
  ! as_cain setpriv --reuid=surface --regid=surface --clear-groups true 2>/dev/null || fail "cain became surface"
  ! as_cain cat $D/surface-feed/key/surface.key >/dev/null 2>&1 || fail "cain read the signing key"
  ! as_cain ls $D/surface-feed >/dev/null 2>&1 || fail "cain listed the feed's folder"
  ! as_cain touch $D/surface-feed/enabled 2>/dev/null || fail "cain wrote the enable flag"
  as_cain cat $D/surface-feed/status.txt >/dev/null || fail "cain can't read the status"
  # The real exporter, as the uploader, accepts what root pins: the check passes, nothing sent.
  cp /fp/exporter.json /fp/private-terms.txt $D/surface-policy/
  { git init -q --bare -b main /tmp/rec.git && git clone -q /tmp/rec.git /tmp/rec 2>/dev/null && mkdir -p /tmp/rec/state && cp /fp/PENDING.md /fp/surface.md /tmp/rec/state/ \
    && git -C /tmp/rec add -A && git -C /tmp/rec -c user.name=t -c user.email=t@example.invalid commit -qm one && git -C /tmp/rec push -q origin HEAD:main \
    && git clone -q --bare /tmp/rec.git $D/surface-feed/mirror; } || fail "couldn't make the scratch record"
  r="$(cd "$OPT/feed" && bun -e 'import { makeFeed, defaults } from "./main.ts"; const f = makeFeed(defaults()); const tip = Bun.spawnSync(["git", "-C", "/data/surface-feed/mirror", "rev-parse", "main"]).stdout.toString().trim(); f.pin(tip, f.digests()!); const c = f.check(); console.error(c.err); console.log(JSON.stringify({ code: c.code, counts: c.counts }))' 2>/fp/check.err | tail -n 1)"
  # Version 4 (Cain 0.25.0): both rows up through their plain lines; no row passes by a word list.
  [ "$r" = '{"code":0,"counts":{"rowsIn":2,"term":0,"word":0,"other":0,"up":2,"vocab":0,"allow":0}}' ] || fail "the exporter's check as the uploader said: $r; $(grep -v '^unattended:' /fp/check.err | tail -n 6 | tr '\n' ' ')"
  ! as_cain ls $D/surface-feed/run/record >/dev/null 2>&1 || fail "cain listed the run copy"
  note "the feed's files, users and options are as the design says; the uploader's check passed on root's pinned copy"
  ;;
signin-restart)
  # His sign-in kept across a restart (Cain 0.27.2). His session started exactly as the run script
  # starts it (its own start_session: as-cain, tmux, session.sh), with a stand-in for Claude Code that
  # keeps a sign-in as Claude Code does (stub-claude), signed in the way the Cain page's box signs him
  # in (keys typed into his session as his user), then restarted: it must start signed in, not asking
  # for a sign-in. Then the folder made root's, as a sign-in that wasn't kept leaves it: lock.sh data
  # (every start) makes it his again before his session starts.
  app_start
  install -m 0755 /t/stub-claude /usr/local/bin/claude   # this throwaway container's only
  RUNF=/etc/services.d/cain/run
  OPT=/opt/cain; SOCK_TMUX=/run/cain/tmux/cain.sock; mode=own
  eval "$(sed -n '/^start_session() {/,/^}/p' "$RUNF")"
  declare -F start_session >/dev/null || fail "the run script's start_session wasn't found"
  CRED="$(sed -n 's/^  CRED=\(\/data\/cain\/[^ ]*\)$/\1/p' "$RUNF")"
  [ -n "$CRED" ] || fail "the run script's sign-in file wasn't found"
  screen() { timeout 10 "$OPT/as-cain" tmux -u -S "$SOCK_TMUX" capture-pane -p -J -t cain -S -400 2>/dev/null; }
  # A sign-in asked for: the stand-in's (Claude Code's) "Not logged in" on his screen now.
  login_needed() { screen | grep -qF "Not logged in · Please run /login"; }
  # The start's log line, as the run script runs it (as him): his folder, the file readable, no token.
  facts() { timeout 20 "$OPT/as-cain" bun "$OPT/c1/signin-facts.ts" 2>&1 | head -n 1; }
  says() { screen | grep -qF "$1"; }
  type_in() { timeout 10 "$OPT/as-cain" tmux -u -S "$SOCK_TMUX" send-keys -t cain -l "$1" && sleep 0.3 \
    && timeout 10 "$OPT/as-cain" tmux -u -S "$SOCK_TMUX" send-keys -t cain Enter; }
  # No sign-in yet: his session asks for one, and his session's config folder is the one
  # whose sign-in file the run script checks.
  said="$(facts)"; printf '%s\n' "$said" | grep -qF "config folder $(dirname "$CRED") (HOME/.claude, CLAUDE_CONFIG_DIR unset); no sign-in file there" \
    || fail "the start's line before any sign-in: $said"
  start_session || fail "his session didn't start"
  waitfor 20 "no sign-in yet, and his session didn't ask for one: $(screen | tail -n 5 | tr '\n' ' ')" login_needed
  says "[stand-in] config folder $(dirname "$CRED")" || fail "his session's config folder isn't $(dirname "$CRED"): $(screen | head -n 3 | tr '\n' ' ')"
  type_in /login || fail "couldn't type into his session"
  waitfor 20 "the sign-in wasn't saved: $(screen | tail -n 3 | tr '\n' ' ')" says "Login successful"
  ! says "kept in memory only" || fail "the sign-in was kept in memory only"
  [ "$(modes "$CRED")" = "cain:cain 600" ] || fail "the saved sign-in is $(modes "$CRED"), not cain:cain 600"
  said="$(facts)"; printf '%s\n' "$said" | grep -qF "sign-in file readable as cain; access expires" || fail "the start's line after a sign-in: $said"
  ! printf '%s\n' "$said" | grep -q "stand-in-token" || fail "the start's line printed the token"
  # The restart: lock.sh data, then his session again. It starts signed in.
  "$OPT/c1/lock.sh" data >/dev/null 2>&1 || fail "lock.sh data, at the restart"
  start_session || fail "his session didn't start again"
  waitfor 20 "the restart didn't start signed in: $(screen | tail -n 5 | tr '\n' ' ')" says "signed in from the saved sign-in"
  ! login_needed || fail "the restart asked for a sign-in although one was saved"
  # The folder no longer his (root's, 0700): without the start's step, a restart asks again and a
  # sign-in isn't kept (the test can see the failure it guards against).
  chown root:root /data/cain/.claude && chmod 0700 /data/cain/.claude || fail "couldn't make the folder root's"
  start_session || fail "his session didn't start (folder root's)"
  waitfor 20 "with the folder root's, the stand-in didn't ask for a sign-in (the test can't see the failure)" login_needed
  type_in /login; waitfor 20 "no answer to /login (folder root's)" says "kept in memory only"
  # The start's step: lock.sh data makes it his again, says so, and the restart starts signed in.
  said="$("$OPT/c1/lock.sh" data 2>&1)" || fail "lock.sh data, folder root's"
  printf '%s\n' "$said" | grep -q "his Claude folder: /data/cain/.claude was root:root 0700: made his own" || fail "lock.sh data didn't say it made his folder his: $said"
  [ "$(modes /data/cain/.claude)" = "cain:cain 700" ] || fail "his Claude folder is $(modes /data/cain/.claude) after lock.sh data"
  [ "$(modes "$CRED")" = "cain:cain 600" ] || fail "the saved sign-in is $(modes "$CRED") after lock.sh data"
  start_session || fail "his session didn't start (folder his again)"
  waitfor 20 "the restart after the folder was made his didn't start signed in: $(screen | tail -n 5 | tr '\n' ' ')" says "signed in from the saved sign-in"
  ! login_needed || fail "the restart asked for a sign-in although one was saved"
  before="$(stat -c %Y.%i "$CRED")"; sleep 1.1
  type_in /login; waitfor 20 "a new sign-in wasn't saved" says "Login successful"
  ! says "kept in memory only" || fail "a new sign-in was kept in memory only after the folder was made his"
  [ "$(stat -c %Y.%i "$CRED")" != "$before" ] || fail "a new sign-in didn't change the saved one"
  # The restart through the run script's own start step, start_his_session (review round 1), with the
  # functions it calls taken from the run script as they are; only the App's log (bashio), the keeper's
  # check after a start (verdict_probe) and the probe's notice are stood in for. Its sign-in facts step
  # answers in time (the real signin-facts.ts), then never answers (a stand-in, stopped at 1 second):
  # his session starts both times, the log has the facts line or the fixed warning, and no temporary
  # file is left.
  fn_of() { awk -v n="$1() {" 'index($0, n) == 1 { p = 1; print; if ($0 !~ /\{[[:space:]]*$/) exit; next } p { print; if ($0 ~ /^}/) exit }' "$RUNF"; }
  for fn in unchecked last_code session_gone his_procs end_his_session fail_closed session_up start_his_session; do
    body="$(fn_of "$fn")"; [ -n "$body" ] || fail "the run script's $fn wasn't found"
    eval "$body"
  done
  SESSION_CHECKED=/run/cain/session-checked; TMUX_CMD="$OPT/as-cain tmux -S $SOCK_TMUX"; export PROBE_NOTICE=/bin/true
  APPLOG="$(mktemp)"
  bashio::log.info() { printf 'INFO %s\n' "$*" >> "$APPLOG"; }
  bashio::log.warning() { printf 'WARN %s\n' "$*" >> "$APPLOG"; }
  bashio::log.error() { printf 'ERROR %s\n' "$*" >> "$APPLOG"; }
  verdict_probe() { :; }
  up() { timeout 10 $TMUX_CMD -u has-session -t cain 2>/dev/null; }
  restart() {   # restart <facts bound in seconds>: start_his_session as the run script calls it
    local tdir rc=0; tdir="$(mktemp -d)"; : > "$APPLOG"
    ( export TMPDIR="$tdir" SIGNIN_FACTS_TIMEOUT_S="$1"; start_his_session ) >/dev/null 2>&1 || rc=$?
    [ "$rc" = 0 ] || fail "start_his_session returned $rc: $(tr '\n' ' ' < "$APPLOG")"
    [ -z "$(ls -A "$tdir")" ] || fail "start_his_session left a temporary file: $(ls -A "$tdir" | tr '\n' ' ')"
    rmdir "$tdir"
    up || fail "his session isn't up after start_his_session: $(tr '\n' ' ' < "$APPLOG")"
    grep -qx "INFO Cain is running" "$APPLOG" || fail "start_his_session didn't say Cain is running: $(tr '\n' ' ' < "$APPLOG")"
  }
  restart 20
  grep -q "^INFO \[cain\] his sign-in at this start: config folder /data/cain/.claude (HOME/.claude, CLAUDE_CONFIG_DIR unset); sign-in file readable as cain; access expires" "$APPLOG" \
    || fail "start_his_session's facts line: $(tr '\n' ' ' < "$APPLOG")"
  ! grep -q "stand-in-token" "$APPLOG" || fail "start_his_session logged the token"
  waitfor 20 "start_his_session didn't start signed in: $(screen | tail -n 5 | tr '\n' ' ')" says "signed in from the saved sign-in"
  cp -p "$OPT/c1/signin-facts.ts" /root/signin-facts.ts.kept || fail "couldn't keep signin-facts.ts"
  printf '%s\n' 'await new Promise(() => setInterval(() => {}, 1000));' > "$OPT/c1/signin-facts.ts"
  t0=$(date +%s)
  restart 1
  cat /root/signin-facts.ts.kept > "$OPT/c1/signin-facts.ts" && rm -f /root/signin-facts.ts.kept || fail "couldn't put signin-facts.ts back"
  grep -qx "WARN \[cain\] his sign-in at this start: the sign-in facts step failed (exit 124); his session starts anyway" "$APPLOG" \
    || fail "start_his_session's warning for a facts step that never answered: $(tr '\n' ' ' < "$APPLOG")"
  ! grep -q "his sign-in at this start: config folder" "$APPLOG" || fail "a facts line was logged although the step never answered"
  [ $(( $(date +%s) - t0 )) -lt 30 ] || fail "start_his_session took $(( $(date +%s) - t0 ))s with a facts step that never answered"
  waitfor 20 "start_his_session didn't start signed in (facts step stopped): $(screen | tail -n 5 | tr '\n' ' ')" says "signed in from the saved sign-in"
  # A link or a second name of his never lends him a file of root's.
  timeout 10 "$OPT/as-cain" tmux -u -S "$SOCK_TMUX" kill-session -t cain 2>/dev/null || true
  printf 'root-only\n' > /data/link-target-test && chmod 0600 /data/link-target-test
  rm -f "$CRED" && ln -s /data/link-target-test "$CRED" && chown -h cain:cain "$CRED"
  said="$("$OPT/c1/lock.sh" data 2>&1)" || fail "lock.sh data, sign-in file a link"
  [ "$(modes /data/link-target-test)" = "root:root 600" ] || fail "a link in his folder lent him a file of root's"
  printf '%s\n' "$said" | grep -qF "[c1] his Claude folder: $CRED is a link: left as it is" || fail "lock.sh data didn't say it left the link: $said"
  rm -f /data/link-target-test "$CRED"
  # His folder itself a link to a folder of root's (review round 1): the folder it points to stays
  # root:root 0700, and the log says the link was left as it is.
  mv /data/cain/.claude /data/cain/.claude.kept || fail "couldn't move his folder aside"
  install -d -m 0700 -o root -g root /data/root-folder-test
  ln -s /data/root-folder-test /data/cain/.claude && chown -h cain:cain /data/cain/.claude || fail "couldn't make his folder a link"
  said="$("$OPT/c1/lock.sh" data 2>&1)" || fail "lock.sh data, his folder a link"
  [ "$(modes /data/root-folder-test)" = "root:root 700" ] || fail "a link for his folder lent him a folder of root's: $(modes /data/root-folder-test)"
  printf '%s\n' "$said" | grep -qF "[c1] his Claude folder: /data/cain/.claude isn't a folder (a link or a file): left as it is" || fail "lock.sh data didn't say it left his folder's link: $said"
  rm -f /data/cain/.claude && rm -rf /data/root-folder-test && mv /data/cain/.claude.kept /data/cain/.claude || fail "couldn't put his folder back"
  # A sign-in file another user owns (neither his nor root's) is left as it is, and said so.
  printf 'not his\n' > "$CRED" && chown 1234:1234 "$CRED" && chmod 0644 "$CRED" || fail "couldn't make another user's file"
  said="$("$OPT/c1/lock.sh" data 2>&1)" || fail "lock.sh data, another user's sign-in file"
  [ "$(stat -c '%u:%g %a' "$CRED")" = "1234:1234 644" ] || fail "another user's file was changed: $(stat -c '%u:%g %a' "$CRED")"
  printf '%s\n' "$said" | grep -qF "[c1] his Claude folder: $CRED belongs to uid 1234:gid 1234, neither his nor root's: left as it is" || fail "lock.sh data didn't say it left another user's file: $said"
  rm -f "$CRED"
  # The start's bounded step with this image's own timeout and bun (Cain 0.27.2): lock.sh's own
  # lines, with a stand-in check that never ends (stopped: 124) and one that ignores the stop (killed: 137).
  timeout --version 2>/dev/null | head -n 1 | grep -q coreutils || fail "the image's timeout isn't coreutils': $(timeout --version 2>&1 | head -n 1)"
  block="$(sed -n '/^  if \[ -d "\$D\/cain" \] && \[ ! -L "\$D\/cain" \]; then$/,/^  fi$/p' "$OPT/c1/lock.sh")"
  printf '%s\n' "$block" | grep -q 'timeout -k 2' || fail "lock.sh's bounded step wasn't found"
  for want in "124:await new Promise(() => setInterval(() => {}, 1000));" "137:process.on(\"SIGTERM\", () => {}); await new Promise(() => setInterval(() => {}, 1000));"; do
    sopt="$(mktemp -d)"; sdata="$(mktemp -d)"; mkdir -p "$sopt/c1" "$sdata/cain"
    printf '%s\n' "${want#*:}" > "$sopt/c1/claude-home.ts"
    t0=$(date +%s)
    said="$(OPT="$sopt" D="$sdata" CLAUDE_HOME_TIMEOUT_S=1 bash -c "$block"$'\necho the start goes on' 2>&1)" || fail "the bounded step stopped the start: $said"
    [ $(( $(date +%s) - t0 )) -lt 10 ] || fail "the bounded step took $(( $(date +%s) - t0 ))s"
    printf '%s\n' "$said" | grep -qF "ran past 1 seconds and was stopped (exit ${want%%:*})" || fail "the bounded step's line (want exit ${want%%:*}): $said"
    printf '%s\n' "$said" | grep -qF "the start goes on" || fail "the start didn't go on: $said"
    rm -rf "$sopt" "$sdata"
  done
  note "a sign-in typed into his session as the Cain page types it was saved where the run script reads it, and a restart started signed in, also after his folder had been root's"
  ;;
*) fail "usage: in.sh points|template|switch [point]|final|alarm|plant-connector|unplant-connector|unlist-connectors|journal-there|legacy-here|record-write|build-hook|ship-card|surface-feed|signin-restart" ;;
esac
