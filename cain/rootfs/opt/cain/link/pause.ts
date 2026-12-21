// Cards that wait out a planned restart (Cain 0.33.1). When the App is stopped on purpose (an install, a restart from
// Home Assistant), the link is gone for a few minutes, and a tap on a card meanwhile got Discord's "The application
// didn't respond in time": the tap was lost. So, as far as the stop allows, before the link exits every open card's
// answer buttons are shown greyed (disabled), and once the link is back they are put back as they were (core.ts
// pauseCards, unpauseCards). Only the buttons change: a card's words are never touched, so no edit of them (Cain's own
// included) can be undone by this. Link buttons (style 5, an address) stay as they are: they need no answer.
//
// What each greyed card's buttons were is kept in the link's own folder (/data/link/paused.json, written whole, synced
// and renamed into place), before the edit goes out: its components as Discord had them, when, why, which run of the
// link greyed it, a token of its own (that grey and no other), and whether Discord confirmed the grey (state: pending
// until it answers, then greyed). A stop between the two leaves a pending entry, and the restore finds the card as it
// was and only drops it; only a confirmed grey turns his site's answers away. A record that can't be read (anything
// but no file yet) blocks every change to it: nothing is greyed or put back, and it is never written over.
//
// The restore puts a card's buttons back only while Discord still shows exactly the greyed buttons and the card is
// still open in the link's record; a card answered, replaced, stripped or removed meanwhile is left as it is, and its
// entry goes. It runs again until each entry is settled, so a second restart in the middle of it loses nothing.
import { readFileSync } from "node:fs";
import { writeSynced } from "./auth";

// A card greyed early (a Ship run let through, the install about a minute behind it) whose restart never came is put back
// after this, by the run of the link that greyed it. One greyed by an earlier run (a restart came) is put back at once.
export const PAUSE_BOUND_MS = 10 * 60_000;
// At a stop, all of it (every card's read and edit, side by side), before the link exits: well inside the 3 seconds s6
// gives every process left at the very end (the Dockerfile's S6_KILL_GRACETIME), should the stop reach it only then.
export const PAUSE_STOP_MS = 2_500;
// The early grey's own limit, when nothing waits on it.
export const PAUSE_EARLY_MS = 30_000;
export type PauseWhy = "stop" | "update";
export interface PausedCard {
  components: any[];                    // the card's buttons as Discord had them before they were greyed
  at: number; boot: string; why: PauseWhy;
  token: string;                        // this grey's own: a later grey of the same card is never mistaken for it
  state: "pending" | "greyed";          // greyed once Discord answered the edit
}
export type Paused = Record<string, PausedCard>;   // by Discord message id
export interface PauseStore { load: () => Paused; save: (p: Paused) => void }

const interactive = (c: any) => !!c && typeof c === "object" && c.type !== 1 && typeof c.custom_id === "string";
function walk(v: any, f: (c: any) => any): any {
  if (Array.isArray(v)) return v.map((x) => walk(x, f));
  if (!v || typeof v !== "object") return v;
  const o = f({ ...v });
  for (const k of ["components", "accessory"]) if (o[k] !== undefined) o[k] = walk(o[k], f);
  return o;
}
function each(v: any, f: (c: any) => void): void { walk(v, (c) => { f(c); return c; }); }

// The components with every answer button (anything with a custom id) disabled; link buttons as they are.
export function greyedComponents(components: any[]): any[] {
  return walk(components ?? [], (c) => (interactive(c) ? { ...c, disabled: true } : c));
}
// Whether a message has an answer button still to tap.
export function answerable(components: any[] | undefined): boolean {
  let any = false;
  each(components ?? [], (c) => { if (interactive(c) && c.disabled !== true) any = true; });
  return any;
}
// Components as the restore compares them: what each is and does, and whether it's disabled. Fields Discord adds to
// its answer (a component's own id, an empty emoji) don't count.
export function shapeOf(components: any[] | undefined): string {
  const out: unknown[] = [];
  each(components ?? [], (c) => out.push([c.type ?? null, c.style ?? null, String(c.label ?? ""), String(c.custom_id ?? c.url ?? ""), c.disabled === true]));
  return JSON.stringify(out);
}
export const stillGreyed = (components: any[] | undefined, e: PausedCard) => shapeOf(components) === shapeOf(greyedComponents(e.components));

// An entry the link puts back now: one an earlier run of the link greyed (a restart came), or its own once the bound passed.
export const pauseDue = (e: PausedCard, boot: string, now: number) => e.boot !== boot || now - e.at >= PAUSE_BOUND_MS;

function entry(v: any): PausedCard | null {
  if (!v || typeof v !== "object" || !Array.isArray(v.components) || !Number.isFinite(v.at) || typeof v.boot !== "string"
    || (v.why !== "stop" && v.why !== "update") || typeof v.token !== "string" || !v.token
    || (v.state !== "pending" && v.state !== "greyed")) return null;
  return { components: v.components, at: v.at, boot: v.boot, why: v.why, token: v.token, state: v.state };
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
