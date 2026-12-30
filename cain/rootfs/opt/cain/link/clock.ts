// Run time, for expiries (own-user review, point 1): the Pi has no clock chip, so its wall clock may
// step either way. A Stamp is the boot id, the time since boot then, and the run time lived before.
// Within a boot, age is read from the monotonic clock; across one, the time off isn't counted (what
// it lived until its store last saved, plus this boot's uptime). An age is never more than the real one.
// A wait (a marker) saves its age now and then (checkpoint), so reboots shorter than it add up.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

export interface Clock { boot(): string; mono(): number }        // mono: ms since that boot
export interface Stamp { boot: string; mono: number; ran: number }
export interface SavedAt { boot: string; mono: number }

// The kernel's boot id and uptime; failing either, this process stands in for a boot (counts less, never more).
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

// A boot id this process made up (no kernel id or uptime): its time since boot is only this process's.
export const uncertain = (boot: string) => boot.startsWith("process-");
// What s lived in its own boot up to where its store last saved: all that's proven of a foreign stamp.
const proven = (s: Stamp, saved?: SavedAt) => s.ran + (saved && saved.boot === s.boot ? Math.max(0, saved.mono - s.mono) : 0);

// Run time since s, ms. saved: where its store last saved, for an entry from another boot. Across two
// kernel boots this boot's whole uptime counts; when either side's id is made up, only the proven part
// (the uptime may hold time from before s), and carry() counts on from the current sample.
export function ranSince(s: Stamp, c: Clock = systemClock, saved?: SavedAt): number {
  if (s.boot === c.boot()) return s.ran + Math.max(0, c.mono() - s.mono);
  return proven(s, saved) + (uncertain(s.boot) || uncertain(c.boot()) ? 0 : c.mono());
}

// s restamped in this boot, its age unchanged, from one sample of the clock. No stamp (written before
// stamps): it starts now.
export function carry(s: unknown, c: Clock = systemClock, saved?: SavedAt): Stamp {
  if (!validStamp(s)) return stamp(c);
  if (s.boot === c.boot()) return s;
  const now = c.boot();
  return { boot: now, mono: uncertain(s.boot) || uncertain(now) ? c.mono() : 0, ran: proven(s, saved) };
}

// s anchored at now, its age so far in ran: what a wait saves, so a reboot loses only the time since.
export function checkpoint(s: Stamp, c: Clock = systemClock): Stamp {
  const h = carry(s, c), m = c.mono();
  return { boot: h.boot, mono: m, ran: h.ran + Math.max(0, m - h.mono) };
}

// A marker's text: the wall time (shown, never judged) and its stamp. An old one (wall time alone) starts now.
export const markerText = (wall: number, s: Stamp) => `${wall} ${s.boot} ${s.mono} ${s.ran}`;
export function readMarker(text: string, c: Clock = systemClock): { wall: number; run: Stamp } | null {
  const [w, boot, mono, ran] = text.trim().split(" ");
  const wall = Number(w);
  if (!Number.isSafeInteger(wall) || wall <= 0) return null;
  const s = { boot, mono: Number(mono), ran: Number(ran) };
  return { wall, run: carry(s, c) };
}
