#!/bin/bash
# Types into Cain's session, only when he is idle at his prompt (never mid-task), and only into a
# session that has passed its check of his own user (the run script's mark):
# 1. his taps and reactions, relayed by the calendar specialist (relay.ts queues them), and the
#    App's own lines for him (the way out, the alarms, the run script);
# 2. a nudge to check open cloud jobs, every 15 minutes while there are any;
# 3. scheduled check-ins, so open work moves without Dane starting it. Each slot fires once a
#    day, within an hour of its time.
# Each says it comes from the add-on, so Cain never mistakes one for Dane.
# Nothing is lost, and nothing goes in twice (Cain's fourth service review). Each try carries its
# own random mark and is kept ($TRY, in /data, written before its first key) with what it's for,
# until it's known to be in: its mark in his session's transcript, or on his screen above his
# input box. Only then does it leave its queue or count as sent, and until then nothing else is
# typed. A try still whole in his box gets its Enter (once read so twice, 3 to 30 seconds apart);
# part of one is taken back out (Ctrl+U) and typed again with a new mark, as is one known not to
# be in (never sent, his box empty). Anyone else's draft is left as it is: the way out
# (unstick.sh) saves and clears one that stays. A try that got its Enter and can't be known
# either way (his box empty, his screen idle, its mark nowhere, two minutes on) is never typed
# again as new: its text goes to a file of his, and a line saying it may already have reached
# him, to check before acting on it, goes first in the queue. A text too long or unusual to type
# as it is (typing.sh, plain) goes as a file of his too, the line typed naming it; so does one
# that didn't go in typed, twice. The watchdog (watch.sh, root's) tells Dane when nothing goes in.
# Always exits 0: the run script runs it again 5 seconds on.
set -u
export TZ="${CHECKIN_TZ:-America/New_York}"
OPT="${CHECKIN_OPT:-/opt/cain}"
dir="${CHECKIN_DIR:-/data/checkins}"
queue="${RELAY_QUEUE:-/data/relay.queue}"
work="$queue.work"
bad="${RELAY_BAD:-/data/relay.bad}"          # relayed records that couldn't be read and aren't named yet;
                                              # once named, they move to $bad.named (both kept, never dropped)
state="${CHECKIN_STATE:-/run/cain/checkin}"     # this container's: his screen's steadiness, a line's failed tries
delivered="${CHECKIN_DELIVERED:-/data/checkin.delivered}"   # when a try was last known to be in (watch.sh)
lastin="${CHECKIN_LAST:-/data/checkin.last}"   # the last check-in known to be in, <day>-<slot>
nudged="${JOBS_NUDGED:-/data/jobs.nudged}"
overdue_seen="${OVERDUE_SEEN:-/data/overdue.seen}"   # the last two mornings' overdue counts: "<day> <count> <day> <count>"
od_day_re='^[0-9]{4}-[0-9]{2}-[0-9]{2}$'; od_n_re='^[0-9]+$'
# od_seen_read: the kept mornings into s_d1 s_c1 s_d2 s_c2, each pair kept only when its day and count match the
# patterns above, so an empty, truncated or junk file is read as no earlier count, never carried forward.
od_seen_read() {
  s_d1=""; s_c1=""; s_d2=""; s_c2=""
  [ -f "$overdue_seen" ] && { read -r s_d1 s_c1 s_d2 s_c2 _ < "$overdue_seen" || true; } 2>/dev/null
  [[ "$s_d1" =~ $od_day_re ]] && [[ "$s_c1" =~ $od_n_re ]] || { s_d1=""; s_c1=""; }
  [[ "$s_d2" =~ $od_day_re ]] && [[ "$s_c2" =~ $od_n_re ]] || { s_d2=""; s_c2=""; }
  return 0
}
seen="${NOTES_SEEN:-/data/notes.seen}"          # not in $dir: that's cleared of week-old files
PS="${PROMPT_STATE:-$OPT/prompt-state.sh}"
mkdir -p "$dir" "$state" 2>/dev/null
now=$(date +%s)

# 0. What Dane has said Family events mean, and his place book, from Cain's record, go to
#    the calendar specialist whenever the file changes: by the add-on, not by Cain
#    remembering to. A failed send is retried at most every 10 minutes.
send_table() {   # what (keeper command), file, sent marker, tried marker, words for the log
  local what="$1" file="$2" sent="$3" tried="$4" words="$5" sum
  [ -s "$file" ] || return 0
  sum=$(sha256sum "$file" | cut -d' ' -f1)
  if [ "$sum" != "$(cat "$sent" 2>/dev/null)" ] \
     && [ -z "$(find "$tried" -mmin -10 2>/dev/null)" ]; then
    if "${KEEPER:-/opt/cain/keeper.sh}" "$what" "$file" >/dev/null 2>&1; then
      printf '%s' "$sum" > "$sent"
      echo "[cain] sent Dane's $words to the specialist"
    else
      touch "$tried"
      echo "[cain] couldn't send Dane's $words; will retry"
    fi
  fi
}
send_table meanings "${MEANINGS_FILE:-/data/record/areas/family/calendar-meanings.md}" \
  "${MEANINGS_SENT:-/data/meanings.sent}" "${MEANINGS_TRIED:-/data/meanings.tried}" "calendar meanings"
send_table places "${PLACES_FILE:-/data/record/areas/home/places.md}" \
  "${PLACES_SENT:-/data/places.sent}" "${PLACES_TRIED:-/data/places.tried}" "place book"

# What follows types into his session: with what it shares with the way out and the watchdog.
. "${TYPING_SH:-$OPT/typing.sh}" || { echo "[cain] no typing.sh: nothing typed"; exit 0; }
# Nothing goes into a session that hasn't passed its check of his own user: the run script takes
# the mark away before every start of his session and sets it, with the process his pane runs,
# when the check passes (typing.sh, checked).
checked_mark="${SESSION_CHECKED:-/run/cain/session-checked}"
checked "$checked_mark" || exit 0

