#!/bin/bash
# What checkin.sh, unstick.sh and watch.sh share about typing into Cain's session: sourced, never
# run. Every tmux call goes through $TM (Cain's own user and his socket the new way: the run script
# sets TMUX_CMD; root is never a client of his tmux server), and every read or write of his files
# through as_him (his own user the new way: the run script sets CAIN_AS), so root never follows a
# link he made.
TM="${TMUX_CMD:-tmux}"   # not TMUX: tmux reads that name itself
# The App's try in his box, kept (in /data, across restarts) from before its first key until it's
# known to be in or known not to be: one field a line, "name value", its text last (checkin.sh).
TRY="${CHECKIN_TRY:-/data/checkin.try}"
# His session's transcripts: Claude Code writes each line sent to it there, as sent, within a
# second or so (a real Claude Code 2.1.317, Nov 16).
TRANSCRIPTS="${CAIN_TRANSCRIPTS:-/data/cain/.claude/projects}"
# Text of the App's for him too long or unusual to type: files of his, in his own folder.
FROM_APP="${CAIN_FROM_APP:-/data/work/from-app}"

as_him() { if [ -n "${CAIN_AS:-}" ]; then timeout -k 2 20 $CAIN_AS "$@"; else timeout -k 2 20 "$@"; fi; }
# His screen, with what scrolled up out of sight (400 lines), each wrapped line joined.
screen_now() { timeout -k 2 10 $TM -u capture-pane -p -J -t cain -S -400 2>/dev/null; }
# His screen as it shows now, the visible pane only, each wrapped line joined: what the limit check
# reads whole (round 1 fix 1).
pane_now() { timeout -k 2 10 $TM -u capture-pane -p -J -t cain 2>/dev/null; }
pane_pid() { timeout -k 2 10 $TM -u display -p -t cain '#{pane_pid}' 2>/dev/null | tr -cd '0-9'; }
# Whether the run script's mark says his session, as it runs now, passed its check of his own
# user: the mark holds the process his pane runs (session.sh, which runs Claude Code once and ends
# with it), so a session started since has no mark of its own until its check passes (Cain's
# fourth service review, fix soon 10).
checked() {   # checked <the mark's file>
  local m
  m="$(head -c 20 "$1" 2>/dev/null | tr -cd '0-9')"
  [ -n "$m" ] && [ "$(pane_pid)" = "$m" ]
}
# The text as the App types it: as it is, but for control characters, which typing would turn into
# keys (a tab, a line end, an Esc): a tab or line end is a space, any other is left out. Nothing else
# is changed: a long address or code goes as written (outside round 19).
keyless() { printf '%s' "$1" | tr -d '\000-\010\013\014\016-\037\177' | tr '\t\r\n' '   '; }
# Whether a text goes typed as it is: plain printable ASCII, at most 400 characters (well under
# Claude Code's paste folding and his 40-row window). Any other goes as a file (checkin.sh): a
# wide or joined character draws in a width no count of characters gives, so his box's wrapping of
# it can't be known (a real Claude Code 2.1.317 cut a line of one short of the width; Cain's fourth
# service review, must-fix 4).
plain() { [ "${#1}" -le "${TYPING_CAP:-400}" ] && ! printf '%s' "$1" | LC_ALL=C grep -q '[^ -~]'; }
# Whether a draft's lines (prompt-state.sh's PROMPT_DRAFT_TEXT, one drawn line a line) are exactly
# the text as his box wraps it at a width of w columns of text (the window's width less 4, as a real
# Claude Code 2.1.317 drew it at 60 and 120): each line the next stretch of the text; between lines,
# the blanks a wrap at a space took, or, where a word too long for a line was cut, nothing, which
# only a full line of plain letters shows. With "part", a beginning of the text will do (the try
# still drawing, or cut short), its last line ending anywhere (outside round 19).
whole() {   # whole <lines> <text> <w> [part]
  printf '%s\n' "$1" | WANT="$2" W="$3" PART="${4:-}" awk '
    NF { l[++n] = $0 }
    END {
      rest = ENVIRON["WANT"]; w = ENVIRON["W"] + 0; ok = (n > 0)
      for (i = 1; ok && i <= n; i++) {
        if (substr(rest, 1, length(l[i])) != l[i]) { ok = 0; break }
        rest = substr(rest, length(l[i]) + 1)
        if (i == n && ENVIRON["PART"] != "") break
        if (rest ~ /^ /) sub(/^ +/, "", rest)
        else if (rest != "" && !(length(l[i]) == w && l[i] !~ /[^\001-\177]/)) ok = 0
      }
      if (!ok) exit 1
      if (ENVIRON["PART"] != "") exit 0
      exit !(rest ~ /^ *$/)
    }'
}
# The width his box wraps at: the window as tmux has it now, less 4; 0 when it can't be read.
width() {
  local c
  c=$(timeout -k 2 10 $TM -u display -p -t cain '#{pane_width}' 2>/dev/null | tr -cd '0-9')
  [ -n "$c" ] && [ "$c" -gt 4 ] && echo $((c - 4)) || echo 0
}
# A field of the try ($TRY), or nothing.
try_get() { sed -n "s/^$1 //p" "$TRY" 2>/dev/null | head -n 1; }
# Whether a draft's lines are the App's try: 0 all of it, 1 a beginning of it, 2 not its.
own_try() {   # own_try <lines> <w>
  local want
  want="$(try_get want)"
  [ -n "$want" ] || return 2
  whole "$1" "$want" "$2" && return 0
  whole "$1" "$want" "$2" part && return 1
  return 2
}
# Whether a mark is in a transcript of his written since <epoch> (a minute or two of slack).
in_transcript() {   # in_transcript <mark> <epoch>
  local mins=$(( ( $(date +%s) - $2 ) / 60 + 2 ))
  [ "$mins" -gt 1 ] || mins=2
  as_him find "$TRANSCRIPTS" -type f -name '*.jsonl' -mmin "-$mins" -exec grep -lF -- "[$1]" {} + 2>/dev/null | grep -q .
}
# Whether a mark is on his screen above his input box, where Claude Code shows a line once it's
# sent (or queued to be), never in the box itself (prompt-state.sh's PROMPT_ABOVE).
above() {   # above <mark> <screen>
  printf '%s\n' "$2" | PROMPT_ABOVE=1 "${PS:-/opt/cain/prompt-state.sh}" 2>/dev/null | sed 1d | grep -qF -- "[$1]"
}
# A new mark for a try: eight random hex digits, never one his transcripts of the last two days
# hold (it's the try's proof of being in).
new_mark() {
  local m i
  for i in 1 2 3; do
    m="$(od -An -N4 -tx1 /dev/urandom 2>/dev/null | tr -cd '0-9a-f')"
    [ "${#m}" = 8 ] || return 1
    in_transcript "$m" $(( $(date +%s) - 172800 )) || { printf '%s' "$m"; return 0; }
  done
  return 1
}
# A file of his in $FROM_APP, written whole, as his own (the new way).
put_his() {   # put_his <name> <text>
  printf '%s\n' "$2" | as_him sh -c 'umask 077; mkdir -p "$1" && cat > "$1/.$2" && mv -f "$1/.$2" "$1/$2"' sh "$FROM_APP" "$1"
}
# Claude Code's own words when a usage or spend limit stops a turn (Cain 0.19.4), lower case, as an
# awk pattern: "You've hit your limit · resets 3pm (America/New_York)", "You've hit your monthly
# spend limit for <model> · /usage-credits to raise it", "Claude usage limit reached. Your limit will
# reset at 3pm", "Claude AI usage limit reached|<epoch>", "5-hour limit reached ∙ resets 3pm",
# "Weekly limit reached ∙ resets Mon 9am", "Opus weekly limit reached", "/extra-usage", "Credit
# balance is too low". tests/test_addon.py holds each as Claude Code writes it.
LIMIT_RE='you.?ve (hit|reached) your ([a-z0-9-]+ )*limit|usage limit (reached|hit)|(5-hour|weekly|daily|monthly|session|opus|sonnet)( [a-z0-9-]+)? limit (reached|hit)|spend limit (reached|hit|exceeded)|limit reached.*reset|limit will reset|/usage-credits|/extra-usage|credit balance is too low'
# Whether a usage or spend limit is anywhere on his screen as given (the visible pane, pane_now): on
# Nov 27, 6:20 to 9:04 AM, his prompt read as ready under one (prompt-state.sh), and the App typed
# every line into it, none reaching him. Fail closed (round 1 fix 1): every line counts, not only the
# newest 40, and a reply of his after it doesn't end it; only lines below the App's own check that he
# answered (its mark, <after>, kept when the hold ended, in that same session) are read then. Lines
# sent to him (his prompt's mark, ">" or the arrow, where a relayed line quoting the words is drawn)
# and a warning that one is near ("approaching") count for nothing. Prints when it resets, as the
# screen says it ("resets 3pm (America/New_York)", "resets @<epoch>"), or "-" when it doesn't say;
# 1 when there's no limit.
limit_on() {   # limit_on <screen> [after]
  printf '%s\n' "$1" | RE="$LIMIT_RE" AFTER="${2:+[$2]}" awk '
    NF { n++; o[n] = $0; if (ENVIRON["AFTER"] != "" && index($0, ENVIRON["AFTER"])) from = n }
    END {
      lim = 0; w = "-"
      for (i = from + 1; i <= n; i++) {
        s = o[i]; sub(/^([[:space:]]|\302\240|│|⎿)*/, "", s); l = tolower(s)
        if (l ~ /^(>|❯)/ || l ~ /approaching/) continue
        if (l ~ ENVIRON["RE"]) {
          lim = 1; w = "-"
          if (match(l, /\|[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]+/)) w = "resets @" substr(l, RSTART + 1, RLENGTH - 1)
          else if (match(l, /(will )?resets? (at )?[^·∙|.]+/)) {
            w = substr(s, RSTART, RLENGTH); sub(/[[:space:]]+$/, "", w); w = substr(w, 1, 60)
          }
        }
      }
      if (!lim) exit 1
      print w
    }'
}
# When the words of limit_on say it resets, as a time (seconds since 1970), or nothing when they can't
# be read: a time of day already more than 12 hours past is tomorrow's; one less is taken as passed.
reset_at() {   # reset_at <words> <now>
  local w z t
  case "$1" in "resets @"*) t="$(printf '%s' "${1#resets @}" | tr -cd '0-9')"; [ -n "$t" ] && echo "$t"; return 0 ;; esac
  w="$(printf '%s' "$1" | sed -E 's/^(will )?[Rr]esets? (at )?//')"
  z="$(printf '%s' "$w" | sed -nE 's/.*\(([A-Za-z_]+(\/[A-Za-z_+-]+)*)\).*/\1/p' | head -n 1)"
  w="$(printf '%s' "$w" | sed -E 's/\(.*//; s/ at / /g' | tr -cd 'A-Za-z0-9 :,+-' | sed -E 's/ +$//')"
  [ -n "$w" ] && [ "$w" != - ] || return 0
  t="$(TZ="${z:-${TZ:-UTC}}" date -d "$w" +%s 2>/dev/null | tr -cd '0-9')"
  [ -n "$t" ] || return 0
  [ "$t" -gt $(( $2 - 43200 )) ] || t=$(( t + 86400 ))
  echo "$t"
}
# Whether he answered the App's limit check with this mark (round 1 fix 3): below the line with it, a
# reply of his (a line Claude Code starts with its reply mark) or a line quoting the mark, and no
# limit after it. The caller binds it to the session the check went into (its pane's process).
answered() {   # answered <mark> <screen>
  printf '%s\n' "$2" | MARK="[$1]" ID="$1" RE="$LIMIT_RE" awk '
    index($0, ENVIRON["MARK"]) { seen = 1; ok = 0; next }
    seen {
      s = $0; sub(/^([[:space:]]|\302\240|│|⎿)*/, "", s); l = tolower(s)
      if (l ~ /^(>|❯)/) next
      if (l ~ ENVIRON["RE"]) { ok = 0; bad = 1 }
      else if (!bad && (l ~ /^(⏺|●)/ || index(l, ENVIRON["ID"]))) ok = 1
    }
    END { exit !ok }'
}
# A sign-in screen (a login menu, a code to paste), which has its own alarms (watch.sh, the run script).
signin_screen() {   # signin_screen <screen>
  printf '%s\n' "$1" | awk 'NF' | tail -n 16 | sed 's/^[[:space:]│]*//' \
    | grep -Eqi '^(paste code here|select login method|do you trust the files|choose the text style)|run /login|not logged in|invalid api key|token has expired|login expired'
}
# Every write to his pane goes through send_keys, under one lock shared by checkin.sh and unstick.sh
# (round 1 fix 5), so no two of them type into his box at once. pane_lock takes it and keeps it (on
# its own fd, 197: notice.sh's lock is 9) until pane_unlock or the script ends: a caller that reads
# his box before it writes takes the lock first, so the read and the write are one step. send_keys
# without the lock taken takes it for that one write only. No child keeps the fd (each tmux call
# closes it). A lock that can't be had in time, or no flock at all, writes nothing.
PANE_LOCK="${CAIN_PANE_LOCK:-/run/cain/pane.lock}"
pane_locked=""
pane_lock() {
  [ -n "$pane_locked" ] && return 0
  command -v flock >/dev/null 2>&1 || { echo "[cain] no flock: nothing is written to his screen" >&2; return 1; }
  mkdir -p "${PANE_LOCK%/*}" 2>/dev/null
  # Root's alone (0600): nothing under /run/cain is his to read that section 3.2 doesn't give him
  # (c1/lock.sh verify).
  local um; um="$(umask)"; umask 077
  exec 197>>"$PANE_LOCK" || { umask "$um"; return 1; }
  umask "$um"; chmod 0600 "$PANE_LOCK" 2>/dev/null
  flock -w "${CAIN_PANE_LOCK_WAIT_S:-15}" 197 || { exec 197>&-; echo "[cain] his screen is being written to by another part of the App: nothing written now" >&2; return 1; }
  pane_locked=1
}
pane_unlock() { [ -z "$pane_locked" ] || { flock -u 197; exec 197>&-; pane_locked=""; }; }
send_keys() {   # send_keys <send-keys arguments>: one write to his pane, under the lock
  local own="" rc=0
  [ -n "$pane_locked" ] || own=1
  pane_lock || return 1
  timeout -k 2 "${PANE_TMUX_S:-10}" $TM -u send-keys -t cain "$@" 2>/dev/null 197>&- || rc=$?
  [ -z "$own" ] || pane_unlock
  return "$rc"
}
