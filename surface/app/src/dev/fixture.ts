// Dev and tests only: seven invented sample items and theme counts as a version 4 snapshot,
// unsigned. Dates are days before made_at, so the dev app always reads the same. Every word here is made up: sample data describes no real person.
// The production web build never contains this file: Metro resolves it to an empty module there
// (metro.config.js), and the dist check fails if FIXTURE_MARK reaches dist (scripts/check-dist.mjs).
import type { Item, SignedV4 } from "../../../shared/v4";
import type { Ask } from "../snapshot";

export const FIXTURE_MARK = "surface-dev-fixture-v4";

// The sample Needs you card: its question and one-tap reply (version 4 has no field for these).
export const FIXTURE_ASKS: Record<string, Ask> = {
  F1: { question: "Should Cain book a tune-up slot this week?", reply: "Yes, book one", replyText: "Yes, book me a tune-up slot this week." },
};

const DAY = 86_400_000;

export function makeFixture(madeAt: Date = new Date("2026-12-03T14:02:00.000Z"), over: Partial<SignedV4> = {}): SignedV4 & { sig: string; mark: string } {
  const at = (days: number) => new Date(madeAt.getTime() - days * DAY).toISOString();
  // A day the item was asked for: midnight UTC of that day.
  const day = (days: number) => {
    const d = new Date(madeAt.getTime() - days * DAY);
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
  };
  const item = (i: Omit<Item, "fresh"> & { fresh?: boolean }): Item => ({ fresh: true, ...i });
  const items: Item[] = [
    item({
      id: "F1", area: "outdoors", title: "Bike tune-up", move: "you", asked: day(18), since: at(18), last_moved: at(3),
      status: "The tune-up never happened. Cain asked whether to book a slot this week; the shop gets busy next month.",
      waits: "Your yes or no on Cain booking a tune-up slot.", done: "You ride on a planned day with the bike ready.",
    }),
    item({
      id: "F6", area: "dock", title: "Charts in the weekly summary", move: "cain", asked: day(3), since: at(3), last_moved: at(0.1),
      status: "Adding a chart still fails. Cain is finding why.", waits: "Cain finding the cause", done: "A summary with a chart arrives.",
    }),
    item({
      id: "F2", area: "vehicles", title: "Roof rack for the car", move: "cain", asked: day(17), since: at(17), last_moved: at(2),
      status: "Cain is answering your question: what fits if it doesn't need to carry skis.", waits: "Cain's answer",
      done: "A rack bought on your go, or you drop it.",
    }),
    item({
      id: "F4", area: "else", title: "Renew library card", move: "queued", asked: null, since: at(18), last_moved: at(18),
      status: "Find the card number, then fill in the renewal form. Cain readies both, then asks you once.",
      waits: "Other Cain work first", done: "The form is sent and the new card is in hand.",
    }),
    item({
      id: "F5", area: "else", title: "Sort the recipe folder", move: "queued", asked: null, since: at(18), last_moved: at(18),
      status: "The folder list is written. A second look at it comes next.", waits: "The second look",
      done: "The list is checked and the recipes are sorted.",
    }),
    item({
      id: "F7", area: "dock", title: "Cain keeps a reading list", move: "queued", asked: day(18), since: at(18), last_moved: at(18),
      status: "Planned. Waiting behind other Cain work.", waits: "Other Cain work first",
      done: "A list of yours stays current, without you tending it.",
    }),
    item({
      id: "F3", area: "home", title: "Pick a paint colour for the hall", move: "parked", asked: day(18), since: at(18), last_moved: at(18),
      status: "A shortlist is ready: three colours, about $60 for sample pots.", waits: "You, whenever you want it",
      done: "You pick one, hire a painter, or drop the idea.",
    }),
  ];
  return {
    version: 4,
    app: "harness-surface",
    purpose: "in-motion-snapshot",
    key_id: "0000000000000000",
    made_at: madeAt.toISOString(),
    revision: null,
    items,
    themes: [
      { theme: "installs", count: 18, paused: 3 },
      { theme: "checks", count: 10, paused: 0 },
      { theme: "calendars", count: 6, paused: 2 },
      { theme: "discord", count: 2, paused: 0 },
      { theme: "app", count: 2, paused: 0 },
      { theme: "other", count: 0, paused: 0 },
    ],
    excluded_rows: 0,
    skipped_rows: 0,
    unwritten_rows: 0,
    ...over,
    sig: "",
    mark: FIXTURE_MARK,
  };
}
