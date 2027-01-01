// What a push shows on the phone (src/remind.ts): the real sealed parcel and keys, a stand-in store and network.
// Made-up values only.
import { DEVICE_HEADER, sealCalendar, type DayEvent, type DaysAhead } from "../../shared/calendar";
import { minuteOf, type Moment, SHOWN_PATH } from "../../shared/moments";
import { makeBoxPair, rawOf } from "../../shared/talk";
import { decide, EITHER, noted, QUESTION, say, VAGUE, type Deps, type Note } from "../src/remind";

const ID = "ab01".repeat(4), OTHER = "cd02".repeat(4), URL_HERE = "https://web.push.apple.com/here";
const MIN = 60_000, HOUR = 60 * MIN;
const START = Date.parse("2027-01-05T19:30:00Z"); // 2:30 PM at home
const LEAVE = START - 25 * MIN; // 2:05 PM
const AT = LEAVE - 30 * MIN; // 1:35 PM: his 30 minutes, counted back from when he leaves
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const ev = (k: string, from: number, more: Partial<DayEvent> = {}): DayEvent => ({ k, t: `Zebra ${k}`, s: iso(from), e: iso(from + 45 * MIN), c: "me", ...more });
const drive = (from: number, to: number, k = "d1"): DayEvent => ev(k, from, { t: "Drive", e: iso(to), c: "drive", o: "a1" });
const visit = (start = START, a = 30) => [drive(start - 25 * MIN, start), ev("a1", start, { t: "Zebra dentist", p: "12 Elm Street", a })];
const days = (made: number, events = visit(), remind = true): DaysAhead => ({
  v: 1, made: iso(made), tz: "America/New_York", from: iso(made - 5 * HOUR).slice(0, 10), to: iso(made + 34 * 24 * HOUR).slice(0, 10), read: { me: iso(made), family: iso(made), work: null, alerts: iso(made) },
  events: [...events].sort((x, y) => (x.s < y.s ? -1 : 1)), work: [], ...(remind ? { remind: true as const } : null),
});

let pi: CryptoKeyPair, box: CryptoKeyPair, inbox = "", mine = "";
beforeAll(async () => {
  [pi, box] = [await makeBoxPair(), await makeBoxPair()];
  [inbox, mine] = [await rawOf(pi.publicKey), await rawOf(box.publicKey)];
});
// A parcel's number is a time, never before its days were made: these are all after every time used here.
const N0 = START + HOUR;
const seal = (d: DaysAhead, n: number, id = ID) => sealCalendar(pi.privateKey, d, { [id]: mine }, N0 + n);

