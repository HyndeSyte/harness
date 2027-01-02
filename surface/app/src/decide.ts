// A question of his with its options, as the decision page says it. Plain functions. It says only what the record holds:
// no pick is said as no pick, with what isn't known, and a bar is drawn only where every option gives one plain number.
import { cainLine, dayLines, holder, moveLine, safeLine as safeDayLine, type One } from "./life";
import { word } from "./time";

type Choice = NonNullable<One["choice"]>;
const Cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
// What the record says there, or null: blanks and a lone full stop are nothing.
const told = (s: string | null | undefined) => s?.trim().replace(/\.$/, "").trim() || null;

export function decideHead(t: One, today: string): { finding: string; sub: string } {
  const c = t.choice;
  // Here short (src/sums.ts): whether a question is open in it isn't known, so nothing is said of one.
  if (t.cut) return { finding: t.t, sub: t.end ? moveLine(t, today) : dayLines(t, today).join(". ") };
  if (!c || t.end) return { finding: t.t, sub: t.end ? moveLine(t, today) : `${holder(t) === "cain" ? `${cainLine(t)}. ` : ""}There is no question open here.` };
  if (t.told) return { finding: "You said none of these", sub: "Cain has been told. The choices stay here to read until Cain changes them." };
  const pick = c.pick === undefined ? undefined : c.opts[c.pick];
  if (pick) return { finding: `${holder(t) === "cain" ? "Cain's pick so far" : "Cain's pick"}: ${pick.t}`, sub: c.q };
  const n = c.lacks?.length ?? 0;
  return { finding: `No pick yet${n ? `. ${Cap(word(n))} ${n === 1 ? "thing isn't" : "things aren't"} known` : ""}`, sub: c.q };
}
// Whose move it is, where it isn't his yet and the head doesn't say so already. The choice is always his.
export function whoseLine(t: One): string | null {
  if (t.told) return null; // the head says that Cain has been told
  if (holder(t) === "cain") return "The choice is yours. Cain is getting it ready.";
  return holder(t) === "wait" ? `The choice is yours. It waits on ${t.whom ?? "someone else"} first.` : null;
}
export function safeLine(t: One, today: string): string | null {
  const safe = t.choice?.safe;
  return safe && !t.told ? safeDayLine(t, safe, today) : null; // answered, it binds nothing (bindDay)
}
// The next step is said only when nothing is listed as unknown; it is always in the thing's own sheet.
export function around(t: One): { name: string; lines: string[]; testID: string }[] {
  const c = t.choice!;
  const all: [string, (string | null | undefined)[], string][] = [
    [holder(t) === "cain" ? "Cain is still finding out" : "Nobody knows yet", c.lacks ?? [], "lacks"],
    [holder(t) === "cain" ? "Cain's next step" : "Next step", c.lacks?.length ? [] : [t.next], "next"],
    ["If you never answer", [c.none], "none"],
  ];
  return all.map(([name, lines, testID]) => ({ name, lines: lines.filter((l): l is string => !!told(l)).map(Cap), testID })).filter((g) => g.lines.length);
}

// --- the options side by side ---------------------------------------------------------------------------------

// A word after a sum that doesn't change what it counts.
const SAME = new Set(["asking", "total", "in all"]);
// What a number can count here. Any other word may change what it means ("or more", "pm", "January"), so it gets no bar.
const SPAN = "(?:minute|hour|day|week|month|year)";
const EACH = String.raw`(?:a|an|per|each|every) ${SPAN}`;
const UNIT = { sum: new RegExp(`^(?:${EACH})?$`), time: new RegExp(`^${SPAN}s?(?: ${EACH})?$`) };
// One plain number or range: "$400", "about $1,900", "about $20 to $35 a month", "3 hours". `unit` is all that isn't the
// number, so two are compared only when they count the same thing.
export interface Amount {
  low: number;
  high: number;
  unit: string;
}
const NUMBER = String.raw`(\$?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?`;
const PLAIN = new RegExp(String.raw`^(?:about |around )?${NUMBER}(?: ?(?:to|-) ?${NUMBER})?(| [a-z ]+)$`, "i");
export function amount(text: string | undefined): Amount | null {
  const m = text?.trim().replace(/\.$/, "").match(PLAIN);
  if (!m) return null;
  const num = (whole: string, part?: string) => Number(whole.replace(/,/g, "") + (part ?? ""));
  const low = num(m[2], m[3]);
  const high = m[5] ? num(m[5], m[6]) : low;
  // "$20 to 35" is one unit; "20 to $35" isn't written by anyone who means it.
  if (high < low || (m[5] && m[4] && !m[1])) return null;
  const said = m[7].trim().toLowerCase();
  const kind = SAME.has(said) ? "" : said;
  if (!UNIT[m[1] ? "sum" : "time"].test(kind)) return null;
  return { low, high, unit: `${m[1]}|${kind.replace(/^(\w+)s\b/, "$1")}` };
}
export interface Row {
  id: "cost" | "time" | "crowds" | "good" | "bad";
  name: string;
  cells: (string | null)[]; // null: the record says nothing
  bars: { low: number; high: number }[] | null; // 0 to 1, against the longest
}
const ROWS = [
  ["cost", "Cost"],
  ["time", "Time"],
  ["crowds", "What it pushes out"],
  ["good", "For"],
  ["bad", "Against"],
] as const;
export function grid(c: Choice): Row[] {
  return ROWS.map(([id, name]) => {
    const got = id === "cost" || id === "time" ? c.opts.map((o) => amount(o[id])) : [];
    const all = got.filter((a): a is Amount => !!a);
    const top = Math.max(0, ...all.map((a) => a.high));
    const fair = got.length > 1 && all.length === got.length && top > 0 && all.every((a) => a.unit === all[0].unit);
    return { id, name, cells: c.opts.map((o) => Cap(told(o[id]) ?? "") || null), bars: fair ? all.map((a) => ({ low: a.low / top, high: a.high / top })) : null };
  // What it costs and how long it takes are asked of every choice: not known for any is said, never left out.
  }).filter((r) => r.id === "cost" || r.id === "time" || r.cells.some(Boolean));
}
