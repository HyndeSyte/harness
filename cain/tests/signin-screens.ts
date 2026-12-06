// The one table of screens for the sign-in rule (Cain 0.27.2): signin-screen.sh, which the run script's
// login_needed and the probe's screenOf both run, is tested against it, through each of them.
//
// Every text here is Claude Code 2.1.317's own (the version in this App), read from its build, drawn the way
// that build draws it:
//   - its sign-in errors: on a "⎿" row ("  ⎿  " then the text, wrapping under the text), as a "●" line (the
//     API error text component: the same dot as his words, its text wrapping 2 columns in), or plain (the
//     footer's "Not logged in · Run /login" under the input box);
//   - its renewal note, "Your login expires in N days · run /login to renew", shown while the sign-in still
//     works and its renewal runs out within 3 days: among the start-up notes as a 2 column "⚠" icon and the
//     text wrapping under itself (52 columns, so one line at 80 and 60, wrapped on a phone-sized pane), and in
//     the last day also in the footer beside the mode line, where it wraps at 80 and at 60 columns.
// His own words are "●" lines too, wrapping 2 columns in; typed lines start with "❯".

const rule = (w: number) => "─".repeat(w);
const pad = (n: number) => " ".repeat(n);
// A new session's screen, as 2.1.317 lays it out, with what the start-up notes hold.
const fresh = (w: number, notes: string[]) => [
  "",
  " ▐▛███▛█   Claude Code v2.1.317",
  "▝▜██████▀  Opus 5.5 · Claude Max",
  " ▝▝   ▝▝   /data/work",
  "",
  ...notes,
  "",
  ...Array(20).fill(""),
  `${pad(w - 20)}◐ medium · /effort`,
  rule(w), "❯ ", rule(w),
  "  ⏵⏵ auto mode on (shift+tab to cycle)",
].join("\n") + "\n";
// The same screen with the last day's note in the footer instead of the mode line alone.
const footer = (w: number, lines: string[]) => [
  " ▐▛███▛█   Claude Code v2.1.317", "▝▜██████▀  Opus 5.5 · Claude Max", " ▝▝   ▝▝   /data/work", "",
  `${pad(w - 20)}◐ medium · /effort`, rule(w), "❯ ", rule(w), ...lines,
].join("\n") + "\n";

const AUTH_401 = 'Please run /login · API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. Please obtain a new token or refresh your existing token."},"request_id":"req_made_up"}';
// The word in an unrelated field under another error type, and brace-balanced payloads that aren't valid JSON.
const AUTH_401_OTHER = 'Please run /login · API Error: 401 {"type":"error","error":{"type":"permission_error","example":"authentication_error","message":"x"},"request_id":"req_made_up"}';
const AUTH_401_INVALID = [
  'Please run /login · API Error: 401 {"type":"error","error":{"type":"authentication_error" "message":"x"}}',
  'Please run /login · API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"x",}}',
  'Please run /login · API Error: 401 {"type":"error","error":{"type":"authentication_error","message":x}}',
  "Please run /login · API Error: 401 {'type':'error','error':{\"type\":\"authentication_error\"}}",
];
// Sign-in error lines pasted as a typed message's last line.
const PASTED_ERRORS = ["Invalid API key · Fix external API key", "Not logged in · Please run /login", "OAuth token revoked · Please run /login",
  "OAuth token has expired", "authentication_error"];
// Word-wrapped as Ink wraps a text column: words kept whole, each line at most `w` columns.
const wrap = (text: string, w: number): string[] => {
  const out: string[] = []; let cur = "";
  for (const word of text.split(" ")) {
    if (cur && (cur + " " + word).length > w) { out.push(cur); cur = word; } else cur = cur ? `${cur} ${word}` : word;
  }
  if (cur) out.push(cur);
  return out.flatMap((l) => (l.length > w ? l.match(new RegExp(`.{1,${w}}`, "g"))! : [l]));
};
// A "●" line of the API error component at a pane width: the dot's 2 columns, its text column width - 10.
const said = (text: string, w: number) => wrap(text, w - 10).map((l, i) => (i ? "  " : "● ") + l).join("\n");
const elbow = (text: string, w: number) => wrap(text, w - 5).map((l, i) => (i ? pad(5) : "  ⎿  ") + l).join("\n");
const note = (days: number, w: number) => {
  const t = `Your login expires in ${days} ${days === 1 ? "day" : "days"} · run /login to renew`;
  return wrap(t, w - 2).map((l, i) => (i ? "  " : "⚠ ") + l);
};

