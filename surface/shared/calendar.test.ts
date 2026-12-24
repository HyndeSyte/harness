// The days ahead and their sealed parcel (calendar.ts): the shape, who can open it, and what the open part shows.
import { describe, expect, test } from "bun:test";
import { DAYS_BYTES_MAX, type DaysAhead, daysProblem, onlyKnown, openCalendar, PAD_STEP, padded, type Parcel, parcelProblem, replaces, sealCalendar } from "./calendar";
import { canonical, fromBase64, toBase64 } from "./canonical";
import { type Entry, makeBoxPair, newContentKey, openEntry, rawOf, sealEntry } from "./talk";

const DEV = "0123456789abcdef";
const DEV2 = "fedcba9876543210";
const MADE = "2027-01-05T14:00:00Z";
const days = (over: Partial<DaysAhead> = {}): DaysAhead => ({
  v: 1, made: MADE, tz: "America/New_York", from: "2027-01-05", to: "2027-02-08",
  read: { me: MADE, family: "2027-01-05T13:59:00Z", work: null },
  events: [
    { k: "a1", t: "Visit", s: "2027-01-05", e: "2027-01-07", c: "family" },
    { k: "d1", t: "Drive", s: "2027-01-05T19:05:00Z", e: "2027-01-05T19:30:00Z", c: "drive", o: "b2" },
    { k: "b2", t: "Zebra haircut", s: "2027-01-05T19:30:00Z", e: "2027-01-05T20:15:00Z", c: "me", p: "12 Elm Street", g: true },
  ],
  work: [], ...over,
});
// Days to break: JSON.parse gives them without a type.
const loose = () => JSON.parse(JSON.stringify(days()));
const edit = (f: (d: ReturnType<typeof loose>) => void) => { const d = loose(); f(d); return daysProblem(d); };
async function set() {
  const pi = await makeBoxPair(), one = await makeBoxPair(), two = await makeBoxPair();
  return { pi, one, two, inbox: await rawOf(pi.publicKey), boxes: { [DEV]: await rawOf(one.publicKey), [DEV2]: await rawOf(two.publicKey) } };
}

describe("the days ahead", () => {
  test("a good body passes; each broken one is named by its place, never by its words", () => {
    expect(daysProblem(days())).toBeNull();
    expect(daysProblem(days({ read: { me: MADE, family: null, work: MADE }, work: [["2027-01-05T14:00:00Z", "2027-01-05T17:00:00Z"]] }))).toBeNull();
    const bad: [string, (d: ReturnType<typeof loose>) => void][] = [
      ["v:", (d) => (d.v = 2)], ["made:", (d) => (d.made = "2027-01-05T14:00:00.000Z")], ["made:", (d) => (d.made = "2027-02-30T14:00:00Z")],
      ["tz:", (d) => (d.tz = "")], ["from, to:", (d) => (d.to = "2027-01-04")], ["from, to:", (d) => (d.to = "2028-01-04")],
      ["read:", (d) => delete d.read.work], ["events[1]: a key", (d) => (d.events[1].k = "a1")], ["events[1]: not by s", (d) => d.events.reverse()],
      ["events[2]: t:", (d) => (d.events[2].t = "two\nlines")], ["events[2]: c:", (d) => (d.events[2].c = "zebra")], ["events[2]: k:", (d) => (d.events[2].k = "zebra@x")],
      ["events[2]: s, e:", (d) => (d.events[2].e = "2027-01-05")], ["events[0]: s, e:", (d) => (d.events[0].e = d.events[0].s)],
      ["events[2]: p:", (d) => (d.events[2].p = "")], ["events[2]: g:", (d) => (d.events[2].g = false)], ["events[1]: o:", (d) => (d.events[1].o = "")],
      ["work:", (d) => (d.work = [[MADE, "2027-01-05T15:00:00Z"]])], ["work[0]:", (d) => { d.read.work = MADE; d.work = [[MADE, MADE]]; }],
    ];
    for (const [says, f] of bad) {
      expect(edit(f)).toStartWith(says);
      expect(edit(f)).not.toContain("ebra");
    }
  });
  test("a field nobody decided on doesn't stop a reader, and is never sealed", async () => {
    const more = { ...loose(), extra: "x" };
    more.events = [{ ...more.events[2], notes: "private notes", guests: ["a"] }];
    expect(daysProblem(more)).toBeNull();
    expect(canonical(onlyKnown(more))).not.toMatch(/notes|guests|extra/);
    const s = await set();
    const got = (await openCalendar(s.one.privateKey, s.inbox, DEV, await sealCalendar(s.pi.privateKey, more, s.boxes))) as DaysAhead;
    expect(got.events).toEqual([days().events[2]]);
  });
});

