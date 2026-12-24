#!/bin/bash
# (0.35.8) His screen, from standard input, with Claude Code's renewal notice taken out ("Your login expires in 3 days
# · run /login to renew", "expires today", "expires soon"): it is no sign-out, though it says "run /login". The run
# script's screen state and watch.sh's odd-screen alarm read what is left. Claude Code wraps its own lines, so the
# notice is found across line ends and its box's borders (│): between any two of its words, and inside a word too.
# Only the words from "login expires" to "renew" go, nothing else of the screen, and each line end inside them stays, so
# the screen keeps its count of lines and a window of its last lines reaches no further back than on the screen as it was.
# (0.35.11) The whole screen is read, in one pass: a tall window can leave any number of blank rows below the notice, and
# watch.sh looks past them. No part of the pattern gives back what it took (*+, ++, ?+), so a long screen or a long line
# costs its length once. The screen is read as bytes, whatever the locale or PERL_UNICODE (-C0).
# Never throws the screen away: when the filter fails, the screen comes out as it went in, and this exits 3; a screen
# that couldn't be read whole gives nothing and exits 3 (its callers fall back to the screen as it is on any failure,
# this script missing or out of time included).
set -uo pipefail
screen="$(cat && printf x)" || exit 3
screen="${screen%x}"
if out="$(printf '%s' "$screen" | perl -C0 -0777 -pe '
  BEGIN {
    # Between two words: blanks, line ends and borders. Inside a word: at most one wrap, with its blanks and borders.
    $gap = "(?:\\s|\xE2\x94\x82)";
    $cut = "(?:(?:[^\\S\\n]|\xE2\x94\x82)*+\\n$gap*+)?+";
    sub word { join $cut, map { quotemeta } split //, $_[0] }
    # "expires" to "run": its time and nothing else, so no other line can be taken in with it. Only words of a time
    # ("in 3 days", "today", "in an hour"), a longer one before its beginning, and separators (· • - , . :).
    $time = join "|", map { word($_) } qw(in an a less than today tonight tomorrow soon days day hours hour minutes minute weeks week);
    $re = word("login") . "$gap++" . word("expires") . "(?:[0-9]|$time|$gap|\xC2\xB7|\xE2\x80\xA2|[-,.:])*+"
      . word("run") . "$gap++" . word("/login") . "$gap++" . word("to") . "$gap++" . word("renew");
  }
  s/$re/(my $ends = $&) =~ tr{\n}{}cd; $ends/gie' && printf x)"; then
  printf '%s' "${out%x}"; exit 0
fi
printf '%s' "$screen"
exit 3