read_box() {   # read_box [screen]: at (prompt-state.sh's word), got (a draft's lines), busy (at work)
  if [ $# -gt 0 ]; then scr="$1"; else scr="$(screen_now)" || scr=""; fi
  local out
  out="$(printf '%s\n' "$scr" | PROMPT_DRAFT_TEXT=1 "$PS" 2>/dev/null)" || out=other
  at="${out%%$'\n'*}"; got="$(printf '%s\n' "$out" | sed 1d)"
  busy=""
  if printf '%s\n' "$scr" | awk 'NF' | tail -n 12 | grep -qi 'esc to interrupt'; then busy=1; fi
  return 0
}
# Read so now and at a run 3 to 30 seconds before, in this same checked session (its mark newer
# than the run script's check of it): a question Claude Code opens as a turn ends has time to
# show first (outside review, round 15). One that can't be kept never counts.
steady() {   # steady <name>
  local f="$state/$1" t
  t="$(head -n 1 "$f" 2>/dev/null | tr -cd '0-9')"
  if [ -n "$t" ] && [ "$f" -nt "$checked_mark" ] && [ $((now - t)) -ge 0 ] && [ $((now - t)) -le 30 ]; then
    [ $((now - t)) -ge "${CHECKIN_STEADY_S:-3}" ]
    return
  fi
  printf '%s\n' "$now" > "$f" 2>/dev/null
  return 1
}
unsteady() { local n; for n in "$@"; do rm -f "$state/$n"; done; }
# His prompt, empty, not at work, and read so twice: 0 to type something new. Then, fail closed
# (round 1 fix 1), only on positive evidence: the visible pane read whole shows his ready prompt, no
# usage or spend limit anywhere on it (but for the App's own check, with "limit"), and is the same
# again after a pause, so an Ink repaint still drawing isn't taken for a settled screen.
at_ease() {   # at_ease [limit]
  read_box "$screen"
  if [ "$at" != ready ] || [ -n "$busy" ]; then unsteady ready; return 1; fi
  steady ready || return 1
  settled "${1:-}"
}
settled() {
  local again
  [ -n "$pane" ] && [ "$(printf '%s\n' "$pane" | "$PS" 2>/dev/null | head -n 1)" = ready ] || return 1
  if [ "${1:-}" != limit ] && limit_on "$pane" "$(clear_mark)" >/dev/null; then
    echo "[cain] a usage limit is on his screen: nothing typed"; return 1
  fi
  sleep "${CHECKIN_SETTLE_S:-1}"
  again="$(pane_now)" || again=""
  if [ "$again" != "$pane" ]; then unsteady ready; echo "[cain] his screen was still drawing: nothing typed yet"; return 1; fi
}

# What's done once a try is in (or set aside as unsure), by what it was for.
drop_head() {   # drop_head <the line's cksum>: the queue's first line leaves it, if it's that one
  if [ "$(head -n 1 "$work" 2>/dev/null | cksum | cut -d' ' -f1)" != "$1" ]; then
    echo "[cain] the queue's first line isn't the one tried: left as it is"
    return 0
  fi
  tail -n +2 "$work" > "$work.tmp" && mv -f "$work.tmp" "$work"
}
checkin_done() {   # checkin_done <day>-<slot> <records named> <newest note listed, or ->
  # Run again over its own work (an App stopped before its try was forgotten), it moves nothing on:
  # the records it named stay to be named again, never ones it didn't name (outside round 24).
  local again=""
  [ -f "$dir/$1" ] && again=1
  touch "$dir/$1"
  { printf '%s\n' "$1" > "$lastin.tmp" && mv -f "$lastin.tmp" "$lastin"; } 2>/dev/null \
    || echo "[cain] the last check-in in couldn't be kept ($lastin): the next may name some again"
  if [ -z "$again" ] && [ "$2" -gt 0 ]; then   # the records just named move on, kept; any after them stay to be named
    if head -n "$2" "$bad" >> "$bad.named" 2>/dev/null \
       && tail -n +"$(($2 + 1))" "$bad" > "$bad.tmp" 2>/dev/null && mv -f "$bad.tmp" "$bad" 2>/dev/null; then
      # Named ones are kept a while: the newest 500 (Cain's fourth service review, fix soon 9).
      tail -n 500 "$bad.named" > "$bad.named.tmp" 2>/dev/null && mv -f "$bad.named.tmp" "$bad.named" 2>/dev/null
    else
      rm -f "$bad.tmp" 2>/dev/null
      echo "[cain] records set aside and named couldn't be moved on from $bad: they're named again next time"
    fi
  fi
  [ "$3" = - ] || printf '%s' "$3" > "$seen"      # listed: never again
  if [[ "${4:--}" =~ $od_n_re ]] && [[ "${1%-*}" =~ $od_day_re ]]; then   # this morning's overdue count, kept only now that the check-in is in
    od_seen_read
    [ "$s_d2" = "${1%-*}" ] || { s_d1="$s_d2"; s_c1="$s_c2"; }
    { printf '%s %s %s %s\n' "${s_d1:--}" "${s_c1:--}" "${1%-*}" "$4" > "$overdue_seen.tmp" && mv -f "$overdue_seen.tmp" "$overdue_seen"; } 2>/dev/null \
      || echo "[cain] this morning's overdue count couldn't be kept ($overdue_seen)"
  fi
  find "$dir" -type f -mtime +7 -delete 2>/dev/null
  as_him find "$FROM_APP" -type f -mtime +7 -delete 2>/dev/null
  echo "[cain] check-in went in (${1##*-})"
}
finish() {   # finish <kind> <key> <fin>: 1 when its line couldn't leave the queue
  case "$1" in
    relay) drop_head "$2" || return 1; echo "[cain] relayed a line" ;;
    jobs) touch "$nudged"; echo "[cain] nudged Cain about open cloud jobs" ;;
    checkin) set -- $3; checkin_done "$1" "$2" "$3" "${4:--}" ;;
    limit) hold_put probe "$t_mark"; hold_put probe_at "$now"; hold_put probe_pid "$pid_now"
           echo "[cain] the App's check of his usage limit went in" ;;
  esac
}

# Every mark a line was typed with, kept in /data until the line is known in (round 1 fix 2): before
# a line is typed again after any doubt (a limit seen near its Enter, a box emptied, a crash, a try
# that couldn't be read back), each earlier mark of it is looked for in his transcripts and on his
# screen; one found means it was delivered, and it is never typed again. One a line: "<kind>:<key>
# <mark> <typed>", two days kept.
SENT="${CHECKIN_SENT:-$TRY.sent}"
ledger_add() {   # ledger_add <kind:key> <mark> <typed>
  { awk -v t=$((now - 172800)) '$3 >= t' "$SENT" 2>/dev/null; printf '%s %s %s\n' "$1" "$2" "$3"; } > "$SENT.tmp" 2>/dev/null \
    && mv -f "$SENT.tmp" "$SENT" 2>/dev/null
}
ledger_drop() {   # ledger_drop <kind:key>
  [ -f "$SENT" ] || return 0
  awk -v k="$1" '$1 != k' "$SENT" > "$SENT.tmp" 2>/dev/null && mv -f "$SENT.tmp" "$SENT" 2>/dev/null
}
ledger_found() {   # ledger_found <kind:key>: prints the earlier mark of it that is in, if one is
  local k m t
  while read -r k m t; do
    [ "$k" = "$1" ] && [[ "$m" =~ ^[0-9a-f]{8}$ && "$t" =~ ^[0-9]+$ ]] || continue
    if above "$m" "$screen" || in_transcript "$m" "$t"; then printf '%s' "$m"; return 0; fi
  done < <(cat "$SENT" 2>/dev/null)
  return 1
}

