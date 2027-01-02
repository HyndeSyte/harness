// A list too long for his site is cut (fitLife), and his page offers taps on what is left. Page and home are the real ones:
// what the page offers, home takes; and what home would take of the whole and the page doesn't offer, it really can't know.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { can, offered, rowOffer, soon } from "../../surface/app/src/act-say";
import { ACT_WHOLE, type ActOn, actShown } from "../../surface/shared/act";
import { asItCame, LIFE, type Thing } from "../../surface/shared/life";
import { SiteActs } from "../rootfs/opt/cain/link/act";
import { asSent, keyOf, listOf } from "../rootfs/opt/cain/link/life";
import { siteChange } from "../rootfs/opt/cain/record/site";
import { readLife } from "../rootfs/opt/cain/record/things";
import { bodyBytes } from "../rootfs/opt/cain/surface/shared/sealed";
import { fitLife, type Life, LIFE_BYTES_MAX, lifeProblem } from "../rootfs/opt/cain/surface/shared/life";
import { T0 } from "./rig";

const dir = mkdtempSync(join(tmpdir(), "cain-fit-acts-")), key = new Uint8Array(32).fill(7), TZ = "America/New_York", TODAY = T0.toISOString().slice(0, 10);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const dayOn = (n: number) => new Date(T0.getTime() + n * 86_400_000).toISOString().slice(0, 10);

// Things of every sort, the same for a seed: with a track with and without notes or none, his, Cain's or someone else's, put off, ended, a question.
function thingsOf(seed: number, n: number) {
  let s = seed;
  const rnd = (m: number) => { s = (s + 0x6d2b79f5) | 0; let x = Math.imul(s ^ (s >>> 15), 1 | s); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) % m; };
  const of = <T,>(...a: T[]): T => a[rnd(a.length)]!;
  return Array.from({ length: n }, (_, i) => {
    const on = rnd(4), who = of("me", "me", "cain", "wait"), notes = rnd(3), when = of("now", "week", "month", "later", "parked", "none");
    const steps = rnd(4) ? Array.from({ length: 4 }, (_, x) => ({ t: `Zebra step ${x}`, s: x < on ? "done" : x === on ? "now" : "later", ...(x === on && rnd(2) ? { who: of("me", "cain", "wait") } : {}), ...(notes && (notes > 1 || x === on) ? { note: `Zebra note ${x}` } : {}) })) : undefined;
    return {
      id: `P${100 + i}`, t: `Zebra ${i}`, a: of("home", "farm", "money", "health"), who, when, ...(who === "wait" && { whom: "the zoo" }), ...(steps && { steps }),
      ...(when === "later" && { back: dayOn(5 + rnd(40)) }), ...(rnd(3) ? {} : { by: dayOn(3 + rnd(60)) }), ...(rnd(3) ? { next: steps && rnd(3) ? `Zebra step ${on}` : "Call the zebra" } : {}),
      ...(rnd(2) && { can: "Ask two zoos" }), ...(rnd(4) ? {} : { choice: { q: "Which zebra?", opts: [{ t: "The small one" }, { t: "The big one" }] } }), ...(rnd(6) ? {} : { end: of("done", "gone"), ended: dayOn(-1 - rnd(9)) }),
    };
  });
}
const named = (on: ActOn) => JSON.stringify(on);
const every = (t: Thing): ActOn[] => [...(["done", "gone", "step", "take", "back"] as const).map((act) => ({ act })), ...[dayOn(1), ...soon(t, TODAY).map((d) => d.day)].map((day) => ({ act: "later" as const, day })), ...["0", "1", "none"].map((pick) => ({ act: "pick" as const, pick }))];

