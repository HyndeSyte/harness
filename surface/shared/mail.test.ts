// The mail he owes and its sealed parcel (mail.ts), and the road it shares with the calendar (sealed.ts): the shape,
// who can open it, and that neither page's parcel passes for the other's. Made-up people and matters only.
import { describe, expect, test } from "bun:test";
import { type DaysAhead, openCalendar, type Parcel, parcelBytes, parcelProblem, sealCalendar } from "./calendar";
import { canonical, fromBase64 } from "./canonical";
import { fitMail, ITEMS_MAX, MAIL, MAIL_BYTES_MAX, MAIL_PARCEL_MAX, type MailOwed, type MailParcel, mailProblem, type Matter, MORE_MAX, onlyKnown, openMail, sealMail } from "./mail";
import * as sealed from "./sealed";
import { KEYS_MAX, makeBoxPair, rawOf } from "./talk";

const DEV = "0123456789abcdef";
const DEV2 = "fedcba9876543210";
const MADE = "2027-01-07T14:00:00Z";
// A key as home mints it: 22 characters of base64url. Made up here.
const key = (i: number | string) => `made-up-key-${String(i).padStart(10, "0")}`;
const matter = (over: Partial<Matter> = {}): Matter => ({ k: key(1), what: "Send the signed zebra form back", who: "Maple School office", w: "office", n: "lapses", since: "2027-01-04", by: "2027-01-08", subj: "Trip form for Thursday", ...over });
const list = (over: Partial<MailOwed> = {}): MailOwed => ({
  v: 1, made: MADE, tz: "America/New_York", read: "2027-01-07T13:52:00Z", stop: null, more: 0,
  items: [matter(), matter({ k: key(2), what: "Tell Dana if Saturday works", who: "Dana Ortiz", w: "person", n: "keeps_waiting", since: "2027-01-06", by: undefined, subj: undefined, u: true }), matter({ k: key(3), st: "left", on: "2027-01-07", why: "reply", f: true })],
  ...over,
});
const loose = () => JSON.parse(JSON.stringify(list()));
const edit = (f: (d: ReturnType<typeof loose>) => void) => { const d = loose(); f(d); return mailProblem(d); };
async function set() {
  const pi = await makeBoxPair(), one = await makeBoxPair(), two = await makeBoxPair();
  return { pi, one, two, inbox: await rawOf(pi.publicKey), boxes: { [DEV]: await rawOf(one.publicKey), [DEV2]: await rawOf(two.publicKey) } };
}
const days: DaysAhead = { v: 1, made: MADE, tz: "America/New_York", from: "2027-01-07", to: "2027-02-08", read: { me: MADE, family: null, work: null }, events: [], work: [] };