type Mem = { device: string; shown: [string, number][]; owed: [number, number, number][]; asked?: number; on?: boolean };
// The phone: its store, its clock, and what the site answers. A number for `calendar` or `asked` null: not to be read.
function phone(now = AT, was: Partial<Mem> = {}) {
  const mem = new Map<string, unknown>([["this", { id: ID, box }], ["reminded", { device: ID, shown: [], owed: [], asked: 0, ...was }]]);
  const p = { now, mem, calendar: 503 as unknown, asked: 0 as number | null, answer: 200, address: URL_HERE as string | null, posts: [] as Moment[][], sent: [] as RequestInit[], during: () => {} };
  const deps: Deps = {
    now: () => p.now,
    address: async () => p.address,
    get: async (k) => mem.get(k),
    change: async (k, next) => {
      const to = next(mem.get(k));
      if (to === null) mem.delete(k);
      else if (to !== undefined) mem.set(k, to);
    },
    fetch: async (url, init = {}) => {
      const answer = (v: unknown, status = 200) => ({ ok: status < 300, status, json: async () => v }) as Response;
      if (url === SHOWN_PATH) {
        const { url: to, pairs, ...more } = JSON.parse(String(init.body));
        expect([to, more, init.method, init.redirect]).toEqual([URL_HERE, {}, "POST", "error"]);
        p.sent.push(init);
        p.posts.push(pairs);
        if (!p.answer) throw new TypeError("offline");
        return answer({ v: 1 }, p.answer);
      }
      if (init.cache !== "no-store") return answer(null, 503);
      if (url === "/alerts") return p.asked === null ? answer(null, 503) : answer({ v: 1, asked: p.asked });
      if (url !== "/calendar" || (init.headers as Record<string, string>)[DEVICE_HEADER] !== ID) throw new Error("no such address");
      p.during();
      if (p.calendar === "slow") return new Promise(() => {});
      return typeof p.calendar === "number" ? answer(null, p.calendar) : answer(p.calendar);
    },
  };
  // A copy's age is read from the device's own clock (src/sealed-keep.ts), which is this phone's here.
  jest.spyOn(Date, "now").mockImplementation(() => p.now);
  return Object.assign(p, {
    deps,
    keep: async (d: DaysAhead, n = 5) => void mem.set("calendar", { device: ID, inbox, parcel: await seal(d, n) }),
    // A push, as public/sw.js takes it; without what the notes carry for `noted`.
    push: async (): Promise<Note[]> => {
      const notes = await decide(deps);
      await noted(deps, notes);
      await say(deps);
      return notes.map(({ marks: _, ...n }) => n);
    },
    n: () => (mem.get("calendar") as { parcel: { n: number } | null } | undefined)?.parcel?.n,
    memory: () => mem.get("reminded") as Mem,
  });
}
afterEach(() => void jest.restoreAllMocks());
const at = minuteOf(AT), start = minuteOf(START);
const NAMED = { title: "Zebra dentist, 2:30 PM", body: "Leave at 2:05 PM. 12 Elm Street.", tag: `r:a1:${at}:${start}`, url: "/days#event=a1" };

test("a reminder's push whose calendar fetch fails never gets the words true of either, whatever the copy kept says", async () => {
  for (const calendar of [503, {}]) for (const kept of [null, [19, true], [21, true], [19, false], [21, false]] as const) for (const on of [true, false, undefined]) {
    const p = phone(AT, { on });
    if (kept) await p.keep(days(AT - kept[0] * MIN, visit(), kept[1]));
    p.calendar = calendar;
    expect([calendar, kept, on, await p.push()]).toEqual([calendar, kept, on, [kept?.[0] === 19 && kept[1] ? NAMED : VAGUE]]);
  }
});

test("the parcel fetched at the push words the reminder and is kept; the site hears its pair, and nothing else", async () => {
  const p = phone();
  await p.keep(days(AT - 10 * HOUR, []));
  p.calendar = await seal(days(AT - MIN), 9);
  expect(await p.push()).toEqual([NAMED]);
  expect([p.n(), p.posts]).toEqual([N0 + 9, [[[at, start]]]]);
  expect(p.sent[0].headers).toEqual({ "content-type": "application/json", "x-surface-reset": "alerts/shown" });
  expect(JSON.stringify(p.memory())).not.toMatch(/Zebra|Elm/);
  // Heard: said no more.
  await say(p.deps);
  expect(p.posts.length).toBe(1);
});

test("the same reminder's push again: in its place, with no sound, in the words of now, and its pair said again", async () => {
  const p = phone();
  await p.keep(days(AT - MIN));
  expect(await p.push()).toEqual([NAMED]);
  p.now = LEAVE + MIN;
  await p.keep(days(LEAVE), 6);
  expect(await p.push()).toEqual([{ ...NAMED, body: "Leave now. 12 Elm Street.", quiet: true }]);
  expect(p.memory().shown.length).toBe(1);
  expect(p.posts).toEqual([1, 2].map(() => [[at, start]]));
  // From days too old to go by, or once its event has begun, its old words are not shown again.
  p.now = START - MIN;
  expect(await p.push()).toEqual([VAGUE]);
  p.now = START;
  await p.keep(days(START - MIN), 7);
  expect(await p.push()).toEqual([VAGUE]);
});

