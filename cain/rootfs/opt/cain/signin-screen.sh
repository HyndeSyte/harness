#!/bin/bash
# Whether his screen, on stdin, shows Claude Code asking for a sign-in (Cain 0.27.1): exit 0 if so, 1 if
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
#     footer's "Not logged in · Run /login", 2 columns in, under the input box or, with no rule between,
#     directly under a short typed line), all saying so in these words: run /login, not logged in,
#     invalid api key, token has expired, authentication_error. And on a "●" line, the same dot as his own
#     words, in exactly these complete forms: the whole lines "● Login expired · Please run /login" and
#     "● API Error: 401 Invalid API key · Please run /login", and the expired sign-in's 401: "● Please run
#     /login · API Error: 401 {...}", its JSON naming "authentication_error" and nothing after its closing brace.
#   - its renewal note, while the sign-in still works and its renewal runs out within 3 days: "⚠ Your
#     login expires in N days · run /login to renew" among the start-up notes (a 2 column icon, its text
#     wrapping under itself on a narrow screen), and in its last day also in the footer, beside the mode
#     line, where it wraps at 80 or 60 columns. Not a sign-in asked for.
# So the rule:
#   - a line that starts a block (not indented, or starting with a mark such as ● ⎿ ❯ > ⚠ ─ ⏵) is
#     joined with the indented lines under it that carry on its text (wrapped lines), and each block is
#     read whole, so a wrapped note or error reads as one;
#   - a typed block (❯ or >: his input box, the lines the App types in) never counts: Claude Code draws
#     no error that way. It keeps every indented line under it, whatever that line starts with, and
#     ends only where Claude Code's input ends: a line that isn't indented, its input rule or box line
#     (a line of box drawing only), its "⎿" answer row, or the window's last line when that line sits at
#     the footer's position (2 columns in) and isn't the typed line's own wrap (the line above was short:
#     the first word below would have fitted on it, measured against the widest line in the window);
#   - indented lines at the top of the window, before any line that starts a block, carry on a block
#     whose start (its dot or typed mark) is above the window: no origin, no alarm. They never count, as
#     a sign-in asked for or one under way, and end the same way a typed block does;
#   - the renewal note's own words ("your login expires in N days", "run /login to renew") are taken
#     out first, whole or in part, so the note never counts, wrapped or cut by the window;
#   - a "●" block counts only when it is one of the complete forms above, read whole with its spaces
#     taken out (a wrap may split a word): his own words, even ones that begin like an error, never do;
#   - every other block counts when it carries the words.
# Bytes, not characters (LC_ALL=C): the marks are matched as whole strings, so it reads the same in any
# locale; widths count characters (a UTF-8 character's continuation bytes are not counted).
case "${1:-asks}" in asks|under-way) ;; *) exit 2 ;; esac
LC_ALL=C awk -v mode="${1:-asks}" '
  function lead(s) { sub(/^([ \t|]|│)+/, "", s); return s }
  function trail(s) { sub(/([ \t|]|│)+$/, "", s); return s }
  function starts(s, p) { return substr(s, 1, length(p)) == p }
  function chars(s,    c) { c = s; gsub(/[\200-\277]/, "", c); return length(c) }
  function mark(t) {   # the block this line starts: said, typed, or plain
    if (starts(t, "●") || starts(t, "⏺")) return "said"
    if (starts(t, "❯") || starts(t, ">")) return "typed"
    return "plain"
  }
  # A line of box drawing only: an input rule or a box edge.
  function box(t) { return t ~ /^(─|━|═|╭|╮|╰|╯|┌|┐|└|┘)+$/ }
  # Claude Code'"'"'s answer row under a typed line.
  function elbow(t) { return starts(t, "⎿") }
  # Line i, the window'"'"'s last, at the footer'"'"'s position: 2 columns in, and not the wrap of the line above.
  function footer(i,    w, f) {
    if (i != n || i <= from || L[i] !~ /^  [^ \t]/) return 0
    f = trail(lead(L[i])); sub(/ .*/, "", f)
    return chars(trail(L[i - 1])) + 1 + chars(f) <= W
  }
  # Where Claude Code'"'"'s input ends: a typed block, or a block with no origin, takes line i only otherwise.
  function within(i, line, t) { return line != lead(line) && !box(t) && !elbow(t) && !footer(i) }
  # The expired sign-in'"'"'s 401, spaces out: its exact prefix, then one JSON object naming authentication_error
  # that closes on the last character.
  function said401(u,    p, j, k, c, d, q, esc) {
    p = "Pleaserun/login·APIError:401"
    if (substr(u, 1, length(p)) != p) return 0
    j = substr(u, length(p) + 1)
    if (substr(j, 1, 1) != "{" || index(j, "\"authentication_error\"") == 0) return 0
    d = 0; q = 0; esc = 0
    for (k = 1; k <= length(j); k++) {
      c = substr(j, k, 1)
      if (q) { if (esc) esc = 0; else if (c == "\\") esc = 1; else if (c == "\"") q = 0; continue }
      if (c == "\"") q = 1
      else if (c == "{") d++
      else if (c == "}") { d--; if (d == 0) return k == length(j) }
    }
    return 0
  }
  function weigh(kind, raw,    s, t, u) {
    if (kind == "typed" || kind == "origin") return
    s = tolower(raw); gsub(/[ \t]+/, " ", s)
    if (mode == "under-way") { if (kind == "plain" && s ~ /paste.*code|oauth\/authorize/) found = 1; return }
    gsub(/your login expires in [0-9]+ days?/, "", s)
    gsub(/run \/login to renew/, "", s)
    if (kind == "said") {
      t = s; sub(/^(●|⏺) */, "", t); u = t; gsub(/ /, "", u)
      if (u == "loginexpired·pleaserun/login" || u == "apierror:401invalidapikey·pleaserun/login") found = 1
      t = raw; sub(/^(●|⏺)/, "", t); gsub(/[ \t]+/, "", t)
      if (said401(t)) found = 1
      return
    }
    if (s ~ /run \/login|not logged in|invalid api key|token has expired|authentication_error/) found = 1
  }
  { sub(/\r$/, ""); if (lead($0) != "") L[++n] = $0 }
  END {
    from = n > 12 ? n - 11 : 1
    W = 0; for (i = from; i <= n; i++) if (chars(trail(L[i])) > W) W = chars(trail(L[i]))
    kind = ""; text = ""
    for (i = from; i <= n; i++) {
      line = L[i]; t = trail(lead(line))
      indented = (line != lead(line))
      if (kind == "typed" || kind == "origin" || kind == "") {
        if (within(i, line, t)) { if (kind == "") { kind = "origin"; text = t } else text = text " " t; continue }
      } else if (indented && t ~ /^[A-Za-z0-9"(\[{\/.,:;!?#@$%&+=_~)\]}*'"'"'-]/) { text = text " " t; continue }
      if (kind != "") weigh(kind, text)
      kind = mark(t); text = t
    }
    if (kind != "") weigh(kind, text)
    exit found ? 0 : 1
  }
' || { s=$?; [ "$s" = 1 ] && exit 1; exit 2; }
