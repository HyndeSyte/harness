// Work on the owner's laptop that went quiet: said to his phone once, by its name. The probe's loop (main.ts) runs it
// every 5 minutes, as root, with no model call.
// - Quiet: a laptop session holds an open item and there was no word on it for QUIET_MS, an hour before the record
//   keeper gives the item back. Counted as the keeper counts it, without the time he was down. A working session
//   renews all it holds every few hours, so a laptop that is off or away and holds nothing is never named.
// - Kept, one entry an item: the last word on it, and whether it was told. What goes quiet in the night is kept then
//   and told at DAY_FROM, also when the keeper has given the item back by that time.
// - Over: a newer word on the item, its row in Done, or the hold gone before the keeper would have ended it (its
//   holder let it go). Not told yet: forgotten. Told: one line without a push.
// The keeper's file or the list missing, unreadable or old: nothing is judged, told or forgotten at that pass.
// The missed nightly check, Builds and installs are not this file's.
import { HOLD_IDLE_MS, idleMs, inDone, openRows, parseHolds, type Hold } from "../record/core.ts";
import { lineProblem, linePrivate, surfaceLines } from "../surface/export/lib.ts";

const H = 3_600_000;
export const QUIET_MS = HOLD_IDLE_MS - H;
const FRESH_MS = H / 2, FORGET_MS = 7 * 24 * H, DAY_FROM = 7, DAY_TO = 22;
const LINE_BYTES = 390;       // notice.sh say cuts a line at 400

interface Entry { since: number; told?: number; maybe?: boolean; over?: boolean }   // maybe: a send ran out of time and may have gone
export interface LaptopDeps {
  now: number; tz: string;                                       // now in milliseconds
  holds: () => string | null; list: () => string | null; site: () => string | null;   // null: missing or unreadable
  kept: () => string | null; keep: (text: string) => void;
  say: (line: string, quiet?: "quiet") => number;                // notice.sh say: 0 once his bot took it, 28 when it may have
}

// The entries kept. One that isn't an entry is dropped: at worst its item is told once more, while it is still held.
function entries(text: string | null): Record<string, Entry> {
  let j: any = null;
  try { j = JSON.parse(text ?? ""); } catch { /* none */ }
  return Object.fromEntries(Object.entries<any>(j && typeof j === "object" ? j : {}).filter(([, e]) => Number.isFinite(e?.since)));
}
// An item's name is its Title on his site, only when the site would show that line: never the open list's own text.
function namesOf(text: string | null, now: number): (id: string) => string {
  let lines: ReturnType<typeof surfaceLines> = null;
  try { lines = surfaceLines(text ?? ""); } catch { /* no names */ }
  return (id) => {
    const its = (lines ?? []).filter((l) => l.id.toUpperCase() === id.toUpperCase());
    return its.length === 1 && !lineProblem(its[0], now) && !linePrivate(its[0]) ? its[0].title.replace(/[\\_*~`|]/g, "\\$&") : "something on your open list";
  };
}

export function laptopPass(d: LaptopDeps): void {
  const { now, tz } = d, list = d.list(), open = openRows(list);
  let st: any = null;
  try { st = JSON.parse(d.holds() ?? ""); } catch { return; }
  const holds = parseHolds(JSON.stringify(st?.holds ?? null));
  if (!holds || !open.size || !(now - Date.parse(st.alive) < FRESH_MS)) return;
  const idle = (since: number) => idleMs({ renewed: new Date(since).toISOString() } as Hold, new Date(now), Array.isArray(st.downtime) ? st.downtime : []);
  const kept = entries(d.kept()), before = JSON.stringify(kept), save = () => d.keep(JSON.stringify(kept));

  for (const [id, h] of Object.entries(holds)) {
    const since = Date.parse(h.renewed);
    if (h.holder.startsWith("laptop:") && open.has(id) && idle(since) >= QUIET_MS && !(kept[id]?.since >= since)) kept[id] = { since };
  }
  const at = (t: number, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...o }).format(t).replace(/\u202f/g, " ");
  const news: string[] = [], back: string[] = [];
  // Judged at every pass, the night's too: a hold let go in the night looks like one the keeper ended by the morning.
  for (const [id, e] of Object.entries(kept)) {
    const h = holds[id];
    if (e.over || (!open.has(id) && inDone(list, id)) || (h ? Date.parse(h.renewed) > e.since : idle(e.since) <= HOLD_IDLE_MS)) {
      if (e.told) { e.over = true; back.push(id); } else delete kept[id];
    } else if (!e.told) { if (open.has(id)) news.push(id); }
    else if (!h && now - e.told > FORGET_MS) delete kept[id];
  }
  if (JSON.stringify(kept) !== before) save();
  const hour = Number(at(now, { hour: "numeric", hourCycle: "h23" }));
  if (hour < DAY_FROM || hour >= DAY_TO || !(news.length || back.length)) return;

  const name = namesOf(d.site(), now);
  // As many as fit in one line; the rest go at the next pass. Kept before it is sent: with no place to keep it, it isn't sent.
  const send = (ids: string[], head: string, part: (id: string) => string, tail: string, quiet?: "quiet"): [string[], number] => {
    const line = (n: number) => `**${head}** ${ids.slice(0, n).map(part).join("; ")}.${tail}`;
    let n = ids.length;
    while (n > 1 && Buffer.byteLength(line(n)) > LINE_BYTES) n--;
    save();
    return [ids.slice(0, n), d.say(line(n), quiet)];
  };
  if (news.length) {
    const [ids, rc] = send(news, "Work on your laptop went quiet:",
      (id) => `${name(id)} (no word since ${at(kept[id].since, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })})`,
      " If it stopped partway, ask Cain to take it over.");
    // One that may have gone is sent once more, then counts as told. Any other failure: again at the next pass.
    for (const id of ids) if (rc === 0 || (rc === 28 && kept[id].maybe)) kept[id].told = now; else if (rc === 28) kept[id].maybe = true;
    save();
  }
  if (back.length) {
    const [ids, rc] = send(back, "Laptop work is moving again, or done:", name, "", "quiet");
    if (rc === 0 || rc === 28) for (const id of ids) delete kept[id];
    save();
  }
}