test("its event moved: at its old minute it is never named, and at a new one, or to a new start, it is told anew", async () => {
  const p = phone();
  await p.keep(days(AT - 5 * MIN));
  p.calendar = await seal(days(AT - MIN, visit(START + 24 * HOUR)), 6);
  expect(await p.push()).toEqual([VAGUE]);
  expect(p.posts).toEqual([]);
  const q = phone();
  await q.keep(days(AT - MIN));
  await q.push();
  // Ten minutes later, and ten minutes more notice: the same minute to tell it, another start.
  await q.keep(days(AT - MIN, visit(START + 10 * MIN, 40)), 6);
  expect(await q.push()).toEqual([{ ...NAMED, title: "Zebra dentist, 2:40 PM", body: "Leave at 2:15 PM. 12 Elm Street.", tag: `r:a1:${at}:${start + 10}` }]);
  expect(q.posts[1]).toEqual([[at, start + 10]]);
});

test("no fetch, also when it never ends: a copy made in the last 20 minutes names it, an older one or none gets the vague words", async () => {
  for (const [calendar, made, want] of [[503, 19, NAMED], ["slow", 19, NAMED], [503, 21, VAGUE]] as const) {
    const p = phone();
    p.calendar = calendar;
    await p.keep(days(AT - made * MIN));
    expect([made, await p.push(), p.posts.length]).toEqual([made, [want], want === NAMED ? 1 : 0]);
  }
  expect(await phone().push()).toEqual([VAGUE]);
  const empty = phone();
  empty.mem.set("calendar", { device: ID, inbox, parcel: null });
  expect(await empty.push()).toEqual([VAGUE]);
  // One that isn't his, isn't one, or is older than the kept one changes nothing.
  for (const bad of [{ n: 99 }, { n: N0 + 99, at: iso(AT) }, await sealCalendar((await makeBoxPair()).privateKey, days(AT), { [ID]: mine }, N0 + 99), await seal(days(AT - 15 * MIN, []), 4)]) {
    const p = phone();
    await p.keep(days(AT - 10 * MIN));
    p.calendar = bad;
    expect([await p.push(), p.n()]).toEqual([[NAMED], N0 + 5]);
  }
  // The very one it holds counts as fetched, however long ago it was made.
  const p = phone();
  await p.keep(days(AT - HOUR));
  p.calendar = await seal(days(AT - HOUR), 5);
  expect(await p.push()).toEqual([NAMED]);
});

test("a copy over three days old is never opened: it is emptied, home's key stays, and the site's own old one isn't kept", async () => {
  const p = phone();
  await p.keep(days(AT - 71 * HOUR));
  expect([await p.push(), p.n()]).toEqual([[VAGUE], N0 + 5]);
  const q = phone();
  await q.keep(days(AT - 73 * HOUR));
  q.calendar = await seal(days(AT - 73 * HOUR), 6);
  expect(await q.push()).toEqual([VAGUE]);
  expect(q.mem.get("calendar")).toEqual({ device: ID, inbox, parcel: null });
  q.calendar = await seal(days(AT - MIN), 9);
  expect([await q.push(), q.mem.get("calendar")]).toEqual([[NAMED], { device: ID, inbox, parcel: q.calendar }]);
});

