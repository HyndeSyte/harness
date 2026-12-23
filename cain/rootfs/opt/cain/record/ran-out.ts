// A laptop session's hold that ran out: a day without a word, so the record keeper gave the item back (main.ts,
// cycle). The item goes to Cain as work, at once, in one line typed into his session, the way a passed item reaches
// him (relay). The owner hears nothing then. Only when it is in nobody's hands and its row is unchanged a day after
// Cain was given it does Cain get one plain line for the owner's next morning message. Nothing is pushed.
// Decided by the keeper's code from its own holds, its own clock and the list; kept in its own state, so a restart
// neither loses nor repeats it (one that comes between a line and its note can repeat that line). Neither line has the
// list's own text or the hold's words: Cain's has the item's id, the session's id and branch names, each checked, and
// the owner's has the item's Title on his site, only when the site would show it.
import { expired, openRows, rowHash, type Downtime, type Hold, type Holds } from "./core.ts";
import { lineProblem, linePrivate, surfaceLines } from "../surface/export/lib.ts";

export type RanOut = Record<string, { row: string; was: string; branches: string[]; given?: string }>;   // row: its hash when the hold ended
const MORNING = ["0630", "0705"];   // local: before the morning check-in at 7:10 asks for the morning message

const rowsOf = (list: string | null) => { const open = openRows(list); return (id: string) => open.has(id) ? rowHash(open.get(id)!.join("\n")) : null; };

// The laptop holds among those that just ended, on items still open.
export function noteRanOut(was: RanOut | undefined, ended: [string, Hold][], list: string | null): RanOut {
  const row = rowsOf(list), out: RanOut = { ...was };
  for (const [id, h] of ended) if (h.holder.startsWith("laptop:") && row(id)) out[id] = { row: row(id)!, was: h.holder, branches: h.branches };
  return out;
}

// The entries as read back from the keeper's state: only whole ones.
export const reviveRanOut = (j: any): RanOut => Object.fromEntries(Object.entries<any>(j && typeof j === "object" && !Array.isArray(j) ? j : {})
  .filter(([, r]) => typeof r?.row === "string" && typeof r.was === "string" && Array.isArray(r.branches) && (r.given === undefined || !Number.isNaN(Date.parse(r.given)))));

function titleOf(site: string | null, id: string, now: Date): string {
  try {
    const its = (surfaceLines(site ?? "") ?? []).filter((l) => l.id.toUpperCase() === id.toUpperCase());
    if (its.length === 1 && !lineProblem(its[0], now.getTime()) && !linePrivate(its[0])) return its[0].title;
  } catch { /* no name */ }
  return "something on your open list";
}

export const givenLine = (id: string, was: string, branches: string[]) =>
  `${id} was held on the laptop (${was}) and ran out: a day without a word, so it is yours now. Held on the laptop: `
  + `it may have work there that was never pushed, which you can't see, so don't start it over blindly. Read its row and /opt/cain/record.sh notes ${id}, then take it up, send it on, `
  + `or write on its row what it waits for. Not his go on anything, and nothing to tell him.${branches.length ? ` Its branches: ${branches.join(", ")}` : ""}`;
export const morningLine = (titles: string[]) =>
  `For Dane's next morning message, one small line under Needs you, as it is: "-# Stopped on your laptop, and not picked up yet: ${titles.join("; ")}." No push and no other message about it.`;

// Run at the end of each good round, with what that round saved. Returns the entries that stay.
export function ranOutPass(was: RanOut, d: { holds: Holds; downtime: Downtime; list: string | null; site: string | null; now: Date; tz: string; say: (line: string) => void }): RanOut {
  if (d.list === null) return was;
  const row = rowsOf(d.list), out: RanOut = {}, late: string[] = [];
  for (const [id, r] of Object.entries(was)) {
    if (d.holds[id] || row(id) !== r.row) continue;   // someone has it, or its row says what became of it
    out[id] = r;
    if (!r.given) { d.say(givenLine(id, r.was, r.branches)); out[id] = { ...r, given: d.now.toISOString() }; }
    else if (expired({ renewed: r.given } as Hold, d.now, d.downtime)) late.push(id);
  }
  const hm = d.now.toLocaleTimeString("en-GB", { timeZone: d.tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).replace(":", "");
  if (late.length && hm >= MORNING[0] && hm < MORNING[1]) {
    d.say(morningLine([...new Set(late.map((id) => titleOf(d.site, id, d.now)))]));
    for (const id of late) delete out[id];
  }
  return out;
}
