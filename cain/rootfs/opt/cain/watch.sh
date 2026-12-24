#!/bin/bash
# The App's watchdog over what it types into Cain's session: root's, outside his session, so it
# tells Dane even when his session is what failed (Cain's fourth service review, must-fix 2). The
# run script runs it every 10 seconds while his session runs, bounded by a timeout. It reads his
# screen as checkin.sh does, and raises one alarm (notice.sh tell stalled: his bot, from root's own
# token, and Home Assistant's push to his phone as the fallback), once a stretch, when
#   - something waits to go in (a relayed line, a try of the App's not yet known to be in, a
#     check-in within its hour) and nothing has gone in for 30 minutes in which his screen was
#     neither at work nor showing a question (unstick.sh's), or for 2 hours in all; or
#   - his input box has held a draft that isn't the App's own try, unchanged, or his screen has
#     been one the App doesn't know, for 30 minutes on end; the way out (unstick.sh) saves and
#     clears it at 15;
#   - his screen has waited at a sign-in (a login menu, a code to paste) for 30 minutes on end and
#     no sign-in alarm went out for it (the probe's, marked by notice.sh, 0.27.2): notice.sh
#     tell signin, with the way to sign in, unless his sign-in file holds a good sign-in (0.35.11,
#     c1/signin-facts.ts state): then stalled, saying what his screen shows; never a fresh start
#     for it (outside round 24).
# It comes down, with a line saying so (notice.sh clear delivered), once nothing is stuck and
# something has gone in since, or nothing waits. Its state is root's, in $WATCH_DIR, for this
# container. Prints nothing; always exits 0.
set -u
OPT="${WATCH_OPT:-/opt/cain}"
DIR="${WATCH_DIR:-/run/cain/watch}"
QUEUE="${RELAY_QUEUE:-/data/relay.queue}"
CHECKINS="${CHECKIN_DIR:-/data/checkins}"
DELIVERED="${CHECKIN_DELIVERED:-/data/checkin.delivered}"
ALERTED="${WATCH_ALERTED:-/data/alerted-login}"   # the probe's sign-in alarm reached his bot or Home Assistant (notice.sh sets it, 0.27.2)
IDLE_S="${WATCH_IDLE_S:-1800}"; ALL_S="${WATCH_ALL_S:-7200}"; ODD_S="${WATCH_ODD_S:-1800}"; STEP_S="${WATCH_STEP_S:-60}"
now="${WATCH_NOW:-$(date +%s)}"
export TZ="${CHECKIN_TZ:-America/New_York}"
PS="${PROMPT_STATE:-$OPT/prompt-state.sh}"
. "${TYPING_SH:-$OPT/typing.sh}" || { echo "[cain] no typing.sh: the watchdog doesn't run" >&2; exit 0; }
say() { echo "[cain] $*" >&2; }
num() { head -n 1 "$DIR/$1" 2>/dev/null | tr -cd '0-9'; }
keep() { printf '%s\n' "$2" > "$DIR/.$1" 2>/dev/null && mv -f "$DIR/.$1" "$DIR/$1" 2>/dev/null; }
mkdir -p "$DIR" 2>/dev/null || { say "no place for the watchdog's state ($DIR)"; exit 0; }

screen="$(screen_now)" || screen=""
at="$(printf '%s\n' "$screen" | "$PS" 2>/dev/null)" || at=other
busy=""
if [ "$at" = ready ] && printf '%s\n' "$screen" | awk 'NF' | tail -n 12 | grep -qi 'esc to interrupt'; then busy=1; fi

# Something to go in: a relayed line, a try not yet known in, or a check-in within its hour.
waiting=""
if [ -s "$QUEUE" ] || [ -s "$QUEUE.work" ] || [ -f "$TRY" ]; then waiting=1; fi
hm="${WATCH_HM:-$(date +%H%M)}"; day="${WATCH_DAY:-$(date +%F)}"
for s in 0710 1230 1730; do
  if [ "$hm" -ge "$s" ] && [ "$hm" -lt "$(( 10#$s + 100 ))" ] && [ ! -f "$CHECKINS/$day-$s" ]; then waiting=1; fi
done
last_in="$(head -n 1 "$DELIVERED" 2>/dev/null | tr -cd '0-9')"; last_in="${last_in:-0}"
prev="$(num tick)"; keep tick "$now"
step=0
if [ -n "$prev" ] && [ "$now" -ge "$prev" ]; then step=$((now - prev)); [ "$step" -le "$STEP_S" ] || step="$STEP_S"; fi

since="$(num since)"; idle="$(num idle)"
if [ -n "$waiting" ]; then
  if [ -z "$since" ] || [ "$last_in" -gt "$since" ]; then since="$now"; idle=0   # a fresh stretch
  elif [ -z "$busy" ] && [ "$at" != dialog ]; then idle=$(( ${idle:-0} + step )); fi
  keep since "$since"; keep idle "$idle"
else
  rm -f "$DIR/since" "$DIR/idle"; since=""; idle=0
fi

# A draft that isn't the App's own try (unchanged), a screen the App doesn't know, or a sign-in.
odd=""
if [ "$at" = draft ]; then
  lines="$(printf '%s\n' "$screen" | PROMPT_DRAFT_TEXT=1 "$PS" 2>/dev/null | sed 1d)"
  rc=0; own_try "$lines" "$(width)" || rc=$?
  [ "$rc" != 2 ] || odd="draft $(printf '%s' "$lines" | cksum | cut -d' ' -f1)"
