// Cards that wait out a planned restart (Cain 0.34.1). When the App is stopped on purpose (an install, a restart from
// Home Assistant), the link is gone for a few minutes, and a tap on a card meanwhile got Discord's "The application
// didn't respond in time": the tap was lost. So, as far as the stop allows, before the link exits every open card's
// answer buttons are shown greyed (disabled), and once the link is back they are put back as they were (core.ts
// pauseCards, unpauseCards). Only the buttons change: a card's words are never touched, so no edit of them (Cain's own
// included) can be undone by this. Link buttons (style 5, an address) stay as they are: they need no answer.
//
// What each greyed card's buttons were is kept in the link's own folder (/data/link/paused.json, written whole, synced
// and renamed into place), before the edit goes out: the custom ids it disabled, a hash of the whole tree, when, why, which run of the
// link greyed it, a token of its own (that grey and no other), and whether Discord confirmed the grey (state: pending
// until it answers, then greyed). A stop between the two leaves a pending entry, and the restore finds the card as it
// was and only drops it; only a confirmed grey turns his site's answers away. A record that can't be read (anything
// but no file yet) blocks every change to it: nothing is greyed or put back, and it is never written over.
//
// The restore puts a card's buttons back only while the card is still open in the link's record and Discord still shows
// every id the grey disabled, still disabled (review round 2 of PR 284: whatever else on it changed, which stays as it
// is now); a card answered, closed, removed or with none of those ids left is left as it is, and its entry goes. One
// that can't be put back safely (only some of them left, or some on again) is kept, so the stuck-card line reaches him. It runs again until each entry is settled, so a second restart in the middle of it loses nothing.
// Review round 1 of PR 284: the restore sets disabled back on those ids in the card as Discord shows it now, never an
// old copy. Stop and Resume are never greyed. A pending entry is dropped only after a grace (its grey may land late).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { writeSynced } from "./auth";

// A card greyed early (a Ship run let through, the install about a minute behind it) whose restart never came is put back
// after this, by the run of the link that greyed it. One greyed by an earlier run (a restart came) is put back at once.
export const PAUSE_BOUND_MS = 2 * 60_000;
// At a stop, all of it (every card's read and edit, side by side), before the link exits: well inside the 3 seconds s6
// gives every process left at the very end (the Dockerfile's S6_KILL_GRACETIME), should the stop reach it only then.
export const PAUSE_STOP_MS = 2_500;
export const PAUSE_EXIT_MS = 2_700;                  // the link's exit backstop, before s6's kill at 3 seconds
// The early grey's own limit, when nothing waits on it.
export const PAUSE_EARLY_MS = 30_000;
export const PAUSE_PENDING_GRACE_MS = 5 * 60_000;   // a pending grey may land late: kept this long
export const PAUSE_STUCK_MS = 30 * 60_000;          // can't be put back this long: he is told, and it is dropped
export const NEVER_GREYED = new Set(["k:stop", "k:resume"]);   // core.ts STOP and RESUME
export type PauseWhy = "stop" | "update";
export interface PausedCard {
  ids: { id: string; was: boolean }[];  // the custom ids the grey disabled, and each one's disabled before
  shape: string;                        // shapeOf the tree the grey left
  at: number; boot: string; why: PauseWhy;
  token: string;                        // this grey's own: a later grey of the same card is never mistaken for it
  state: "pending" | "greyed";          // greyed once Discord answered the edit
  failing?: number;                     // since when it couldn't be put back
}
export type Paused = Record<string, PausedCard>;   // by Discord message id
export interface PauseStore { load: () => Paused; save: (p: Paused) => void }

const interactive = (c: any) => !!c && typeof c === "object" && c.type !== 1 && typeof c.custom_id === "string";
const greyable = (c: any) => interactive(c) && !NEVER_GREYED.has(c.custom_id);
function walk(v: any, f: (c: any) => any): any {
  if (Array.isArray(v)) return v.map((x) => walk(x, f));
  if (!v || typeof v !== "object") return v;
  const o = f({ ...v });
  for (const k of ["components", "accessory"]) if (o[k] !== undefined) o[k] = walk(o[k], f);
  return o;
}
function each(v: any, f: (c: any) => void): void { walk(v, (c) => { f(c); return c; }); }

