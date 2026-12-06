// The site filter's switch, as the link sees it (Cain 0.27.5): root's feed folder (/data/surface-feed, 0711), read and written
// only through feed/switch.ts, so his tap takes the feed folder's own lock (the one the feed's tick and the owner's shell command
// take, never waited on) and commits exactly the generation his card's button names (review round 1 of 0.27.5, points 1 and 2).
// Only the link (root) calls these, and only from his tap and the feed's own requests: no route of Cain's or the specialist's
// reaches them.
import { commit, decidedFor, readPending, type Commit, type PendingRead } from "../feed/switch.ts";

export const FEED_DIR = process.env.CAIN_SURFACE_FEED ?? "/data/surface-feed";

export function feedSwitch(dir = FEED_DIR) {
  return {
    pending: (): PendingRead => readPending(dir),
    commit: (which: "enabled" | "declined", gen: string): Promise<Commit> => commit(dir, which, gen),
    // Review round 2 of 0.27.5, point 4: which answer the feed folder keeps for a generation, if any (read only, no lock: each file
    // is written whole by a rename).
    decided: (gen: string) => decidedFor(dir, gen),
  };
}
