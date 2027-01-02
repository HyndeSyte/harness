// The rules of his list read against each other. Each page, and home, has a rule of its own for what is his and what a tap does;
// here thousands of small made-up lists and boards go through all of them, and six laws hold:
// (a) every page counts the same things as his, locked and open; (b) each open thing of his, each open row of his and each
// danger is said on Today, or is in what Today and Load say is left; (c) what is offered is what home takes, both ways;
// (d) once home did it, a fresh list agrees with what the line said, on that day and on those after it;
// (e) two things that differ only in what the lock holds back are the same thing to every page while it is shut;
// (f) a thing set aside is in sight again on the first of the day it comes back and the day that binds it.
import { ACT_SAID, actSet, type ActOn, type ActSet } from "../../shared/act";
import { AREAS, lifeProblem, type Option, type Step, type Thing } from "../../shared/life";
import { NO_WORD, NOT_SENT, toldNone, type Kept } from "../src/act-keep";
import { dayNo, noLater, offered, rowOffer, soon, tapLine, wentLine, type Offer } from "../src/act-say";
import { plusDays } from "../src/calendar";
import { makeFixture } from "../src/dev/fixture";
import { backLine, bindDay, bindLine, canWait, counted, firstNeeds, goodFor, holder, isAside, isHis, isPrivate, lanes, needs, onDay, pressing, turnLine, type One } from "../src/life";
import type { MailOwed } from "../../shared/mail";
import { gather, LOCKED } from "../src/needs-live";
import { asideOf, columns, partHead } from "../src/part";
import { sorted } from "../src/owed";
import { misfits } from "../src/plan";
import { toBoard, type Board } from "../src/snapshot";
import { hidden, isShut, risks } from "../src/sums";
import { word, words } from "../src/time";

jest.mock("expo-router", () => ({ useIsFocused: () => true }));
const WORLDS = 3000, MADE = "2027-03-10T12:00:00Z";
const HURT = "Someone could get hurt";
// mulberry32: the same lists each time, so a failure can be looked at again by its number.
const seeded = (n: number) => () => {
  n = (n + 0x6d2b79f5) | 0;
  let x = Math.imul(n ^ (n >>> 15), 1 | n);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
};
// A day's words are made over and over here, and the making is what is slow: each is made once.
const made = new Map<string, string>(), real = Date.prototype.toLocaleDateString;
beforeAll(() => {
  jest.spyOn(Date.prototype, "toLocaleDateString").mockImplementation(function (this: Date, ...a) {
    const key = `${this.getTime()} ${JSON.stringify(a)}`, had = made.get(key) ?? real.apply(this, a);
    made.set(key, had);
    return had;
  });
});
const base = makeFixture(new Date(MADE));
const OFF = [-400, -30, -8, -2, -1, 0, 1, 2, 3, 5, 6, 7, 8, 9, 20, 33, 90, 400];
const ROWS = ["P1", "P2", "P3"];

