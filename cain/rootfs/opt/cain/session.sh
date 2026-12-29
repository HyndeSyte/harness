#!/bin/bash
# Runs inside tmux: one Claude Code session, with the Discord channel. When it exits, this ends,
# and with it his tmux session: the run script starts him again, and checks the new session of his
# own user before anything is typed into it, so no start goes unchecked (Cain's third service
# review: until now this started Claude Code again by itself, which nothing checked).
# Errors from this script (not the session's screen) go to /data/session.log.
#   CAIN_MODE=own   the new way (C1): run as his own user by as-cain, his home /data/cain, the
#                   pinned plugin from the image's seed, whose channel runs through the broker.
#   CAIN_MODE=old   the old way, as root, as 0.11.0 ran.
# Maintenance mode (own-user review, point 5): while the switch to his own user stages, scrubs or
# smoke-tests, its root file stands (c1/cutover.sh) and no session of his starts, either way.
if [ -e "${CAIN_MAINTENANCE:-/run/cain/maintenance}" ]; then
  echo "$(date -Is) session.sh refused: the switch to his own user is under way" >&2
  exit 75
fi
if [ "${CAIN_MODE:-}" = own ]; then
  export HOME=/data/cain CLAUDE_CODE_PLUGIN_SEED_DIR=/opt/cain/plugin-seed DISABLE_AUTOUPDATER=1
else
  export HOME=/data
fi
# No gray suggested prompts in his input box: no one is at his screen to take one, each costs a
# request, and the App types only into an empty box (prompt-state.sh), which one would fill. The
# variable outranks any setting (Claude Code's docs, "Turn prompt suggestions off").
export CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false
# The model his helpers (subagents) use when neither he nor the helper's own file names one. Claude Code has no settings
# key for it (read 2026-12-27).
export CLAUDE_CODE_SUBAGENT_MODEL=sonnet
# His history is shortened at this many tokens, a guard against very long ones.
export CLAUDE_CODE_AUTO_COMPACT_WINDOW=400000
# The outside heartbeat's URL is the security watch's alone (services.d/cain/run): never Claude's.
# No xtrace around it (third round), put back as it was after.
case $- in *x*) hb_xtrace=1 ;; *) hb_xtrace= ;; esac
{ set +x; } 2>/dev/null
unset HEARTBEAT_URL
if [ -n "${hb_xtrace}" ]; then set -x; fi
unset hb_xtrace
exec 2>>/data/session.log
echo "$(date -Is) session.sh starting (${CAIN_MODE:-old})" >&2
cd /data/work || { echo "no /data/work" >&2; exit 1; }
# The new way, his session gets an id of its own (Cain 0.35.4), kept where the probe reads it: its transcript alone
# tells the probe of his sign-in (probe/main.ts watchedTail). With none kept, he starts without one.
sid=()
if [ "${CAIN_MODE:-}" = own ]; then
  id="$(cat /proc/sys/kernel/random/uuid 2>/dev/null)"
  rm -f /run/cain/tmux/claude.sid 2>/dev/null
  if [[ "$id" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] && printf '%s\n' "$id" > /run/cain/tmux/claude.sid 2>/dev/null; then
    sid=(--session-id "$id")
  fi
fi
# His own effort is given here, for this session: as a variable it would beat a helper's own too.
claude "${sid[@]}" --effort high --permission-mode auto --channels plugin:discord@claude-plugins-official
rc=$?
echo "$(date -Is) claude exited ($rc): the App starts his session again, and checks it first" >&2
# Its exit code, for the run script's count of early exits (Cain 0.14.0, probe/core.ts endKind):
# his own folder the new way, root's the old way. The code only says how a run ended, never whether
# the App asked for the end (a root-owned mark says that) and never whether it counts (how long the
# run lasted, as root saw it, says that): his own user can write this file and end his own session.
if [ "${CAIN_MODE:-}" = own ]; then exitf=/run/cain/tmux/claude.rc; else exitf=/run/cain/claude.rc; fi
printf '%s\n' "$rc" > "$exitf" 2>/dev/null || true
