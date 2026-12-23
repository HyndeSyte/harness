// Cain 0.35.7: his Turn it on tap on the site feed's dry run card (core.ts feedTap), kept as root. The feed's enabled
// file gets the dry run's id only when the card's token is the one the feed is waiting on now: its pending file, root's, read through
// one descriptor with no link followed. Anything else writes nothing. The feed still checks the id against the filter
// in force before any upload (feed/main.ts), so a tap can only turn on the dry run it was shown for.
import { closeSync, fchmodSync, fchownSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { readNoFollow } from "../feed/side";
import { FEED_STALE } from "./core";

// Review round 1, point 7: the file as the way back by hand leaves it (root's `cat >` under docker exec's umask 022):
// root's, 0644. `owner` defaults to the link's own user (root in the App); it is changed only when it differs (round 2, point 7).
export const ENABLED_MODE = 0o644;
export function feedEnable(dir: string, id: string, owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 }): { ok: boolean; why: string } {
  // Round 3, point 1: the card names one run's token, never the dry run's id: pending is `<token> <dry run id>`, and only the
  // current token writes that dry run's id, so a card from an earlier run of the same report turns nothing on.
  const p = readNoFollow(join(dir, "pending"), 64), m = typeof p === "string" ? null : /^([0-9a-f]{16}) ([0-9a-f]{16})$/.exec(p.toString().trim());
  if (!/^[0-9a-f]{16}$/.test(id) || !m || m[1] !== id) return { ok: false, why: FEED_STALE };
  const tmp = join(dir, "enabled.tap");
  try {
    rmSync(tmp, { force: true });
    const fd = openSync(tmp, "wx", 0o600);
    try { if (owner.uid !== process.getuid?.() || owner.gid !== process.getgid?.()) fchownSync(fd, owner.uid, owner.gid); fchmodSync(fd, ENABLED_MODE); writeSync(fd, `${m[2]}\n`); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, join(dir, "enabled"));
    return { ok: true, why: "" };
  } catch (e) { return { ok: false, why: `the feed's enabled file couldn't be written (${String(e).slice(0, 60)})` }; }
}
