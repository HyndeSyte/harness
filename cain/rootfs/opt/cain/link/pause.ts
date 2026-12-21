// Cards that wait out a planned restart (Cain 0.33.1). When the App is stopped on purpose (an install, a restart from
// Home Assistant), the link is gone for a few minutes, and a tap on a card meanwhile got Discord's "The application
// didn't respond in time": the tap was lost. So before the link exits, every open card's answer buttons are shown
// greyed (disabled), with one plain line saying why, and once the link is back they are put back as they were
// (core.ts pauseCards, unpauseCards). Link buttons (style 5, an address) stay as they are: they need no answer.
//
// What each greyed card was is kept in the link's own folder (/data/link/paused.json, written whole, synced and
// renamed into place), before its edit goes out: its words and components as Discord had them, the greyed words, when,
// why, and which run of the link greyed it. A stop between the two leaves an entry for a card that was never greyed,
// and the restore finds the card as it was and only drops the entry.
//
// The restore puts a card's buttons back only while Discord still shows exactly the greyed buttons and the card is
// still open in the link's record; a card answered, replaced, stripped or removed meanwhile is left as it is (only the
// line comes off, if it's still on it), and its entry goes. It runs again until each entry is settled, so a second
// restart in the middle of it loses nothing: a card still greyed keeps the words it had before the first one.
import { readFileSync } from "node:fs";
import { writeSynced } from "./auth";

export const PAUSE_STOP_LINE = "Cain is restarting. These buttons come back when he is back, usually in a few minutes.";
export const PAUSE_UPDATE_LINE = "Cain is restarting for an update. These buttons come back in a few minutes.";
export const PAUSE_LINES: readonly string[] = [PAUSE_STOP_LINE, PAUSE_UPDATE_LINE];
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
  content: string; components: any[];   // the card as Discord had it before it was greyed
  greyed: string;                       // the words it was greyed with (the line added)
  at: number; boot: string; why: PauseWhy;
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

// The pause line, taken off the end of a card's words (withLine put it on a line of its own).
const LINE_AT_END = new RegExp(`(?:^|\\n\\n)(?:${PAUSE_LINES.map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\s*$`);
export const hasPauseLine = (content: string) => LINE_AT_END.test(String(content ?? ""));
export const withoutPauseLine = (content: string) => String(content ?? "").replace(LINE_AT_END, "");

// An entry the link puts back now: one an earlier run of the link greyed (a restart came), or its own once the bound passed.
export const pauseDue = (e: PausedCard, boot: string, now: number) => e.boot !== boot || now - e.at >= PAUSE_BOUND_MS;

function entry(v: any): PausedCard | null {
  if (!v || typeof v !== "object" || typeof v.content !== "string" || !Array.isArray(v.components) || typeof v.greyed !== "string"
    || !Number.isFinite(v.at) || typeof v.boot !== "string" || (v.why !== "stop" && v.why !== "update")) return null;
  return { content: v.content, components: v.components, greyed: v.greyed, at: v.at, boot: v.boot, why: v.why };
}
// The file: {"cards": {<message id>: entry}}. None yet is empty; an entry that doesn't read is dropped (its card, if
// greyed, keeps its line until it closes: never words the link can't vouch for).
export function pauseFile(path: string, log: (line: string) => void = () => {}): PauseStore {
  return {
    load: () => {
      let text: string;
      try { text = readFileSync(path, "utf8"); } catch (e: any) { if (e?.code === "ENOENT") return {}; throw e; }
      let j: any;
      try { j = JSON.parse(text); } catch { log("its record of greyed cards doesn't read: started over"); return {}; }
      const out: Paused = {};
      for (const [id, v] of Object.entries(j?.cards ?? {})) { const e = /^\d{1,25}$/.test(id) ? entry(v) : null; if (e) out[id] = e; }
      return out;
    },
    save: (p) => writeSynced(path, JSON.stringify({ cards: p })),
  };
}
