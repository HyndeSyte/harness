// Dev and tests only: the approved prototype's seven items and theme counts as a version 4 snapshot,
// unsigned. Dates are days before made_at, so the dev app always reads as the prototype did on Dec 3.
// The production web build never contains this file: Metro resolves it to an empty module there
// (metro.config.js), and the dist check fails if FIXTURE_MARK reaches dist (scripts/check-dist.mjs).
import type { Item, SignedV4 } from "../../../shared/v4";
import type { Ask } from "../snapshot";

export const FIXTURE_MARK = "surface-dev-fixture-v4";

// The prototype's Needs you card: its question and one-tap reply (version 4 has no field for these).
export const FIXTURE_ASKS: Record<string, Ask> = {
  F1: { question: "Should Cain find a sight-in slot this week?", reply: "Yes, find one", replyText: "Yes, find me a sight-in slot this week." },
};

const DAY = 86_400_000;

export function makeFixture(madeAt: Date = new Date("2026-12-03T14:02:00.000Z"), over: Partial<SignedV4> = {}): SignedV4 & { sig: string; mark: string } {
  const at = (days: number) => new Date(madeAt.getTime() - days * DAY).toISOString();
  // A day he asked: midnight UTC of that day.
  const day = (days: number) => {
    const d = new Date(madeAt.getTime() - days * DAY);
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
  };
  const item = (i: Omit<Item, "fresh"> & { fresh?: boolean }): Item => ({ fresh: true, ...i });
  const items: Item[] = [
    item({
      id: "F1", area: "outdoors", title: "Deer season", move: "you", asked: day(18), since: at(18), last_moved: at(3),
      status: "The sight-in never happened. Cain asked Nov 30 whether to find a slot this week; shotgun season ends Dec 12.",
      waits: "Your yes or no on Cain finding a sight-in slot.", done: "You hunt on a planned day with everything in hand.",
    }),
    item({
      id: "F6", area: "dock", title: "Pictures in Cain's Discord replies", move: "cain", asked: day(3), since: at(3), last_moved: at(0.1),
      status: "Sending a picture still fails. Cain is finding why.", waits: "Cain finding the cause", done: "A reply with a picture posts.",
    }),
    item({
      id: "F2", area: "vehicles", title: "Second vehicle", move: "cain", asked: day(17), since: at(17), last_moved: at(2),
      status: "Cain is answering your Dec 1 question: what fits if it doesn't need a crew cab.", waits: "Cain's answer",
      done: "A vehicle bought on your go, or you drop it.",
    }),
    item({
      id: "F4", area: "else", title: "Close Limit3Dition", move: "queued", asked: null, since: at(18), last_moved: at(18),
      status: "Retire the website, then delete the shop's Google account. Cain readies both, then asks you once.",
      waits: "Other Cain work first", done: "The domain is retired and the account is gone.",
    }),
    item({
      id: "F5", area: "else", title: "Close the old AI accounts", move: "queued", asked: null, since: at(18), last_moved: at(18),
      status: "The move plan is written. An outside check of it comes next.", waits: "The outside check",
      done: "The plan is checked and the old accounts are closed.",
    }),
    item({
      id: "F7", area: "dock", title: "Cain runs your projects and research", move: "queued", asked: day(18), since: at(18), last_moved: at(18),
      status: "Planned. Waiting behind other Cain work.", waits: "Other Cain work first",
      done: "Both run on a real project of yours, without you driving it.",
    }),
    item({
      id: "F3", area: "home", title: "Seltzer on tap instead of cans", move: "parked", asked: day(18), since: at(18), last_moved: at(18),
      status: "A plan is ready: a small chest-freezer keezer, about $715 to build.", waits: "You, whenever you want it",
      done: "You build one, buy one, or drop the idea.",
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