elif [ "$at" = other ] && [ -n "$(printf '%s' "$screen" | tr -d '[:space:]')" ]; then
  # (0.35.8) Claude Code's renewal notice, wrapped or not, is no sign-in: taken out first (renewal-drop.sh), and the
  # screen read whole if that fails or takes over 2 seconds; not run on a screen with neither "expires" nor "renew".
  # Its line ends stay, so the window is the screen's own last 16 lines that aren't blank, a line emptied of the
  # notice included (the awk keeps a line of the filtered screen where the screen's own line isn't blank).
  # (Round 2, 1) The two words are looked for across line ends and box borders, inside a word too, as the filter
  # looks for the notice (grep -z: the whole screen is one record). (Round 2, 7) A filter cut off says so in the log.
  signs="$screen"
  wrap='([[:space:]]|│)*'
  if grep -Ezqi -- "e${wrap}x${wrap}p${wrap}i${wrap}r${wrap}e${wrap}s|r${wrap}e${wrap}n${wrap}e${wrap}w" <<< "$screen"; then
    drop=0; signs="$(timeout 2 "$OPT/renewal-drop.sh" <<< "$screen" 2>/dev/null && printf x)" || drop=$?
    if [ "$drop" = 0 ]; then signs="${signs%x}"; signs="${signs%$'\n'}"
    else
      [ "$drop" != 124 ] || say "the renewal notice's filter (renewal-drop.sh) ran past 2 seconds: the odd-screen check reads his screen whole"
      signs="$screen"
    fi
  fi
  if awk 'NR == FNR { keep[FNR] = NF; next } keep[FNR]' <(printf '%s\n' "$screen") <(printf '%s\n' "$signs") | tail -n 16 | sed 's/^[[:space:]│]*//' \
       | grep -Eqi '^(paste code here|select login method|do you trust the files|choose the text style)|run /login|not logged in|invalid api key|token has expired|login expired'; then
    [ -f "$ALERTED" ] || odd=signin
  else
    odd=other
  fi
fi
odd_since=""
if [ -n "$odd" ]; then
  if [ "$(cut -d' ' -f2- "$DIR/odd" 2>/dev/null)" = "$odd" ]; then odd_since="$(head -n 1 "$DIR/odd" 2>/dev/null | cut -d" " -f1 | tr -cd "0-9")"; fi
  [ -n "$odd_since" ] && [ "$now" -ge "$odd_since" ] || { odd_since="$now"; keep odd "$now $odd"; }
else
  rm -f "$DIR/odd"
fi

cause=""; kind=stalled
if [ -n "$odd_since" ] && [ "$odd" = signin ] && [ $((now - odd_since)) -ge "$ODD_S" ]; then
  kind=signin; cause="for $(( (now - odd_since) / 60 )) minutes"
  # (0.35.11) His screen's words alone never call him signed out: a /login left open looks the same. His session's own
  # sign-in file is asked, as him, once a stretch: "ok" is no sign-out, "out" (no file there included) is one. A file that
  # can't be read (empty, cut short, no answer) keeps the steps, and the alarm says so. In the old way (no user of his) it
  # is never read as root: the words stand, for no other alarm tells of it there.
  if [ -z "$(num told)" ] && [ -n "${CAIN_AS:-}" ]; then
    case "$(timeout -k 2 10 $CAIN_AS bun "$OPT/c1/signin-facts.ts" state /data/cain/.claude 2>/dev/null)" in
      ok) kind=stalled; cause="his screen has shown a sign-in $cause, though his sign-in file doesn't say he is signed out" ;;
      out) ;;
      *) cause="$cause, and his saved sign-in couldn't be read" ;;
    esac
  fi
elif [ -n "$waiting" ] && { [ "$idle" -ge "$IDLE_S" ] || [ $((now - since)) -ge "$ALL_S" ]; }; then
  cause="nothing has gone in for $(( (now - since) / 60 )) minutes"
elif [ -n "$odd_since" ] && [ $((now - odd_since)) -ge "$ODD_S" ]; then
  case "$odd" in draft*) cause="a draft has sat in his input box for $(( (now - odd_since) / 60 )) minutes" ;;
    *) cause="his screen has shown something the App doesn't know for $(( (now - odd_since) / 60 )) minutes" ;; esac
fi
told="$(num told)"
alarm() { NOTICE_LOCK_S=5 timeout -k 2 40 "$OPT/notice.sh" "$@" >&2; }
if [ -n "$cause" ]; then
  # Once a stretch: notice.sh sends its repeats itself; one that couldn't be raised (its lock
  # busy, a write failed) is raised again at the next run.
  if [ -z "$told" ]; then
    rc=0; alarm tell "$kind" "$cause" || rc=$?
    if [ "$rc" -le 1 ]; then keep told "$now"; say "Dane is told that what the App types doesn't go in: $cause"; fi
  fi
elif [ -n "$told" ] && { [ "$last_in" -gt "$told" ] || [ -z "$waiting" ]; } && [ -z "$odd_since" ]; then
  rc=0; alarm clear delivered || rc=$?
  if [ "$rc" -le 1 ]; then rm -f "$DIR/told"; say "What the App types goes in again: the alarm comes down"; fi
fi
exit 0
