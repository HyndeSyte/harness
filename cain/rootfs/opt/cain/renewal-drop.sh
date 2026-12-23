#!/bin/bash
# (0.35.8) His screen, from standard input, with Claude Code's renewal notice taken out ("Your login expires in 3 days
# · run /login to renew", "expires today", "expires soon"): it is no sign-out, though it says "run /login". The run
# script's screen state and watch.sh's odd-screen alarm read what is left. Claude Code wraps its own lines, so the
# notice is found across line ends and its box's borders (│): between any two of its words, and inside a word too.
# The whole screen is read at once (sed -z: no NUL in a screen), so a notice that starts on one line and ends on
# the next goes whole. Only the words from "login expires" to "renew" go, nothing else of the screen, and (round 1, 4)
# each line end inside them stays, so the screen keeps its count of lines and a window of its last lines reaches no
# further back than it did on the screen as it was.
# Never throws the screen away: when the filter fails, the screen comes out as it went in, and this exits 3; a screen
# that couldn't be read whole gives nothing and exits 3 (its callers fall back to the screen as it is on any failure,
# this script missing or out of time included).
# (Round 2, 7) Only the screen's last 40 lines are filtered (KEEP): its callers read no further back than its last 16
# lines, so the rest goes out as it came in, and a long screen costs the filter no more than a short one.
set -uo pipefail
KEEP=40
screen="$(cat && printf x)" || exit 3
screen="${screen%x}"
# The screen above its last KEEP lines (GNU head and tail split a stream exactly, a last line with no line end included),
# and the rest, the part filtered. A split that fails, or that isn't the screen's own start, gives the screen whole.
top="$(printf '%s' "$screen" | head -n "-$KEEP" && printf x)" || { printf '%s' "$screen"; exit 3; }
top="${top%x}"
[ "${screen:0:${#top}}" = "$top" ] || { printf '%s' "$screen"; exit 3; }
low="${screen:${#top}}"
# The marks the filter puts around a notice before it empties it: a part that holds either already is read as it is.
A=$'\x01' B=$'\x02'
case "$low" in *"$A"*|*"$B"*) printf '%s' "$screen"; exit 3 ;; esac
# Between two words: blanks, line ends and borders. Inside a word: at most one line end, with its blanks and borders.
gap='[[:space:]│]+'
cut='([[:space:]│]*\n[[:space:]│]*)?'
word() {
  local w="$1" i out=""
  for (( i = 0; i < ${#w}; i++ )); do out+="${w:i:1}"; (( i + 1 < ${#w} )) && out+="$cut"; done
  printf '%s' "$out"
}
# (Round 1, 2) "expires" to "run": its time and nothing else, so no other line can be taken in with it. Only words of
# a time ("in 3 days", "today", "in an hour"), its separators (· • - , . :), blanks, line ends and borders.
t=""
for w in in a an less than today tonight tomorrow soon day days hour hours minute minutes week weeks; do t+="${t:+|}$(word "$w")"; done
span="([0-9]+|${t}|·|•|[-,.:]|[[:space:]]|│)*"
re="$(word login)${gap}$(word expires)${span}$(word run)${gap}$(word /login)${gap}$(word to)${gap}$(word renew)"
# Each notice is marked, then emptied of all but its line ends, one character at a time, then the marks go.
if out="$(printf '%s' "$low" | sed -z -E "s#${re}#${A}&${B}#Ig; :a; s#(${A}\n*)[^\n${B}]#\1#; ta; s#[${A}${B}]##g" && printf x)"; then
  printf '%s%s' "$top" "${out%x}"; exit 0
fi
printf '%s' "$screen"
exit 3