interface World {
  today: string;
  board: Board | null;
  things: One[];
  taps: Kept[];
  mail: MailOwed | null;
}
const keptOf = (n: number, on: ActOn, thing: Thing, at: number): Kept => ({
  id: `t${n}`, n, on, thing, at, sends: [], state: "applied", next: 0, set: at, tries: 1, late: 0, did: at, heard: at, done: n.toString(16).padStart(32, "0"),
  act: { t: { v: 1, purpose: "heycain-life-act", device: "0".repeat(16), at: new Date(at).toISOString(), nonce: "0".repeat(32), k: thing.k, act: "done", shown: "0".repeat(64) }, sig: "" },
});
function world(seed: number): World {
  const rnd = seeded(seed);
  const one = <T,>(of: readonly T[]): T => of[Math.floor(rnd() * of.length)];
  const now = <T,>(p: number, v: () => T): T | undefined => (rnd() < p ? v() : undefined);
  const today = plusDays("2027-03-10", Math.floor(rnd() * 30)), day = () => plusDays(today, one(OFF));
  const thing = (i: number): Thing => {
    const who = one(["me", "me", "me", "cain", "wait"] as const), by = now(0.5, day), end = now(0.12, () => one(["done", "gone"] as const));
    const opts = (): Option[] => [1, 2].map((n) => ({ t: `Option ${n}`, ...(rnd() < 0.5 ? { who: "me" as const } : {}), ...(rnd() < 0.5 ? { day: true as const } : {}) }));
    const safe = now(0.7, day), by2 = by && rnd() < 0.3 ? { guess: true as const } : {};
    const t: { [F in keyof Thing]: Thing[F] | undefined } = {
      k: `${i}`.padStart(22, "k"), t: `Thing ${i}`, a: one([...AREAS, "money", "home", "home"] as const), who, when: one(["now", "week", "month", "later", "none", "parked"] as const), by, ...by2,
      back: now(0.3, day), next: now(0.6, () => one([`Step one of ${i}`, `Call about ${i}`])), mine: now(0.2, () => `His part of ${i}`), can: now(0.5, () => "Ask for a price"), whom: who === "wait" ? now(0.7, () => "the county") : undefined,
      choice: now(0.35, () => ({ q: `Which one for ${i}?`, opts: opts(), ...(safe ? { safe } : {}) })),
      steps: now(0.25, (): Step[] => { const at = Math.floor(rnd() * 4); return [`Step one of ${i}`, "Then that", "Then this"].map((s, n) => ({ t: s, s: n < at ? "done" : n === at ? "now" : "later", ...(rnd() < 0.4 ? { who: one(["me", "cain", "wait"] as const) } : {}) })); }),
      end, ended: end && plusDays(today, -Math.floor(rnd() * 5)), danger: now(0.2, () => true as const), shows: now(0.6, () => one(["all", "name"] as const)), row: now(0.4, () => one(ROWS)),
    };
    return JSON.parse(JSON.stringify(t)); // what isn't there goes
  };
  const list = Array.from({ length: Math.floor(rnd() * 6) + (rnd() < 0.15 ? 6 : 0) }, (_, i) => thing(i));
  const made = Date.parse(`${today}T12:00:00Z`);
  // What he tapped before: a few that home has, some since the board was made. Only "none of these" says something a list can't.
  const taps = list.flatMap((t, i) => (rnd() < 0.3 ? [keptOf(i + 1, t.choice ? { act: "pick", pick: "none" } : { act: "done" }, t, made + one([-1, 1]) * 60_000)] : []));
  // One of them was turned down, and another he undid again: neither says anything of its thing any more.
  for (const r of [...taps]) {
    const as = rnd();
    if (as < 0.2) taps[taps.indexOf(r)] = { ...r, state: "refused", done: undefined, did: undefined };
    else if (as < 0.4) taps.push({ ...keptOf(20 + r.n, { act: "undo", undoes: r.done! }, r.thing, r.at + 1000) });
  }
  const mail: MailOwed | null = rnd() < 0.3 ? { v: 1, made: `${today}T12:00:00Z`, tz: "UTC", read: null, stop: null, more: 0, items: Array.from({ length: Math.floor(rnd() * 6) }, (_, i) => ({ k: `${i}`.padStart(22, "m"), what: `Say yes ${i}`, who: `Sender ${i}`, w: one(["person", "office", "account"] as const), n: one(["costs", "lapses", "nothing"] as never[]), since: plusDays(today, -9), ...(rnd() < 0.5 ? { by: day() } : {}), ...(rnd() < 0.2 ? { u: true as const } : {}), ...(rnd() < 0.2 ? { f: true as const } : {}) })) } : null;
  const things = list.map((t): One => (toldNone(t, taps, today) ? { ...t, told: true } : t));
  const items = ROWS.filter(() => rnd() < 0.6).map((id) => ({ ...base.items[0], id, move: one(["you", "you", "cain"] as const) }));
  const about = ROWS.filter(() => rnd() < 0.25), loose = rnd() < 0.2;
  const waiting = [...about, ...(loose ? [undefined] : [])].map((item, i) => ({ text: `Question ${i}`, posted: MADE, link: `https://discord.com/channels/1/2/${i + 1}`, item: item ?? null }));
  const asks = Object.fromEntries(items.filter(() => rnd() < 0.2).map((i) => [i.id, { question: "Say?", reply: "Yes", replyText: "Yes" }]));
  const board = rnd() < 0.1 ? null : { ...toBoard({ ...base, made_at: `${today}T12:00:00Z`, items, waiting: [] }), waiting, asks, waitingMore: rnd() < 0.15 ? 2 : 0, dmLink: "https://discord.com/channels/@me/2" };
  return { today, board, things, taps, mail };
}
const tapped = (w: World) => w.taps.filter((r) => r.state === "applied").map((r) => ({ k: r.thing.k, at: r.did! }));
// The list as each page may have it: short with the lock shut, short with it open, and whole.
const views = (w: World) => ([["shut", w.things.map((t) => hidden(t, "shut"))], ["open", w.things.map((t) => hidden(t, "open"))], ["whole", w.things]] as const);
const ks = (l: readonly One[]) => l.map((t) => t.k).sort();

