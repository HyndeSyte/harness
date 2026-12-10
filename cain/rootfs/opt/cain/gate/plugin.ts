// The Discord plugin's two sending tools as Claude Code names them, and what its answers
// say it made. Shared by the reply hooks (../hooks/discord-send.ts, discord-sent.ts) and
// the link's replay (../link/publish.ts).
import { ENTRY_TEXT_MAX, PARTS_OF_MAX, REPLY_PARTS_MAX } from "../surface/shared/talk";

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

// Cain 0.29.0 (talking to Cain on the site), fix round 1: a reply's whole text as his site's thread keeps it, in ordered
// parts of at most ENTRY_TEXT_MAX code points, each short enough that its JSON form stays under `bytes` (the note that
// carries it goes over the link's socket, whose body cap is 16 KB). `n` is how many parts the whole text makes (at most
// PARTS_OF_MAX); only the first REPLY_PARTS_MAX are carried, and the site says an answer with parts missing came
// incomplete. Nothing is cut short and nothing is added.
export const ENTRY_TEXT_BYTES = 12_000;
export function entryParts(text: string, bytes = ENTRY_TEXT_BYTES): { parts: string[]; n: number } {
  const cps = Array.from(String(text ?? ""));
  const size = (t: string) => Buffer.byteLength(JSON.stringify(t), "utf8");
  const parts: string[] = [];
  let n = 0;
  for (let at = 0; at < cps.length && n < PARTS_OF_MAX; n++) {
    let k = Math.min(ENTRY_TEXT_MAX, cps.length - at);
    while (k > 1 && size(cps.slice(at, at + k).join("")) > bytes) k = Math.max(1, Math.floor(k * 0.9));
    if (parts.length < REPLY_PARTS_MAX) parts.push(cps.slice(at, at + k).join(""));
    at += k;
  }
  return { parts, n };
}
