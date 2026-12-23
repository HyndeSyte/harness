#!/bin/bash
# (0.35.8) His screen, from standard input, with Claude Code's renewal notice taken out ("Your login expires in 3 days
# · run /login to renew", "expires today", "expires soon"): it is no sign-out, though it says "run /login". The run
# script's screen state and watch.sh's odd-screen alarm read what is left. Claude Code wraps its own lines, so the
# notice is found across line ends and its box's borders (│): between any two of its words, and inside a word too.
# The whole screen is read at once (sed -z: no NUL in a screen), so a notice that starts on one line and ends on
# the next goes whole. Only the words from "login expires" to "renew" go, nothing else of the screen.
# Never throws the screen away: when the filter fails, the screen comes out as it went in, and this exits 3 (its
# callers fall back to the screen as it is on any failure, this script missing included).
set -uo pipefail
screen="$(cat; printf x)"; screen="${screen%x}"
# Between two words: blanks, line ends and borders. Inside a word: at most one line end, with its blanks and borders.
gap='[[:space:]│]+'
cut='([[:space:]│]*\n[[:space:]│]*)?'
word() {
  local w="$1" i out=""
  for (( i = 0; i < ${#w}; i++ )); do out+="${w:i:1}"; (( i + 1 < ${#w} )) && out+="$cut"; done
  printf '%s' "$out"
}
# "expires" to "run": its time ("in 3 days ·", "today ·"), never past a slash, and short.
re="$(word login)${gap}$(word expires)[^/]{0,80}$(word run)${gap}$(word /login)${gap}$(word to)${gap}$(word renew)"
if out="$(printf '%s' "$screen" | sed -z -E "s#${re}##Ig" && printf x)"; then printf '%s' "${out%x}"; exit 0; fi
printf '%s' "$screen"
exit 3
