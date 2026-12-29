// Run time, for expiries the wall clock mustn't decide (own-user review, point 1). The Pi has no
// clock chip: until it syncs, its wall clock may be far behind, and a sync can step it either way.
// An expiry judged by Date.now() could then drop an entry at once (a forward step) or keep it for
// ever (a backward one). So each entry carries a Stamp: the kernel's boot id, the time since boot
// then (monotonic, never stepped), and the run time it had already lived before that moment. Within
// one boot its age is read from the monotonic clock alone. Across a boot, the time the Pi was off
// isn't known, so it isn't counted: the age is what the entry had lived until its store last saved
// in that boot, plus the time since this boot (at least that much has passed). So an age is never
// more than the real one, and an entry is never dropped early, whatever the wall clock does.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

export interface Clock { boot(): string; mono(): number }        // mono: ms since that boot
export interface Stamp { boot: string; mono: number; ran: number }
export interface SavedAt { boot: string; mono: number }

// The kernel's boot id and its uptime. Where either can't be read, this process stands in for a
// boot (its own id, its own run time from 0), which only ever counts less time, never more.
function systemClockNow(): Clock {
  let boot = "", base = 0;
  try {
    const b = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    const up = Number(readFileSync("/proc/uptime", "utf8").split(" ")[0]) * 1000;
    if (/^[0-9a-f-]{36}$/.test(b) && Number.isFinite(up) && up >= 0) { boot = b; base = up - performance.now(); }
  } catch { /* below */ }
  if (!boot) { boot = `process-${randomUUID()}`; base = 0; }
  return { boot: () => boot, mono: () => Math.max(0, base + performance.now()) };
}
export const systemClock: Clock = systemClockNow();

export const stamp = (c: Clock = systemClock): Stamp => ({ boot: c.boot(), mono: c.mono(), ran: 0 });

export const validStamp = (s: any): s is Stamp => !!s && typeof s === "object" && typeof s.boot === "string" && s.boot !== ""
  && Number.isFinite(s.mono) && s.mono >= 0 && Number.isFinite(s.ran) && s.ran >= 0;

// How long the entry has run since it was stamped, in ms (see above). saved: where its store last
// saved, for an entry from another boot (what it had lived by then counts).
export function ranSince(s: Stamp, c: Clock = systemClock, saved?: SavedAt): number {
  if (s.boot === c.boot()) return s.ran + Math.max(0, c.mono() - s.mono);
  const before = saved && saved.boot === s.boot ? Math.max(0, saved.mono - s.mono) : 0;
  return s.ran + before + c.mono();
}

// The same entry stamped in this boot, its age unchanged: so a store loaded after a boot judges
// it from here on by this boot's clock. An entry with no stamp (written before stamps) starts now.
export function carry(s: unknown, c: Clock = systemClock, saved?: SavedAt): Stamp {
  if (!validStamp(s)) return stamp(c);
  if (s.boot === c.boot()) return s;
  return { boot: c.boot(), mono: 0, ran: ranSince(s, c, saved) - c.mono() };
}

// A marker file's text: the wall time (shown, never judged) and its stamp. An old marker holds the
// wall time alone: its stamp is now, so its window starts again (later, never earlier).
export const markerText = (wall: number, s: Stamp) => `${wall} ${s.boot} ${s.mono} ${s.ran}`;
export function readMarker(text: string, c: Clock = systemClock): { wall: number; run: Stamp } | null {
  const [w, boot, mono, ran] = text.trim().split(" ");
  const wall = Number(w);
  if (!Number.isSafeInteger(wall) || wall <= 0) return null;
  const s = { boot, mono: Number(mono), ran: Number(ran) };
  return { wall, run: validStamp(s) ? s : stamp(c) };
}