test("a device the site no longer counts loses its copy, which names nothing more; one wiped or replaced meanwhile isn't written over", async () => {
  for (const calendar of [410, await seal(days(AT - MIN), 9, OTHER)]) {
    const p = phone();
    await p.keep(days(AT - MIN));
    p.calendar = calendar;
    expect([await p.push(), p.mem.has("calendar")]).toEqual([[VAGUE], false]);
  }
  for (const then of [undefined, { device: OTHER, inbox, parcel: null }, { device: ID, inbox: "another", parcel: null }, { device: ID, inbox, parcel: await seal(days(AT), 12) }]) {
    const p = phone();
    await p.keep(days(AT - MIN));
    p.calendar = await seal(days(AT - MIN), 9);
    p.during = () => void (then ? p.mem.set("calendar", then) : p.mem.delete("calendar"));
    await p.push();
    expect(p.mem.get("calendar")).toEqual(then);
  }
  // Nor is a new one emptied, that came while an old one was found too old.
  const late = phone(), fresh = { device: ID, inbox, parcel: await seal(days(AT), 12) };
  await late.keep(days(AT - 73 * HOUR));
  late.during = () => void late.mem.set("calendar", fresh);
  await late.push();
  expect(late.mem.get("calendar")).toEqual(fresh);
  // Nor is a copy kept for another device opened, or taken away.
  for (const calendar of [410, 503]) {
    const p = phone(), theirs = { device: OTHER, inbox, parcel: await seal(days(AT - MIN), 5) };
    p.mem.set("calendar", theirs);
    p.calendar = calendar;
    expect([await p.push(), p.mem.get("calendar")]).toEqual([[VAGUE], theirs]);
  }
});

test("a question's push shows its words, beside a reminder's when one is due; the reminder's own push then sounds neither", async () => {
  const p = phone();
  await p.keep(days(AT - MIN));
  p.asked = 1;
  expect(await p.push()).toEqual([NAMED, QUESTION]);
  expect(await p.push()).toEqual([{ ...NAMED, quiet: true }]);
  p.asked = 2;
  expect(await p.push()).toEqual([QUESTION]);
  // One is due that can't be named; and none is.
  const q = phone();
  await q.keep(days(AT - HOUR));
  q.asked = 1;
  expect(await q.push()).toEqual([VAGUE, QUESTION]);
  const r = phone(AT - HOUR);
  await r.keep(days(AT - HOUR));
  r.asked = 1;
  expect(await r.push()).toEqual([QUESTION]);
});

test("nothing says which push it is: vague while reminders are on as far as is known, or the storage can't be read; else words true of either", async () => {
  for (const [asked, was, on, want] of [[null, 0, true, VAGUE], [null, 0, undefined, EITHER], [3, undefined, true, VAGUE], [1, 2, true, VAGUE], [1, 2, false, EITHER]] as const) {
    const p = phone(AT, { asked: was, on });
    p.asked = asked;
    expect([asked, was, on, await p.push(), p.memory().on]).toEqual([asked, was, on, [want], on]);
  }
  // A count that couldn't be read leaves the last one standing.
  const again = phone(AT, { asked: 1 });
  again.asked = null;
  await again.push();
  again.asked = 1;
  expect(await again.push()).toEqual([VAGUE]);
  // Days fetched now, with nothing due in them, name none, and may not be all. Older ones only say reminders are on.
  const p = phone(AT - HOUR);
  p.asked = null;
  await p.keep(days(AT - 2 * HOUR));
  expect([await p.push(), p.memory().on]).toEqual([[VAGUE], true]);
  p.calendar = await seal(days(AT - HOUR), 9);
  expect(await p.push()).toEqual([EITHER]);
  for (const lost of [["this"], ["reminded"]]) {
    const q = phone(AT, { owed: [[at, start, 0]] }), get = q.deps.get;
    q.asked = null;
    q.deps.get = async (k) => (lost.includes(k) ? Promise.reject(new Error("no store")) : get(k));
    expect([lost, await q.push(), q.memory()]).toEqual([lost, [VAGUE], { device: ID, shown: [], owed: [[at, start, 0]], asked: 0 }]);
  }
  // A kept copy that doesn't open says nothing.
  const shut = phone(AT, { on: true });
  shut.asked = null;
  shut.mem.set("calendar", { device: ID, inbox: mine, parcel: await seal(days(AT - MIN), 5) });
  expect(await shut.push()).toEqual([VAGUE]);
  // A phone with no device set up, and nothing remembered.
  const bare = phone();
  bare.mem.clear();
  expect(await bare.push()).toEqual([EITHER]);
});

