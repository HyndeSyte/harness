// The mail he owes and its sealed parcel (mail.ts), and the road it shares with the calendar (sealed.ts): the shape,
// who can open it, and that neither page's parcel passes for the other's. Made-up people and matters only.
import { describe, expect, test } from "bun:test";
import { type DaysAhead, openCalendar, type Parcel, parcelBytes, parcelProblem, sealCalendar } from "./calendar";
import { canonical, fromBase64 } from "./canonical";
import { cleanMail, fitMail, ITEMS_MAX, MAIL, MAIL_BYTES_MAX, MAIL_PARCEL_MAX, type MailOwed, type MailParcel, mailProblem, type Matter, MORE_MAX, onlyKnown, openMail, sealMail, WHAT_UNSAID, WHO_UNSAID } from "./mail";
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
const NONE = { subj_dropped: 0, what_replaced: 0, who_replaced: 0, subj_cut: 0, what_cut: 0, who_cut: 0 };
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
      ["items[2]: st, on:", (d) => (d.items[2].on = "2027-01-03")], ["more:", (d) => (d.more = MORE_MAX + 1)],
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

describe("text from outside", () => {
  const bad = (f: "what" | "who" | "subj", v: string) => mailProblem(list({ items: [matter({ [f]: v })] }));
  test("every line refuses what hides, reorders or draws as nothing", () => {
    // Tag characters, variation selectors (both ranges), the combining joiner, the Hangul fillers, the annotation marks,
    // a control, a zero-width joiner, the separators, and the older ones.
    const hidden = ["\u{E0041}", "\u{E007F}", "\uFE0F", "\uFE00", "\u{E0100}", "\u034F", "\u115F", "\u1160", "\u3164", "\uFFA0", "\uFFF9", "\uFFFB", "\u0007", "\u200D", "\u2028", "\u2029", "\u202E", "\u2066", "\u00AD", "\u180E", "\uFEFF", "\u061C"];
    for (const c of hidden) for (const f of ["what", "who", "subj"] as const) expect([c.codePointAt(0)?.toString(16), f, bad(f, `zebra${c}form`)?.split(":")[1]]).toEqual([c.codePointAt(0)?.toString(16), f, ` ${f}`]);
    // Plain words in other scripts and plain emoji are text.
    for (const ok of ["Señora Núñez", "山田太郎", "Zebra \u{1F993} form", "Dr. Smith, Jr.", "U.S. office"]) expect([ok, bad("what", ok), bad("who", ok), bad("subj", ok)]).toEqual([ok, null, null, null]);
  });
  test("a store's name, a file's name or an address keeps its subject and may be a sender; the judge's line names no site", () => {
    for (const ok of ["Zebra.example confirmation", "form.pdf attached", "Zebra.example: your order", "Did you book with Zebra.example?", "Zebra.example #12345", "zebra.example.", "Hotel: booked", "Tel: 5550100", "Awww. thanks", "Order:123", "Re:form"]) expect([ok, bad("subj", ok), bad("who", ok)]).toEqual([ok, null, null]);
    expect(bad("subj", "Shared with dana@zebra.example")).toBeNull();
    for (const l of ["Zebra.example confirmation", "form.pdf attached", "Shared with dana@zebra.example", "at 192.0.2.7"]) expect([l, bad("what", l)?.split(":")[1]]).toEqual([l, " what"]);
  });
  test("every line refuses each way a link or a blank can be written", () => {
    const links = ["192.0.2.7/pay", "192.0.2.7:8080", "zebra\uFF0Eexample/pay", "zebra\u3002example/pay", "zebra\uFF61example/pay", "zebra\uFE52example/pay", "zebra.example\uFF0Fpay", "zebra.xn--p1ai/pay", "zebra.example./pay", "zebra.example\\pay",
      "zebra.example?pay=1", "zebra.example#pay", "zebra.example:8080", "now at zebra.example?pay", "facetime:5550100", "javascript:void", "zebraapp:open", "zebra+app:/open", "tel:+15550100", "\uFF57ww.zebra.example"];
    for (const l of links) for (const f of ["what", "who", "subj"] as const) expect([l, f, bad(f, l)?.split(":")[1]]).toEqual([l, f, ` ${f}`]);
    for (const c of ["\u2800", "\u180B", "\u180C", "\u180D", "\u180F", "\uFFFC", "\u3000", "\uD83E", "\u17B4"]) for (const f of ["what", "who", "subj"] as const) {
      expect([c.charCodeAt(0).toString(16), f, bad(f, c)?.split(":")[1]]).toEqual([c.charCodeAt(0).toString(16), f, ` ${f}`]);
      if (c !== "\u3000") expect([c.charCodeAt(0).toString(16), f, bad(f, `zebra${c}form`)?.split(":")[1]]).toEqual([c.charCodeAt(0).toString(16), f, ` ${f}`]);
    }
  });
  test("only text is cleaned: a missing line or name, or one that isn't text, is still refused by its field", async () => {
    const s = await set();
    for (const [f, v] of [["what", undefined], ["who", undefined], ["what", null], ["who", 7], ["subj", 7]] as const) {
      const l = list({ items: [matter({ [f]: v })] });
      expect([f, mailProblem(cleanMail(l).list)?.split(":")[1]]).toEqual([f, ` ${f}`]);
      await expect(sealMail(s.pi.privateKey, l, s.boxes, Date.parse(MADE))).rejects.toThrow(`items[0]: ${f}:`);
    }
  });
  test("a break or a tab becomes one space, and a line is cut where the check counts, never through a character", () => {
    const one = (over: Partial<Matter>) => cleanMail(list({ items: [matter(over)] })).list.items[0];
    expect(one({ what: "Send\r\n\tthe  form\u2028back", who: "Maple\u00A0\nSchool", subj: " Trip\u000Bform\u0085for\u3000 Thursday\n" })).toMatchObject({ what: "Send the form back", who: "Maple School", subj: "Trip form for Thursday" });
    const z = "\u{1F993}";
    for (const [f, max] of [["what", 90], ["who", 60], ["subj", 120]] as const) {
      expect(one({ [f]: z.repeat(max) })[f]).toBe(z.repeat(max));
      expect(one({ [f]: ` ${"x".repeat(max - 1)}${z}${z}` })[f]).toBe("x".repeat(max - 1) + z);
      expect(bad(f, z.repeat(max))).toBeNull();
      expect(one({ [f]: "x".repeat(max - 1) + "\uD83E" })[f]).toBe("x".repeat(max - 1));
    }
  });
  test("the line refuses anything that reads as a link; the subject and the name what leads somewhere, and the name an at sign", () => {
    const links = ["see https://zebra.example", "ZEBRA://open", "mailto:zebra", "call tel:5550100", "sms:5550100", "www.zebra.example", "go to zebra.ly/x3", "pay at zebra.example/pay now"];
    for (const l of links) expect([l, bad("what", l)?.split(":")[1], bad("subj", l)?.split(":")[1]]).toEqual([l, " what", " subj"]);
    for (const l of ["Zebra <zebra@example.com>", "zebra\uFF20example", "https://zebra.example", "www.zebra.example", "zebra.example/pay", "mailto:zebra"]) expect([l, bad("who", l)?.split(":")[1]]).toEqual([l, " who"]);
    // A shop's own name is a name; a time, a number and an abbreviation are not links.
    expect(bad("who", "Zebra.example")).toBeNull();
    for (const ok of ["Due 8:30, costs 3.50", "Reply by Jan. 8", "e.g. the blue one", "Re: form"]) expect([ok, bad("what", ok), bad("subj", ok)]).toEqual([ok, null, null]);
  });
  test("cleanMail makes one odd mail fit to show and the list still passes; it mends nothing else", () => {
    const odd = list({ items: [
      matter({ k: key(1), who: "Ze\u200Bbra\u202E School\uFE0F", subj: "Trip\u{E0041} form", what: "Send the form\u00AD back" }),
      matter({ k: key(2), who: "zebra@example.com", subj: "Pay at https://zebra.example", what: "Open zebra.example/pay" }),
      matter({ k: key(3), who: "W".repeat(80), subj: "S".repeat(200), what: "L".repeat(120), by: "2027-01-01" }),
      matter({ k: key(4), who: "\u200B", subj: "\u200B", what: "\u200B" }),
      matter({ k: key(5) }),
    ] });
    expect(mailProblem(odd)).toStartWith("items[0]: what:");
    const { list: clean, cleaned } = cleanMail(odd);
    // Counts by field, no text. Taking out what is hidden isn't counted, nor a subject that held nothing.
    expect(cleaned).toEqual({ subj_dropped: 1, what_replaced: 2, who_replaced: 2, subj_cut: 1, what_cut: 1, who_cut: 1 });
    expect(mailProblem(clean)).toBeNull();
    expect(clean.items.map((m) => [m.who, m.subj, m.what])).toEqual([
      ["Zebra School", "Trip form", "Send the form back"],
      [WHO_UNSAID, undefined, WHAT_UNSAID],
      ["W".repeat(60), "S".repeat(120), "L".repeat(90)],
      [WHO_UNSAID, undefined, WHAT_UNSAID],
      ["Maple School office", "Trip form for Thursday", "Send the signed zebra form back"],
    ]);
    expect(Object.hasOwn(clean.items[1], "subj")).toBe(false);
    // A last day before the mail came is a last notice, and stays; a state's day before it is still wrong.
    expect(clean.items[2].by).toBe("2027-01-01");
    expect(cleanMail(list())).toEqual({ list: list(), cleaned: NONE });
    for (const wrong of [list({ more: -1 }), list({ items: [matter({ k: "18c2f0a9b3d4e5f6" })] }), list({ items: [matter({ st: "replied", on: "2027-01-01" })] })]) expect(mailProblem(cleanMail(wrong).list)).not.toBeNull();
    for (const junk of [null, 7, { items: 3 }, { items: [null, 4] }]) expect(() => mailProblem(cleanMail(junk as never).list)).not.toThrow();
  });
  test("sealing tells the sender what was cleaned, even when the list is then refused", async () => {
    const s = await set(), said: unknown[] = [];
    const l = list({ items: [matter({ subj: "Pay at https://zebra.example" })] });
    await sealMail(s.pi.privateKey, l, s.boxes, Date.parse(MADE), (c) => said.push(c));
    await expect(sealMail(s.pi.privateKey, { ...l, more: -1 }, s.boxes, Date.parse(MADE), (c) => said.push(c))).rejects.toThrow("more:");
    expect(said).toEqual([{ ...NONE, subj_dropped: 1 }, { ...NONE, subj_dropped: 1 }]);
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
    // The road itself refuses the unfitted one, by field; sealMail fits it, so a sender can't forget to.
    await expect(sealed.seal(MAIL, s.pi.privateKey, { ...wide, items: wide.items.slice(0, ITEMS_MAX) }, s.boxes, Date.parse(MADE))).rejects.toThrow("items: over");
    const sent = await sealMail(s.pi.privateKey, wide, s.boxes, Date.parse(MADE));
    expect(sizes.has(sent.ct.length)).toBe(true);
    expect(await openMail(s.one.privateKey, s.inbox, DEV, sent)).toEqual(fit);
    // The shape's size and the seal's are one measure: fields nobody decided on count in neither.
    const padded = { ...fit, extra: "x".repeat(MAIL_BYTES_MAX), items: fit.items.map((m) => ({ ...m, text: "y".repeat(2000) })) };
    expect(mailProblem(padded)).toBeNull();
    expect(sealed.padded(MAIL, onlyKnown(padded)).length).toBe(MAIL_BYTES_MAX);
    expect(sealed.bodyBytes(onlyKnown(fit)).length).toBeLessThanOrEqual(MAIL_BYTES_MAX);
    expect(sealed.bodyBytes(onlyKnown({ ...fit, items: wide.items.slice(0, fit.items.length + 1) })).length).toBeGreaterThan(MAIL_BYTES_MAX);
  });
  test("the subject, the sender and the line are in no problem, no error and nothing said in the open", async () => {
    const s = await set();
    const told: string[] = [];
    const secret = (over: Partial<Matter>) => list({ items: [matter({ what: "Quagga line", who: "Quagga sender", subj: "Quagga subject", ...over })] });
    const broken: MailOwed[] = [secret({ k: "short" }), secret({ since: "2028-01-01" }), secret({ w: "nobody" as never }), secret({ what: "Quagga line https://quagga.example" }), secret({ subj: "Quagga\u202Esubject" }), secret({ who: "Quagga@sender" }), { ...secret({}), more: -1 }, { ...secret({}), tz: "Quagga/Zone" }];
    for (const l of broken) {
      told.push(mailProblem(l) ?? "passed");
      await sealed.seal(MAIL, s.pi.privateKey, l, s.boxes, Date.parse(MADE)).then(() => told.push("sealed"), (e: Error) => told.push(e.message, e.stack ?? ""));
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