// The components with every answer button (anything with a custom id but Stop and Resume) disabled; link buttons as they are.
export function greyedComponents(components: any[]): any[] {
  return walk(components ?? [], (c) => (greyable(c) ? { ...c, disabled: true } : c));
}
export function greyIds(components: any[]): { id: string; was: boolean }[] {
  const out: { id: string; was: boolean }[] = [];
  each(components ?? [], (c) => { if (greyable(c) && c.disabled !== true) out.push({ id: c.custom_id, was: false }); });
  return out;
}
// The restore, on the components as Discord shows them now: disabled set back on exactly those ids, nothing else.
export function ungreyed(components: any[], ids: { id: string; was: boolean }[]): any[] {
  const was = new Map(ids.map((x) => [x.id, x.was]));
  return walk(components ?? [], (c) => (interactive(c) && was.has(c.custom_id) ? { ...c, disabled: was.get(c.custom_id) || undefined } : c));
}
// Review round 2 of PR 284: where the recorded ids stand on the card as Discord shows it now. greyed: every one is there
// and disabled (put back, whatever else changed); clear: every one is there and on (never greyed, or back already);
// none: none of them is there (replaced or taken off); mixed: anything else (not put back safely).
export function greyedState(components: any[] | undefined, ids: { id: string }[]): "greyed" | "clear" | "none" | "mixed" {
  const found = new Map<string, boolean>();
  each(components ?? [], (c) => { if (interactive(c)) found.set(c.custom_id, c.disabled === true); });
  const on = ids.filter((x) => found.has(x.id));
  if (!on.length) return "none";
  if (on.length < ids.length) return "mixed";
  if (on.every((x) => found.get(x.id))) return "greyed";
  return on.every((x) => !found.get(x.id)) ? "clear" : "mixed";
}
// Whether a message has an answer button still to tap (Stop and Resume aside).
export function answerable(components: any[] | undefined): boolean {
  let any = false;
  each(components ?? [], (c) => { if (greyable(c) && c.disabled !== true) any = true; });
  return any;
}
// The whole tree, every field and its nesting, keys in order. Only what Discord adds itself is normalized away (a
// numeric id, nulls, false, a select's 1 to 1, an empty emoji); Stop and Resume (and a row left empty) don't count.
function canon(v: any): any {
  if (Array.isArray(v)) return v.filter((x) => !NEVER_GREYED.has(x?.custom_id)).map(canon).filter((x) => !(x?.type === 1 && !x.components?.length));
  if (!v || typeof v !== "object") return v;
  const o: Record<string, unknown> = {};
  for (const k of Object.keys(v).sort()) {
    const x = canon(v[k]);
    if (x == null || x === false || (k === "id" && typeof x === "number") || (/^m(in|ax)_values$/.test(k) && x === 1)
      || (k === "emoji" && !Object.keys(x).length)) continue;
    o[k] = x;
  }
  return o;
}
export function shapeOf(components: any[] | undefined): string {
  return createHash("sha256").update(JSON.stringify(canon(components ?? []))).digest("hex");
}
export const stillGreyed = (components: any[] | undefined, e: PausedCard) => shapeOf(components) === e.shape;

// An entry the link puts back now: one an earlier run of the link greyed (a restart came), or its own once the bound
// passed or its Ship run ended without a restart (endedAt).
export const pauseDue = (e: PausedCard, boot: string, now: number, endedAt = -Infinity) =>
  e.boot !== boot || now - e.at >= PAUSE_BOUND_MS || (e.why === "update" && e.at <= endedAt);

function entry(v: any): PausedCard | null {
  if (!v || typeof v !== "object" || !Array.isArray(v.ids) || !v.ids.every((x: any) => typeof x?.id === "string" && typeof x?.was === "boolean")
    || typeof v.shape !== "string" || !Number.isFinite(v.at) || typeof v.boot !== "string"
    || (v.why !== "stop" && v.why !== "update") || typeof v.token !== "string" || !v.token
    || (v.state !== "pending" && v.state !== "greyed") || (v.failing !== undefined && !Number.isFinite(v.failing))) return null;
  const { ids, shape, at, boot, why, token, state, failing } = v;
  return { ids, shape, at, boot, why, token, state, ...(failing !== undefined ? { failing } : {}) };
}
// The file: {"cards": {<message id>: entry}}. No file yet is empty. Anything else that doesn't read whole (the file
// can't be opened, isn't JSON, or holds an entry that isn't one) throws: the link then changes nothing, says so, and
// tries again a minute later, so no entry is ever lost to a bad read.
export function pauseFile(path: string): PauseStore {
  return {
    load: () => {
      let text: string;
      try { text = readFileSync(path, "utf8"); } catch (e: any) { if (e?.code === "ENOENT") return {}; throw e; }
      let j: any;
      try { j = JSON.parse(text); } catch { throw new Error("its record of greyed cards isn't JSON"); }
      if (!j || typeof j !== "object" || !j.cards || typeof j.cards !== "object" || Array.isArray(j.cards)) throw new Error("its record of greyed cards has no cards in it");
      const out: Paused = {};
      for (const [id, v] of Object.entries(j.cards)) {
        const e = /^\d{1,25}$/.test(id) ? entry(v) : null;
        if (!e) throw new Error("its record of greyed cards holds an entry that doesn't read");
        out[id] = e;
      }
      return out;
    },
    save: (p) => writeSynced(path, JSON.stringify({ cards: p })),
  };
}