test("reminders not on at home: a due event is never named", async () => {
  const p = phone();
  p.calendar = await seal(days(AT - MIN, visit(), false), 6);
  await p.keep(days(AT - 2 * MIN));
  // No question was asked since, so it was a reminder's: a tap opens his calendar.
  expect([await p.push(), p.memory().on]).toEqual([[{ ...EITHER, url: "/days" }], false]);
  p.calendar = 503;
  p.asked = null;
  expect(await p.push()).toEqual([EITHER]);
  // A question's own push still says so.
  p.asked = 3;
  await p.push();
  p.asked = 4;
  expect(await p.push()).toEqual([QUESTION]);
});

test("two of one event: each in its own minute; first seen together, one alert, the usual or else the latest, and both pairs said", async () => {
  const far = [drive(START - 4 * HOUR, START - 3 * HOUR), ev("a1", START, { a: 30 })], one = minuteOf(START - 270 * MIN), usual = start - 90;
  const p = phone(one * MIN);
  await p.keep(days(p.now, far));
  expect(await p.push()).toMatchObject([{ body: "Leave at 10:30 AM.", tag: `r:a1:${one}:${start - 240}` }]);
  p.now = usual * MIN;
  await p.keep(days(p.now, far), 6);
  expect(await p.push()).toMatchObject([{ body: "Leave at 1:30 PM.", tag: `r:a1:${usual}:${start}` }]);
  expect(p.posts).toEqual([[[one, start - 240]], [[usual, start]]]);
  for (const [now, events, tag] of [
    [-245, [far[0], ev("a1", START, { a: 300 })], `${start - 360}:${start}`],
    [-29, [drive(START - 20 * MIN, START + 5 * MIN), ev("a1", START, { a: 10 })], `${start - 35}:${start}`],
    [-245, [drive(START - 240 * MIN, START - 180 * MIN), drive(START - 220 * MIN, START - 190 * MIN, "d2"), ev("a1", START, { a: 30 })], `${start - 250}:${start - 220}`],
  ] as const) {
    const q = phone(START + now * MIN);
    await q.keep(days(q.now, [...events]));
    expect([(await q.push()).map((n) => n.tag), q.posts.map((x) => x.length)]).toEqual([[`r:a1:${tag}`], [2]]);
    expect(await q.push()).toMatchObject([{ quiet: true }]);
  }
});

test("two events due in one minute are two alerts, and one word of them", async () => {
  const p = phone(START - 10 * MIN);
  await p.keep(days(START - 11 * MIN, ["b2", "b3"].map((k) => ev(k, START, { a: 10 }))));
  expect((await p.push()).map((n) => n.tag)).toEqual(["b2", "b3"].map((k) => `r:${k}:${start - 10}:${start}`));
  expect([p.posts, p.memory().shown.length]).toEqual([[[[start - 10, start]]], 2]);
  // Shown one after the other, a push again is taken for the last one's.
  const q = phone(START - 10 * MIN, { shown: [[`r:b3:${start - 10}:${start}`, start], [`r:b2:${start - 10}:${start}`, start]] });
  q.mem.set("calendar", p.mem.get("calendar"));
  expect(await q.push()).toMatchObject([{ tag: `r:b2:${start - 10}:${start}`, quiet: true }]);
});

test("words by the clock: leave now, then that it started; with no drive and no place, only its name", async () => {
  for (const [now, events, want] of [
    [LEAVE, visit(), { ...NAMED, body: "Leave now. 12 Elm Street." }],
    [START, [ev("b2", START, { a: 0 })], { title: "Zebra b2 started at 2:30 PM.", tag: `r:b2:${start}:${start}`, url: "/days#event=b2" }],
    [START + 2 * MIN, [ev("b2", START, { a: 0, p: "Room 4" })], { title: "Zebra b2 started at 2:30 PM.", body: "Room 4", tag: `r:b2:${start}:${start}`, url: "/days#event=b2" }],
    [START - 10 * MIN, [ev("b2", START, { a: 10 })], { title: "Zebra b2, 2:30 PM", tag: `r:b2:${start - 10}:${start}`, url: "/days#event=b2" }],
  ] as const) {
    const p = phone(now);
    await p.keep(days(now - MIN, [...events]));
    expect(await p.push()).toEqual([want]);
  }
});

