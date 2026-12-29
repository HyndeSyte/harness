#!/bin/bash
# The start's locks (C1 plan 3.2, 3.11, 3.12), run as root before anything of Cain's:
#   lock.sh run       /run/cain's folders and those beside it (nginx's, the Discord server's), Cain's
#                     keys, s6's saved environment root's only, the App's options 0600. Every start, every state.
#   lock.sh settings-hash  the managed settings match the hash recorded when the image was built.
#   lock.sh managed   that, then his rules into /etc/claude-code, read back and checked by hash.
#   lock.sh data      the owners and modes of section 3.2 for /data (after the switch); any
#                     other entry of /data is closed to everyone but root.
#   lock.sh verify    what uid 1000 can read under /data, /run/cain and /run/cain-outbox is exactly
#                     what section 3.2 gives him; nothing of root's he can read where anything writes holds a
#                     secret value; no setuid or setgid file there (every start of the new way).
#   lock.sh old       the old way's rules: /etc/claude-code removed, 0.11.0's settings and
#                     CLAUDE.md in /data/work, checked by hash.
# Any check that doesn't hold exits non-zero with why; the caller doesn't start Cain then.
set -uo pipefail
umask 027
die() { echo "[c1] lock: $*" >&2; exit 1; }
sha() { sha256sum "$1" 2>/dev/null | cut -d' ' -f1; }
# The managed settings as the image was built (own-user review, point 4): their hash is made from the
# shipped file when the image is built (Dockerfile), so no rebase can leave it stale. Anything else
# stops the start, and the run script tells him through Home Assistant and his bot (notice.sh settings).
settings_hash() {
  local rec
  rec="$( { tr -cd '0-9a-f' < "$OPT/settings.sha256"; } 2>/dev/null | cut -c1-64)"
  [ "${#rec}" = 64 ] || die "no hash of the managed settings was recorded when the image was built"
  [ "$(sha "$OPT/settings.json")" = "$rec" ] || die "the managed settings aren't the ones the image was built with"
}
OPT="${C1_OPT:-/opt/cain}"
D="${C1_DATA:-/data}"

