// Snapshot version 4: the shape the app is built for (Dane, Dec 3: "Yes, build it", on the
// prototype at https://claude.ai/artifact/7cHAPEhYsnVtJAJ4Fia8w6). The exporter writes it, the
// Worker checks it, the app reads it. Version 3 stays readable until the first version 4 upload.
//
// What changes from version 3:
// - Every line he reads is written for him, in the record's state/surface.md, one row per open
//   item: a plain title, where it stands, what it waits on, and what done means. Nothing from the
//   open list's own cells (Item, Next step, Waits for, Done when) reaches the snapshot any more.
// - Cain's own work never appears as text. It is counted by theme; only the Cain items Dane asked
//   for himself are items (area "dock" with an asked date).
// - An open row with no line in state/surface.md is counted in unwritten_rows, never shown.
//
// The source file, org/state/surface.md, is one table:
// | Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |
// - Id: the open list's record code (P206).
// - Area: one of AREAS.
// - Theme: one of THEMES, only for Cain's own work (Area dock, Asked empty); empty otherwise.
// - Title: at most 60 characters. Status, Waits, Done: one sentence each, at most 160.
// - Move: one of MOVES, the judged answer while the line is fresh. "you" is forced only when the
//   line is stale and the open row is waiting on him (its Who or Waits names him).
// - Asked: the day he asked for it ("Nov 15", or an ISO day), or empty.
// - Written: the ISO time the Status was written. An item is fresh when Written is at or after
//   the row's last move; a stale item still shows, with fresh false, so the app can say so.

export const SNAPSHOT_VERSION_4 = 4;

export const AREAS = ["farm", "family", "home", "money", "health", "vehicles", "outdoors", "dock", "else"] as const;
export const MOVES = ["you", "cain", "queued", "parked"] as const;
export const THEMES = ["installs", "checks", "calendars", "discord", "app", "other"] as const;

export type Area = (typeof AREAS)[number];
export type Move = (typeof MOVES)[number];
export type Theme = (typeof THEMES)[number];

// Unattended (Cain 0.27.4): the line of the exporter's private report that lists the open rows not up, and the
// one pattern of an id on it, shared by the exporter (export/lib.ts heldBack) and Cain's feed, which parses it
// (cain feed/core.ts outOf): a record code in upper case, or "line:<n>" for a row with no valid id or an id on
// more than one open row.
export const ROW_OUT = "rows not up, by id: ";
export const OUT_ID = /^(?:[A-Z]{1,3}\d+|line:\d+)$/;
export const TITLE_MAX = 60;
export const LINE_MAX = 160;

export interface Item {
  id: string; // record code, for "talk about this"
  area: Area;
  title: string;
  status: string;
  waits: string | null;
  done: string;
  move: Move;
  asked: string | null; // ISO time (midnight UTC of the day he asked), or null
  since: string; // ISO time the item went on the list
  last_moved: string; // ISO time the row last moved
  fresh: boolean; // the status was written at or after the last move
}

export interface ThemeCount {
  theme: Theme;
  count: number; // open rows of Cain's own work in this theme
  paused: number; // of those, how many have Move "parked"
}

export const SIGNED_FIELDS_V4 = [
  "version", "app", "purpose", "key_id", "made_at", "revision",
  "items", "themes", "excluded_rows", "skipped_rows", "unwritten_rows",
] as const;
export const ITEM_FIELDS = ["id", "area", "title", "status", "waits", "done", "move", "asked", "since", "last_moved", "fresh"] as const;
export const THEME_FIELDS = ["theme", "count", "paused"] as const;

export interface SignedV4 {
  version: typeof SNAPSHOT_VERSION_4;
  app: "harness-surface";
  purpose: "in-motion-snapshot";
  key_id: string;
  made_at: string;
  revision: { seq: number; commit: string; policy: string } | null;
  items: Item[]; // in the order the app shows them: move (you, cain, queued, parked), then last_moved newest first
  themes: ThemeCount[]; // every theme, in THEMES order, zero counts included
  excluded_rows: number; // left out on purpose: private marker, a private term in his line
  skipped_rows: number; // malformed open rows
  unwritten_rows: number; // open rows with no line in state/surface.md yet
}

export interface SnapshotV4 extends SignedV4 {
  sig: string;
}