// His own words that begin with an error's opening words, in ordinary sentences, at a pane width.
const HIS_OPENINGS = [
  "Please run /login on the Cain page if the problem returns, and I'll pick up where we left off.",
  "Please run /login · API Error: 401 is what the calendar App showed this morning, not me.",
  "Login expired for the calendar App's Google account, so I've asked it to sign in again.",
  "Login expired · Please run /login is the notice the review seat showed, and it is fixed now.",
  "Not logged in to the review seat yet, so the OpenAI review waits until you sign it in.",
  "Invalid API key was the answer from the Gemini seat, so I've paused it until the key is replaced.",
];

// The input box and footer under a screen's last answer.
const box = (w: number) => `${rule(w)}\n❯ \n${rule(w)}\n  ⏵⏵ auto mode on (shift+tab to cycle)\n`;

// The words a continuation row carries in the no-origin screens (point 3).
export const NO_ORIGIN_WORDS = ["run /login", "invalid API key", "paste the code"];

// A typed row of exactly n columns, from ordinary words.
const row = (n: number): string => {
  let t = "❯ [App] Dane wrote: please check";
  while (n - t.length > 10) t += " the";
  const last: Record<number, string> = { 6: "before", 7: "morning", 8: "tomorrow", 9: "afternoon" };
  return `${t} ${last[n - t.length - 1]}`;
};
export const FOOTER = "  Not logged in · Run /login";

// cols: the pane's width as the caller reads it from tmux (#{pane_width}), handed to the rule as SIGNIN_COLS.
export type Case = { name: string; screen: string; cols?: number };

// Claude Code asking for a sign-in: each must alarm.
export const ASKS: Case[] = [
  { name: "not logged in, on a ⎿ row under his typed line", screen: `❯ hello\n${elbow("Not logged in · Please run /login", 80)}\n` },
  { name: "oauth token revoked, ⎿ row", screen: `${elbow("OAuth token revoked · Please run /login", 80)}\n` },
  { name: "invalid api key, ⎿ row", screen: `${elbow("Invalid API key · Fix external API key", 80)}\n` },
  { name: "login expired, ● line", screen: `${said("Login expired · Please run /login", 80)}\n` },
  { name: "invalid api key, ● line", screen: `${said("API Error: 401 Invalid API key · Please run /login", 80)}\n` },
  { name: "the footer's not logged in, plain, under the input box", screen: footer(80, ["  Not logged in · Run /login"]) },
  { name: "a sign-in error under the renewal note", screen: fresh(80, note(2, 80)).replace("❯ \n", `❯ hi\n${elbow("Not logged in · Please run /login", 80)}\n`) },
  { name: "a ● error just after his own words", screen: `● Done, the card is up.\n\n❯ next\n${said("Login expired · Please run /login", 60)}\n` },
  // Review round 1 of 0.27.2, point 1: the expired sign-in's own 401 on a "●" line, whole and wrapped.
  ...[80, 60].flatMap((w) => [
    { name: `the expired sign-in's 401, ● line, whole, ${w} columns`, screen: `❯ hi\n● ${AUTH_401}\n${box(w)}` },
    { name: `the expired sign-in's 401, ● line wrapped, ${w} columns`, screen: `❯ hi\n${said(AUTH_401, w)}\n${box(w)}` },
  ]),
  // Point 2: the footer drawn directly under a short typed line, with no rule between.
  { name: "the footer's not logged in, plain, directly under a short typed line", screen: "❯ hi\n  Not logged in · Run /login\n" },
  { name: "the footer's not logged in, plain, directly under the empty prompt", screen: `${rule(60)}\n❯ \n  Not logged in · Run /login\n` },
  { name: "not logged in, ⎿ row under his typed line, then the input box", screen: `❯ hello\n${elbow("Not logged in · Please run /login", 80)}\n\n${box(80)}` },
  // Review round 2 of 0.27.2, point 1: the footer directly under a long typed line, the widest line in the
  // window, measured against the pane's width.
  ...[80, 60].map((w) => ({ name: `the footer's not logged in, plain, under a long typed line with nothing wider, ${w} columns`,
    screen: `${row(w - 6)}\n${FOOTER}\n`, cols: w })),
  // Point 3: the exact footer with nothing above it in the window.
  { name: "the footer's not logged in, plain, the window's only line", screen: `${FOOTER}\n` },
  { name: "the footer's not logged in, plain, the window's only line, with the pane's width", screen: `${FOOTER}\n`, cols: 80 },
];

