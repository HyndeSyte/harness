#!/bin/bash
# Whether the screen text on stdin shows Claude Code asking for a sign-in (Cain 0.25.5): exit 0 if
# so, 1 if not. Prints nothing. The run script reads it on the last 12 of his screen's last 30 lines
# (its login_needed, which tells Dane his sign-in has expired); probe/core.ts keeps the same rule.
#
# The words are Claude Code's own for a sign-in it can't use: run /login, not logged in, invalid
# api key, token has expired, authentication_error. Three kinds of line carry those words without
# any sign-in asked for, and are left out:
#   - Claude Code's start-up notice "Your login expires in N days · run /login to renew" (2.1.317
#     and later, its oauth-expiry notice): shown at every start while the saved sign-in's renewal
#     limit is within 3 days, with the sign-in still working. A new session shows it with little
#     else on screen, so a restart in those days could read as a sign-in asked for (the likeliest
#     cause of the Dec 5 alarms; DOCS.md, "Your Claude sign-in across restarts").
#   - his own words, a line starting with "●".
#   - a typed line, starting with "❯" or ">": his input box and the turns typed into his session,
#     the App's relayed lines among them.
awk '
  { line = $0; sub(/^([ \t|]|│)+/, "", line) }
  tolower(line) ~ /your login expires in/ { next }
  line ~ /^(●|❯|>)/ { next }
  tolower(line) ~ /run \/login|not logged in|invalid api key|token has expired|authentication_error/ { found = 1 }
  END { exit found ? 0 : 1 }
'