test("a word the site calls wrong is dropped; one too early is said six times at most; unheard, it is said until it is of no use", async () => {
  const told = async (answer: number, was: Partial<Mem> = {}) => {
    const p = phone(AT, was);
    p.answer = answer;
    await p.keep(days(AT - MIN));
    await p.push();
    return p;
  };
  expect((await told(400)).memory().owed).toEqual([]);
  const early = await told(409);
  for (let i = 0; i < 9; i++) await say(early.deps);
  expect([early.posts.length, early.memory().owed]).toEqual([6, []]);
  for (const answer of [0, 403, 503]) {
    const p = await told(answer);
    for (let i = 0; i < 9; i++) await say(p.deps);
    expect([p.posts.length, p.memory().owed]).toEqual([10, [[at, start, 0]]]);
    p.now = START + 7 * MIN;
    await say(p.deps);
    p.now += MIN;
    await say(p.deps);
    expect([p.posts.length, p.memory().owed]).toEqual([11, []]);
  }
  // One that is of no more use goes unsaid, beside one that still is.
  const two = phone(START + 8 * MIN, { owed: [[at, start, 0], [at, start + 1, 0]] });
  await say(two.deps);
  expect([two.posts, two.memory().owed]).toEqual([[[[at, start + 1]]], []]);
  // With alerts off here there is nobody to say it as.
  const p = phone(AT, { owed: [[at, start, 0]] });
  p.address = null;
  await say(p.deps);
  expect([p.posts, p.memory().owed]).toEqual([[], [[at, start, 0]]]);
  // One shown while the site was being told stays owed.
  p.address = URL_HERE;
  const send = p.deps.fetch;
  p.deps.fetch = async (...a) => (p.memory().owed.push([at + 1, start, 0]), send(...a));
  await say(p.deps);
  expect(p.memory().owed).toEqual([[at + 1, start, 0]]);
});

test("what is remembered is this device's, short and for a while: another device's marks count for nothing", async () => {
  const mark: [string, number] = [NAMED.tag, start], p = phone(AT, { device: OTHER, shown: [mark], owed: [[at, start, 0]], on: true });
  await say(p.deps);
  expect(p.posts).toEqual([]);
  await p.keep(days(AT - MIN));
  p.asked = 1;
  expect([await p.push(), p.memory().device]).toEqual([[NAMED], ID]);
  // Marks go once their events began, and are 100 at most; words are 40 at most, the newest.
  const q = phone(AT, { shown: [["r:old:1:2", at], ...Array.from({ length: 120 }, (_, i): [string, number] => [`r:x${i}:1:2`, start])], owed: Array.from({ length: 40 }, (_, i): [number, number, number] => [at - i - 1, start, 0]) });
  q.answer = 503;
  await q.keep(days(AT - MIN));
  await q.push();
  const { shown, owed } = q.memory();
  expect([shown.length, shown[0][0], shown[99], owed.length, owed[39]]).toEqual([100, "r:x21:1:2", mark, 40, [at, start, 0]]);
  q.now = START;
  await q.keep(days(START - MIN, [ev("b2", START, { a: 0 })]), 6);
  await q.push();
  expect(q.memory().shown).toEqual([[`r:b2:${start}:${start}`, start + 8]]);
});

test("only what really showed is remembered", async () => {
  const p = phone();
  await p.keep(days(AT - MIN));
  await decide(p.deps);
  await noted(p.deps, [VAGUE]);
  expect(p.memory()).toMatchObject({ shown: [], owed: [] });
  expect(await p.push()).toEqual([NAMED]);
});