// Not a sign-in asked for: none may alarm.
export const NOT_ASKED: Case[] = [
  { name: "the start-up renewal note, 80 columns", screen: fresh(80, note(2, 80)) },
  { name: "the start-up renewal note, 60 columns", screen: fresh(60, note(2, 60)) },
  { name: "the start-up renewal note, indented, 60 columns", screen: fresh(60, note(3, 60).map((l) => "  " + l)) },
  { name: "the start-up renewal note wrapped, 40 columns", screen: fresh(40, note(2, 40)) },
  { name: "the start-up renewal note wrapped, 30 columns", screen: fresh(30, note(2, 30)) },
  { name: "the last day's footer note wrapped, 80 columns", screen: footer(80, [
    "  ⏵⏵ auto mode on (shift+tab to cycle)        Your login expires in 1 day ·",
    `${pad(46)}run /login to renew`]) },
  { name: "the last day's footer note wrapped, 60 columns", screen: footer(60, [
    "  ⏵⏵ auto mode on (shift+tab to cycle)  Your login expires",
    `${pad(40)}in 1 day · run`,
    `${pad(40)}/login to renew`]) },
  { name: "the note's tail alone at the top of the window", screen: `  run /login to renew\n${footer(80, ["  ⏵⏵ auto mode on (shift+tab to cycle)"])}` },
  { name: "his own words naming the errors, wrapped", screen: `${said("If that happens again you would run /login on the Cain page; the review seat answered authentication_error, so its key needs replacing.", 60)}\n` },
  { name: "his own words about an expired token", screen: "● Dane was told the sign-in token has expired, and that's fixed now.\n" },
  { name: "a model API error that isn't a sign-in", screen: `${said("API Error: 529 overloaded_error", 80)}\n` },
  { name: "a typed line from the App", screen: "❯ [App] Relayed by the add-on: Dane was told the sign-in token has expired\n" },
  { name: "a typed line, the older prompt mark", screen: "> [App] Relayed by the add-on: the review seat said invalid api key\n" },
  { name: "a typed line wrapped", screen: "❯ [App] Relayed by the add-on: the calendar App says its\n  token has expired, run /login there\n" },
  { name: "an empty input box", screen: `${rule(40)}\n❯ \n${rule(40)}\n` },
  // His own words that begin like an error, at 80 and 60 columns (round 2): a "●" line counts only as one of
  // Claude Code's complete error forms.
  ...HIS_OPENINGS.flatMap((t) => [80, 60].map((w) => ({ name: `his own words beginning "${t.split(/ (is|was|to|for|on) /)[0]}", ${w} columns`, screen: `❯ hi\n${said(t, w)}\n` }))),
  // His own words about pasting a code or a sign-in link (round 2): the probe's check of a sign-in under way
  // reads only Claude Code's own lines.
  { name: "his own words about pasting a code", screen: `${said("Paste the code it gives you into the box on the Cain page, then I'll check the sign-in worked.", 80)}\n` },
  { name: "his own words with a sign-in link", screen: `${said("Open https://claude.ai/oauth/authorize?x=1 in your browser to sign the review seat in.", 80)}\n` },
  { name: "a typed line about pasting a code", screen: "❯ [App] Relayed by the add-on: Dane pasted the code into the box\n" },
  // The cut after round 3: a multiline typed message keeps every indented line under it, so a pasted error
  // or paste-code line in it is never read as Claude Code's own.
  ...[" ", "  "].map((ind) => ({ name: `a multiline typed message with a pasted "Not logged in · Run /login" line, indented ${ind.length}`,
    screen: `❯ [App] Dane wrote: the pane showed this last night\n${ind}Not logged in · Run /login\n${ind}is that still a problem?\n` })),
  { name: "a multiline typed message with a pasted paste-code line", screen: "❯ [App] Dane wrote: it said\n Paste code here if prompted >\n should I?\n" },
  // His reply quoting the 401 diagnostic, then more words: a "●" line counts only as a whole-line form.
  ...[80, 60].map((w) => ({ name: `his reply quoting the 401 diagnostic then prose, ${w} columns`,
    screen: `❯ hi\n${said(`${AUTH_401} is what the calendar App logged, so I've asked it to sign in again.`, w)}\n` })),
  // Review round 1 of 0.27.2, point 1: the 401 followed by any prose, or quoted inside a sentence.
  ...[80, 60].flatMap((w) => [
    { name: `the 401 followed by prose, ${w} columns`, screen: `❯ hi\n${said(`${AUTH_401} Thanks.`, w)}\n${box(w)}` },
    { name: `the 401 followed by a brace and prose, ${w} columns`, screen: `❯ hi\n${said(`${AUTH_401} } then more`, w)}\n${box(w)}` },
    { name: `his reply quoting the 401 inside a sentence, ${w} columns`, screen: `❯ hi\n${said(`The calendar App logged ${AUTH_401} this morning.`, w)}\n${box(w)}` },
  ]),
  // Point 2: the footer's words pasted as an indented line inside a multiline typed message, under a short line too.
  ...[" ", "  "].map((ind) => ({ name: `a multiline typed message under a short line with a pasted "Not logged in · Run /login" line, indented ${ind.length}`,
    screen: `❯ it said\n${ind}Not logged in · Run /login\n${ind}is that bad?\n` })),
  { name: "a multiline typed message with a pasted footer line, in the input box", screen: `${rule(60)}\n❯ it said\n  Not logged in · Run /login\n${rule(60)}\n  ⏵⏵ auto mode on (shift+tab to cycle)\n` },
  // Point 3: no origin, no alarm. A long reply and a long paste whose dot or typed mark scrolled off the window.
  ...NO_ORIGIN_WORDS.flatMap((words) => [
    { name: `a long reply whose dot scrolled off, "${words}" on a continuation row`, screen: `● ${Array(12).fill("Here is what I found in the log for you,").join("\n  ")}\n` +
      `  and it said ${words} on the review seat\n  which I've since fixed for good.\n${box(80)}` },
    { name: `a long paste whose typed mark scrolled off, "${words}" on a continuation row`, screen: `❯ [App] Dane wrote: the other pane showed\n${Array(12).fill("  some line of the paste").join("\n")}\n` +
      `  ${words}\n  and then this\n${box(80)}` },
    { name: `a long paste whose typed mark scrolled off, "${words}" near the window's top`, screen: `❯ [App] Dane wrote: look\n${Array(12).fill("  some line of the paste").join("\n")}\n` +
      `  ${words}\n${Array(5).fill("  another line of the paste").join("\n")}\n${box(80)}` },
  ]),
  // Review round 2 of 0.27.2, point 1: the typed line's own wrap at the footer's position (the next word
  // didn't fit in the pane's width) stays typed.
  ...[80, 60].map((w) => ({ name: `a typed line's own wrap at the footer's position, ${w} columns`, screen: `${row(w)}\n${FOOTER}\n`, cols: w })),
  // Point 2: at the footer's position only the exact footer counts, never a pasted error line.
  ...[" ", "  "].flatMap((ind) => ["⚠ Invalid API key", ...PASTED_ERRORS].map((l) => ({
    name: `a short typed line then a final pasted "${l}" line, indented ${ind.length}`, screen: `❯ it said\n${ind}${l}\n`, cols: 80 }))),
  // Point 3: a clipped pasted continuation alone in the window that isn't the exact footer.
  ...["Not logged in · Run /login on the Cain page", "run /login", "Not logged in", "Invalid API key · Fix external API key"].map((l) => ({
    name: `a clipped pasted continuation "${l}", the window's only line`, screen: `  ${l}\n`, cols: 80 })),
  // Point 4: the 401 counts only with its own error type authentication_error, in valid JSON.
  ...[80, 60].flatMap((w) => [
    { name: `the 401 with the word in an unrelated field under another error type, whole, ${w} columns`, screen: `❯ hi\n● ${AUTH_401_OTHER}\n${box(w)}`, cols: w },
    { name: `the 401 with the word in an unrelated field under another error type, wrapped, ${w} columns`, screen: `❯ hi\n${said(AUTH_401_OTHER, w)}\n${box(w)}`, cols: w },
    ...AUTH_401_INVALID.map((j, i) => ({ name: `the 401 with brace-balanced invalid JSON ${i + 1}, wrapped, ${w} columns`, screen: `❯ hi\n${said(j, w)}\n${box(w)}`, cols: w })),
  ]),
  // Point 4: a pasted row that starts with a mark stays in its typed block.
  ...[" ", "  "].flatMap((ind) => [
    { name: `a pasted "⚠ Invalid API key" row in a typed message, indented ${ind.length}`, screen: `❯ [App] Dane wrote: the pane showed\n${ind}⚠ Invalid API key · Fix external API key\n${ind}what does it mean?\n` },
    { name: `a pasted "⚠ Invalid API key" row in the input box, indented ${ind.length}`, screen: `${rule(60)}\n❯ the pane showed\n${ind}⚠ Invalid API key · Fix external API key\n${rule(60)}\n  ⏵⏵ auto mode on (shift+tab to cycle)\n` },
  ]),
];