# The try ($TRY): kept whole, through a temp file, read back, before its first key.
write_try() {   # write_try <mark> <kind> <key> <fin> <want>
  printf 'mark %s\ntyped %s\nentered 0\nkind %s\nkey %s\nfin %s\nwant %s\n' "$1" "$now" "$2" "$3" "$4" "$5" \
    > "$TRY.tmp" 2>/dev/null && mv -f "$TRY.tmp" "$TRY" 2>/dev/null && [ "$(try_get mark)" = "$1" ]
}
entered_now() {
  local t
  t="$(date +%s)"
  sed "s/^entered .*/entered $t/" "$TRY" > "$TRY.tmp" 2>/dev/null && mv -f "$TRY.tmp" "$TRY" 2>/dev/null \
    && [ "$(try_get entered)" = "$t" ]
}
done_try() {   # in: what it was for is done, and the try forgotten
  # A line that couldn't leave its queue keeps its try, so it's found in again and never retyped.
  if ! finish "$t_kind" "$t_key" "$t_fin"; then
    rm -f "$work.tmp" 2>/dev/null
    echo "[cain] a try is in, but its line couldn't leave the queue ($work): the try is kept, and that's tried again"
    return 0
  fi
  { date +%s > "$delivered.tmp" && mv -f "$delivered.tmp" "$delivered"; } 2>/dev/null
  ledger_drop "$t_kind:$t_key"
  rm -f "$TRY" "$state/fails"
  unsteady ready again empty
}
fails() { awk -v k="$1" '$1 == k { print $2 }' "$state/fails" 2>/dev/null; }
forget() {   # forget <why>: known not to be in; forgotten, its line's failed tries counted
  local n
  n="$(fails "$t_kind:$t_key" | tr -cd '0-9')"; n=$(( ${n:-0} + 1 ))
  # Taken back out at his usage limit (the hold, below), it isn't a failed try: typed again as it is.
  if [ -n "${held:-}" ]; then n=0; else printf '%s %s\n' "$t_kind:$t_key" "$n" > "$state/fails" 2>/dev/null; fi
  rm -f "$TRY"
  unsteady ready again empty
  if [ "$n" -ge 2 ]; then echo "[cain] a try of the App's isn't in ($1): typed again, as a file of his"
  else echo "[cain] a try of the App's isn't in ($1): typed again"; fi
}
# Got its Enter and can't be known either way: never typed again as new. Its text goes to a file
# of his, and a line saying so goes first, in its place (Cain's fourth service review, must-fix 5).
unsure() {
  local f="unsure-$t_mark.txt" when line
  # The App's own limit check is never set aside for him: it is void, and the hold sends a new one.
  if [ "$t_kind" = limit ]; then
    rm -f "$TRY"; unsteady ready again empty; hold_put next "$now"
    echo "[cain] the App's check of his usage limit isn't seen in: void, and a new one goes in"
    return 0
  fi
  when="$(date -d "@$t_entered" '+%-I:%M %p' 2>/dev/null)"
  line="$(jq -cn --arg t "A line the App typed for you at $when got its Enter, but the App can't tell whether it reached you: its mark is neither in your transcript nor on your screen. Its text is in $FROM_APP/$f. If you've already acted on it, leave it; if not, read it and act on it." '{text: $t}')" \
    || { echo "[cain] a try that can't be known in or not couldn't be set aside (jq): looked at again"; return 0; }
  if ! put_his "$f" "${t_want#"[$t_mark] "}"; then
    echo "[cain] a try that can't be known in or not couldn't be set aside ($FROM_APP): looked at again"
    return 0
  fi
  # Each step can run again over its own work: an App stopped between them (its line already put
  # first, the try not yet forgotten) finds its line there and only finishes, never blocking what
  # comes after (outside round 24).
  if head -n 1 "$work" 2>/dev/null | grep -qF -- "/$f."; then :
  elif [ "$t_kind" = relay ] && [ "$(head -n 1 "$work" 2>/dev/null | cksum | cut -d' ' -f1)" = "$t_key" ]; then
    if ! { { printf '%s\n' "$line"; tail -n +2 "$work"; } > "$work.tmp" && mv -f "$work.tmp" "$work"; }; then   # in its line's place
      rm -f "$work.tmp" 2>/dev/null
      echo "[cain] a try that can't be known in or not couldn't take its line's place: looked at again"
      return 0
    fi
  else   # put first (a relay line already gone from its place too: the line about it goes all the same)
    if ! { { printf '%s\n' "$line"; cat "$work" 2>/dev/null; } > "$work.tmp" && mv -f "$work.tmp" "$work"; }; then
      rm -f "$work.tmp" 2>/dev/null
      echo "[cain] a try that can't be known in or not couldn't be put first: looked at again"
      return 0
    fi
  fi
  [ "$t_kind" = relay ] || finish "$t_kind" "$t_key" "$t_fin"
  ledger_drop "$t_kind:$t_key"
  rm -f "$TRY"
  unsteady ready again empty
  echo "[cain] a try got its Enter and can't be known in or not: set aside, and Cain hears, to check before acting on it"
}
# Ctrl+U, 20 at a time (each takes one drawn line), only while his box holds the App's own typed line
# and nothing else (round 1 fix 5): read again under the pane's lock right before each Ctrl+U, all of
# the try or a beginning of it as typed, mark first; anything else in it is left as it is.
clear_box() {
  local i rc
  pane_lock || { echo "[cain] his box couldn't be cleared now (the pane's lock): looked at again"; return 1; }
  for i in 1 2 3; do
    read_box
    [ "$at" = ready ] && { [ "$i" -gt 1 ] || return 1; return 0; }
    [ "$at" = draft ] || return 1
    rc=0; own_try "$got" "$(width)" || rc=$?
    [ "$rc" != 2 ] || { echo "[cain] his box holds more than the App's own line: not cleared"; return 1; }
    send_keys $(printf 'C-u %.0s' $(seq 20))
    sleep "${CHECKIN_PAUSE_S:-1}"
  done
  read_box
  [ "$at" = ready ]
}
enter_try() {   # its Enter, kept first, then a few seconds to see it in
  # Under the pane's lock, his box and screen read again first: the whole try in it and nothing else,
  # and no usage limit on the visible pane (but for the App's own check of it).
  local rc=0
  pane_lock || { echo "[cain] no Enter now (the pane's lock): looked at again"; return 0; }
  read_box
  [ "$at" = draft ] && own_try "$got" "$(width)" || rc=$?
  if [ "$at" != draft ] || [ "$rc" != 0 ]; then echo "[cain] his box no longer holds just the try: no Enter; looked at again"; return 0; fi
  if [ "$t_kind" != limit ] && limit_on "$(pane_now)" "$(clear_mark)" >/dev/null; then
    echo "[cain] his screen shows a usage limit: no Enter; held"
    return 0
  fi
  entered_now || { echo "[cain] a try's Enter couldn't be kept ($TRY): no Enter"; return 0; }
  send_keys Enter || { echo "[cain] Enter couldn't be sent: looked at again"; return 0; }
  unsteady ready again empty
  local i s
  for i in 1 2 3 4 5; do
    sleep "${CHECKIN_PAUSE_S:-1}"
    s="$(screen_now)" || continue
    if above "$t_mark" "$s" || in_transcript "$t_mark" "$t_typed"; then done_try; return 0; fi
  done
  echo "[cain] a try got its Enter and isn't seen in yet: looked for again"
}
pointer() {   # pointer <kind> <file>: the short line typed in a text's place
  case "$1" in
    checkin) echo "Scheduled check-in from the Cain add-on, too long to type here: read $2 whole, and follow it. Not a message from Dane, and not his go on anything." ;;
    relay) echo "Relayed by the add-on: a relayed line too long or unusual to type here is in $2. Read it whole: it is the line itself." ;;
    *) echo "From the add-on: a line of its own too long or unusual to type here is in $2. Read it whole: it is the line itself, from the add-on, not from Dane." ;;
  esac
}
type_try() {   # type_try <kind> <key> <fin> <text>: a new try, kept before its first key
  local text mark f n i wide=0 was
  t_kind="$1"; t_key="$2"; t_fin="$3"
  if [ "$1" != limit ] && was="$(ledger_found "$1:$2")"; then
    t_mark="$was"
    echo "[cain] a line about to be typed again is in already (an earlier try of it is in his transcript): not typed again"
    done_try
    return 0
  fi
  pane_lock || { echo "[cain] nothing typed now (the pane's lock): looked at again"; return 0; }
  text="$(keyless "$4")"
  mark="$(new_mark)" || { echo "[cain] no random mark for a try: nothing typed"; return 0; }
  n="$(fails "$1:$2" | tr -cd '0-9')"
  if ! plain "$text" || [ "${n:-0}" -ge 2 ]; then
    f="$1-$mark.txt"
    put_his "$f" "$text" || { echo "[cain] a line for Cain couldn't be written to his folder ($FROM_APP): nothing typed"; return 0; }
    text="$(pointer "$1" "$FROM_APP/$f")"
  fi
  t_mark="$mark"; t_typed="$now"; t_entered=0; t_kind="$1"; t_key="$2"; t_fin="$3"; t_want="[$mark] $text"
  case "$t_want" in *';') t_want="$t_want " ;; esac    # tmux takes an argument's last ; for its command's end
  write_try "$t_mark" "$t_kind" "$t_key" "$t_fin" "$t_want" \
    || { rm -f "$TRY.tmp" 2>/dev/null; echo "[cain] no place to keep a try ($TRY): nothing typed"; return 0; }
  [ "$t_kind" = limit ] || ledger_add "$t_kind:$t_key" "$t_mark" "$t_typed"
  unsteady ready
  send_keys -l "$t_want" || { echo "[cain] typing didn't go through: looked at again"; return 0; }
  sleep "${CHECKIN_PAUSE_S:-1}"
  # All of it, mark first, as his box holds it: read up to three times a second apart while it
  # draws (his box still empty, or holding a beginning of it), never past a question or anything else.
  for i in 1 2 3; do
    read_box; wide=$(width)
    [ "$at" = draft ] && whole "$got" "$t_want" "$wide" && break
    [ "$at" = ready ] || { [ "$at" = draft ] && whole "$got" "$t_want" "$wide" part; } || break
    [ "$i" = 3 ] || sleep "${CHECKIN_PAUSE_S:-1}"
  done
  if [ "$at" != draft ] || ! whole "$got" "$t_want" "$wide"; then
    echo "[cain] his input box didn't hold all that was typed (${at:-unread}): no Enter; looked at again"
    return 0
  fi
  # A limit that showed while it was typed gets no Enter (enter_try), and the hold takes it back out.
  enter_try
}
# A try kept: known in, still in his box, or known not to be in; or later.
pending() {
  t_mark="$(try_get mark)"; t_typed="$(try_get typed)"; t_entered="$(try_get entered)"
  t_kind="$(try_get kind)"; t_key="$(try_get key)"; t_fin="$(try_get fin)"; t_want="$(try_get want)"
  if ! [[ "$t_mark" =~ ^[0-9a-f]{8}$ && "$t_typed" =~ ^[0-9]+$ && "$t_entered" =~ ^[0-9]+$ ]] \
     || [ "${t_want:0:10}" != "[$t_mark]" ]; then
    mv -f "$TRY" "$TRY.unread" 2>/dev/null || rm -f "$TRY"
    echo "[cain] the App's last try couldn't be read back ($TRY): kept as $TRY.unread, and what it was for comes again"
    return 0
  fi
  read_box "$screen"
  if above "$t_mark" "$scr" || in_transcript "$t_mark" "$t_typed"; then done_try; return 0; fi
  local rc=0
  case "$at" in
    draft)
      unsteady empty
      own_try "$got" "$(width)" || rc=$?
      case "$rc" in
        # Still whole in his box (a question took its Enter, or it never had one): its Enter, once
        # read so twice, 3 to 30 seconds apart.
        # At his usage limit (the hold, below), only the App's own check of it gets its Enter: any
        # other try is taken back out, never sent into the limit, and typed again once he's back.
        0) if [ -n "${held:-}" ] && [ "$t_kind" != limit ]; then
             unsteady again; clear_box && forget "held at his usage limit"
           else steady again && enter_try; fi ;;
        # A beginning of it, 10 seconds after it was typed: cut short. Taken back out, typed again.
        1) unsteady again
           [ $((now - t_typed)) -ge "${CHECKIN_DRAW_S:-10}" ] && clear_box && forget "only part of it was in his box" ;;
        *) unsteady again ;;   # someone else's draft, or more than the try: left as it is
      esac ;;
    ready)
      unsteady again
      if [ -n "$busy" ]; then unsteady empty; return 0; fi   # at work: not known yet
      if [ "$t_entered" = 0 ]; then
        # Never sent: his box empty, and steady, 30 seconds after it was typed.
        [ $((now - t_typed)) -ge "${CHECKIN_GRACE_S:-30}" ] && steady empty && forget "his box is empty"
      else
        # Sent, and not seen in: his screen idle, and steady, two minutes on.
        [ $((now - t_entered)) -ge "${CHECKIN_CONFIRM_S:-120}" ] && steady empty && unsure
      fi ;;
    *) unsteady again empty ;;   # a question, or a screen not known: later
  esac
  return 0
}