describe("the mail list", () => {
  test("a good list passes, an empty one too; each broken one is named by its place, never by its words", () => {
    expect(mailProblem(list())).toBeNull();
    expect(mailProblem(list({ items: [], read: null, stop: "limit", more: 2 }))).toBeNull();
    const bad: [string, (d: ReturnType<typeof loose>) => void][] = [
      ["v:", (d) => (d.v = 2)], ["made:", (d) => (d.made = "2027-01-07T14:00:00.000Z")], ["tz:", (d) => (d.tz = "Not/AZone")],
      ["read:", (d) => (d.read = "2027-01-07T14:00:01Z")], ["read:", (d) => delete d.read], ["stop:", (d) => (d.stop = "zebra")], ["stop:", (d) => delete d.stop],
      ["more:", (d) => (d.more = -1)], ["more:", (d) => delete d.more], ["items:", (d) => (d.items = Array.from({ length: ITEMS_MAX + 1 }, (_, i) => ({ ...d.items[0], k: key(i) })))],
      ["items[1]: a key", (d) => (d.items[1].k = d.items[0].k)], ["items[0]: k:", (d) => (d.items[0].k = "zebra@x")], ["items[0]: k:", (d) => (d.items[0].k = "k".repeat(23))],
      ["items[0]: what:", (d) => (d.items[0].what = "two\nlines")], ["items[0]: what:", (d) => (d.items[0].what = "one\u2028two")], ["items[0]: what:", (d) => (d.items[0].what = "x".repeat(91))],
      ["items[0]: who:", (d) => (d.items[0].who = "zebra@example.com")], ["items[0]: who:", (d) => (d.items[0].who = "")],
      // A mailbox's own id is never a key: a thread id (16 hex digits) and a message number are refused by their shape.
      ["items[0]: k:", (d) => (d.items[0].k = "18c2f0a9b3d4e5f6")], ["items[0]: k:", (d) => (d.items[0].k = "48213")], ["items[0]: k:", (d) => (d.items[0].k = "")],
      // Text that hides, reorders or leads away, in each line that comes from outside.
      ...["what", "who", "subj"].flatMap((f) => ["\u202E", "\u200B", "\u2066", "\u200F", "\uFEFF", "\u00AD", "\u2060"].map((c): [string, (d: ReturnType<typeof loose>) => void] => [`items[0]: ${f}:`, (d) => (d.items[0][f] = `zebra${c}form`)])),
      ["items[0]: who:", (d) => (d.items[0].who = "zebra\uFF20example.com")], ["items[0]: who:", (d) => (d.items[0].who = "zebra\uFE6Bexample")], ["items[0]: who:", (d) => (d.items[0].who = "   ")], ["items[0]: what:", (d) => (d.items[0].what = " ")],
      ["items[0]: what:", (d) => (d.items[0].what = "Pay at https://zebra.example")], ["items[0]: what:", (d) => (d.items[0].what = "See WWW.zebra.example")], ["items[0]: subj:", (d) => (d.items[0].subj = "zebra://open")], ["items[0]: subj:", (d) => (d.items[0].subj = "go to www.zebra.example")],
      ["items[0]: by:", (d) => (d.items[0].by = "2027-01-03")], ["items[2]: st, on:", (d) => (d.items[2].on = "2027-01-03")], ["more:", (d) => (d.more = MORE_MAX + 1)],
      ["items[0]: w:", (d) => (d.items[0].w = "nobody")], ["items[0]: n:", (d) => (d.items[0].n = "nothing")],
      ["items[0]: since:", (d) => (d.items[0].since = "2027-01-08")], ["items[0]: since:", (d) => (d.items[0].since = "2027-01-04T10:00:00Z")],
      ["items[0]: by:", (d) => (d.items[0].by = "Friday")], ["items[0]: subj:", (d) => (d.items[0].subj = "x".repeat(121))],
      ["items[1]: u:", (d) => (d.items[1].u = false)], ["items[2]: f:", (d) => (d.items[2].f = 1)],
      ["items[2]: st, on:", (d) => (d.items[2].st = "zebra")], ["items[2]: st, on:", (d) => delete d.items[2].on], ["items[0]: st, on:", (d) => (d.items[0].on = "2027-01-07")],
      ["items[2]: st, on:", (d) => (d.items[2].on = "2027-01-09")], ["items[2]: why:", (d) => delete d.items[2].why], ["items[2]: why:", (d) => (d.items[2].st = "replied")], ["items[0]: why:", (d) => (d.items[0].why = "day")],
    ];
    for (const [says, f] of bad) {
      expect(edit(f)).toStartWith(says);
      expect(edit(f)).not.toContain("ebra");
    }
  });
  test("a field nobody decided on doesn't stop a reader, and is never sealed", async () => {
    const more = { ...loose(), extra: "x" };
    more.items = [{ ...more.items[0], address: "office@example.com", text: "the whole email", amount: "$40" }];
    expect(mailProblem(more)).toBeNull();
    expect(canonical(onlyKnown(more))).not.toMatch(/address|example\.com|whole email|amount|extra/);
    const s = await set();
    const got = (await openMail(s.one.privateKey, s.inbox, DEV, await sealMail(s.pi.privateKey, more, s.boxes, Date.parse(MADE)))) as MailOwed;
    expect(got.items).toEqual([matter()]);
  });
});

