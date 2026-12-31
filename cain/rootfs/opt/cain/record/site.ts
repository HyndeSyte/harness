// A tap on his own list (surface/shared/act.ts), as the link files it once checked: the sender `site`, with one thing op
// read at a base. Pure: the keeper (core.ts plan) reads and writes.
//
// What must always be true:
//   - Only this machine's own queue speaks for `site`, and it may change one thing, as read, and that item's own row:
//     closed when he ends the thing, put back when he takes that tap back.
//   - A row that can't move with the thing (held, a commitment still out, moved since) stays as it is, and whoever has it
//     is told. No row is ever lost, copied twice, or put over a newer one.
//   - Taking a tap back names that tap's request, and restores only what the record says it moved, while the thing is as it
//     left it: a Done row goes only when it is the very one the tap wrote.
//   - What Cain is told names the item and the tap, never the thing's words.
import { ACTS, type Act, STEP_NEXT, stepMark } from "../surface/shared/act.ts";
import { closeRow, inDone, openAnyCase, putBack, shortDate, type Commitments, type Holds } from "./core.ts";
import { laterRows, type ThingOp } from "./things.ts";

export const SITE = "site";
export const SITE_ID = /^site-/i;                       // its request ids
// The keeper takes one by this one rename, before it reads it; the link takes one back by removing its first name
// (link/act.ts). So only one of the two can happen.
export const takenName = (file: string) => file.replace(/(\.taken)?\.json$/, ".taken.json");
export const TAP_EVIDENCE = "his tap on his site, ";
export const SITE_SETS = ["who", "whom", "when", "back", "next", "mine", "choice", "steps", "end", "ended", "moved"];
const ITEM_THING = /^P\d+$/;                            // one put off (L) or with no item (N) has no open row

// The row a tap moved, as its line stood, and the Done row that tap wrote.
export type RowWas = { list: "open" | "later"; line: string; done?: string };
// For taking a tap back: the thing's hash as it now stands, and that row.
export type Tapped = { now: string; row?: RowWas };
export type SiteOp = Extract<ThingOp, { item: string }> & { act: Act["act"]; at: string; undoes?: string };   // undoes: the request of the tap it takes back

export const siteSummary = (act: string) => `A tap on his site: ${act}`;

export function siteProblem(j: any): string | null {
  const o = j.ops?.[0];
  if (j.kind !== "change" || !Array.isArray(j.ops) || j.ops.length !== 1 || o?.op !== "thing") return "site may send one thing op and nothing else";
  if (typeof o.item !== "string" || o.new !== undefined || o.was !== undefined || typeof o.base !== "string") return "site changes one thing, at its base";
  if (!ACTS.includes(o.act) || j.summary !== siteSummary(o.act)) return "site names the tap, and says no more";
  if (typeof o.at !== "string" || new Date(Date.parse(o.at) || 0).toISOString() !== o.at) return "site gives the tap's time";
  const odd = Object.keys(o.set ?? {}).find((k) => !SITE_SETS.includes(k));
  if (odd !== undefined) return `site can't set ${/^[A-Za-z]{1,20}$/.test(odd) ? odd : "that"}`;
  if (o.act !== "undo" && o.set?.end !== (o.act === "done" || o.act === "gone" ? o.act : o.act === "back" ? null : undefined)) return "site ends a thing by done or gone alone";
  if (o.act === "step" && (o.set?.who !== "cain" || typeof o.set.next !== "string" || o.set.mine !== null)) return "a step he did leaves the thing with Cain, says what's next, and clears his part";
  if (o.act !== "step" && o.act !== "undo" && o.set?.mine !== undefined) return "site clears his part with a step alone";
  const given = (o.act === "take" || o.act === "pick") && o.set?.who === "cain" && Array.isArray(o.set.steps) && o.set.steps.find((s: any) => s?.s === "now")?.who === "cain";
  if (o.act !== "step" && o.act !== "undo" && o.set?.steps !== undefined && !given) return "site moves a track with a step alone, or gives Cain the one that is on";
  if (o.row !== undefined || (o.act === "undo" ? typeof o.undoes !== "string" || !SITE_ID.test(o.undoes) : o.undoes !== undefined)) return "site takes back one named tap, and sends no row";
  return null;
}