# The hold (Cain 0.19.6): before anything is typed, his screen is read for a usage or spend limit
# (typing.sh, limit_on, over the whole visible pane), and for a screen that isn't his prompt and that
# the App doesn't know. On Nov 27, 6:20 to 9:04 AM, his prompt read as ready under a limit, the App
# typed every line into it, and none reached him, with no one told.
#   - At a limit nothing new is typed and nothing gets an Enter: the lines wait where they are (the
#     relay queue, the try, a check-in's hour), all in /data, and go in, in order, each once, as
#     before. Dane hears once, in one line from root (notice.sh say, never through Cain's session),
#     that Cain is at his usage limit and when it resets if the screen says, and once more if it
#     lasts past 4 hours (CHECKIN_LONG_S). The hold is kept in /data ($HOLD), so a restart of the
#     App or of his session keeps it.
#   - It ends only when he answers the App's own check (round 1 fixes 3, 4 and 6): a tiny line,
#     typed once the time it resets has come (or every 30 minutes when the screen doesn't say, never
#     more than 2 hours apart even when it does, and at once in a session started since). It carries
#     its own mark, kept with the process his pane ran when it went in: only a reply under that mark,
#     in that same session, with no limit after it, ends the hold. A check with no reply within 10
#     minutes (CHECKIN_PROBE_S), or in a session started since, is void and a new one goes in.
#   - Once it ends, the mark is kept ($CLEAR): the limit above it on his screen no longer counts,
#     only what's below it, in that same session.
#   - A screen the App doesn't know (not his prompt, not at work, no question, no sign-in, which have
#     their own ways out and alarms) types nothing (fail closed), and is read again every run; once it
#     has lasted CHECKIN_ODD_S (5 minutes) while something waits, Dane hears once, in one line.
HOLD="${CHECKIN_HOLD:-/data/checkin.hold}"
CLEAR="${CHECKIN_CLEAR:-$HOLD.clear}"
ODD="${CHECKIN_ODD:-/data/checkin.odd}"
NOTICE="${CHECKIN_NOTICE:-$OPT/notice.sh}"
hold_get() { sed -n "s/^$1 //p" "$HOLD" 2>/dev/null | head -n 1; }
hold_put() {   # hold_put <name> [value]: one field of the hold, the file written whole; no value drops it
  [ -f "$HOLD" ] || return 0
  { grep -v "^$1 " "$HOLD" 2>/dev/null; [ $# -lt 2 ] || printf '%s %s\n' "$1" "$2"; } > "$HOLD.tmp" 2>/dev/null \
    && mv -f "$HOLD.tmp" "$HOLD" 2>/dev/null
}
num() { printf '%s' "$1" | tr -cd '0-9'; }
# The mark of the App's last answered check, while his pane runs the session it was answered in.
clear_mark() {
  local m p
  m="$(sed -n 's/^mark //p' "$CLEAR" 2>/dev/null | head -n 1 | tr -cd '0-9a-f')"
  p="$(sed -n 's/^pid //p' "$CLEAR" 2>/dev/null | head -n 1 | tr -cd '0-9')"
  [ -n "$m" ] && [ -n "$p" ] && [ "$p" = "$pid_now" ] && printf '%s' "$m"
  return 0
}
# Something waits to go in: a relayed line, a try, open cloud jobs, or a check-in within its hour.
waits() {
  local s hm d
  [ -s "$work" ] || [ -s "$queue" ] || [ -f "$TRY" ] && return 0
  [ -n "$(ls -A "${JOBS_DIR:-/data/jobs}" 2>/dev/null)" ] && return 0
  hm="${CHECKIN_NOW:-$(date +%H%M)}"; d="${CHECKIN_DAY:-$(date +%F)}"
  for s in 0710 1230 1730; do
    if [ "$hm" -ge "$s" ] && [ "$hm" -lt "$(( 10#$s + 100 ))" ] && [ ! -f "$dir/$d-$s" ]; then return 0; fi
  done
  return 1
}
waiting_n() { cat "$work" "$queue" 2>/dev/null | grep -c . ; }
# One line to Dane, once: kept as told only once it went; tried again at most once a minute.
tell_once() {   # tell_once <file> <get> <put> <line> [field]
  local tried f="${5:-told}"
  [ "$($2 "$f")" = 1 ] && return 0
  tried="$(num "$($2 "${f}_tried")")"
  [ -n "$tried" ] && [ $((now - tried)) -lt 60 ] && return 0
  $3 "${f}_tried" "$now"
  if timeout -k 2 60 "$NOTICE" say "$4" >/dev/null 2>&1 197>&-; then
    $3 "$f" 1; echo "[cain] Dane is told: $4"
  else
    echo "[cain] the line to Dane didn't go ($1): tried again in a minute"
  fi
}
odd_get() { sed -n "s/^$1 //p" "$ODD" 2>/dev/null | head -n 1; }
odd_put() {
  { grep -v "^$1 " "$ODD" 2>/dev/null; printf '%s %s\n' "$1" "$2"; } > "$ODD.tmp" 2>/dev/null && mv -f "$ODD.tmp" "$ODD" 2>/dev/null
}
# The next look at whether his limit has passed: a minute after the time the screen says it resets,
# or 30 minutes on when it doesn't say, and never more than 2 hours on either way (round 1 fix 4).
cap_s() { echo "${CHECKIN_LIMIT_MAX_S:-7200}"; }
next_look() {   # next_look <words>
  local t cap=$((now + $(cap_s)))
  t="$(reset_at "$1" "$now")"
  if [ -n "$t" ]; then t=$((t + 60)); [ "$t" -ge "$now" ] || t="$now"
  else t=$((now + ${CHECKIN_LIMIT_RETRY_S:-1800})); fi
  [ "$t" -le "$cap" ] || t="$cap"
  echo "$t"
}
# The words for Dane of when it resets.
when_words() {
  case "$1" in
    "resets @"*) printf 'it resets at %s' "$(date -d "@$(num "$1")" '+%-I:%M %p' 2>/dev/null)" ;;
    ""|-) printf "his screen doesn't say when it resets" ;;
    *) printf 'it %s' "$1" ;;
  esac
}
# The App's own check (round 1 fix 6): one short, inert line, so it costs him one short turn and
# asks for no tool.
LIMIT_CHECK="From the Cain App, a usage check: reply ok, nothing else, no tools."
held=""
hold() {   # 1 while his usage limit holds the typing (it has done what it does); 0 to go on
  local words probe ppid pat next since n
  words="$(limit_on "$pane" "$(clear_mark)")" || words=""
  if [ ! -f "$HOLD" ]; then
    [ -n "$words" ] || return 0
    printf 'kind limit\nsince %s\nwords %s\nnext %s\npid %s\n' "$now" "$words" "$(next_look "$words")" "$pid_now" \
      > "$HOLD.tmp" 2>/dev/null && mv -f "$HOLD.tmp" "$HOLD" 2>/dev/null \
      || echo "[cain] his usage limit couldn't be kept ($HOLD): held for now all the same"
    rm -f "$CLEAR" 2>/dev/null
    echo "[cain] his screen shows a usage limit ($words): nothing is typed until he answers again"
  fi
  held=1
  probe="$(hold_get probe | tr -cd '0-9a-f')"
  if [ -n "$probe" ]; then
    ppid="$(num "$(hold_get probe_pid)")"; pat="$(num "$(hold_get probe_at)")"
    if [ -z "$pid_now" ] || [ "$ppid" != "$pid_now" ]; then
      hold_put probe; hold_put probe_at; hold_put probe_pid; hold_put next "$now"; probe=""
      echo "[cain] his session isn't the one the App's check went into: that check is void, and a new one goes in"
    elif answered "$probe" "$pane"; then
      # A reply of his under the App's check, in that same session, no limit after it: he's back.
      { printf 'mark %s\npid %s\n' "$probe" "$pid_now" > "$CLEAR.tmp" && mv -f "$CLEAR.tmp" "$CLEAR"; } 2>/dev/null
      rm -f "$HOLD"; held=""
      echo "[cain] he answered the App's check: his usage limit is over, and what waited goes in"
      return 0
    elif [ $((now - ${pat:-0})) -ge "${CHECKIN_PROBE_S:-600}" ]; then
      hold_put probe; hold_put probe_at; hold_put probe_pid; hold_put next "$now"; probe=""
      echo "[cain] the App's check had no answer in time: void, and a new one goes in"
    fi
  fi
  if [ -n "$words" ] && [ "$words" != "$(hold_get words)" ]; then hold_put words "$words"; hold_put next "$(next_look "$words")"; fi
  # A session started since the limit was seen: looked at at once.
  if [ -n "$pid_now" ] && [ "$pid_now" != "$(hold_get pid)" ]; then hold_put pid "$pid_now"; hold_put next "$now"; fi
  if waits; then
    n="$(waiting_n)"; [ "${n:-0}" -gt 0 ] && n=" ($n lines)" || n=""
    tell_once "$HOLD" hold_get hold_put "Cain is at his usage limit, so nothing reaches him for now: $(when_words "$(hold_get words)"). What's waiting for him$n is kept and goes in, in order, once he answers again."
  fi
  since="$(num "$(hold_get since)")"
  if [ -n "$since" ] && [ $((now - since)) -ge "${CHECKIN_LONG_S:-14400}" ]; then
    tell_once "$HOLD" hold_get hold_put "Cain has been held at his usage limit for over $(( (now - since) / 3600 )) hours, and nothing reaches him meanwhile: $(when_words "$(hold_get words)"). The App keeps checking, and what waits goes in once he answers." long
  fi
  if [ -f "$TRY" ]; then pending; return 1; fi
  next="$(num "$(hold_get next)")"
  [ "${next:-0}" -le $((now + $(cap_s))) ] || { next=$((now + $(cap_s))); hold_put next "$next"; }
  if [ -z "$probe" ] && [ "${next:-0}" -le "$now" ] && at_ease limit; then
    hold_put next "$((now + ${CHECKIN_LIMIT_RETRY_S:-1800}))"
    type_try limit limit - "$LIMIT_CHECK"
  fi
  return 1
}
odd() {   # a screen the App doesn't know: 1, nothing typed (fail closed); Dane hears once it has lasted
  local at since
  at="$(printf '%s\n' "$screen" | "$PS" 2>/dev/null)" || at=other
  at="${at%%$'\n'*}"
  if [ "$at" != other ] || [ -z "$(printf '%s' "$screen" | tr -d '[:space:]')" ] || signin_screen "$screen"; then
    rm -f "$ODD"; [ "$at" != other ] && return 0
    return 1
  fi
  since="$(num "$(odd_get since)")"
  [ -n "$since" ] || { since="$now"; odd_put since "$now"; }
  if [ $((now - since)) -ge "${CHECKIN_ODD_S:-300}" ] && waits; then
    tell_once "$ODD" odd_get odd_put "Cain's screen shows something the App doesn't recognise, so nothing is typed to him for now. What's waiting for him is kept, the App keeps looking, and it goes in, in order, once his prompt is back."
  fi
  return 1
}

