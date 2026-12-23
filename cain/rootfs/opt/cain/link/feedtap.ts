// Cain 0.35.7: his Turn it on tap on the site feed's dry run card (core.ts feedTap), kept as root. The feed's enabled
// file gets the card's id only when that is the id the feed is waiting on now: its pending file, root's, read through
// one descriptor with no link followed. Anything else writes nothing. The feed still checks the id against the filter
// in force before any upload (feed/main.ts), so a tap can only turn on the dry run it was shown for.
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { readNoFollow } from "../feed/side";
import { FEED_STALE } from "./core";

export function feedEnable(dir: string, id: string): { ok: boolean; why: string } {
  const p = readNoFollow(join(dir, "pending"), 64);
  if (!/^[0-9a-f]{16}$/.test(id) || typeof p === "string" || p.toString().trim() !== id) return { ok: false, why: FEED_STALE };
  const tmp = join(dir, "enabled.tap");
  try {
    rmSync(tmp, { force: true });
    const fd = openSync(tmp, "wx", 0o600);
    try { writeSync(fd, `${id}\n`); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, join(dir, "enabled"));
    return { ok: true, why: "" };
  } catch (e) { return { ok: false, why: `the feed's enabled file couldn't be written (${String(e).slice(0, 60)})` }; }
}
