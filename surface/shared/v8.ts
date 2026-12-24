// Snapshot version 8: version 7 plus two things the record already knows, each null when it can't be told, so a
// reader never takes a missing or broken source for an empty one. canonical.ts holds their shape checks.
// - overdue: the promises past their date and not kept, on open and closed items alike, as Cain's record/core.ts
//   counts them, oldest first: the item each is on when this snapshot has it, else null, and its days late. Its
//   words are not sent. The exporter that signs it takes {count, list} from a file of its own, not only from inside
//   the waiting file, and maps an item not in this snapshot to null before signing (surface/README.md, version 8).
// - later: what he has put off (state/later.md), in the file's order. Titles only, each past an open item's
//   privacy filter; no code. `unwritten` counts the rows with no title yet, `excluded` the ones filtered out or
//   unreadable, so every row is listed or counted.
import { SIGNED_FIELDS_V7 } from "./v7";
import type { Area } from "./v4";

export const SNAPSHOT_VERSION_8 = 8;
// On GET /snapshot, the newest version the page reads. On the Worker's answer to the link's queue read (Cain 0.29.0), the
// versions it takes, so the link makes its inbox key, and the feed a version 7 or 8, only once the Worker deployed takes
// it. A Worker from before sends no such header, and an App installed ahead of it keeps uploading version 6.
export const READS_HEADER = "x-surface-reads";
export const SIGNED_FIELDS_V8 = [...SIGNED_FIELDS_V7, "overdue", "later"] as const;
export const OVERDUE_FIELDS = ["count", "list"] as const;
export const LATE_FIELDS = ["item", "days"] as const;
export const LATER_FIELDS = ["unwritten", "excluded", "list"] as const;
export const LATER_ROW_FIELDS = ["area", "title", "asked", "since"] as const;
export interface Overdue {
  count: number;
  list: { item: string | null; days: number }[];
}
export interface LaterRow {
  area: Area;
  title: string;
  asked: string | null;
  since: string | null; // when it was written down, or null when that can't be read
}
export interface Later {
  unwritten: number;
  excluded: number;
  list: LaterRow[];
}