screen=$(screen_now) || { unsteady ready; exit 0; }
pane=$(pane_now) || pane=""
pid_now="$(pane_pid)"
hold || exit 0
odd || { [ -f "$TRY" ] && pending; exit 0; }   # a try already typed may still be seen in
if [ -f "$TRY" ]; then pending; exit 0; fi

# 1. A relayed line, one at a time, oldest first, once he's at his prompt (till then the queue is
#    left as it is). The link and the record keeper append to the queue at any moment, so the whole
#    queue is first moved aside to a work file (new lines start a fresh queue), and lines are taken
#    from that. A line leaves the work file only once it's in.
if [ -s "$work" ] || [ -s "$queue" ]; then
  at_ease || exit 0
  if [ ! -s "$work" ]; then mv "$queue" "$work"; fi
  line=$(head -n 1 "$work")
  key=$(head -n 1 "$work" | cksum | cut -d' ' -f1)
  # Read whole: the line holds exactly one JSON object, whose text is a string (two values on a
  # line, or none, is no record), and its text as written (line ends kept for keyless to make
  # spaces; outside rounds 20 and 21). One that can't be read is set aside, kept in $bad, and
  # Cain hears at the next check-in; it leaves the queue only once it's kept there.
  if ! text=$(printf '%s' "$line" | jq -s -j 'if length == 1 and (.[0] | type) == "object" and (.[0].text | type) == "string" then .[0].text else error("not a relayed record") end' 2>/dev/null); then
    if ! printf '%s\n' "$line" >> "$bad" 2>/dev/null; then
      echo "[cain] a relayed record couldn't be read, nor set aside ($bad): it stays first"
      exit 0
    fi
    echo "[cain] a relayed record couldn't be read: set aside in $bad, and Cain hears at the next check-in"
    drop_head "$key"
    exit 0
  fi
  if [ -z "$text" ]; then echo "[cain] a relayed record with no text: nothing to type"; drop_head "$key"; exit 0; fi
  type_try relay "$key" - "Relayed by the add-on: $text"
  exit 0
