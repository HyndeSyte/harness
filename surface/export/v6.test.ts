// Snapshot version 6 (shared/v6.ts; org/projects/surface/answer-on-site-spec.md): version 5 plus what lets him
// answer from the site, as the Cain App's feed hands it in (the --waiting file's "site" field, the link's site
// file). Each row's offer and the cases that leave it off, the choice labels through the privacy filter, the
// settled answers and enrolled devices, the enrollment waiting on his tap (signed, so the site can tell whose it
// is), the signer's run-time gate, the command line, and version 5 unchanged without the site file.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, READ_VERSIONS, SCHEMA_V6, signedBytes, wellFormed } from "../shared/canonical";
import { keyList, verifySnapshot } from "../shared/snapshot";
import { discordLink, NOTICE_LINES, WAITING_GENERIC, WAITING_TEXT_MAX } from "../shared/v5";
import { SIGNED_FIELDS_V6, type SiteFile } from "../shared/v6";
import {
  buildSnapshot,
  checkSigned,
  answerWhy,
  deviceLabelOk,
  gateBuiltForSigning,
  isFixedDeviceLabel,
  keyIdOfPrivate,
  labelProblem,
  liveTextProblem,
  liveExcerptCut,
  makeKeyPair,
  makePolicy,
  parseSite,
  parseWaiting,
  privateKey,
  signSnapshot,
  waitingText,
  WHY_HELD,
  type WaitingInput,
} from "./lib";
import { main, reportText } from "./index";

const FIX = join(import.meta.dir, "fixtures");
const PLAIN = join(FIX, "plain");
const TERMS = join(FIX, "private-terms.txt");
const CONFIG = join(FIX, "exporter.json");
const NOW = new Date("2026-12-03T12:00:00Z");
const policy = makePolicy(readFileSync(TERMS, "utf8"), JSON.parse(readFileSync(CONFIG, "utf8")));
const key = makeKeyPair();
const pk = privateKey(key.privatePem);
const DM = "100000000000000001";
const MSG = (n: number) => String(200000000000000000n + BigInt(n));
const at = (iso: string) => Date.parse(iso);
const REV = "0123456789abcdef";
const NONCE = (n: number) => n.toString(16).padStart(32, "0");
const DEV = (n: number) => n.toString(16).padStart(16, "0");
const choices = (...labels: string[]) => labels.map((label, i) => ({ label, strong: i === 0 }));
const site = (offers: SiteFile["offers"], o: Partial<SiteFile> = {}): SiteFile => ({ v: 1, seq: 3, offers, answers: [], devices: [], pending: null, ...o });
const input = (rows: WaitingInput["rows"], s?: SiteFile, live = 7): WaitingInput => ({ live, dm: DM, rows, ...(s ? { site: s } : {}) });
// The link's records of its notices (lib.ts linkNotices, read from the link's own records), by each card's Discord link.
const build = (w: WaitingInput | null, notices: ReadonlyMap<string, string> | null = null) => buildSnapshot(PLAIN, policy, NOW, null, undefined, null, w, notices);
const row = (n: number, text: string | null, posted = "2026-12-03T09:00:00Z", extra: Partial<WaitingInput["rows"][number]> = {}) => ({ message: MSG(n), text, posted: at(posted), item: null, ...extra });
const v6 = (w: WaitingInput, notices: ReadonlyMap<string, string> | null = null) => {
  const s = build(w, notices).snapshot;
  if (s.version !== 6) throw new Error("not version 6");
  return s;
};