// The tap, with the mark its thing had set again over the new words where the shared rule keeps it. was: the thing before,
// with no stale mark. So `over` is what the mark was set over, and things.ts judges it as any other.
export function withMark(o: SiteOp, was: any): SiteOp {
  const shows = was && stepMark(was, o.act, o.set);
  return shows ? { ...o, set: { ...o.set, shows }, over: was } : o;
}

const when = (iso: string, tz: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz })
  .format(new Date(iso)).replace(/\u202f/g, " ");

export type SiteRows = {
  pending?: string; later?: string; row?: RowWas;   // the lists with the row moved, and that row
  note?: string; tell?: string;                     // for the session that holds the item; for Cain
};

// The row that goes with a tap. req: its request. row: what the tap it takes back moved. store null: it can't be read.
export function siteRows(o: SiteOp, req: string, row: RowWas | undefined, pending: string | null, later: string | null, holds: Holds, store: Commitments | null, now: Date, tz: string): SiteRows {
  const id = o.item, h = holds[id], held = h ? ` ${id} is held by ${h.holder}.` : "";
  const open = openAnyCase(pending, id), off = laterRows(later)?.get(id);
  if (o.act === "take") return { tell: `Dane gave you ${id} with a tap on his site.${held} Read it in state/life.json and start on it.` };
  if (o.act === "pick") return { tell: `Dane chose an answer for ${id} on his site.${held} Its next step in state/life.json is his choice: start on it.` };
  if (o.act === "step") {
    const said = `Dane did the step of ${id} with a tap on his site`;
    const did = o.set!.next !== STEP_NEXT ? "What he did is in its next step in state/life.json"
      : `What he did didn't fit in its next step in state/life.json; the record's commit of this tap shows it (git log -1 -p --grep="request ${req}," -- state/life.json)`;
    const todo = `${did}: write the next step and whose it is there, or end it if that was the last one.`;
    return h && h.holder !== "cain" ? { note: `${said}. ${todo}`, tell: `${said}.${held} What comes next is theirs to write; they have a note.` } : { tell: `${said}. ${todo}` };
  }
  if (o.act === "done" || o.act === "gone") {
    // One put off: its line leaves state/later.md with the thing's end (core.ts).
    if (!open.length) return off ? { row: { list: "later", line: later!.split("\n")[off.line].replace(/\r$/, "") } } : {};
    const said = `Dane ended ${id} on his site (${o.act})`;
    if (h) return h.holder === "cain" ? { tell: `${said}. You hold it, so its row is still open: stop, and close it.` }
      : { note: `${said}. Its row is still open because you hold it: stop, and close it.`, tell: `${said}.${held} Its row stays open until they close it; they have a note.` };
    const why = !store ? "its commitments can't be read" : store.list.some((c) => c.item === id && c.state === "outstanding") ? "it still holds a commitment" : "";
    const evidence = `${TAP_EVIDENCE}${when(o.at, tz)}`, e = why ? null : closeRow(pending!, id, evidence, shortDate(now, tz));
    if (!e || !("text" in e)) return { tell: `${said}, but its row is still open: ${why || "the keeper couldn't close it"}. Settle that and close it.` };
    const done = e.text.split("\n").find((l) => l.startsWith(`| ${id} `) && l.includes(evidence));   // newest first
    return { pending: e.text, row: { list: "open", line: open[0], ...(done ? { done: done.replace(/\r$/, "") } : {}) } };
  }
  if (o.act === "undo") {
    const said = `Dane took back his tap on ${id} on his site: it is as it was before.`, read = " Read it again before your next step on it.";
    if (!row) return { tell: said + held + read, ...(h && h.holder !== "cain" ? { note: said + read } : {}) };
    if (!open.length && !off) {
      const e = putBack(row.list === "open" ? pending : later, id, row);
      if (e !== null) return { [row.list === "open" ? "pending" : "later"]: e, tell: said + read };
    }
    return { tell: `${said} Its row had moved since, so it was left: put it right.` };
  }
  // back, and later: a thing of an item needs its row among the open ones.
  if (o.act === "back" && ITEM_THING.test(id) && !open.length) return { tell: `Dane brought ${id} back on his site. Its row isn't open${inDone(pending, id) ? " (it's in Done)" : ""}: open it again.` };
  if (o.act === "back" && off) return { tell: `Dane brought ${id} back on his site. It's still among those put off: start it.` };
  return {};
}
