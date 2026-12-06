#!/bin/bash
# Whether his screen, on stdin, shows Claude Code asking for a sign-in (Cain 0.26.1): exit 0 if so, 1 if
# not, 2 if it couldn't be read. Prints nothing. The one rule for it: the run script's login_needed (which
# tells Dane his sign-in has expired) and the probe's sign-in screen (probe/core.ts signinScreen) both hand
# it the screen and read its answer; it reads the last 12 lines that aren't blank. Any answer but 0 or 1
# (or no answer in time) is a broken rule: each caller logs it and raises no sign-in alarm that pass.
#   signin-screen.sh            Claude Code asking for a sign-in
#   signin-screen.sh under-way  a sign-in under way (its paste-code box or its sign-in link), the probe's
#                               own check, read only from Claude Code's own lines (never a "●" or typed block)
#
# What Claude Code 2.1.317 (the version in this App) draws, read from its build:
#   - its sign-in errors. On a "⎿" row ("  ⎿  Not logged in · Please run /login", "  ⎿  OAuth token
#     revoked · Please run /login", "  ⎿  Invalid API key · Fix external API key") and as plain text (the
#     footer's "Not logged in · Run /login"), all saying so in these words: run /login, not logged in,
#     invalid api key, token has expired, authentication_error. And on a "●" line, the same dot as his own
#     words, in exactly these complete forms: the whole lines "● Login expired · Please run /login" and
#     "● API Error: 401 Invalid API key · Please run /login".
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
#   - a "●" block counts only when it is one of the complete forms above, read whole with its spaces
#     taken out (a wrap may split a word): his own words, even ones that begin like an error, never do;
#   - a typed block (❯ or >: his input box, the lines the App types in) never counts: Claude Code draws
#     no error that way;
#   - every other block counts when it carries the words.
# Bytes, not characters (LC_ALL=C): the marks are matched as whole strings, so it reads the same in any
# locale.
case "${1:-asks}" in asks|under-way) ;; *) exit 2 ;; esac
LC_ALL=C awk -v mode="${1:-asks}" '
  function lead(s) { sub(/^([ \t|]|│)+/, "", s); return s }
  function trail(s) { sub(/([ \t|]|│)+$/, "", s); return s }
  function starts(s, p) { return substr(s, 1, length(p)) == p }
  function mark(t) {   # the block this line starts: said, typed, or plain
    if (starts(t, "●") || starts(t, "⏺")) return "said"
    if (starts(t, "❯") || starts(t, ">")) return "typed"
    return "plain"
  }
  function weigh(kind, s,    t, u) {
    s = tolower(s); gsub(/[ \t]+/, " ", s)
    if (mode == "under-way") { if (kind == "plain" && s ~ /paste.*code|oauth\/authorize/) found = 1; return }
    gsub(/your login expires in [0-9]+ days?/, "", s)
    gsub(/run \/login to renew/, "", s)
    if (kind == "typed") return
    if (kind == "said") {
      t = s; sub(/^(●|⏺) */, "", t); u = t; gsub(/ /, "", u)
      if (u == "loginexpired·pleaserun/login" || u == "apierror:401invalidapikey·pleaserun/login") found = 1
      return
    }
    if (s ~ /run \/login|not logged in|invalid api key|token has expired|authentication_error/) found = 1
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