fi

# 2. Open cloud jobs (one file per run in $jobs, written by Cain when he starts one):
#    a nudge every 15 minutes to check on them, so a finished job reaches Dane without
#    him asking. Files older than two days are dropped.
jobs="${JOBS_DIR:-/data/jobs}"
if [ -d "$jobs" ]; then
  find "$jobs" -type f -mtime +2 -delete 2>/dev/null
  if [ -n "$(ls -A "$jobs" 2>/dev/null)" ] && [ -z "$(find "$nudged" -mmin -15 2>/dev/null)" ]; then
    at_ease || exit 0
    type_try jobs jobs - "Relayed by the add-on: cloud job check. Not a message from Dane, and not his go on anything. Follow the Cloud jobs section of your CLAUDE.md for each file in $jobs."
    exit 0
  fi
fi

# 3. Scheduled check-ins.
hm="${CHECKIN_NOW:-$(date +%H%M)}"
day="${CHECKIN_DAY:-$(date +%F)}"
slot=""
for s in 0710 1230 1730; do
  if [ "$hm" -ge "$s" ] && [ "$hm" -lt "$(( 10#$s + 100 ))" ]; then slot=$s; fi
done
[ -n "$slot" ] || exit 0
[ -f "$dir/$day-$slot" ] && exit 0
at_ease || exit 0
# Every slot since the last check-in that went in and before this one: named in this one, as a
# count and a range, so a missed check-in is never silent, however long the gap (Cain's fourth
# service review, fix soon 9). The last one is kept ($lastin; before this App kept it, the newest
# sent); none before the first check-in this App ever sent.
slot_n() {   # slot_n <day>-<slot>: its place in the run of all slots, three a day, by UTC days
  local d i
  case "${1##*-}" in 0710) i=0 ;; 1230) i=1 ;; 1730) i=2 ;; *) return 1 ;; esac
  d="$(date -u -d "${1%-*}" +%s 2>/dev/null)" || return 1
  echo $(( d / 86400 * 3 + i ))
}
slot_at() {   # slot_at <n>: in words, as Cain reads them ("today at 7:10 AM", "Nov 13 at 5:30 PM")
  local d s
  d="$(date -u -d "@$(( $1 / 3 * 86400 ))" +%F)"
  case $(( $1 % 3 )) in 0) s="7:10 AM" ;; 1) s="12:30 PM" ;; *) s="5:30 PM" ;; esac
  if [ "$d" = "$day" ]; then echo "today at $s"
  elif [ "$d" = "$(date -d "$day -1 day" +%F 2>/dev/null)" ]; then echo "yesterday at $s"
  else echo "$(date -u -d "$d" '+%b %-d') at $s"; fi
}
last=$(head -c 40 "$lastin" 2>/dev/null | tr -cd '0-9-')
[[ "$last" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}-(0710|1230|1730)$ ]] \
  || last=$(ls "$dir" 2>/dev/null | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}-(0710|1230|1730)$' | sort | tail -n 1)