// Every law over every world: the numbers of those that break it, with what broke, a few at most.
function laws(check: (w: World, bad: (what: string, ...of: unknown[]) => void) => void, worlds = WORLDS) {
  const broken: string[] = [];
  const kinds = new Map<string, number>();
  for (let s = 1; s <= worlds; s++)
    check(world(s), (what, ...of) => {
      kinds.set(what, (kinds.get(what) ?? 0) + 1);
      if (kinds.get(what) === 1) broken.push(`world ${s}: ${what} ${JSON.stringify(of)}`);
    });
  expect([broken, [...kinds]]).toEqual([[], []]);
}

test("the made-up lists are ones home could send, and hold every kind", () => {
  const all = Array.from({ length: 300 }, (_, i) => world(i + 1));
  for (const w of all) expect(lifeProblem({ v: 1, made: `${w.today}T12:00:00Z`, tz: "UTC", things: w.things.map(({ told: _, ...t }) => t), duties: [], more: 0 })).toBeNull();
  const things = all.flatMap((w) => w.things.map((t) => ({ t, w })));
  const kinds: [string, boolean][] = [
    ["told", things.some(({ t }) => t.told)], ["put off", things.some(({ t, w }) => isAside(t, w.today) && !!t.back)], ["a danger set aside", things.some(({ t, w }) => t.danger && isAside(t, w.today))],
    ["a row nobody tells", all.some((w) => w.board && gather({ ...w, unlocked: false, taps: tapped(w) }).todo > 0)], ["a danger said with its part", all.some((w) => needs({ things: w.things, today: w.today }).some((n) => n.from === "private" && n.hurts?.length))],
  ];
  expect(kinds.filter(([, has]) => !has)).toEqual([]);
});

// Whose move a thing is, reckoned a second way: the words of the move that is on, and who is named beside those same words.
const whose = (t: One): Thing["who"] => {
  const on = t.end ? undefined : t.steps?.find((s) => s.s === "now"), old = on ? t.steps!.filter((s) => s.s === "done" && !t.steps!.some((x) => x.t === s.t && x.s !== "done")).map((s) => s.t) : [];
  const move = [t.next, on?.t].find((m) => m && !old.includes(m));
  if (on?.who && move === on.t) return on.who;
  return t.who === "cain" && !t.end && t.mine && !move ? "me" : t.who;
};

