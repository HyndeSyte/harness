// Snapshot version 8: version 7 plus two things the record already knows, each null when it can't be told, so a
// reader never takes a missing or broken source for an empty one. canonical.ts holds their shape checks.
// - overdue: the promises past their date and not kept, on open and closed items alike, as the record's own code
//   counts them (Cain's record/core.ts `overdue`), oldest first. A promise carries the code of the item it is on
//   when this snapshot has that item, else null, and how many days past its date it was. Its words are not sent.
// - later: what he has put off (the record's state/later.md), in the file's order. Titles only, each past the same
//   privacy filter as an open item's; no code. `unwritten` counts the rows with no title yet and `excluded` the
//   ones left out by the filter or unreadable, so every row is either listed or counted.
// Version 8 sits beside version 7 in the Worker's order: at one record revision `live` decides between them, so an
// App that goes back to version 7 is not refused.
import { SIGNED_FIELDS_V7 } from "./v7";
import type { Area } from "./v4";

export const SNAPSHOT_VERSION_8 = 8;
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
  asked: string | null; // the day he asked, or null
  since: string | null; // the day it was written down, or null when that can't be read
}
export interface Later {
  unwritten: number;
  excluded: number;
  list: LaterRow[];
}