case "${1:-}" in
run)
  # Cain 0.14.0: his group may pass through /run/cain to what he reads there by name, but not list it
  # (0710): what root keeps there (the link's gateway state, the probe's marks) stays
  # unreadable and unwritable to him (cain/tests/probe.test.ts checks these modes).
  install -d -m 0710 -o root -g cain /run/cain || die "no /run/cain"
  install -d -m 0700 -o root -g root /run/cain/root-tmp
  install -d -m 0750 -o root -g cain /run/cain/keys
  # The panel's pages and sockets, for nginx's workers (nobody:nogroup) and root only (Cain 0.15.0):
  # outside /run/cain, which his group alone may pass through (0710 since 0.14.0), so nginx got
  # "Permission denied" on the terminal's socket and the sign-in page there. His user can't pass here.
  install -d -m 0750 -o root -g nogroup /run/cain-web
  install -d -m 0750 -o root -g nogroup /run/cain-web/www /run/cain-web/upstream
  # A reply's files, staged by the broker (root) for the Discord server, which runs as discord: outside
  # /run/cain for the same reason, since discord isn't in his group and couldn't pass through to open
  # one (every attachment failed with EACCES). His user can't pass here.
  install -d -m 0750 -o root -g discord /run/cain-outbox
  install -d -m 0700 -o cain -g cain /run/cain/tmux
  # The probe (Cain 0.14.0): its records in /data and its marks in /run (the hourly liveness check's
  # ask and answer, his session's start and the run script's own stop requests) root's alone.
  install -d -m 0700 -o root -g root /run/cain/probe
  install -d -m 0700 -o root -g root "$D/probe" || die "no $D/probe"
  # Fifth round: the folders that hold the probe's can't be written by him either, so it can't be
  # renamed or replaced from above (/data is root's 0711 after the switch; the old way keeps it
  # root's, not writable by group or others, too).
  [ "$(stat -c %u "$D")" = 0 ] || chown root "$D" || die "$D isn't root's"
  chmod go-w "$D" /run/cain || die "$D or /run/cain writable by others"
  # Sixth round: the whole chain above both folders, up to /, root's and not writable by him (the probe
  # checks it before every read or write, probe/folder.ts); fixed here where it can be.
  for a in / /run "$(dirname "$D")"; do
    [ "$(stat -c %u "$a")" = 0 ] || chown root "$a" 2>/dev/null || true
    [ -k "$a" ] || chmod go-w "$a" 2>/dev/null || true
  done
  chmod 0700 /run/s6/container_environment 2>/dev/null
  chmod 0400 /run/s6/container_environment/* 2>/dev/null
  [ ! -d /run/s6/container_environment ] || [ "$(stat -c %a /run/s6/container_environment)" = 700 ] \
    || die "s6's saved environment isn't root's only"
  [ ! -e "$D/options.json" ] || chmod 0600 "$D/options.json" || die "options.json couldn't be made root's only"
  # Cain's own key for his link routes: new at every start. His handover key: the one the
  # Harness App checks, derived from the token, which stays here.
  tokenfile="$D/link/discord.env"; [ -f "$tokenfile" ] || tokenfile="$D/.claude/channels/discord/.env"
  head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > /run/cain/keys/cain.key.tmp && mv /run/cain/keys/cain.key.tmp /run/cain/keys/cain.key
  if bun "$OPT/c1/tools.ts" handover-key "$tokenfile" > /run/cain/keys/handover.key.tmp 2>/dev/null; then
    mv /run/cain/keys/handover.key.tmp /run/cain/keys/handover.key
  else rm -f /run/cain/keys/handover.key.tmp; echo "[c1] lock: no bot token yet, so no handover key" >&2; fi
  chown root:cain /run/cain/keys/*.key 2>/dev/null; chmod 0640 /run/cain/keys/*.key 2>/dev/null
  ;;
settings-hash)
  settings_hash
  ;;
managed)
  settings_hash
  install -d -m 0755 -o root -g root /etc/claude-code || die "no /etc/claude-code"
  install -m 0644 -o root -g root "$OPT/settings.json" /etc/claude-code/managed-settings.json
  install -m 0644 -o root -g root "$OPT/CLAUDE.md" /etc/claude-code/CLAUDE.md
  [ "$(sha /etc/claude-code/managed-settings.json)" = "$(sha "$OPT/settings.json")" ] || die "managed-settings.json isn't the image's"
  [ "$(sha /etc/claude-code/CLAUDE.md)" = "$(sha "$OPT/CLAUDE.md")" ] || die "CLAUDE.md isn't the image's"
  for f in /etc/claude-code /etc/claude-code/managed-settings.json /etc/claude-code/CLAUDE.md; do
    [ "$(stat -c %U "$f")" = root ] || die "$f isn't root's"
  done
  ;;
data)
  chown root:root "$D" && chmod 0711 "$D" || die "/data"
  # What section 3.2 opens to him by name; any other entry is root's alone.
  his="cain work trust record record-queue record-outcomes record-holds.json review-inbox review-queue
review-spend.json review-health.json review-useful.jsonl review-private-terms.txt review-rounds.json
review-settings.json review-grants.json review-guard.log jobs gate session.log
pc-jobs pc-jobs-queue pc-jobs-outcomes pc-jobs-reuse-used.jsonl.told.json"
  for e in "$D"/* "$D"/.[!.]* "$D"/..?*; do
    { [ -e "$e" ] && [ ! -L "$e" ]; } || continue
    case " $(echo $his) " in *" ${e##*/} "*) ;; *) chmod go-rwx "$e" || die "$e" ;; esac
  done
  own() { [ -e "$1" ] || return 0; chown "$2" "$1" && chmod "$3" "$1" || die "$1"; }
  own "$D/options.json" root:root 0600
  own "$D/cain" cain:cain 0700
  # His Claude Code folder (/data/cain/.claude, where his session keeps its sign-in) and its sign-in
  # file, his own again before his session starts (Cain 0.27.2, c1/claude-home.ts): Claude Code can't
  # keep a sign-in in a folder that isn't his, and says nothing of it, so a restart would ask for one.
  # Never fatal and never a hang: bounded at 20 seconds, as the run script bounds signin-facts.ts, his
  # session still starts, and the line says what was wrong. The image's timeout is coreutils' (Debian):
  # 124 when it stopped the step, 137 when the step outlived the TERM and was killed (-k), 143 when
  # timeout itself was sent a TERM; any other code is logged as it is.
  # Nothing of root's may live under his folder (/data/cain): this step hands him a folder or sign-in
  # file there that root owns (as one made by root, or a sign-in left root's, would be), so anything
  # of root's kept under it would become his. It changes only what he or root owns, and refuses
  # anything another user owns.
  if [ -d "$D/cain" ] && [ ! -L "$D/cain" ]; then
    rc=0; timeout -k 2 "${CLAUDE_HOME_TIMEOUT_S:-20}" bun "$OPT/c1/claude-home.ts" "$D/cain" || rc=$?
    case "$rc" in
      0) ;;
      124|137|143) echo "[c1] lock: his Claude folder's check ran past ${CLAUDE_HOME_TIMEOUT_S:-20} seconds and was stopped (exit $rc), so a sign-in may not be kept; his session starts anyway" >&2 ;;
      *) echo "[c1] lock: his Claude folder couldn't be checked (exit $rc), so a sign-in may not be kept" >&2 ;;
    esac
  fi
  own "$D/work" cain:cain 0700
  own "$D/link" root:root 0700
  own "$D/codex" root:root 0700
  own "$D/c1" root:root 0700
  own "$D/probe" root:root 0700
  own "$D/.claude" root:root 0700
  own "$D/.claude.json" root:root 0600
  own "$D/trust" root:root 0755
  # What his instructions tell him to read there (his DM's chat id): root:cain 0640 (pinned.ts keeps it so).
  own "$D/trust/cards.json" root:cain 0640
  own "$D/discord" root:discord 0751   # he may pass through to the inbox, nothing else
  own "$D/discord/access.json" root:discord 0640
  own "$D/discord/inbox" discord:cain 2750
  for q in record-queue review-inbox jobs pc-jobs-queue; do install -d -m 2770 -o root -g cain "$D/$q"; done
  for q in record-outcomes review-queue gate pc-jobs-outcomes; do
    install -d -m 2750 -o root -g cain "$D/$q"
    find "$D/$q" -mindepth 1 -maxdepth 1 -type f -exec chgrp cain {} + -exec chmod 0640 {} +
  done
  # The review-round count and the settings the runner uses (0.16.0): root writes, he reads. Made
  # here when missing, so the runner's first write keeps root:cain (it keeps a file's owner and mode).
  [ -L "$D/review-rounds.json" ] && rm -f "$D/review-rounds.json"
  [ -e "$D/review-rounds.json" ] || printf '{"format": 1, "changes": {}}\n' > "$D/review-rounds.json"
  [ -L "$D/review-settings.json" ] && rm -f "$D/review-settings.json"
  [ -e "$D/review-settings.json" ] || printf '{}\n' > "$D/review-settings.json"
  # The owner's grants of extra review rounds (0.18.0): the link writes them on his tap, the runner and
  # he read them. Made here when missing, so the link's first write keeps root:cain.
  [ -L "$D/review-grants.json" ] && rm -f "$D/review-grants.json"
  [ -e "$D/review-grants.json" ] || printf '{"format": 1, "grants": []}\n' > "$D/review-grants.json"
  for f in record-holds.json review-spend.json review-health.json review-rounds.json review-settings.json review-grants.json; do own "$D/$f" root:cain 0640; done
  # The usage guard's log (0.16.0, round 2): root's to write (the runner, and the link for his Build
  # hook and review.sh), his to read only: root:cain 0640, made here when missing.
  [ -L "$D/review-guard.log" ] && rm -f "$D/review-guard.log"
  [ -e "$D/review-guard.log" ] || : > "$D/review-guard.log"
  own "$D/review-guard.log" root:cain 0640
  for f in review-useful.jsonl review-private-terms.txt session.log; do
    [ -L "$D/$f" ] && rm -f "$D/$f"
    [ -e "$D/$f" ] || : > "$D/$f"
    own "$D/$f" root:cain 0660
  done
  for f in relay.queue relay.queue.work checkins notes.seen overdue.seen jobs.nudged meanings.sent meanings.tried places.sent places.tried alerted-login; do
    [ -e "$D/$f" ] && { chown root:root "$D/$f"; chmod go-rwx "$D/$f"; }
  done
  # The record keeper's copy, and the PC job keeper's copy of its queue (pcjobs.sh list, result
  # and worker read it): his to read, not to write. Their folders keep the group (setgid). The
  # queue copy's folder is made here when it isn't there yet, so a copy the keeper clones after
  # this start (into the empty folder) is in his group too, under the App's umask 027.
  install -d -m 2750 -o root -g cain "$D/pc-jobs" || die "/data/pc-jobs"
  for r in record pc-jobs; do
    if [ -d "$D/$r" ]; then
      chgrp -R cain "$D/$r" && chmod -R g+rX,g-w,o-rwx "$D/$r" \
        && find "$D/$r" -type d -exec chmod g+s {} + || die "/data/$r"
    fi
  done
  # The PC job keeper's notice marks, for the attention lines pcjobs.sh shows him; the taps it
  # spent (pc-jobs-reuse-used.jsonl) stay root's.
  own "$D/pc-jobs-reuse-used.jsonl.told.json" root:cain 0640
  ;;