test("law a: every page counts the same things as his, locked and open", () => {
  laws((w, bad) => {
    const { today } = w;
    const his = ks(w.things.filter((t) => isHis(t, today))), press = ks(w.things.filter((t) => pressing(t, today)));
    const letters = w.mail ? sorted(w.mail).first.length + sorted(w.mail).wait.length : 0;
    const counts = new Set<number>(), rest = new Set<string | null>();
    for (const [view, things] of views(w)) {
      const g = gather({ board: w.board, mail: w.mail, things, unlocked: view !== "shut", today, taps: tapped(w) });
      const rows = lanes(things, [], today);
      const loose = things.filter((t) => pressing(t, today) && !g.joined.includes(t.k));
      counts.add(g.count);
      rest.add(canWait(rows, today, g.joined));
      if (`${ks(rows.flatMap((l) => l.his))}` !== `${his}`) bad("Load has another set", view, his);
      if (`${ks(things.filter((t) => pressing(t, today)))}` !== `${press}`) bad("another set presses", view, press);
      if (`${ks(things.filter((t) => turnLine(t, today) === "Your move"))}` !== `${his}`) bad("another set says Your move", view, his);
      const other = things.filter((t) => holder(t) !== (t.told ? "cain" : whose(t)));
      if (other.length) bad("whose move it is, reckoned another way", view, other);
      // A part's own page and Load say the same of how many can wait, those that stand in a question of Cain's among them.
      for (const l of rows.filter((l) => l.a !== "health")) {
        const n = l.his.length, sub = partHead(l, today, g.joined).sub, can = canWait([l], today, g.joined)?.split(" more can wait")[0].toLowerCase() ?? null;
        const needs = Array.from({ length: n }, (_, i) => i + 1).find((m) => new RegExp(`^${word(m)} needs? you now`, "i").test(sub));
        if (needs ? can !== word(n - needs) : can !== null && can !== word(n)) bad("a part's page and Load say another rest", view, l.a, sub, can);
      }
      // The count is its parts: each thing of his that presses, money and health as one each, and what Cain's board adds.
      const parts = loose.filter((t) => !isPrivate(t.a)).length + new Set(loose.filter((t) => isPrivate(t.a)).map((t) => t.a)).size + g.rows.length + g.more + g.old.length + letters;
      if (g.count !== parts) bad("the count isn't its parts", view, g.count, parts);
      if (g.count !== counted(g.listed) + (view === "shut" ? 0 : g.more)) bad("the list isn't the count", view);
      for (const l of rows) if (columns(l, today).reduce((n, c) => n + c.marks.filter((m) => m === "his").length, 0) !== l.his.length) bad("the part's picture has another count", view, l.a);
      const extra = [...goodFor(things, g.listed, today), ...misfits(things, [], today, new Date(`${today}T12:00:00Z`), () => today).list.flatMap((m) => (m.t && bindDay(m.t)! < today ? [m.t] : []))].filter((t) => !his.includes(t.k));
      if (extra.length) bad("said as his elsewhere", view, extra);
      if (things.some((t) => !t.cut && ["step", "done"].includes(rowOffer(t, today) ?? "") && !his.includes(t.k))) bad("a row asks for what isn't his", view);
    }
    // With no list at all, what is counted is Cain's board and his mail alone, and no row is left out for a thing nobody sees.
    for (const unlocked of [false, true]) {
      const g = gather({ board: w.board, mail: w.mail, things: null, unlocked, today, taps: tapped(w) });
      const lost = (w.board?.items ?? []).filter((i) => i.move === "you" && !g.old.some((o) => o.id === i.id) && !g.rows.some((r) => r.item === i.id));
      if (g.count !== g.rows.length + g.more + g.old.length + letters || lost.length || g.joined.length || g.listed.some((n) => n.from === "thing" || n.hurts)) bad("no list: another count", unlocked, g.count, lost);
    }
    if (counts.size > 1) bad("another number locked and open", [...counts], w);
    if (rest.size > 1) bad("another rest locked and open", [...rest]);
  });
});