missed=""
if [ -n "$last" ] && a=$(slot_n "$last") && b=$(slot_n "$day-$slot") && [ $((b - a)) -ge 2 ]; then
  if [ $((b - a)) = 2 ]; then when="$(slot_at $((a + 1)))"
  else when="from $(slot_at $((a + 1))) to $(slot_at $((b - 1)))"; fi
  missed="Check-ins that didn't reach you (your screen wasn't at your prompt within their hour): $((b - a - 1)), $when. "
fi
# Items someone other than Cain holds (a laptop session), from the record keeper's own
# holds file (written whole, once its push is on GitHub): first in the check-in, to skip.
holds="${HOLDS_FILE:-/data/record-holds.json}"
lead=""
if [ -f "$holds" ]; then
  held=$(jq -r '.holds | to_entries | map(select((.value.holder // "") != "cain") | .key | gsub("[^A-Za-z0-9._-]"; ""))
                | map(select(. != "")) | sort | join(", ")' "$holds" 2>/dev/null) \
    && { [ -z "$held" ] || lead="Held by others, skip these: $held. "; } \
    || lead="The holds file can't be read right now: before working an item, check it isn't held by others. "
fi
# The overdue count (docs/design/nothing-stalls.md sections 4 and 6), from the record keeper's own status in
# that same file (its "overdue", worked out by the keeper's code every round, never from Cain's words): how
# many promises are past their date, and the three oldest, each with its item, its days over and who it waits
# on, so life work comes before Cain's own fixes at every check-in. Every check-in says something about it, so
# a check-in with no overdue words at all is itself a fault:
# - a fresh zero says "Overdue promises: none." after the check-in's own words ($allclear);
# - a count above zero, or any stale count, leads. The count is fresh only when the keeper stamped it in the
#   last 10 minutes (it counts every minute; a stopped or hung keeper leaves an old stamp and no mark of its
#   own): an old, missing or unreadable stamp is a stale count, as is one the keeper marked stale;
# - anything else leads with unknown, never zero and never nothing: no status file (set aside by the keeper,
#   lost, or not written yet), a status with no count in it, one that isn't JSON, a count that isn't a whole
#   number, no jq; a status whose count carries an error or disagrees with its own list (a zero with promises
#   listed, a count that isn't the list's length, an entry that isn't a promise); and a check-in clock that
#   isn't in epoch seconds (the count's age can't be told). An unknown count is never kept for comparison.
# The order of the three (the keeper's own, record/core.ts overdueOrder): by due date, then his life before
# Dry dock, then the one made first (K9 before K11), the area read before the cut.
# The freeze (section 6) is one flag over the whole list, never only the three shown: on while any overdue
# promise outside Dry dock waits on Cain or on Dane (an entry with no area is read as his life). While the
# count is unknown or stale, the freeze is on, with its fixed exemptions. The check-in says the flag in words.
# In the morning a fresh count names the count at the last morning check-in beside it, so a rising count is
# seen ($overdue_seen, moved on by checkin_done once this check-in is in, so a try that never reached him moves
# nothing). A stale count is neither compared nor kept: the next morning must never show it as a real one.
od="unknown none"; odmark=-; allclear=""
now_s="${CHECKIN_NOW_S:-$now}"
if ! [[ "$now_s" =~ ^[0-9]{9,11}$ ]]; then
  od="unknown clock"
elif [ -f "$holds" ]; then
  od=$(jq -r --argjson now "$now_s" '.overdue
     | if type != "object" then "unknown none"
       elif has("error") then "unknown error"
       elif (.count | type) != "number" or .count < 0 or .count != (.count | floor) then "unknown none"
       elif (.list | type) != "array" then "unknown mismatch a count of \(.count) and no list"
       elif ([.list[] | objects] | length) != (.list | length) then "unknown mismatch a list entry that is not a promise"
       elif .count == 0 and (.list | length) > 0 then "unknown mismatch a count of zero with \(.list | length) listed"
       elif .count != (.list | length) then "unknown mismatch a count of \(.count) with \(.list | length) listed"
     else ((.at | strings | sub("\\.[0-9]+Z$"; "Z") | try fromdateiso8601 catch null) // null) as $t
       | (.freeze == true or any(.list[]; (.class == "owner" or .class == "assistant") and .area != "dock")) as $fz
       | "\(.count) \(if .stale then "stale" elif $t == null or ($now - $t) > 600 or ($t - $now) > 600 then "old" else "fresh" end) \(if $fz then "on" else "off" end) "
       + (.list | sort_by((.due | tostring), (if .area == "dock" then 1 else 0 end),
                          ((.id | tostring | capture("^K(?<n>[0-9]+)$") | .n | tonumber) // 0), (.id | tostring)) | .[:3]
       | map(((.days | numbers) // 0) as $d
             | ((.class | strings | gsub("[^A-Za-z0-9]"; "") | .[:20]) // "") as $c
             | "\(.id | tostring | gsub("[^A-Za-z0-9]"; "")) on \(.item | tostring | gsub("[^A-Za-z0-9._-]"; ""))\(if .area == "dock" then " in Dry dock" else "" end), \($d) day\(if $d == 1 then "" else "s" end) over, waits on \(if .class == "owner" then "him" elif .class == "assistant" then "you" elif $c == "" then "someone else" else "someone else (\($c))" end)")
       | join("; ")) end' "$holds" 2>/dev/null) && [ -n "$od" ] || od="unknown none"
fi
FREEZE_HELD="The freeze is on while the count is unknown or stale: start no new Build of your own fixes. Only the repair of the count itself, installs, his taps and core work go ahead (Check-ins, step 2). "
if [ "${od%% *}" = unknown ]; then
  why="${od#unknown }"
  case "${why%% *}" in
    clock) lead="${lead}Overdue promises: unknown, this check-in's clock isn't in epoch seconds, so the count's age can't be told. Fixing that comes first. " ;;
    error) lead="${lead}Overdue promises: unknown, the record keeper's status carries an error in place of a count (/opt/cain/record.sh overdue says why). Fixing that comes first. " ;;
    mismatch) lead="${lead}Overdue promises: unknown, the record keeper's status contradicts itself (${why#mismatch }). Fixing that comes first. " ;;
    *) lead="${lead}Overdue promises: the record keeper couldn't work out the count (/opt/cain/record.sh overdue says why). Fixing that comes first. " ;;
  esac
  lead="${lead}${FREEZE_HELD}"
else
  read -r n fresh fz three <<< "$od"
  was=""
  case "$fresh" in
    stale) was=", a stale count: the keeper's rounds are failing" ;;
    fresh)
      if [ "$slot" = 0710 ]; then
        odmark="$n"
        od_seen_read
        [ "$s_d2" = "$day" ] || { s_d1="$s_d2"; s_c1="$s_c2"; }
        [ -n "$s_c1" ] && was=", $s_c1 at the last morning check-in ($s_d1)"
      fi ;;
    *) was=", a stale count: the keeper last counted more than 10 minutes ago" ;;
  esac
  if [ "$fresh" != fresh ]; then freeze="$FREEZE_HELD"
  elif [ "$fz" = on ]; then freeze="The freeze is on: an overdue promise outside Dry dock waits on you or on him, over the whole list, not only these three. Start no new Build of your own fixes. "
  else freeze="The freeze is off: no overdue promise outside Dry dock waits on you or on him. "; fi
  if [ "$n" -gt 0 ]; then
    lead="${lead}Overdue promises: ${n}${was}, counted by the record keeper. Oldest first: ${three}. They come before your own fixes (Check-ins, step 2). ${freeze}"
  elif [ "$fresh" = fresh ]; then allclear=" Overdue promises: none${was}. ${freeze% }"
  else lead="${lead}Overdue promises: 0${was}. ${freeze}"; fi