test("wherever a list that is too long is cut, home takes every tap the page offers on what is left, and the page hides none it could know of", async () => {
  const seen = { bare: 0, slim: 0, gone: 0, ended: 0, cuts: 0, kept: 0, hid: 0 };
  for (const seed of [1, 2, 3, 4]) {
    const raw = thingsOf(seed, 14), text = JSON.stringify({ tz: TZ, things: raw, duties: [] });
    const home = new SiteActs({ dir, queue: dir, outcomes: dir, read: () => text, keep: () => key, now: () => T0.getTime(), sleep: async () => {}, tell: () => {}, sent: () => {}, log: () => {} });
    const list = readLife(text, T0).list!, sent = asSent(listOf(text, key, T0.toISOString().slice(0, 19) + "Z", true) as Life);
    expect([sent.left, sent.list.things.length]).toEqual([[], raw.length]);
    const whole = new Map(raw.map((r) => [r.id, sent.list.things.find((t) => t.k === keyOf(key, r.id))!]));
    // What home says to a tap on a thing as the page has it: its own check, then the keeper's. Each only once.
    const said = new Map<string, Promise<boolean>>();
    const takes = (id: string, on: ActOn, t: Thing) => {
      const came = asItCame(t), name = id + named(on) + JSON.stringify(came);
      const ask = async () => {
        const got = await (home as any).make({ k: t.k, at: T0.toISOString(), ...on, shown: await actShown(came) }, {});
        return "op" in got && "op" in siteChange(got.op, list, undefined, T0);
      };
      return said.get(name) ?? said.set(name, ask()).get(name)!;
    };
    // Plain and pressing ones fill the list to `over` past the limit, so that each size drops one thing more than the last.
    const size = (d: Life) => bodyBytes(d).length, k = (i: number) => `zz${String(i).padStart(20, "0")}`;
    const fill = (over: number): Life => {
      const d: Life = { ...sent.list, things: [...sent.list.things] }, to = LIFE_BYTES_MAX + over;
      const one = (about: string): Thing => ({ k: k(d.things.length), t: "Zebra", a: "home", who: "me", when: "now", by: TODAY, about }), each = size({ ...d, things: [...d.things, one("\u{1F993}".repeat(160))] }) - size(d);
      for (let n = Math.ceil((to - 1900 - size(d)) / each); n > 0; n--) d.things.push(one("\u{1F993}".repeat(160)));
      for (let i = 0; i < 9; i++) d.things.push(one("z"));
      for (const t of d.things.slice(-9)) t.about = "z".repeat(1 + Math.min(159, Math.max(0, to - size(d))));
      expect(size(d)).toBe(to);
      return d;
    };
    for (let over = 0, left = raw.length; left > 0; seen.cuts++) {
      const d = fill(over), cut = fitLife(d);
      expect(lifeProblem(cut)).toBeNull();
      const page = LIFE.known(JSON.parse(JSON.stringify(cut)));
      left = 0;
      for (const r of raw) {
        const all = whole.get(r.id)!, t = page.things.find((x) => x.k === all.k), at = [seed, over, r.id];
        if (!t) { seen[all.end ? "ended" : "gone"]++; continue; }
        left++;
        const lost = !!all.steps && !t.steps;
        if (lost) seen.slim++; else if (JSON.stringify(t) !== JSON.stringify(all)) seen.bare++;
        const { first, apart } = offered(t, TODAY), full = offered(all, TODAY), row = rowOffer(t, TODAY), shown = [...first, ...apart];
        // The buttons are those of the whole thing, but the four where its track stayed home.
        expect([...at, [...shown].sort()]).toEqual([...at, [...full.first, ...full.apart].filter((o) => !(lost && ACT_WHOLE.includes(o))).sort()]);
        expect([...at, row === null || shown.includes(row)]).toEqual([...at, true]);
        for (const on of every(all)) {
          const offers = can(t, on, TODAY), could = await takes(r.id, on, all);
          if (offers) { seen.kept++; expect([...at, on, await takes(r.id, on, t)]).toEqual([...at, on, true]); }
          else if (could) { seen.hid++; expect([...at, on, lost && ACT_WHOLE.includes(on.act), await takes(r.id, on, t)]).toEqual([...at, on, true, false]); }
        }
      }
      // What stayed home says how far the next one is.
      over = Math.max(over + 1, size(d) - size(cut) + 1);
    }
  }
  // Each way of cutting came up.
  expect(Object.entries(seen).filter(([, n]) => n < 20)).toEqual([]);
}, 300_000);