test("law b: nothing of his and no danger is left out, and each is said as what it is", () => {
  laws((w, bad) => {
    const { today, board } = w;
    for (const [view, things] of views(w)) {
      const g = gather({ board, mail: w.mail, things, unlocked: view !== "shut", today, taps: tapped(w) });
      const rows = lanes(things, [], today), shown = firstNeeds(g.listed), risky = risks(things, shown, today);
      // Said by a question of Cain's: only the one open thing of his on that row, and only with its day and its danger said there
      // as its own row would. Of money and health that is the danger alone. In a line for several, the nearest day.
      const asked = (row?: string) => !!row && (g.rows.some((r) => r.item === row) || g.old.some((i) => i.id === row && board?.asks?.[i.id]));
      const alone = (t: One) => things.filter((x) => x.row === t.row && !x.end && holder(x) === "me").length === 1;
      const byRow = (t: One) => asked(t.row) && alone(t) && g.listed.some((n) => n.from === "ask" && n.with?.includes(t.k));
      for (const n of g.listed.filter((x) => x.with)) {
        const of = things.filter((t) => n.with!.includes(t.k)), now = of.filter((t) => isHis(t, today)), line = n.line ?? "", days = now.filter((t) => !isPrivate(t.a) && bindLine(t, today));
        if (of.some((t) => !asked(t.row) || !alone(t))) bad("a question joined with what it isn't surely about", view, n, of);
        if (now.some((t) => (bindDay(t) ?? "9") <= today) !== !!n.late) bad("a late one in a question, not said as late", view, n, of);
        if ((n.many ?? 1) === 1 ? days.some((t) => !line.endsWith(bindLine(t, today)!)) : days.some((t) => bindDay(t)) && !/One (was due|is due by) /.test(line)) bad("a day is lost in a question", view, n, of);
        if (!days.length && /due|by |Around/i.test(line)) bad("a question says a day of what has none to say", view, n, of);
      }
      if (new Set(g.joined).size !== g.joined.length || g.listed.some((n) => n.from === "thing" && g.joined.includes(n.ref))) bad("counted in a question and again", view, g.joined);
      const said = (t: One) => g.listed.some((n) => (n.from === "thing" && n.ref === t.k) || (n.from === "private" && n.ref === t.a));
      const left = rows.filter((l) => l.a !== "health").flatMap((l) => l.his).filter((t) => !pressing(t, today) && !byRow(t)).length;
      const wait = canWait(rows, today, g.joined);
      if (left ? !wait?.toLowerCase().startsWith(`${words(left)[0].toLowerCase()} more`) : wait) bad("the rest isn't what is left", view, wait, left);
      for (const t of things.filter((x) => isHis(x, today))) if (pressing(t, today) && !said(t) && !byRow(t)) bad("his, and on no list", view, t, w);
      for (const t of things.filter((x) => !x.end && isAside(x, today))) if (!asideOf(rows, t.a, today).finding.includes("set aside") || !rows.some((l) => l.aside.includes(t))) bad("set aside, and nowhere", view, t);
      for (const i of board?.items.filter((x) => x.move === "you") ?? []) {
        const mine = things.filter((t) => t.row === i.id);
        const told = g.rows.some((r) => r.item === i.id) || g.old.some((o) => o.id === i.id);
        const shown = mine.some((t) => (!t.end && holder(t) === "me") || tapped(w).some((r) => r.k === t.k && r.at > Date.parse(board!.madeAt)));
        if (!told && !shown) bad("a row of his is gone", view, i.id, mine);
      }
      if (g.old.length && !g.listed.some((n) => n.ref === LOCKED)) bad("an older row with no line", view);
      for (const t of things) {
        const on = shown.filter((n) => n.hurts?.includes(t.k)), risk = risky.filter((r) => (r.t ? r.t.k === t.k : t.a === "health" && !!t.danger && !t.end && !on.length));
        if (on.length + risk.length !== (t.danger && !t.end ? 1 : 0)) bad("a danger isn't said once", view, t, on, risk);
        if (on.some((n) => !n.line?.startsWith(HURT))) bad("a danger isn't said as one", view, on);
        if (risk.some((r) => r.line !== (t.a === "health" ? null : turnLine(isPrivate(t.a) ? hidden(t) : t, today)))) bad("a danger has another's move", view, risk);
      }
      if (g.listed.filter((n) => n.from === "private" && n.ref === "health").length + risky.filter((r) => !r.t).length > 1) bad("more than one row of Health", view, g.listed, risky);
      // And no row says it of what is none.
      if (g.listed.some((n) => n.line?.includes(HURT) && !n.hurts?.length)) bad("a danger said of nothing", view);
    }
  });
});

