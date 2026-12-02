// The areas of the owner's life, from the signed snapshot only (surface/README.md, Areas). Every thread
// carries its area; the tiles on Home and the page per area are worked out here, never from text in
// the address.
import type { Snapshot, Thread } from "./snapshot";

// The area every thread without a listed one carries, and the last tile's own page.
export const OTHER = "other";
// At most this many area tiles; the rest are reached through Everything else.
export const MAX_TILES = 9;

export interface Tile {
  // The area's name as the snapshot has it ("other" for Everything else).
  area: string;
  // What the tile says: the area's name, or "Everything else".
  name: string;
  // One short line: the first in-motion title, else the first next title, else the first later title.
  line: string;
  // Nothing in motion and nothing next: drawn dimmed.
  quiet: boolean;
}

export interface AreaView {
  area: string;
  name: string;
  // In motion (newest move first, as Home), Next and Later (the record's order).
  inMotion: Thread[];
  next: Thread[];
  later: Thread[];
  // On Everything else: the areas it holds, each by its own name, in the order drawn (the areas past
  // the nine by name, then "other"). One entry on any other area's page.
  groups: string[];
}

// "garden" reads as "Garden"; "other" as "Other".
export function areaName(area: string): string {
  return area.charAt(0).toUpperCase() + area.slice(1);
}

const all = (s: Snapshot) => [...s.threads, ...s.next, ...s.later];
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// Every area named in the snapshot but "other", and the ones that keep a tile: all of them up to nine,
// else the nine with the most threads (ties by name). Tiles are sorted by name so a tile's place
// never jumps.
function split(s: Snapshot): { tiled: string[]; rest: string[] } {
  const counts = new Map<string, number>();
  for (const t of all(s)) if (t.area !== OTHER) counts.set(t.area, (counts.get(t.area) ?? 0) + 1);
  const ranked = [...counts].sort((a, b) => b[1] - a[1] || byName(a[0], b[0])).map(([a]) => a);
  return { tiled: ranked.slice(0, MAX_TILES).sort(byName), rest: ranked.slice(MAX_TILES).sort(byName) };
}

function tile(area: string, name: string, s: Snapshot, holds: (t: Thread) => boolean): Tile {
  const motion = s.threads.find(holds);
  const next = s.next.find(holds);
  const later = s.later.find(holds);
  return { area, name, line: (motion ?? next ?? later)?.title ?? "Nothing open.", quiet: !motion && !next };
}

// Home's tiles: one per area (at most nine, by name), then Everything else, always last.
export function areaTiles(s: Snapshot): Tile[] {
  const { tiled, rest } = split(s);
  const elsewhere = new Set([OTHER, ...rest]);
  return [
    ...tiled.map((a) => tile(a, areaName(a), s, (t) => t.area === a)),
    tile(OTHER, "Everything else", s, (t) => elsewhere.has(t.area)),
  ];
}

// The page for a name taken from the address: matched against the snapshot's own areas, never drawn
// as given. Unknown or empty: null. "other" is Everything else: "other" and every area past the nine,
// each list grouped by its own area name.
export function areaView(s: Snapshot, requested: unknown): AreaView | null {
  if (typeof requested !== "string" || !requested) return null;
  const { tiled, rest } = split(s);
  if (requested === OTHER) {
    const groups = [...rest, OTHER];
    const order = (list: Thread[]) => groups.flatMap((g) => list.filter((t) => t.area === g));
    return { area: OTHER, name: "Everything else", inMotion: order(s.threads), next: order(s.next), later: order(s.later), groups };
  }
  const area = [...tiled, ...rest].find((a) => a === requested);
  if (!area) return null;
  const mine = (list: Thread[]) => list.filter((t) => t.area === area);
  return { area, name: areaName(area), inMotion: mine(s.threads), next: mine(s.next), later: mine(s.later), groups: [area] };
}