verify)
  T=(bun "$OPT/c1/tools.ts"); tmp="${CAIN_ROOT_TMP:-/run/cain/root-tmp}"
  trap 'rm -f "$tmp"/verify-*' EXIT
  "${T[@]}" readable "$tmp/verify-list" "$D" /run/cain /run/cain-outbox || die "couldn't list what uid 1000 can read"
  bad="$("${T[@]}" allowed "$tmp/verify-list")" || die "uid 1000 can read a file section 3.2 doesn't give him: ${bad:-?}"
  # His own files hold only what he could read already; root's files he can read are searched.
  "${T[@]}" secrets "$tmp/verify-needles" && [ -s "$tmp/verify-needles" ] || die "couldn't list the secret values"
  C1_NOT_HIS=1 "${T[@]}" readable "$tmp/verify-list" "$D" /run /tmp /var/tmp /etc /root /home \
    && "${T[@]}" scan "$tmp/verify-needles" "$tmp/verify-list" "$tmp/verify-hits" || die "couldn't search what uid 1000 can read"
  [ ! -s "$tmp/verify-hits" ] || die "uid 1000 can read a secret value in $(tr '\0' '\n' < "$tmp/verify-hits" | head -n 1)"
  suid="$(find "$D" /run /tmp /var/tmp -xdev -type f -perm /6000 2>/dev/null | head -n 1)"
  [ -z "$suid" ] || die "a setuid or setgid file: $suid"
  ;;
old)
  rm -rf /etc/claude-code
  [ ! -e /etc/claude-code ] || die "/etc/claude-code is still there"
  install -d -m 0755 "$D/work" "$D/work/.claude"
  install -m 0644 "$OPT/legacy/CLAUDE.md" "$D/work/CLAUDE.md"
  install -m 0644 "$OPT/legacy/settings.json" "$D/work/.claude/settings.json"
  [ "$(sha "$D/work/CLAUDE.md")" = "$(sha "$OPT/legacy/CLAUDE.md")" ] || die "the old CLAUDE.md isn't 0.11.0's"
  [ "$(sha "$D/work/.claude/settings.json")" = "$(sha "$OPT/legacy/settings.json")" ] || die "the old settings aren't 0.11.0's"
  grep -q 'hooks/discord-send.ts' "$D/work/.claude/settings.json" || die "the old settings have no reply hook"
  ;;
*) echo "usage: lock.sh run | managed | data | verify | old" >&2; exit 2 ;;
esac