const PLAIN: readonly Exclude<Offer, "later">[] = ["back", "step", "done", "take", "gone"];
const put = (day: string): ActOn => ({ act: "later", day });
test("law c: what is offered is what home takes, and what home takes is offered", () => {
  laws((w, bad) => {
    const { today } = w;
    const takes = (t: One, on: ActOn) => on.act !== "undo" && !("no" in actSet(t, on, today));
    for (const t of w.things) {
      const { first, apart } = offered(t, today), all = [...first, ...apart];
      if (new Set(all).size !== all.length) bad("offered twice", all);
      for (const act of PLAIN) if (all.includes(act) !== takes(t, { act })) bad(`${act}: the page and home differ`, all, t);
      const row = rowOffer(t, today);
      if (row && !all.includes(row)) bad("a row offers what its sheet doesn't", row, t);
      // The one day left apart: home takes today, from a tap made just before midnight, and the page never offers it.
      // Each day on and beside one that could bind, and the ends of what may be named.
      const days = [...new Set([-2, 0, 1, 2, 40, 731, 732].map((n) => plusDays(today, n)).concat([t.by, t.back, t.choice?.safe].flatMap((d) => (d ? [-1, 0, 1].map((n) => plusDays(d, n)) : []))))];
      for (const day of days.filter((d) => d !== today)) if ((dayNo(t, day, today) === null) !== takes(t, put(day))) bad("later: another day", day, t);
      if (dayNo(t, today, today) === null) bad("later: today is offered");
      if (all.includes("later") !== days.some((d) => d > today && takes(t, put(d)))) bad("later: the page and home differ", all, t);
      if (soon(t, today).some((d) => !takes(t, put(d.day)))) bad("later: a day home turns down", t);
      if (!t.end && !all.includes("later") !== !!noLater(t, today)) bad("later: gone without a word", t);
      // What it says is left to do with it is offered: its options where they stand, else its page.
      const left = [noLater(t, today) ?? "", noLater(t, today, true) ?? ""].join(" "), has = (o: Offer) => all.includes(o);
      if ((/ [Dd]o it/.test(left) && !has("done") && !has("step")) || (/let it go/.test(left) && !has("gone")) || (/Pick one/.test(left) && (!t.choice || t.told || holder(t) !== "me"))) bad("later: says what can't be done", left, all, t);
      const why = soon(t, today).length ? days.filter((d) => d > today).map((d) => dayNo(t, d, today)).find((no) => no?.startsWith("A day on this")) : null;
      if (why) bad("later: says it can't be at all", why, t);
      t.choice?.opts.forEach((o, i) => {
        const on = (day: string): ActOn => ({ act: "pick", pick: `${i}`, day });
        // The sheet has no options where he waits on someone, once it ended, or once he said none would do.
        const shown = !t.end && !t.told && holder(t) !== "wait";
        if (o.day) {
          if (shown && !soon(t, today, on).length) bad("pick: no day to name", t);
          for (const d of soon(t, today, on)) if (shown && !takes(t, on(d.day))) bad("pick: a day home turns down", d, t);
          for (const day of days) if (shown && (dayNo(t, day, today, on) === null) !== takes(t, on(day))) bad("pick: another day", day, t);
        } else if (shown !== takes(t, { act: "pick", pick: `${i}` }) && !t.told) bad("pick: the page and home differ", t);
      });
    }
  });
});

