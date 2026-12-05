#!/bin/bash
# Whether his screen, on stdin, shows Claude Code asking for a sign-in (Cain 0.26.1): exit 0 if so, 1 if
# not, 2 if it couldn't be read. Prints nothing. The one rule for it: the run script's login_needed (which
# tells Dane his sign-in has expired) and the probe's sign-in screen (probe/core.ts signinScreen) both hand
# it the screen and read its answer; it reads the last 12 lines that aren't blank.
#
# What Claude Code 2.1.317 (the version in this App) draws, read from its build:
#   - its sign-in errors, all of them saying so in these words: run /login, not logged in, invalid api
#     key, token has expired, authentication_error. Drawn three ways: on a "⎿" row ("  ⎿  Not logged in ·
#     Please run /login", "  ⎿  OAuth token revoked · Please run /login", "  ⎿  Invalid API key · Fix
#     external API key"); as plain text (the footer's "Not logged in · Run /login"); and on a "●" line,
#     the same dot as his own words ("● Please run /login · API Error: 401 {...authentication_error...}",
#     "● Login expired · Please run /login", "● API Error: 401 Invalid API key · Please run /login").
#   - its renewal note, while the sign-in still works and its renewal runs out within 3 days: "⚠ Your
#     login expires in N days · run /login to renew" among the start-up notes (a 2 column icon, its text
#     wrapping under itself on a narrow screen), and in its last day also in the footer, beside the mode
#     line, where it wraps at 80 or 60 columns. Not a sign-in asked for.
# So the rule:
#   - a line that starts a block (not indented, or starting with a mark such as ● ⎿ ❯ > ⚠ ─ ⏵) is
#     joined with the indented lines under it that carry on its text (wrapped lines), and each block is
#     read whole, so a wrapped note or error reads as one;
#   - the renewal note's own words ("your login expires in N days", "run /login to renew") are taken
#     out first, whole or in part, so the note never counts, wrapped or cut by the window;
#   - a "●" block counts only when it begins with one of Claude Code's error openings (api error,
#     please run /login, login expired, oauth token, not logged in, invalid api key, failed to
#     authenticate, authentication required) and carries the words: his own words never do;
#   - a typed block (❯ or >: his input box, the lines the App types in) never counts: Claude Code draws
#     no error that way;
#   - every other block counts when it carries the words.
# Bytes, not characters: the marks are matched as whole strings, so it reads the same in any locale.
awk '
  function lead(s) { sub(/^([ \t|]|│)+/, "", s); return s }
  function trail(s) { sub(/([ \t|]|│)+$/, "", s); return s }
  function starts(s, p) { return substr(s, 1, length(p)) == p }
  function mark(t) {   # the block this line starts: said, typed, or plain; "" when it carries on the one above
    if (starts(t, "●") || starts(t, "⏺")) return "said"
    if (starts(t, "❯") || starts(t, ">")) return "typed"
    return "plain"
  }
  function weigh(kind, s,    t) {
    s = tolower(s); gsub(/[ \t]+/, " ", s)
    gsub(/your login expires in [0-9]+ days?/, "", s)
    gsub(/run \/login to renew/, "", s)
    if (s !~ /run \/login|not logged in|invalid api key|token has expired|authentication_error/) return
    if (kind == "typed") return
    if (kind == "said") {
      t = s; sub(/^(●|⏺) */, "", t)
      if (t !~ /^(api error|please run \/login|login expired|oauth token|not logged in|invalid api key|failed to authenticate|authentication required)/) return
    }
    found = 1
  }
  { sub(/\r$/, ""); if (lead($0) != "") L[++n] = $0 }
  END {
    from = n > 12 ? n - 11 : 1
    kind = ""; text = ""
    for (i = from; i <= n; i++) {
      line = L[i]; t = trail(lead(line))
      indented = (line != lead(line))
      carries = indented && t ~ /^[A-Za-z0-9"(\[{\/.,:;!?#@$%&+=_~-]/ && kind != ""
      if (carries) { text = text " " t; continue }
      if (kind != "") weigh(kind, text)
      kind = mark(t); text = t
    }
    if (kind != "") weigh(kind, text)
    exit found ? 0 : 1
  }
' || { s=$?; [ "$s" = 1 ] && exit 1; exit 2; }