describe("version 6: answering from the site", () => {
  test("a row offered by the link carries its offer: the card is the row's own message, its rev and its choices in button order", async () => {
    const s = v6(input(
      [row(1, "Is the business-license packet filed?", "2026-12-03T09:30:00Z"), row(2, "Tidy the shed this weekend?", "2026-12-03T09:00:00Z")],
      site(
        { [MSG(1)]: { rev: REV, choices: choices("Filed", "Not filed", "Not sure") } },
        { answers: [{ nonce: NONCE(1), state: "applied", why: null }, { nonce: NONCE(2), state: "refused", why: "Answered in Discord first" }], devices: [{ id: DEV(1), label: "Chrome on Windows" }] },
      ),
    ));
    expect(s.waiting).toEqual([
      {
        text: "Is the business-license packet filed?",
        link: `https://discord.com/channels/@me/${DM}/${MSG(1)}`,
        posted: "2026-12-03T09:30:00.000Z",
        item: null,
        offer: { card: MSG(1), rev: REV, choices: [{ label: "Filed", strong: true }, { label: "Not filed", strong: false }, { label: "Not sure", strong: false }] },
      },
      { text: "Tidy the shed this weekend?", link: `https://discord.com/channels/@me/${DM}/${MSG(2)}`, posted: "2026-12-03T09:00:00.000Z", item: null, offer: null },
    ]);
    expect(s.answers).toEqual([{ nonce: NONCE(1), state: "applied", why: null }, { nonce: NONCE(2), state: "refused", why: "Answered in Discord first" }]);
    expect(s.devices).toEqual([{ id: DEV(1), label: "Chrome on Windows" }]);
    expect(s.pending).toBeNull();
    expect(Object.keys(s).sort()).toEqual(SIGNED_FIELDS_V6.filter((k) => k !== "key_id").sort());
    const signed = signSnapshot(s, pk, policy);
    expect(wellFormed(signed)).toBe(true);
    expect(await verifySnapshot(signed, await keyList(key.publicEntry))).toBe(true);
    expect(READ_VERSIONS).toContain(6);
  });

  test("a held row, a notice line and a row cut short get no offer; nor does an offer for a message that is not a row", () => {
    const long = "Tidy the shed this weekend? " + "Then tidy the shed again. ".repeat(10);
    const offers = Object.fromEntries([1, 2, 3, 4, 5, 6, 9].map((n) => [MSG(n), { rev: REV, choices: choices("Do it", "Not now") }]));
    const b = build(input([
      row(1, "Ask Juniper about the dock?", "2026-12-03T09:06:00Z"),
      row(2, null, "2026-12-03T09:05:00Z"),
      row(3, null, "2026-12-03T09:04:00Z"),
      row(4, long, "2026-12-03T09:03:00Z"),
      row(5, "Is the packet filed...", "2026-12-03T09:02:00Z"),
      row(6, "Tidy the shed this weekend?", "2026-12-03T09:01:00Z"),
    ], site(offers)), new Map([[discordLink(DM, MSG(3)), "retry"]]));
    if (b.snapshot.version !== 6) throw new Error("not version 6");
    expect(b.snapshot.waiting.map((w) => [w.text === WAITING_GENERIC, w.offer === null])).toEqual([
      [true, true], [true, true], [false, true], [false, true], [false, true], [false, false],
    ]);
    expect(JSON.stringify(b.snapshot)).not.toContain(MSG(9));
    expect(b.site).toEqual({
      offers: 1,
      offersHeld: [
        { message: MSG(1), why: "the row's text is held" },
        { message: MSG(2), why: "the row's text is held" },
        { message: MSG(3), why: "a notice line" },
        { message: MSG(4), why: "the row's text was cut short" },
        { message: MSG(5), why: "the row's text was cut short" },
      ],
      whysHeld: 0,
      devicesHeld: 0,
    });
    // The private report names each offer left off, by message and rule.
    const report = reportText(b);
    expect(report).toContain("answer offers left off");
    expect(report).toContain(`message ${MSG(4)}: the row's text was cut short`);
  });

  test("a card's title is its first line, not a cut; a name replaced still gets its offer", () => {
    expect(liveExcerptCut("Move the dentist to Friday?\nFrom your message.", "first-line")).toBe(false);
    expect(liveExcerptCut("x ".repeat(WAITING_TEXT_MAX))).toBe(true);
    expect(waitingText("Ask Morgan about the fence?", policy)).toEqual({ text: "Ask someone about the fence?", held: false, named: true });
    const s = v6(input(
      [row(1, "Tidy the shed this weekend?\nFrom your message.", "2026-12-03T09:02:00Z", { title: "first-line" }), row(2, "Ask Morgan about the fence?", "2026-12-03T09:01:00Z")],
      site({ [MSG(1)]: { rev: REV, choices: choices("Approve", "Decline") }, [MSG(2)]: { rev: REV, choices: choices("Called", "Not yet called") } }),
    ));
    expect(s.waiting.map((w) => [w.text, w.offer?.choices.map((c) => c.label) ?? null])).toEqual([
      ["Tidy the shed this weekend?", ["Approve", "Decline"]],
      ["Ask someone about the fence?", ["Called", "Not yet called"]],
    ]);
  });

  test("a label, a why and a device label are read with ordinary capitalised words allowed; a name never, and the rows' rule is unchanged", () => {
    for (const label of ["Do it", "Drop it", "Filed", "Not now", "Not yet called", "Approve", "Mark done"]) expect([label, labelProblem(label, policy)]).toEqual([label, null]);
    for (const label of ["Call Morgan", "Do Morgan", "Ask Juniper", "Ask Bartholomew"]) expect(labelProblem(label, policy)).not.toBeNull();
    expect(answerWhy("Answered in Discord first", policy)).toEqual({ why: "Answered in Discord first", held: false });
    expect(answerWhy("Morgan answered first", policy)).toEqual({ why: WHY_HELD, held: true });
    // The rows keep the rebuild's gate: a capitalised word that is also a name still fails there.
    for (const text of ["Do it", "Call someone about the fence?"]) expect(liveTextProblem(text, policy)).toBe("a capitalised word off the lists");
  });

  test("every choice label passes the same filter as the text; one that fails takes the whole offer off, and is never rewritten", () => {
    for (const [bad, why] of [
      ["Ask Juniper", /private term/],
      ["Pay $120", /amount/],
      ["Keep cards", /stem/],
      ["Call Bartholomew", /capitalised word off the lists/],
      ["Zorblaxian", /off the lists/],
      ["Stop", /Stop or Turn back on/],
      ["Turn back on", /Stop or Turn back on/],
      [" Filed", /one line/],
    ] as const) {
      expect(labelProblem(bad, policy)).toMatch(why);
      const b = build(input([row(1, "Is the packet filed?")], site({ [MSG(1)]: { rev: REV, choices: [{ label: "Filed", strong: false }, { label: bad, strong: false }] } })));
      if (b.snapshot.version !== 6) throw new Error("not version 6");
      expect(b.snapshot.waiting[0].offer).toBeNull();
      expect(b.site?.offersHeld[0].why).toMatch(/^choice 2: /);
      expect(JSON.stringify(signSnapshot(b.snapshot, pk, policy))).not.toContain(bad.trim());
    }
    for (const ok of ["Filed", "Not needed", "Approve", "Decline", "Ship", "Not now", "Add it", "No"]) expect(labelProblem(ok, policy)).toBeNull();
  });

  test("a settled answer's why that would not pass the filter goes as the fixed line; a device whose label fails is left out and counted", () => {
    const b = build(input([row(1, "Is the packet filed?")], site({}, {
      answers: [
        { nonce: NONCE(1), state: "refused", why: "Juniper answered first" },
        { nonce: NONCE(2), state: "expired", why: "Too late" },
        { nonce: NONCE(3), state: "refused", why: "The card changed" },
      ],
      devices: [
        { id: DEV(1), label: "Safari on iPhone" },
        { id: DEV(2), label: "Juniper's laptop" },
        { id: DEV(3), label: "Firefox on Linux" },
        { id: DEV(4), label: "Zorblaxian thing" },
      ],
    })));
    if (b.snapshot.version !== 6) throw new Error("not version 6");
    expect(b.snapshot.answers.map((a) => a.why)).toEqual([WHY_HELD, "Too late", WHY_HELD]);
    expect(b.snapshot.devices).toEqual([{ id: DEV(1), label: "Safari on iPhone" }, { id: DEV(3), label: "Firefox on Linux" }]);
    expect(b.site).toMatchObject({ whysHeld: 2, devicesHeld: 2 });
    const text = JSON.stringify(signSnapshot(b.snapshot, pk, policy));
    expect(text).not.toContain("Juniper");
    expect(text).not.toContain("Zorblaxian");
    // The Pi's own device words (browser on system) are taken as written; anything else passes the word rules.
    expect(isFixedDeviceLabel("Safari on iPad")).toBe(true);
    expect(isFixedDeviceLabel("Safari on Juniper")).toBe(false);
    expect(deviceLabelOk("Chrome on Android", policy)).toBe(true);
    expect(deviceLabelOk("Juniper on iPhone", policy)).toBe(false);
  });

  test("the enrollment waiting on his tap goes as the link wrote it, signed: its id and six digits, never through the word rules", async () => {
    const pending = { id: DEV(7), code: "042 917" };
    const b = build(input([row(1, "Is the packet filed?")], site({}, { pending })));
    if (b.snapshot.version !== 6) throw new Error("not version 6");
    expect(b.snapshot.pending).toEqual(pending);
    const signed = signSnapshot(b.snapshot, pk, policy);
    expect(signed.pending).toEqual(pending);
    expect(wellFormed(signed)).toBe(true);
    expect(await verifySnapshot(signed, await keyList(key.publicEntry))).toBe(true);
    // The signature covers it: another device's id in its place, or none, no longer verifies.
    expect(await verifySnapshot({ ...signed, pending: { id: DEV(8), code: "042 917" } }, await keyList(key.publicEntry))).toBe(false);
    expect(await verifySnapshot({ ...signed, pending: null }, await keyList(key.publicEntry))).toBe(false);
  });

  test("the run-time gate refuses an offer on a held, notice or cut row, a label or why or device label the filter holds, and any shape outside the schema", () => {
    const base = v6(input(
      [row(1, "Is the packet filed?", "2026-12-03T10:00:00Z"), row(2, "Tidy the shed this weekend?", "2026-12-03T09:00:00Z")],
      site({ [MSG(1)]: { rev: REV, choices: choices("Filed", "Not filed") } }, {
        answers: [{ nonce: NONCE(1), state: "refused", why: "Too late" }],
        devices: [{ id: DEV(1), label: "Chrome on Windows" }, { id: DEV(2), label: "Safari on iPhone" }],
      }),
    ));
    type LooseOffer = { card: string; rev: string; choices: { label: string; strong: unknown }[]; extra?: number };
    type Loose = { waiting: { text: string; offer?: LooseOffer | null }[]; answers: Record<string, unknown>[]; devices: Record<string, unknown>[]; [k: string]: unknown };
    const offerOf = (c: Loose) => c.waiting[0].offer as LooseOffer;
    const tweak = (f: (s: Loose) => void) => {
      const c = JSON.parse(JSON.stringify(signSnapshot(base, pk, policy)));
      delete c.sig;
      f(c);
      return () => checkSigned(c, policy);
    };
    const offer = { card: MSG(2), rev: REV, choices: choices("Done") };
    expect(tweak(() => {})).not.toThrow();
    expect(tweak((c) => ((c.waiting[1].text = WAITING_GENERIC), (c.waiting[1].offer = offer)))).toThrow(/waiting\[1\]\.offer: an offer on a held row/);
    // A notice line is let through only on the row the link recorded it for (the exporter's own build, Cain 0.27.6);
    // an offer on that row is refused there. Anywhere else the line meets the ordinary rules, and fails them.
    expect(tweak((c) => ((c.waiting[1].text = NOTICE_LINES.get("drill")!), (c.waiting[1].offer = offer)))).toThrow(/snapshot\.waiting\[1\]: /);
    const noticed = v6(input([row(1, null, "2026-12-03T10:00:00Z")], site({})), new Map([[discordLink(DM, MSG(1)), "drill"]]));
    expect(() => gateBuiltForSigning(noticed, keyIdOfPrivate(pk), policy)).not.toThrow();
    noticed.waiting[0] = { ...noticed.waiting[0], offer: { card: MSG(1), rev: REV, choices: choices("Done") } };
    expect(() => gateBuiltForSigning(noticed, keyIdOfPrivate(pk), policy)).toThrow(/waiting\[0\]\.offer: an offer on a notice line/);
    expect(tweak((c) => ((c.waiting[1].text = "Tidy the shed and then..."), (c.waiting[1].offer = offer)))).toThrow(/an offer on a row cut short/);
    expect(tweak((c) => (offerOf(c).choices[1].label = "Ask Juniper"))).toThrow(/waiting\[0\]\.offer\.choices\[1\]: .*private term/);
    expect(tweak((c) => (offerOf(c).choices[1].label = "Stop"))).toThrow(/Stop or Turn back on/);
    expect(tweak((c) => (offerOf(c).choices[1].label = "Filed"))).toThrow(/a label twice/);
    expect(tweak((c) => (offerOf(c).card = MSG(2)))).toThrow(/card: not the row's own message/);
    expect(tweak((c) => (offerOf(c).rev = "XYZ"))).toThrow(/rev/);
    expect(tweak((c) => (offerOf(c).extra = 1))).toThrow();
    expect(tweak((c) => (offerOf(c).choices[0].strong = "yes"))).toThrow();
    expect(tweak((c) => delete c.waiting[1].offer)).toThrow();
    expect(tweak((c) => (c.answers[0].why = "Juniper answered first"))).toThrow(/answers\[0\]\.why: .*private term/);
    expect(tweak((c) => (c.answers[0].why = WHY_HELD))).not.toThrow();
    expect(tweak((c) => (c.answers[0].why = null))).toThrow(/why/);
    expect(tweak((c) => (c.answers[0].nonce = "abc"))).toThrow(/nonce/);
    expect(tweak((c) => (c.answers[0].state = "done"))).toThrow(/state/);
    expect(tweak((c) => (c.devices[1].label = "Juniper's laptop"))).toThrow(/devices\[1\]\.label: .*private term/);
    expect(tweak((c) => (c.devices[1].label = "Zorblaxian on iPhone"))).toThrow(/devices\[1\]\.label/);
    expect(tweak((c) => (c.devices[1].id = DEV(1)))).toThrow(/id/);
    expect(tweak((c) => (c.devices[0].key = "x"))).toThrow();
    expect(tweak((c) => delete c.devices)).toThrow(/devices/);
    expect(tweak((c) => (c.pending = { id: DEV(3), code: "123 456" }))).not.toThrow();
    expect(tweak((c) => (c.pending = { id: DEV(3), code: "123456" }))).toThrow(/snapshot\.pending: code/);
    expect(tweak((c) => (c.pending = { id: "x", code: "123 456" }))).toThrow(/snapshot\.pending: id/);
    expect(tweak((c) => (c.pending = { id: DEV(3), code: "123 456", key: "x" }))).toThrow(/pending/);
    expect(tweak((c) => (c.pending = "123 456"))).toThrow(/pending/);
    expect(tweak((c) => delete c.pending)).toThrow(/pending/);
    expect(tweak((c) => (c.version = 5))).toThrow();
  });

  test("without the site file the snapshot is version 5, unchanged: no offer field, no answers, no devices", () => {
    const rows = [row(1, "Is the packet filed?")];
    const five = build(input(rows)).snapshot;
    expect(five.version).toBe(5);
    if (five.version !== 5) throw new Error("not version 5");
    expect(five.waiting).toEqual([{ text: "Is the packet filed?", link: `https://discord.com/channels/@me/${DM}/${MSG(1)}`, posted: "2026-12-03T09:00:00.000Z", item: null }]);
    expect(Object.keys(five)).not.toContain("answers");
    expect(Object.keys(five)).not.toContain("pending");
    expect(build(input(rows)).site).toBeUndefined();
    // Version 6's row is version 5's row plus its offer, nothing else changed.
    const six = v6(input(rows, site({})));
    expect(six.waiting.map(({ offer, ...r }) => [r, offer])).toEqual([[five.waiting[0], null]]);
    // The site file alone (no rows handed in) builds nothing new: version 4.
    expect(build(null).snapshot.version).toBe(4);
    // Signed version 5 bytes carry no version 6 field.
    expect(new TextDecoder().decode(signedBytes(signSnapshot(five, pk, policy)))).not.toContain("offer");
  });

  test("the site file is read strictly and whole: a malformed one refuses the waiting file", () => {
    const good = site({ [MSG(1)]: { rev: REV, choices: choices("Filed") } }, { answers: [{ nonce: NONCE(1), state: "applied", why: null }], devices: [{ id: DEV(1), label: "Chrome on Windows" }] });
    expect(parseSite(JSON.parse(JSON.stringify(good)))).toEqual(good);
    const waits = { ...good, pending: { id: DEV(2), code: "123 456" } };
    expect(parseSite(JSON.parse(JSON.stringify(waits)))).toEqual(waits);
    expect(parseWaiting(JSON.stringify(input([], good))).site).toEqual(good);
    expect(parseWaiting(JSON.stringify(input([]))).site).toBeUndefined();
    for (const [bad, why] of [
      [[], /not an object/],
      [{ ...good, v: 2 }, /v is not 1/],
      [{ ...good, seq: -1 }, /seq/],
      [{ ...good, extra: 1 }, /not exactly/],
      [(({ devices: _d, ...r }) => r)(good), /not exactly/],
      [{ ...good, offers: { "12": { rev: REV, choices: choices("Filed") } } }, /Discord message id/],
      [{ ...good, offers: { [MSG(1)]: { rev: "x", choices: choices("Filed") } } }, /rev/],
      [{ ...good, offers: { [MSG(1)]: { rev: REV, choices: [] } } }, /choices/],
      [{ ...good, offers: { [MSG(1)]: { rev: REV, choices: choices("A", "B", "C", "D", "E", "F") } } }, /choices/],
      [{ ...good, offers: { [MSG(1)]: { rev: REV, choices: choices("Filed"), card: MSG(1) } } }, /not exactly rev and choices/],
      [{ ...good, answers: [{ nonce: NONCE(1), state: "applied", why: "x" }] }, /answers\[0\]\.why/],
      [{ ...good, answers: [{ nonce: NONCE(1), state: "applied", why: null }, { nonce: NONCE(1), state: "applied", why: null }] }, /nonce/],
      [{ ...good, devices: [{ id: "x", label: "Chrome on Windows" }] }, /devices\[0\]\.id/],
      [{ ...good, devices: Array.from({ length: 11 }, (_, i) => ({ id: DEV(i + 1), label: "Chrome on Windows" })) }, /devices/],
      [(({ pending: _p, ...r }) => r)(good), /not exactly/],
      [{ ...good, pending: { id: DEV(2), code: "123456" } }, /pending: code/],
      [{ ...good, pending: { id: "x", code: "123 456" } }, /pending: id/],
      [{ ...good, pending: { id: DEV(2), code: "123 456", key: "x" } }, /pending: not null or exactly/],
    ] as const) {
      expect(() => parseSite(bad)).toThrow(why);
      expect(() => parseWaiting(JSON.stringify({ ...input([]), site: bad }))).toThrow(/^the waiting file's site: /);
    }
  });

  test("version 6's schema is the one pinned for it", async () => {
    const fp = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical({
      signed: SCHEMA_V6.signed, item: SCHEMA_V6.item, theme: SCHEMA_V6.theme, revision: SCHEMA_V6.revision, waiting: SCHEMA_V6.waiting,
      offer: SCHEMA_V6.offer, choice: SCHEMA_V6.choice, answer: SCHEMA_V6.answer, device: SCHEMA_V6.device, pending: SCHEMA_V6.pending,
    }))));
    expect([SCHEMA_V6.version, Array.from(fp, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16)]).toEqual([6, "cb720689a0813c5b"]);
  });
});