// What home does with what the act sets (cain's record/things.ts): a field set to null goes, and an end is that day's.
function after(t: Thing, set: ActSet, today = "2027-03-01"): Thing {
  return JSON.parse(JSON.stringify({ ...t, ...set, ...(set.end ? { ended: today } : {}) }, (_, v) => v ?? undefined));
}
// Whatever a line says of where the thing is, is so.
function claims(bad: (what: string, ...of: unknown[]) => void, line: string, x: One, d: string, at: readonly unknown[]) {
  const his = isHis(x, d), aside = !x.end && isAside(x, d), who = holder(x), on = !aside && !x.end;
  if (/comes back/.test(line) && !(aside && line.includes(`comes back ${onDay(x.back!, d)}`))) bad("says it comes back", line, ...at);
  if (/set aside/.test(line) && !backLine(x, d)) bad("says it is set aside", line, ...at);
  if (/on your list|yours to do now/.test(line) && !his) bad("says it is his", line, ...at);
  if (/Cain has it|Cain works out/.test(line) && (who !== "cain" || (!on && !/works out/.test(line)) || x.end)) bad("says Cain has it", line, ...at);
  if (/It waits on/.test(line) && !(on && who === "wait")) bad("says it waits", line, ...at);
  if (/^(Done|All finished|Let go|Put off)\.$/.test(line) && !x.end && !x.cut) bad("says it is over", line, ...at);
}
test("law d: once home did it, a fresh list agrees with what the line said", () => {
  laws((w, bad) => {
    const { today } = w, now = Date.parse(`${today}T12:00:30Z`), sent: Thing[] = [];
    for (const t of w.things) {
      const { first, apart } = offered(t, today);
      const picks = t.end || t.told || holder(t) === "wait" ? [] : (t.choice?.opts ?? []).flatMap((o, i): ActOn[] => (o.day ? soon(t, today, (day) => ({ act: "pick", pick: `${i}`, day })).slice(-2).map((d) => ({ act: "pick", pick: `${i}`, day: d.day })) : [{ act: "pick", pick: `${i}` }]));
      if (t.choice && !t.end && !t.told && holder(t) !== "wait") picks.push({ act: "pick", pick: "none" });
      const ons = [...[...first, ...apart].flatMap((o): ActOn[] => (o === "later" ? soon(t, today).map((d) => put(d.day)) : [{ act: o }])), ...picks];
      for (const on of ons) {
        if (on.act === "undo") continue;
        const got = actSet(t, on, today);
        if ("no" in got) continue; // law c
        const { told: _, ...thing } = t, fresh = after(thing, got.set, today), r = keptOf(9, on, thing, now - 20_000);
        const told = (x: Thing, d: string): One => (toldNone(x, [r], d) ? { ...x, told: true } : x); // what only the tap says: none of these
        sent.push({ ...fresh, k: `${sent.length}`.padStart(22, "n") });
        // Cain or he may have changed it since, and the line of the tap still stands on the page of his taps.
        const since: Thing[] = ([{ back: null, when: "now" }, { back: null, when: "now", who: "me", next: "Something new" }, { who: "cain", next: "Something new" }, { end: "gone" }, { end: null, ended: null, back: plusDays(today, 20), when: "later" }] as ActSet[]).map((s) => after(after(fresh, s), {}));
        for (const x of since)
          for (const [view, y] of [["whole", told(x, today)], ["shut", hidden(told(x, today), "shut")]] as [string, One][])
            claims(bad, tapLine(r, [r], now, today, y, view === "whole"), y, today, [view, on, y]);
        for (const view of ["whole", "shut", "open"] as const)
          for (const off of [0, 1, 7, 31]) {
            const d = plusDays(today, off), is = told(fresh, d), x = view === "whole" ? is : hidden(is, view), line = tapLine(r, [r], now + off * 86_400_000, d, x, view === "whole");
            const his = isHis(x, d), aside = !x.end && isAside(x, d), who = holder(x), at = [view, d, line, on, x] as const;
            if (x.cut === "shut") {
              if (line !== "Your tap went in.") bad("shut, and says what he tapped", ...at);
              continue;
            }
            if (on.act === "later" && off === 0 && !(aside && x.back === on.day && line === `Put off. It comes back ${onDay(on.day, d)}.`)) bad("put off: it still stands", ...at);
            if (on.act === "later" && aside !== d < on.day) bad("put off: back on another day", ...at);
            if (on.act === "back" && off === 0 && (aside || x.end)) bad("brought back: it isn't", ...at);
            if (on.act === "step" && (who !== "cain" || his)) bad("step: still his", ...at);
            if ((on.act === "done" || on.act === "gone") !== !!x.end) bad("ended, or not", ...at);
            claims(bad, line, x, d, at);
            // And where it is his, or set aside, by a tap that moved it, the line says so.
            if ((on.act === "back" || on.act === "later") && his && !/on your list/.test(line)) bad("his again, and not said", ...at);
            if (view === "open" && x.cut && on.act === "pick" && line !== "Your tap went in.") bad("says it was a pick", ...at);
          }
      }
    }
    const p = lifeProblem({ v: 1, made: `${today}T12:00:00Z`, tz: "UTC", things: sent, duties: [], more: 0 });
    if (p) bad("home would hold a thing it can't send", p, sent);
  }, WORLDS / 3); // each of these is some forty taps, looked at from every page on several days
});

test("law f: a thing is out of sight until the day it comes back or the day that binds it, whichever is first, for every page and for home; and no answer that leaves something for him to do is out of sight", () => {
  laws((w, bad) => {
    for (const { told: _, ...t } of w.things) { // that he said none would do is reckoned for the day it is, and here each day is one
      const days = [t.by, t.back, t.choice?.safe, w.today].filter((d): d is string => !!d).sort(), bind = bindDay(t);
      for (let d = plusDays(days[0], -2); d <= plusDays(days[days.length - 1], 2); d = plusDays(d, 1)) {
        const out = (t.back ? d < t.back : t.when === "parked") && (!bind || d < bind);
        const home = t.end || !("no" in actSet(t, { act: "back" }, d));
        if (![t, hidden(t, "shut"), hidden(t, "open")].every((x) => isAside(x, d) === out) || (!t.end && home !== out)) bad("in sight on one and not on another", d, t);
        if (!t.end) for (const on of TAPPED(d).filter((o) => o.act !== "later" && o.act !== "undo")) {
          const got = actSet(t, on, d);
          if ("no" in got || got.set.end) continue;
          const then = after(t, got.set, d), his = on.act === "pick" && on.pick !== "none" && holder(then) === "me";
          if ((!out || his) && isAside(then, d)) bad("an answer put it out of sight", d, on, t);
        }
      }
    }
  }, WORLDS / 30);
});

