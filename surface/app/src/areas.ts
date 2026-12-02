// The areas of the owner's life, from the signed snapshot only (surface/README.md, Areas). Every thread
// carries its area; the tiles on Home and the page per area are worked out here, never from text in
// the address.
import type { Snapshot, Thread } from "./snapshot";

// The exporter's catch-all area; it has no tile of its own and sits in Everything else.
export const OTHER = "other";
// At most this many area tiles; the rest are reached through Everything else.
export const MAX_TILES = 9;
// Everything else's own fixed address, outside /area/ so no real area's name can reach it.
export const EVERYTHING_ELSE = "/everything-else";
// The group, inside Everything else, of items whose area is blank, missing or not a string.
export const NO_AREA = "No area";

// A group on Everything else: an area's exact name, or null for No area.
export type Group = string | null;

export interface Tile {
  // The area's exact name; null for Everything else.
  area: string | null;
  // Where the tile goes: an area's page, or Everything else.
  href: string;
  // What the tile says: the area's name, or "Everything else".
  name: string;
  // One short line: the first item that needs the owner, else the first in-motion title, else the
  // first next, else the first later.
  line: string;
  // Nothing needs the owner, nothing in motion and nothing next: drawn dimmed.
  quiet: boolean;
}

export interface AreaView {
  name: string;
  // In motion (newest move first, as Home), Next and Later (the record's order).
  inMotion: Thread[];
  next: Thread[];
  later: Thread[];
  // The groups drawn, in order: one, the area itself, on an area's page; on Everything else the areas
  // past the nine by name, then "other", then No area.
  groups: Group[];
}

// An item's area, exactly as the snapshot has it; null (No area) when it is blank or not a string.
export function areaOf(t: { area: unknown }): Group {
  const a = t.area;
  return typeof a === "string" && a.trim() ? a : null;
}

// "garden" reads as "Garden"; no area reads as "No area".
export function areaName(area: Group): string {
  return area === null ? NO_AREA : area.charAt(0).toUpperCase() + area.slice(1);
}

// An area's address: /area/ and its name as one path segment. Letters, digits, "-" and "_" stand as
// they are; every other UTF-16 unit is "~" and its four upper-case hex digits, so the segment never
// holds "/", "%", "?", "#", "." or a space, can't be a dot segment, and the router's own decoding
// (which runs twice on web) leaves it as it is.
export function areaHref(area: string): string {
  return "/area/" + area.replace(/[^A-Za-z0-9_-]/g, (c) => "~" + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0"));
}

// The name a segment from the address stands for, or null when it isn't one areaHref writes (anything
// else, malformed escapes and percent-encoding included, is no area; this never throws).
export function areaFromSegment(segment: unknown): string | null {
  if (typeof segment !== "string" || !/^(?:[A-Za-z0-9_-]|~[0-9A-F]{4})+$/.test(segment)) return null;
  return segment.replace(/~([0-9A-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// Every item once: the snapshot's lists, and the Needs you items not already in them.
function items(s: Snapshot, needsYou: Thread[]): Thread[] {
  const listed = [...s.threads, ...s.next, ...s.later];
  const ids = new Set(listed.map((t) => t.id));
  return [...needsYou.filter((t) => !ids.has(t.id)), ...listed];
}

// The areas, keyed by the exact snapshot string, and the ones that keep a tile: all of them but
// "other" up to nine, else the nine with the most items (ties by name), sorted by name so a tile's
// place never jumps. rest: the named areas past the nine. unassigned: some item is in "other" or has
// no area.
function split(s: Snapshot, needsYou: Thread[]) {
  const areas = new Map<string, Thread[]>();
  let unassigned = false;
  for (const t of items(s, needsYou)) {
    const a = areaOf(t);
    if (a === null) unassigned = true;
    else areas.set(a, [...(areas.get(a) ?? []), t]);
  }
  if (areas.has(OTHER)) unassigned = true;
  const ranked = [...areas]
    .filter(([a]) => a !== OTHER)
    .sort((a, b) => b[1].length - a[1].length || byName(a[0], b[0]))
    .map(([a]) => a);
  return { areas, tiled: ranked.slice(0, MAX_TILES).sort(byName), rest: ranked.slice(MAX_TILES).sort(byName), unassigned };
}

function tile(area: string | null, name: string, href: string, s: Snapshot, needsYou: Thread[], holds: (t: Thread) => boolean): Tile {
  const needs = needsYou.find(holds);
  const motion = s.threads.find(holds);
  const next = s.next.find(holds);
  const later = s.later.find(holds);
  return { area, href, name, line: (needs ?? motion ?? next ?? later)?.title ?? "Nothing open.", quiet: !needs && !motion && !next };
}

// Home's tiles: one per area (at most nine, by name), then Everything else, last and only when it holds
// something: an area past the nine, or an item in "other" or with no area.
export function areaTiles(s: Snapshot, needsYou: Thread[] = []): Tile[] {
  const { tiled, rest, unassigned } = split(s, needsYou);
  const tiles = tiled.map((a) => tile(a, areaName(a), areaHref(a), s, needsYou, (t) => areaOf(t) === a));
  if (rest.length || unassigned) {
    const elsewhere = new Set<Group>([...rest, OTHER, null]);
    tiles.push(tile(null, "Everything else", EVERYTHING_ELSE, s, needsYou, (t) => elsewhere.has(areaOf(t))));
  }
  return tiles;
}

const view = (name: string, s: Snapshot, groups: Group[]): AreaView => {
  const inGroups = (list: Thread[]) => groups.flatMap((g) => list.filter((t) => areaOf(t) === g));
  return { name, inMotion: inGroups(s.threads), next: inGroups(s.next), later: inGroups(s.later), groups };
};

// The page for a name taken from the address: looked up exactly (no case folding) among the snapshot's
// own areas, never drawn as given. Unknown, blank or not a string: null.
export function areaView(s: Snapshot, requested: unknown, needsYou: Thread[] = []): AreaView | null {
  if (typeof requested !== "string") return null;
  const { areas } = split(s, needsYou);
  return areas.has(requested) ? view(areaName(requested), s, [requested]) : null;
}

// Everything else: the areas past the nine (by name), then "other", then No area, each list grouped
// by its own area.
export function everythingElse(s: Snapshot, needsYou: Thread[] = []): AreaView {
  const { rest } = split(s, needsYou);
  return view("Everything else", s, [...rest, OTHER, null]);
}