describe("its parcel", () => {
  test("each added device opens it, one left out does not; changed on the way, it doesn't open", async () => {
    const s = await set();
    const p = await sealMail(s.pi.privateKey, list(), s.boxes, Date.parse(MADE));
    expect(sealed.parcelProblem(MAIL, JSON.parse(JSON.stringify(p)))).toBeNull();
    expect(await openMail(s.one.privateKey, s.inbox, DEV, p)).toEqual(list());
    expect(await openMail(s.two.privateKey, s.inbox, DEV2, p)).toEqual(list());
    const next = await sealMail(s.pi.privateKey, list(), { [DEV]: s.boxes[DEV] }, Date.parse(MADE));
    expect(await openMail(s.two.privateKey, s.inbox, DEV2, next)).toBe("not-for-this-device");
    for (const w of [{ ...p, at: "2027-01-07T14:00:01Z" }, { ...p, n: p.n + 1 }, { ...p, keys: { [DEV]: p.keys[DEV2] } }]) expect(await openMail(s.one.privateKey, s.inbox, DEV, w)).toBe("unreadable");
    await expect(sealMail(s.pi.privateKey, list({ more: -1 }), s.boxes)).rejects.toThrow("more:");
  });
  test("every list is one size, empty or full, and says nothing of his in the open", async () => {
    const s = await set();
    const full = list({ items: Array.from({ length: ITEMS_MAX }, (_, i) => matter({ k: key(i), what: "x".repeat(90), who: "y".repeat(60), subj: "z".repeat(120), st: "left", on: "2027-01-07", why: "reply", u: true, f: true })) });
    expect(canonical(full).length).toBeLessThan(MAIL_BYTES_MAX);
    const all = Object.fromEntries(Array.from({ length: KEYS_MAX }, (_, i) => [i.toString(16).padStart(16, "0"), s.boxes[DEV]]));
    const a = await sealMail(s.pi.privateKey, full, all, Date.parse(MADE));
    const b = await sealMail(s.pi.privateKey, list({ items: [] }), s.boxes, Date.parse(MADE));
    expect(a.ct.length).toBe(b.ct.length);
    expect(fromBase64(b.ct).length).toBe(MAIL_BYTES_MAX + 16);
    expect(JSON.stringify({ parcel: a, key_id: "0123456789abcdef", sig: "x".repeat(88) }).length).toBeLessThan(MAIL_PARCEL_MAX);
    expect(JSON.stringify(await sealMail(s.pi.privateKey, list(), s.boxes, Date.parse(MADE)))).not.toMatch(/zebra|Maple|Dana|Trip|New_York/);
  });
  test("a list too big to seal is no list; fitMail leaves the least pressing home, counted, and every list that passes seals to one length", async () => {
    const s = await set();
    const zebra = "\u{1F993}";
    const wide = list({ items: Array.from({ length: ITEMS_MAX + 5 }, (_, i) => matter({ k: key(i), what: zebra.repeat(45), who: zebra.repeat(30), subj: zebra.repeat(60), ...(i === ITEMS_MAX - 1 ? { st: "left" as const, on: "2027-01-07", why: "day" as const } : {}) })) });
    expect(mailProblem(wide)).toBe(`items: not at most ${ITEMS_MAX}`);
    expect(mailProblem({ ...wide, items: wide.items.slice(0, ITEMS_MAX) })).toBe(`items: over ${MAIL_BYTES_MAX} bytes as sealed`);
    const fit = fitMail(wide);
    expect(mailProblem(fit)).toBeNull();
    expect(fit.items).toEqual(wide.items.slice(0, fit.items.length));
    expect(fit.items.length).toBeLessThan(ITEMS_MAX);
    // One more would not fit; the one that had left by itself isn't counted as waiting.
    expect(mailProblem({ ...fit, items: wide.items.slice(0, fit.items.length + 1) })).not.toBeNull();
    expect(fit.more).toBe(wide.items.length - fit.items.length - 1);
    expect([fitMail(list()), fitMail(list({ items: [] }))]).toEqual([list(), list({ items: [] })]);
    expect(fitMail({ ...wide, more: MORE_MAX }).more).toBe(MORE_MAX);
    const sizes = new Set<number>();
    for (const l of [fit, list(), list({ items: [] }), fitMail({ ...wide, items: wide.items.slice(0, 7) })]) sizes.add((await sealMail(s.pi.privateKey, l, s.boxes, Date.parse(MADE))).ct.length);
    expect(sizes.size).toBe(1);
    await expect(sealMail(s.pi.privateKey, { ...wide, items: wide.items.slice(0, ITEMS_MAX) }, s.boxes, Date.parse(MADE))).rejects.toThrow("items: over");
  });
  test("the subject, the sender and the line are in no problem, no error and nothing said in the open", async () => {
    const s = await set();
    const told: string[] = [];
    const secret = (over: Partial<Matter>) => list({ items: [matter({ what: "Quagga line", who: "Quagga sender", subj: "Quagga subject", ...over })] });
    const broken: MailOwed[] = [secret({ k: "short" }), secret({ since: "2028-01-01" }), secret({ by: "2026-01-01" }), secret({ what: "Quagga line https://quagga.example" }), secret({ subj: "Quagga\u202Esubject" }), secret({ who: "Quagga@sender" }), { ...secret({}), more: -1 }, { ...secret({}), tz: "Quagga/Zone" }];
    for (const l of broken) {
      told.push(mailProblem(l) ?? "passed");
      await sealMail(s.pi.privateKey, l, s.boxes, Date.parse(MADE)).then(() => told.push("sealed"), (e: Error) => told.push(e.message, e.stack ?? ""));
    }
    await sealMail(s.pi.privateKey, secret({}), s.boxes, Date.parse(MADE) - 3_600_000).catch((e: Error) => told.push(e.message));
    try { sealed.padded(MAIL, { ...secret({}), items: Array.from({ length: 400 }, (_, i) => matter({ k: key(i), subj: "Quagga subject" })) }); } catch (e) { told.push((e as Error).message); }
    told.push(JSON.stringify(await sealMail(s.pi.privateKey, secret({}), s.boxes, Date.parse(MADE))));
    expect(told.length).toBeGreaterThan(18);
    expect(told.filter((t) => t === "passed" || t === "sealed")).toEqual([]);
    expect(told.join("\n")).not.toMatch(/uagga/i);
  });
});