describe("version 6: the command line", () => {
  const capture = async (args: string[]) => {
    const err: string[] = [];
    const e = console.error, l = console.log;
    console.error = (m: string) => void err.push(String(m));
    console.log = () => {};
    try {
      return { code: await main(args, { fetch, env: {}, sleep: async () => {} }), err: err.join("\n") };
    } finally {
      console.error = e;
      console.log = l;
    }
  };
  const dir = mkdtempSync(join(tmpdir(), "surface-v6-"));
  writeFileSync(join(dir, "surface.key"), key.privatePem);
  const common = ["--record", PLAIN, "--private-terms", TERMS, "--config", CONFIG, "--key", join(dir, "surface.key"), "--made-at", NOW.toISOString()];
  const rows = [row(1, "Is it filed?")];
  const s = site({ [MSG(1)]: { rev: REV, choices: choices("Filed", "Not filed") } }, { devices: [{ id: DEV(1), label: "Safari on iPhone" }] });

  test("--waiting with a site field writes a version 6 snapshot that verifies; without it, version 5", async () => {
    writeFileSync(join(dir, "w6.json"), JSON.stringify(input(rows, s)));
    writeFileSync(join(dir, "w5.json"), JSON.stringify(input(rows)));
    const out6 = join(dir, "six.json"), out5 = join(dir, "five.json");
    expect((await capture([...common, "--out", out6, "--waiting", join(dir, "w6.json")])).code).toBe(0);
    expect((await capture([...common, "--out", out5, "--waiting", join(dir, "w5.json")])).code).toBe(0);
    const six = JSON.parse(readFileSync(out6, "utf8")), five = JSON.parse(readFileSync(out5, "utf8"));
    expect([six.version, six.waiting[0].offer.card, six.devices.length, five.version, "offer" in five.waiting[0], "devices" in five]).toEqual([6, MSG(1), 1, 5, false, false]);
    expect(await verifySnapshot(six, await keyList(key.publicEntry))).toBe(true);
  });

  test("the dry run counts what is answerable; a malformed site field is exit 2, nothing written", async () => {
    writeFileSync(join(dir, "w6.json"), JSON.stringify(input(rows, s)));
    const dry = await capture(["--record", PLAIN, "--private-terms", TERMS, "--config", CONFIG, "--dry-run", "--waiting", join(dir, "w6.json")]);
    expect(dry.code).toBe(0);
    expect(dry.err).toContain("Dry run: 1 answerable from the site, 0 offers left off; 0 settled answers (0 with the reason held); 1 devices (0 left out for their label). No enrollment waiting on his tap.");
    writeFileSync(join(dir, "bad.json"), JSON.stringify({ ...input(rows), site: { ...s, v: 2 } }));
    const r = await capture([...common, "--out", join(dir, "never.json"), "--waiting", join(dir, "bad.json")]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/the waiting file's site: v is not 1; nothing written/);
  });
});
