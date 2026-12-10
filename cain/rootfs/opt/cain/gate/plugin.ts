// The Discord plugin's two sending tools as Claude Code names them, and what its answers
// say it made. Shared by the reply hooks (../hooks/discord-send.ts, discord-sent.ts) and
// the link's replay (../link/publish.ts).
import { CUT_TAIL, ENTRY_TEXT_MAX } from "../surface/shared/talk";

export const REPLY_TOOL = "mcp__plugin_discord_discord__reply";
export const EDIT_TOOL = "mcp__plugin_discord_discord__edit_message";
export const SENDS = { [REPLY_TOOL]: "reply", [EDIT_TOOL]: "edit" } as const;

// The plugin's own answers: "sent (id: X)", "sent N parts (ids: X, Y)", "edited (id: X)".
// Only those say which messages it made; any other long number in a result is not proof.
const ONE = /\b(?:sent|edited) \(id: (\d{17,20})\)/g;
const PARTS = /\bsent \d+ parts \(ids: (\d{17,20}(?:,\s*\d{17,20})*)\)/g;
export function sentIds(answer: string): string[] {
  const out: string[] = [];
  for (const m of answer.matchAll(ONE)) out.push(m[1]);
  for (const m of answer.matchAll(PARTS)) out.push(...m[1].split(/,\s*/));
  return out;
}

// A tool's answer as Claude Code hands it to a hook or keeps it in a transcript: a
// string, a list of text blocks, or an object holding one of those.
export function answerText(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map((x: any) => (typeof x === "string" ? x : String(x?.text ?? ""))).join(" ");
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("content" in o) return answerText(o.content);
    if ("text" in o) return String(o.text ?? "");
    if ("result" in o) return answerText(o.result);
  }
  return "";
}

// A sentence in the message's last paragraph ends in a question ("Should I move swim? Say
// yes and I'll do it."): a lone Stop under it would read as an answer.
export function asksSomething(text: string): boolean {
  const paragraphs = String(text ?? "").replace(/\s+$/, "").split(/\n[ \t]*\n/);
  return /\?[?!]*["'”’)*_~`]*(?=\s|$)/.test(paragraphs[paragraphs.length - 1] ?? "");
}

// Discord ids carry their own creation time.
export function snowflakeTime(id: string): number {
  try { return Number(BigInt(id) >> 22n) + 1420070400000; } catch { return 0; }
}

// Cain 0.29.0 (talking to Cain on the site): a reply's text as his site's thread keeps it, cut to ENTRY_TEXT_MAX code
// points ending CUT_TAIL, and short enough that its JSON form stays under `bytes` (the note that carries it goes over
// the link's socket, whose body cap is 16 KB). A text already cut this way comes back as it is, so cutting twice
// changes nothing.
export const ENTRY_TEXT_BYTES = 12_000;
export function entryText(text: string, bytes = ENTRY_TEXT_BYTES): string {
  const cps = Array.from(String(text ?? ""));
  const size = (t: string) => Buffer.byteLength(JSON.stringify(t), "utf8");
  const tail = Array.from(CUT_TAIL).length;
  if (cps.length <= ENTRY_TEXT_MAX && size(text) <= bytes) return text;
  if (text.endsWith(CUT_TAIL) && cps.length <= ENTRY_TEXT_MAX + tail && size(text) <= bytes) return text;
  let n = Math.min(cps.length, ENTRY_TEXT_MAX);
  let out = cps.slice(0, n).join("").trimEnd() + CUT_TAIL;
  while (size(out) > bytes && n > 0) {
    n = Math.floor(n * 0.9);
    out = cps.slice(0, n).join("").trimEnd() + CUT_TAIL;
  }
  return out;
}