describe("two pages on one road", () => {
  test("a calendar never opens or passes as a mail list, nor a mail list as a calendar, even with the purpose swapped", async () => {
    const s = await set(), n = Date.parse(MADE);
    const cal = await sealCalendar(s.pi.privateKey, days, s.boxes, n);
    const mail = await sealMail(s.pi.privateKey, list(), s.boxes, n);
    expect(parcelProblem(mail)).toStartWith("not a version 1 calendar");
    expect(sealed.parcelProblem(MAIL, cal)).toStartWith("not a version 1 mail list");
    const asMail: MailParcel = { ...cal, purpose: MAIL.purpose };
    const asCal: Parcel = { ...mail, purpose: "heycain-calendar" };
    expect(await openMail(s.one.privateKey, s.inbox, DEV, asMail)).toBe("unreadable");
    expect(await openCalendar(s.one.privateKey, s.inbox, DEV, asCal)).toBe("unreadable");
  });
  test("the bytes an upload's signature covers start with the page's own words, so one signature is no use on the other", async () => {
    const s = await set(), n = Date.parse(MADE);
    const cal = await sealCalendar(s.pi.privateKey, days, s.boxes, n);
    const text = (b: Uint8Array) => new TextDecoder().decode(b);
    expect(text(parcelBytes(cal, "k"))).toStartWith("heycain-calendar-upload v1\n{");
    expect(text(sealed.uploadBytes(MAIL, { ...cal, purpose: MAIL.purpose }, "k"))).toStartWith("heycain-mail-upload v1\n{");
  });
});
