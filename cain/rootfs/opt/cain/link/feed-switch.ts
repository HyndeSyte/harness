// The site filter's switch (Cain 0.27.5): the files in root's feed folder (/data/surface-feed, 0711) that the link reads and
// writes for his tap on the filter card (core.ts feedDryTap). The feed writes `pending` (the run its newest card is for); his
// Turn on writes that id to `enabled`, which the feed checks again against its own record of the run (feed/main.ts enabledOk),
// and his Keep off writes it to `declined`. Each written whole: a temp file, synced, renamed, the folder synced; root's 0600.
// Only the link (root) calls these, and only from his tap: no route of Cain's or the specialist's reaches them.
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { writeSynced } from "./auth";
import { FEED_ID } from "./core";

export const FEED_DIR = process.env.CAIN_SURFACE_FEED ?? "/data/surface-feed";

// The id in a small file, read through one descriptor with no link followed; null when missing, not a plain file, too large or
// not one run's id.
export function readId(path: string): string | null {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 64) return null;
    const b = Buffer.alloc(64);
    const n = readSync(fd, b, 0, 64, 0);
    const id = b.subarray(0, n).toString("utf8").trim();
    return FEED_ID.test(id) ? id : null;
  } catch { return null; } finally { closeSync(fd); }
}

export function feedSwitch(dir = FEED_DIR) {
  const write = (name: string, id: string): { ok: boolean; why: string } => {
    if (!FEED_ID.test(id)) return { ok: false, why: "that isn't a filter run's id" };
    try { writeSynced(join(dir, name), `${id}\n`); return { ok: true, why: "" }; }
    catch (e) { return { ok: false, why: `the site's ${name} file couldn't be written (${String((e as Error)?.message ?? e).slice(0, 60)})` }; }
  };
  return {
    pending: () => readId(join(dir, "pending")),
    enable: (id: string) => write("enabled", id),
    decline: (id: string) => write("declined", id),
  };
}
