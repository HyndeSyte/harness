// A laptop session's hold that ran out: a day without a word, so the record keeper gave the item back (main.ts,
// cycle). The item goes to Cain as work, at once, in one line typed into his session, the way a passed item reaches
// him (relay). The owner hears nothing then. Only when it is in nobody's hands and its row is unchanged a day after
// Cain was given it does Cain get one plain line for the owner's next morning message. Nothing is pushed.
// Decided by the keeper's code from its own holds, its own clock and the list; kept in its own state.
// The delivery guarantee: each line is told once while the keeper runs. Progress is saved after each line that was
// relayed, before the next one; a line whose relay failed stays for the next round, and a line told while the state
// can't be saved is remembered in the keeper's memory, matched to the entry as it was last saved, so it is not told
// again while it runs. A restart before a told line is saved, including while saves keep failing, can repeat that line once.
// A hold that runs out while the list can't be read is kept with its row unknown and settled at the first round that
// can read it: dropped instead when the record's history shows its row changed after the lapse (changedAfter: the
// lapse is the record's commit the keeper stood on when the hold ended, kept as seen, since commit clocks are not the
// keeper's), and otherwise kept with its row as it is then. Neither line has the list's own text or the hold's words:
// Cain's has the item's id, the session's id and branch names, each checked, and the owner's has the item's Title on
// his site, only when the site would show it.
import { expired, ITEM, okBranch, openRows, rowHash, SESSION, type Downtime, type Hold, type Holds } from "./core.ts";
import { lineProblem, linePrivate, surfaceLines } from "../surface/export/lib.ts";

// row: its hash when the hold ended, or UNKNOWN; at: when it ended; seen: the record's commit then, for an unknown row.
export type Entry = { row: string; was: string; branches: string[]; at: string; seen?: string; given?: string };
export type RanOut = Record<string, Entry>;
// What was told but not saved yet, by item: the entry as last saved when it was told (base), and the entry as told,
// or null when it was told and is to go. Kept in the keeper's memory only, so a save that keeps failing never repeats
// a line while the keeper runs.
export type Unsaved = Map<string, { base: string; now: Entry | null }>;
export const UNKNOWN = "?";   // the row, when the hold ran out while the list couldn't be read
const MORNING = ["0630", "0705"];   // local: before the morning check-in at 7:10 asks for the morning message
const SHA = /^[0-9a-f]{40}$/;

const rowsOf = (list: string | null) => { const open = openRows(list); return (id: string) => open.has(id) ? rowHash(open.get(id)!.join("\n")) : null; };

// The laptop holds among those that just ended, on items still open; with the row unknown when the list can't be read,
// and then the record's commit the keeper stood on (seen), so its history after the lapse can be read when it settles.
export function noteRanOut(was: RanOut | undefined, ended: [string, Hold][], list: string | null, now: Date, seen: string | null = null): RanOut {
  const row = rowsOf(list), out: RanOut = { ...was };
  for (const [id, h] of ended) {
    if (!h.holder.startsWith("laptop:")) continue;
    const r = list === null ? UNKNOWN : row(id);
    if (r) out[id] = { row: r, was: h.holder, branches: [...h.branches], at: now.toISOString(),
      ...(r === UNKNOWN && seen && SHA.test(seen) ? { seen } : {}) };
  }
  return out;
}

// The entries as read back from the keeper's state: only whole ones, each value checked before it goes into a line.
// dropped counts the entries left out, so the caller saves the state once and a bad entry leaves the disk.
export function reviveRanOut(j: any, log: (m: string) => void = (m) => console.log(`[record] ${m}`)): { entries: RanOut; dropped: number } {
  const entries: RanOut = {};
  let dropped = 0;
  const time = (t: unknown) => typeof t === "string" && !Number.isNaN(Date.parse(t));
  for (const [id, r] of Object.entries<any>(j && typeof j === "object" && !Array.isArray(j) ? j : {})) {
    const why = !ITEM.test(id) ? "its id isn't an item id"
      : !r || typeof r !== "object" ? "it isn't an entry"
      : typeof r.row !== "string" || !(r.row === UNKNOWN || SHA.test(r.row)) ? "its row isn't a row hash"
      : typeof r.was !== "string" || !SESSION.test(r.was) ? "it wasn't held by a laptop session"
      : !Array.isArray(r.branches) || !r.branches.every(okBranch) ? "a branch isn't a branch name"
      : !time(r.at) ? "its time isn't a time"
      : r.seen !== undefined && (typeof r.seen !== "string" || !SHA.test(r.seen)) ? "its commit isn't a commit"
      : r.given !== undefined && !time(r.given) ? "its time isn't a time" : null;
    if (why) { dropped++; log(`a laptop hold that ran out was dropped from the keeper's state: ${why}${ITEM.test(id) ? ` (${id})` : ""}`); continue; }
    entries[id] = { row: r.row, was: r.was, branches: [...r.branches], at: r.at, ...(r.seen !== undefined ? { seen: r.seen } : {}),
      ...(r.given !== undefined ? { given: r.given } : {}) };
  }
  return { entries, dropped };
}

function titleOf(site: string | null, id: string, now: Date): string | null {
  try {
    const its = (surfaceLines(site ?? "") ?? []).filter((l) => l.id.toUpperCase() === id.toUpperCase());
    if (its.length === 1 && !lineProblem(its[0], now.getTime()) && !linePrivate(its[0])) return its[0].title;
  } catch { /* no name */ }
  return null;
}