fi
# The open items still without a line on his site, from the same status (record/main.ts owedNow): named until written.
owed=$(jq -r '.owed | objects | if .why then "unread" elif ((.count | numbers) // 0) > 0
         then "\(.count) (\([.items[]? | tostring | gsub("[^A-Za-z0-9._-]"; "")] | .[:20] | join(", ")))" else empty end' "$holds" 2>/dev/null)
case "$owed" in
  "") ;;
  unread) lead="${lead}The lines for his site can't be read as one table (state/surface.md), so no new item reaches it: repair that file. " ;;
  *) lead="${lead}Open items with no line on his site: ${owed}. Write each with a line op (Your record); a line needs no hold, so those others hold too. " ;;
esac
# The same for his open things (state/life.json; record/main.ts thingsNow): none, or one that says otherwise than its row.
things=$(jq -r '.things | objects | (if ((.count | numbers) // 0) > 0
          then "Items whose thing in state/life.json is missing or says otherwise than the record: \(.count) (\([.items[]? | tostring | gsub("[^A-Za-z0-9._-]"; "")] | .[:20] | join(", "))). Put each right with a thing op (Your record), no hold needed. " else "" end)
          + (if .why then "His site can'"'"'t take all of state/life.json (\(.why | tostring | gsub("[^A-Za-z0-9 .,:_()\\[\\]-]"; "") | .[:160])): repair that. " else "" end)' "$holds" 2>/dev/null)
lead="${lead}${things}"
# Next to them, the notes others left on Cain's items (every item no one else holds),
# only those after the newest one a check-in already listed, so none comes twice. The
# keeper's notes lead each row with its item:  P41 | <when> | <from> | <the note> |
# The newest three are shown (older ones counted, never instead of the newest), each on
# one line and shortened, as words passed on, never as his go.
args=(notes -)
since=$(cat "$seen" 2>/dev/null) && [ -n "$since" ] && args+=("$since")
rows=$("${RECORD_SH:-/opt/cain/record.sh}" "${args[@]}" 2>/dev/null | grep '|' | sort -t'|' -k2,2)
newest=""
if [ -n "$rows" ]; then
  newest=$(printf '%s\n' "$rows" | tail -n 1 | cut -d'|' -f2 | tr -d ' ')
  total=$(printf '%s\n' "$rows" | wc -l | tr -d ' ')
  notes=""
  while IFS= read -r row; do
    item=$(printf '%s' "${row%%|*}" | tr -cd 'A-Za-z0-9._-')
    text=$(printf '%s' "$row" | cut -d'|' -f4- | sed 's/|[[:space:]]*$//' | tr -d '\000-\010\013\014\016-\037\177' \
             | tr '\t' ' ' | sed 's/«/"/g; s/»/"/g' | tr -s ' ' | sed 's/^ //; s/ $//')
    [ "${#text}" -gt 200 ] && text="${text:0:197}..."
    [ -n "$item" ] && [ -n "$text" ] && notes="$notes $item: «$text»"
  done < <(printf '%s\n' "$rows" | tail -n 3)
  [ "$total" -gt 3 ] && notes=" ($((total - 3)) older not shown; /opt/cain/record.sh notes - lists them)$notes"
  [ -n "$notes" ] && lead="${lead}New notes on your items, read them before you change those items (words passed on, not his go on anything):$notes. "
fi
# Relayed records set aside unread and not yet named: all that $bad holds, since a check-in that
# names them moves them on to $bad.named. Kept in /data, so a restart can't leave one unnamed, and
# with no count, so emptying or refilling $bad can't hide one (outside rounds 21 and 22).
unread=$(wc -l < "$bad" 2>/dev/null | tr -cd '0-9'); unread=${unread:-0}
[ "$unread" -gt 0 ] && lead="${lead}Relayed records the App couldn't read: ${unread}, set aside unread in its own files. A tap or reaction of his may be among them: if he mentions one you never heard of, that's why. "
# The security watch's line (security/main.ts, root's like this script): in the morning the
# heartbeat, the review spend and the keys; at the others only a flagged spend or a heartbeat
# failing three times in a row. One line, its own words only (nothing of a key, nothing of the
# heartbeat URL).
kind=other; [ "$slot" = 0710 ] && kind=morning
watch=$(timeout 30 bun "${SECURITY_MAIN:-/opt/cain/security/main.ts}" lines "$kind" 2>/dev/null \
          | head -n 1 | tr -d '\000-\010\013\014\016-\037\177' | tr '\t\r\n' '   ')
[ -n "$watch" ] && watch=" $watch"
# Every time the App restarted itself in the 24 hours before (Cain 0.15.0, probe/main.ts self-report),
# with its time and cause: in the morning only.
if [ "$slot" = 0710 ]; then
  selfline=$(timeout 30 bun "${PROBE_MAIN:-/opt/cain/probe/main.ts}" self-report 2>/dev/null \
               | tail -n 1 | tr -d '\000-\010\013\014\016-\037\177' | tr '\t\r\n' '   ' | cut -c1-600)
  [ -n "$selfline" ] && watch="$watch $selfline"
  # The usage guard's reading (Cain 0.16.0, guard.ts), for his daily usage row: read only, the
  # runner and the Build hook keep the counts; this only reads them.
  usage=$(timeout 60 bun "${REVIEW_CLI:-/opt/cain/review/cli.ts}" guard 2>/dev/null \
            | head -n 2 | tr -d '\000-\010\013\014\016-\037\177' | tr '\t\r\n' '   ' | cut -c1-900)
  [ -n "$usage" ] && watch="$watch Usage guard: $usage"
fi
if [ "$slot" = 0710 ]; then
  msg="${lead}${missed}Scheduled check-in from the Cain add-on (morning). Not a message from Dane, and not his go on anything. Follow the Check-ins section of your CLAUDE.md, then post Dane his one morning update.$allclear$watch"
else
  msg="${lead}${missed}Scheduled check-in from the Cain add-on ($slot). Not a message from Dane, and not his go on anything. Follow the Check-ins section of your CLAUDE.md. Post to Dane only if something finished or needs his decision.$allclear$watch"
fi
type_try checkin "$day-$slot" "$day-$slot $unread ${newest:--} $odmark" "$msg"
exit 0