// Another thing that only the lock tells from this one: the same day, as a last day and not a choice's or a guess beside one,
// the same holder, with nothing of how it stands so, and other words.
function twins(t: One): One[] {
  const bind = bindDay(t), { k, a, row, when, back, moved, on, end, ended, danger, shows } = t;
  const name = { k, t: shows === "name" ? t.t : "Another name", a, row, when, back, moved, on, end, ended, danger, shows, who: holder(t) };
  const day = bind ? { by: bind } : { by: t.by, guess: t.guess };
  const said = isShut(hidden(t)) ? { about: "Other words" } : {};
  return [
    { ...name, ...day, ...said },
    ...(isShut(hidden(t)) ? [{ ...name, ...(bind && !end ? { by: plusDays(bind, 3), guess: true as const } : day), choice: { q: "Another?", opts: [{ t: "One" }, { t: "Two" }], ...(bind ? { safe: bind } : {}) }, cost: "$5", steps: [{ t: "A step", s: "now" as const, who: name.who }] }] : []),
  ].map((x) => JSON.parse(JSON.stringify(x)) as One);
}
const TAPPED = (today: string): ActOn[] => [
  ...(["done", "step", "gone", "take", "back"] as const).map((act) => ({ act })),
  { act: "later", day: plusDays(today, 3) }, { act: "pick", pick: "0" }, { act: "pick", pick: "0", day: today }, { act: "pick", pick: "none" }, { act: "undo", undoes: "f".repeat(32) },
];
const SENT = Array.from({ length: 99 }, () => ({ m: "m", at: 1, t: "t" })); // more than it makes copies of
const STATES: Partial<Kept>[] = [
  {}, // the first is undone since
  {},
  ...[{}, { at: 1 }, { failed: "offline" }, { failed: "signin" }, { failed: "other" }, { sends: SENT }].map((o) => ({ state: "waiting", ...o }) as Partial<Kept>),
  ...[undefined, NO_WORD, NOT_SENT, ...Object.values(ACT_SAID)].map((why) => ({ state: "refused", why }) as Partial<Kept>),
];
test("law e: two things that differ only in what the lock holds back are the same to every page while it is shut", () => {
  let n = 0;
  laws((w, bad) => {
    const { today } = w, now = Date.parse(`${today}T12:00:30Z`);
    for (const t of w.things.filter((x) => hidden(x) !== x)) {
      const is = JSON.parse(JSON.stringify(hidden(t)));
      for (const x of twins(t)) {
        const as = JSON.parse(JSON.stringify(hidden(x)));
        const apart = [...new Set([...Object.keys(is), ...Object.keys(as)])].filter((f) => JSON.stringify(is[f]) !== JSON.stringify(as[f]));
        if (apart.length) bad(`the lock lets through: ${apart}`, t, x);
        // The line of a tap is made from the thing as it was tapped, whole as it is kept. In each state a tap can have it is one
        // line, whatever he tapped: a pick would tell that there was a choice. So it is where the thing went dark by the tap.
        if (n++ % 20 === 0) STATES.forEach((state, i) => {
          const lines = new Set([t, x].flatMap((y) => TAPPED(today).flatMap((on) => {
            const r: Kept = { ...keptOf(9, on, y, now - 20_000), ...state }, all = i ? [r] : [r, keptOf(10, { act: "undo", undoes: r.done! }, y, now)];
            return [tapLine(r, all, now, today, hidden(y)), wentLine(r, all, now, today).replace(" Open the lock to see it.", "")];
          })));
          if (lines.size !== 1) bad("a tap's line tells what it was", state, [...lines], t, x);
        });
      }
    }
  });
});
