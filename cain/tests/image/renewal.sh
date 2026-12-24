#!/bin/bash
# (Cain 0.35.8) Claude Code's renewal notice, through renewal-drop.sh as the App ships it: with the image's own perl
# and locale when c1.sh runs it in the image (LANG and LC_ALL C.UTF-8, as the run script sets them), and on the
# runner by cain/tests/renewal-notice.test.ts. Each notice shape goes, a wrap anywhere in it included, and a
# sign-out on the same screen stays. Usage: renewal.sh [the folder holding renewal-drop.sh]
set -uo pipefail
OPT="${1:-/opt/cain}"
drop="$OPT/renewal-drop.sh"
fail=0; n=0
SIGNOUT='run /login|token has expired|authentication_error|invalid api key|not logged in'
check() {   # check <want: kept|gone> <screen>
  local out rc=0
  out="$("$drop" <<< "$2")" || rc=$?
  n=$((n + 1))
  if [ "$rc" != 0 ]; then echo "FAIL ($rc): $2" >&2; fail=1; return; fi
  if printf '%s\n' "$out" | grep -Eqi "$SIGNOUT"; then got=kept; else got=gone; fi
  [ "$got" = "$1" ] || { echo "FAIL: wanted the sign-out $1, it is $got: $(printf '%q' "$2") -> $(printf '%q' "$out")" >&2; fail=1; }
  case "$2" in *"earlier output"*) printf '%s\n' "$out" | grep -q 'earlier output' || { echo "FAIL: the rest of the screen went: $(printf '%q' "$2")" >&2; fail=1; } ;; esac
}
for t in "in 3 days" "in 1 day" today soon; do
  check gone "some earlier output
Your login expires $t · run /login to renew"
done
# Wrapped by Claude Code: between any two words, inside "login expires", inside "renew", and in a box's borders.
check gone $'some earlier output\nYour login\n  expires in 3 days · run /login to renew'
check gone $'some earlier output\nYour login ex\n  pires in 3 days · run /login to renew'
check gone $'some earlier output\nYour login expires in 3 days ·\n  run /login to renew'
check gone $'some earlier output\nYour login expires in 3 days · run /login\n  to renew'
check gone $'some earlier output\nYour login expires in 3 days · run /login to\n  renew'
check gone $'some earlier output\nYour login expires in 3 days · run /login to re\n  new'
check gone $'some earlier output\n│ Your login expires today · run /lo │\n│ gin to renew                      │'
check gone $'some earlier output\n╭──────╮\n│ Your login │\n│ expires soon · run /login to ren │\n│ ew │\n╰──────╯'
check gone $'some earlier output\n  Your Login Expires In 3 Days · Run /login To Renew  '
# (Round 2, 1) Both "expires" and "renew" wrapped themselves.
check gone $'some earlier output\nYour login ex\npires today · run /login to re\nnew'
# A real sign-out stays, alone or beside the notice, before or after it.
check kept $'some earlier output\nNot logged in · Please run /login'
check kept $'some earlier output\nInvalid API key · Please run /login'
check kept $'some earlier output\nOAuth token has expired. Please obtain a new token or run /login'
check kept $'some earlier output\nYour login expires today · run /login to renew\nNot logged in · Please run /login'
check kept $'some earlier output\nNot logged in · Please run /login\nYour login expires in 3 days · run /login\n  to renew'
check kept $'some earlier output\nPlease run /login · API Error: 401 Invalid authentication credentials'
# Only the notice goes: "login expires" with no "run /login to renew" after it, or one too far from it, stays.
check kept $'some earlier output\nYour login expires in 3 days\nunrelated words\nmore words that run past it all and then some more words still going on and on\nrun /login to renew'
# (Round 1, 2) Between "expires" and "run" only a time goes: another message there keeps the whole of it.
check kept $'some earlier output\nYour login expires today / Invalid API key / run /login to renew'
check kept $'some earlier output\nYour login expires today · Invalid API key · run /login to renew'
check kept $'some earlier output\nYour login expires in 3 days\nNot logged in · Please run /login to renew'
check gone $'some earlier output\nYour login expires in an hour · run /login to renew'
# (Round 1, 4) The notice goes, its line ends stay: the screen keeps its count of lines.
lines() { local o; o="$("$drop" <<< "$1" && printf x)" || { echo "FAIL: $(printf '%q' "$1")" >&2; fail=1; return; }; printf '%s' "${o%x}" | wc -l; }
for s in $'a\nYour login expires today · run /login to renew\nb' $'a\n│ Your login │\n│ expires soon · run /login to ren │\n│ ew │\nb' \
         $'a\n  Your login ex\n  pires in 3 days ·\n  run /login\n  to re\n  new'; do
  n=$((n + 1))
  [ "$(lines "$s")" = "$(printf '%s\n' "$s" | wc -l)" ] || { echo "FAIL: the line count moved: $(printf '%q' "$s")" >&2; fail=1; }
done
# (0.35.11) The whole screen is read, however tall: a notice far above the last lines goes too, a sign-out there stays.
check gone "some earlier output
Your login expires today ·
  run /login to renew
$(seq 1 400)"
check gone "some earlier output
Your login expires today · run /login to renew$(printf '%200s' "" | tr ' ' '\n')end"
check kept "some earlier output
Not logged in · Please run /login
Your login expires today · run /login to renew
$(seq 1 400)"
[ "$fail" = 0 ] || exit 1
echo "renewal notice: $n screens, as the App reads them (perl $(perl -e 'print $^V'), LC_ALL=${LC_ALL:-unset})"