export const givenLine = (id: string, was: string, branches: string[]) =>
  `${id} was held on the laptop (${was}) and ran out: a day without a word, so it is yours now. Held on the laptop: `
  + `it may have work there that was never pushed, which you can't see, so don't start it over blindly. Read its row and /opt/cain/record.sh notes ${id}, then take it up, send it on, `
  + `or write on its row what it waits for. Not his go on anything, and nothing to tell him.${branches.length ? ` Its branches: ${branches.join(", ")}` : ""}`;
// One part per showable title (with its count when items share it), and the rest as a count: every item is in it.
export function morningParts(titles: (string | null)[]): string[] {
  const by = new Map<string, number>();
  let rest = 0;
  for (const t of titles) if (t === null) rest++; else by.set(t, (by.get(t) ?? 0) + 1);
  const parts = [...by].map(([t, n]) => n > 1 ? `${t} (${n} items)` : t);
  if (rest) parts.push(by.size ? `${rest} other ${rest > 1 ? "things" : "thing"} on your open list`
    : rest > 1 ? `${rest} things on your open list` : "something on your open list");
  return parts;
}
// The morning line: its head, the parts joined, its tail. "his" is the owner: the line names no one.
export const MORNING_HEAD = `For his next morning message, one small line under Needs you, as it is: "-# Stopped on your laptop, and not picked up yet: `;
export const MORNING_TAIL = `." No push and no other message about it.`;
export const morningLine = (titles: (string | null)[]) => MORNING_HEAD + morningParts(titles).join("; ") + MORNING_TAIL;

type Pass = { holds: Holds; downtime: Downtime; list: string | null; site: string | null; now: Date; tz: string;
  say: (line: string) => boolean;          // true only when the line was relayed
  save: (kept: RanOut) => boolean;         // writes the keeper's state with these entries; true when it did
  unsaved: Unsaved;                        // what was told and not saved yet, kept between rounds in memory
  // Whether the record's history shows the row changed after the entry's lapse; null when it can't be read now.
  changedAfter?: (id: string, e: Entry) => boolean | null };

// Run at the end of each good round, with the entries as the keeper's state last saved them. Returns those that stay.
export function ranOutPass(was: RanOut, d: Pass): RanOut {
  if (d.list === null) return was;
  const said = (line: string) => { try { return d.say(line) === true; } catch { return false; } };
  const saved = (kept: RanOut) => { try { return d.save(kept) === true; } catch { return false; } };
  // The entries as last saved: what a marker is matched against, now and at the next round.
  let base: RanOut = { ...was };
  const baseOf = (id: string) => JSON.stringify(base[id] ?? null);
  // What was told and not saved yet counts as told, for the entry it was told about. A marker made for another
  // entry (a new lapse, or one changed on the disk since) is dropped, and the entry as it is now is used.
  const cur: RanOut = {};
  for (const [id, r] of Object.entries(was)) {
    const u = d.unsaved.get(id);
    if (!u) { cur[id] = r; continue; }
    if (u.base !== JSON.stringify(r)) { d.unsaved.delete(id); cur[id] = r; continue; }
    if (u.now !== null) cur[id] = u.now;
  }
  for (const id of [...d.unsaved.keys()]) if (!(id in was)) d.unsaved.delete(id);
  const row = rowsOf(d.list);
  let dirty = JSON.stringify(cur) !== JSON.stringify(was), stop = false;
  const keep = (): boolean => {
    if (!saved(cur)) { stop = true; return false; }
    base = { ...cur }; d.unsaved.clear(); dirty = false; return true;
  };
  if (d.unsaved.size) keep();   // a line told and not saved: nothing new is told until a save works
  for (const id of Object.keys(cur)) {
    const r = cur[id], now = row(id);
    if (r.row === UNKNOWN && now && !d.holds[id]) {
      let moved: boolean | null;
      try { moved = d.changedAfter ? d.changedAfter(id, r) : false; } catch { moved = null; }
      if (moved === null) continue;                                     // its history can't be read: a later round
      if (moved) { delete cur[id]; dirty = true; continue; }            // its row says what became of it
      cur[id] = { ...r, row: now }; dirty = true; continue;             // settled: its row as it is now
    }
    if (d.holds[id] || now !== r.row) { delete cur[id]; dirty = true; }   // someone has it, or its row says what became of it
  }
  const late: string[] = [];
  for (const id of Object.keys(cur)) {
    const r = cur[id];
    if (r.row === UNKNOWN) continue;
    if (!r.given) {
      if (stop || !said(givenLine(id, r.was, r.branches))) continue;   // the next round tries again
      const told = baseOf(id);
      cur[id] = { ...r, given: d.now.toISOString() };
      d.unsaved.set(id, { base: told, now: cur[id] });
      dirty = true; keep();
    } else if (expired({ renewed: r.given } as Hold, d.now, d.downtime)) late.push(id);
  }
  const hm = d.now.toLocaleTimeString("en-GB", { timeZone: d.tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).replace(":", "");
  if (late.length && !stop && hm >= MORNING[0] && hm < MORNING[1] && said(morningLine(late.map((id) => titleOf(d.site, id, d.now))))) {
    for (const id of late) { d.unsaved.set(id, { base: baseOf(id), now: null }); delete cur[id]; }
    dirty = true; keep();
  }
  if (dirty && !stop) keep();
  return cur;
}