describe("the parcel", () => {
  test("each added device opens it, one left out does not, and no other key opens it", async () => {
    const s = await set();
    const p = await sealCalendar(s.pi.privateKey, days(), s.boxes);
    expect(parcelProblem(JSON.parse(JSON.stringify(p)))).toBeNull();
    expect(await openCalendar(s.one.privateKey, s.inbox, DEV, p)).toEqual(days());
    expect(await openCalendar(s.two.privateKey, s.inbox, DEV2, p)).toEqual(days());
    const next = await sealCalendar(s.pi.privateKey, days(), { [DEV]: s.boxes[DEV] });
    expect(await openCalendar(s.two.privateKey, s.inbox, DEV2, next)).toBe("not-for-this-device");
    expect(await openCalendar(s.two.privateKey, s.inbox, DEV, next)).toBe("unreadable");
    expect(next.id).not.toBe(p.id);
    const bad = toBase64(new Uint8Array(65).fill(4));   // the right length, and no key: only its own device goes without
    const rest = await sealCalendar(s.pi.privateKey, days(), { [DEV]: s.boxes[DEV], [DEV2]: bad });
    expect(Object.keys(rest.keys)).toEqual([DEV]);
    expect(await openCalendar(s.one.privateKey, s.inbox, DEV, rest)).toEqual(days());
  });
  test("one not made with the Pi's key, or changed on the way, or put under another time, doesn't open", async () => {
    const s = await set(), other = await makeBoxPair();
    expect(await openCalendar(s.one.privateKey, s.inbox, DEV, await sealCalendar(other.privateKey, days(), s.boxes))).toBe("unreadable");
    const p = await sealCalendar(s.pi.privateKey, days(), s.boxes);
    const flip = fromBase64(p.ct); flip[9] ^= 1;
    const wrong: Parcel[] = [{ ...p, ct: toBase64(flip) }, { ...p, at: "2027-01-05T14:00:01Z" }, { ...p, n: p.n + 1 }, { ...p, id: "ab".repeat(16) }, { ...p, keys: { [DEV]: p.keys[DEV2] } }];
    for (const w of wrong) expect(await openCalendar(s.one.privateKey, s.inbox, DEV, w)).toBe("unreadable");
  });
  test("a talk entry's key never opens a calendar, nor a calendar's a talk entry", async () => {
    const s = await set();
    const p = await sealCalendar(s.pi.privateKey, days(), s.boxes);
    const e: Entry = { id: "1449000000000000001", from: "cain", at: "2027-01-05T14:00:00.000Z", about: null, text: "hi", nonce: null, key: newContentKey() };
    const t = await sealEntry(s.pi.privateKey, e, s.boxes);
    expect(await openCalendar(s.one.privateKey, s.inbox, DEV, { ...p, iv: t.iv, ct: t.ct, keys: t.keys })).toBe("unreadable");
    expect(await openEntry(s.one.privateKey, s.inbox, DEV, { ...t, iv: p.iv, ct: p.ct, keys: p.keys })).toBeNull();
  });
  test("its size goes in whole steps, so an event more or less doesn't show, and it says nothing of his", async () => {
    const s = await set();
    const a = await sealCalendar(s.pi.privateKey, days(), s.boxes);
    const b = await sealCalendar(s.pi.privateKey, days({ events: [] }), s.boxes);
    expect(a.ct.length).toBe(b.ct.length);
    expect(fromBase64(a.ct).length).toBe(PAD_STEP + 16);
    expect(JSON.stringify(a)).not.toMatch(/Zebra|Elm Street|haircut|New_York/);
    expect(Object.keys(a).sort()).toEqual(["at", "ct", "id", "iv", "keys", "n", "purpose", "v"]);
  });
  test("a body over the limit is refused before sealing; the largest one still fits the parcel's own limit", async () => {
    const s = await set();
    const many = (n: number) => days({ events: Array.from({ length: n }, (_, i) => ({ k: `k${String(i).padStart(4, "0")}`, t: "x".repeat(150), s: "2027-01-06", e: "2027-01-07", c: "me" as const })) });
    expect(() => padded(many(500))).toThrow(String(DAYS_BYTES_MAX));
    expect(parcelProblem(await sealCalendar(s.pi.privateKey, many(290), s.boxes))).toBeNull();
  });
  test("shapes that aren't a parcel are refused", async () => {
    const s = await set();
    const p = await sealCalendar(s.pi.privateKey, days(), s.boxes);
    for (const w of [null, [], { ...p, more: 1 }, { ...p, purpose: "heycain-message" }, { ...p, at: "soon" }, { ...p, n: 0 }, { ...p, n: "1" }, { ...p, ct: "" }, { ...p, iv: "AA==" }, { ...p, keys: { nope: p.keys[DEV] } }, { ...p, keys: { [DEV]: { iv: p.iv } } }])
      expect(parcelProblem(w)).not.toBeNull();
  });
  test("an older one never takes a newer one's place, nor the same one sent again; the same days sealed again do", () => {
    const held = { at: MADE, n: 5 };
    expect(replaces(held, null)).toBe(true);
    expect(replaces({ at: MADE, n: 6 }, held)).toBe(true);
    expect(replaces(held, held)).toBe(false);
    expect(replaces({ at: "2027-01-05T14:00:01Z", n: 4 }, held)).toBe(false);
    expect(replaces({ at: "2027-01-05T13:59:59Z", n: 6 }, held)).toBe(false);
  });
});
