// His money beside the list (money.ts): the shape, what stays home, and that a wrong part costs him nothing else.
// Made-up bills only.
import { expect, test } from "bun:test";
import { cleanLife, fitLife, type Life, LIFE_BYTES_MAX, lifeProblem, onlyKnownLife, openLife, LIFE, sealLife } from "./life";
import { type Bill, type Coming, knownMoney, type Money, moneyProblem, nextDue, unplaced } from "./money";
import * as sealed from "./sealed";
import { makeBoxPair, rawOf } from "./talk";

const DEV = "0123456789abcdef", N = Date.parse("2027-01-07T14:06:00Z");
const bill = (over: object = {}) => ({ t: "Zebra feed", amount: 40.25, per: "month", kind: "other", sure: "seen", seen: "2027-01-02", day: 9, next: "2027-01-09", farm: true, note: "Paid by card.", ...over });
const debt = (over: object = {}) => ({ t: "Zebra barn loan", balance: 900, on: "2027-01-01", sure: "seen", rate: 4.5, pays: 100, ends: "2027-11", history: [{ on: "2026-12-01", balance: 1000 }, { on: "2027-01-01", balance: 900 }], ...over });
const money = (over: object = {}): Money => ({ at: "2027-01-06", in: [{ t: "Zebra rides", amount: 500, per: "month", seen: "2026-12-31" }], bills: [bill(), bill({ t: "Zebra vet", per: "year", day: undefined, next: undefined, farm: undefined })], owed: [debt(), { t: "A quagga", balance: 0, on: "2027-01-01", sure: "guess" }], coming: [{ t: "The vet comes", amount: 40.25, on: "2027-02-01", of: "Zebra vet", turn: "2027-02" }, { t: "Zebra card", amount: 75, on: "2027-01-20", own: true, holds: true }], missing: ["Nobody knows what hay costs."], ...over }) as Money;
const life = (m?: unknown): Life => ({ v: 1, made: "2027-01-07T14:05:00Z", tz: "America/New_York", more: 0, duties: [], things: [{ k: "made-up-key-0000000001", t: "Fix the roof", a: "farm", who: "me", when: "week" }], ...(m === undefined ? {} : { money: m }) }) as Life;
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
async function through(m: unknown, seal = (pi: CryptoKey, l: Life, boxes: Record<string, string>, left: (l: string[]) => void) => sealLife(pi, l, boxes, N, left)) {
  const pi = await makeBoxPair(), one = await makeBoxPair();
  let left: string[] = [];
  const parcel = await seal(pi.privateKey, life(m), { [DEV]: await rawOf(one.publicKey) }, (l) => (left = l));
  return { got: (await openLife(one.privateKey, await rawOf(pi.publicKey), DEV, parcel)) as Life, left };
}

test("it reaches a device to the cent, and where a number was read stays home", async () => {
  const sent = money({ bills: [bill({ from: "a quagga's mail" })], owed: [debt({ from: "a quagga's mail", history: [{ on: "2027-01-01", balance: 900, from: "quagga" }] })], coming: [], from: "quagga" });
  const { got, left } = await through(sent);
  expect(left).toEqual([]);
  expect(got.money).toEqual(plain(money({ bills: [bill()], owed: [debt({ history: [{ on: "2027-01-01", balance: 900 }] })], coming: [] })));
  expect(JSON.stringify(onlyKnownLife(life(sent)))).not.toContain("quagga's");
});
test("a list without it is as it was", async () => {
  const { got, left } = await through(undefined);
  expect([got, left]).toEqual([life(), []]);
});
test("a part an older page doesn't know, as this one is to it, costs that page nothing", async () => {
  const pi = await makeBoxPair(), one = await makeBoxPair();
  const parcel = await sealed.seal({ ...LIFE, known: (d: Life) => d }, pi.privateKey, { ...life(money()), quagga: { all: [1] } } as Life, { [DEV]: await rawOf(one.publicKey) }, N);
  expect(await openLife(one.privateKey, await rawOf(pi.publicKey), DEV, parcel)).toEqual(plain(life(money())));
});
test("a kind this page doesn't know is another bill, so the sum keeps it", async () => {
  const newer = (pi: CryptoKey, l: Life, boxes: Record<string, string>) => sealed.seal({ ...LIFE, known: (d: Life) => d }, pi, l, boxes, N);
  const { got } = await through(plain(money({ bills: [bill({ kind: "zoo" })], coming: [] })), newer as never);
  expect(got.money!.bills).toEqual([plain(bill({ kind: "other" }))] as never);
});
test("one thing wrong leaves the whole part out, by place and never by word, and his list stands", async () => {
  const b = (o: object) => money({ bills: [bill(o)], coming: [] }), d = (o: object) => money({ owed: [debt(o)] });
  const bad: [string, unknown][] = [
    ["not what", "zebra"], ["at:", money({ at: "zebra" })], ["in: not", money({ in: undefined })], ["in[0]: per:", money({ in: [{ t: "Zebra", amount: 5, per: "zebra", seen: "2027-01-01" }] })],
    ["bills: not", money({ bills: Array(121).fill(bill()) })], ["bills[0]: not", money({ bills: ["zebra"] })], ["bills[1]: not", money({ bills: [bill(), null] })], ["owed[1]: not", money({ owed: [debt(), null] })], ["owed[0]: history[1]: not", d({ history: [{ on: "2027-01-01", balance: 900 }, null] })], ["coming: not", money({ coming: null })], ["bills[0]: next: not near", b({ day: 20 })], ["can't be read", new Proxy(money(), { ownKeys: () => { throw new Error("zebra"); }, get: () => { throw new Error("zebra"); } })], ["bills[1]: t: twice", money({ bills: [bill(), bill()] })],
    ["bills[0]: t:", b({ t: "See zebra.example/pay" })], ["bills[0]: t:", b({ t: "zebra@farm.example" })], ["bills[0]: t:", b({ t: "z".repeat(71) })], ["bills[0]: t:", b({ t: null })],
    ["bills[0]: amount:", b({ amount: 0 })], ["bills[0]: amount:", b({ amount: "40" })], ["bills[0]: amount:", b({ amount: 40.255 })], ["bills[0]: amount:", b({ amount: Number.NaN })],
    ["bills[0]: per:", b({ per: "week" })], ["bills[0]: kind:", b({ kind: "Zebra feed" })], ["bills[0]: sure:", b({ sure: "maybe" })], ["bills[0]: seen:", b({ seen: "2027-01" })], ["bills[0]: seen: later", b({ seen: "2027-01-07" })],
    ["bills[0]: day:", b({ day: 32 })], ["bills[0]: next:", b({ next: "the 9th" })], ["bills[0]: farm:", b({ farm: false })], ["bills[0]: note:", b({ note: "z".repeat(241) })],
    ["owed[0]: on:", d({ on: "zebra" })], ["owed[0]: on: later", d({ on: "2027-01-07" })], ["owed[0]: balance:", d({ balance: -1 })], ["owed[0]: rate:", d({ rate: 101 })], ["owed[0]: pays:", d({ pays: 0 })], ["owed[0]: ends:", d({ ends: "2027-13" })],
    ["owed[0]: history", d({ history: [{ on: "2027-01-01" }] })], ["owed[0]: history[1]: on: not after", d({ history: [{ on: "2027-01-01", balance: 900 }, { on: "2026-12-01", balance: 1000 }] })], ["owed[0]: history: doesn't", d({ history: [{ on: "2026-12-01", balance: 1000 }] })],
    ["missing:", money({ missing: "zebra" })], ["missing[0]:", money({ missing: ["zebra\nzebra"] })],
  ];
  expect([money(), money({ owed: [debt(), debt()] })].map(moneyProblem)).toEqual([null, null]); // two loans may have one name
  for (const [where, m] of bad) {
    expect(moneyProblem(m)).toStartWith(where);
    const { list, left } = cleanLife(life(m)), got = onlyKnownLife(list);
    expect(left).toHaveLength(1);
    expect(left[0]).toStartWith(`money: ${where}`);
    expect(left[0]!.toLowerCase()).not.toContain("zebra");
    expect([got.things.length, "money" in got, got.moneyOff]).toEqual([1, false, true]);
  }
  const { got } = await through(bad[6]![1]); // and sealed and opened, the same
  expect([got.things.length, "money" in got, got.moneyOff]).toEqual([1, false, true]);
  for (const none of [undefined, null]) expect((await through(none)).got).toEqual(life());
});
const at = (bills: unknown[]) => moneyProblem(money({ bills, coming: [] }));
// Which charges are left out, as "place: field", and none of it costs the rest of his money.
const why = (bills: unknown[], ...coming: unknown[]) => {
  const m = money({ bills, coming: coming.map((c) => (typeof c === "object" && c ? { t: "C", amount: 50, on: "2027-01-10", ...c } : c)) });
  expect(moneyProblem(m)).toBeNull();
  return unplaced(m);
};
const left = (...a: Parameters<typeof why>) => why(...a).map((w) => w.split(": ").slice(0, 2).join(": "));
const A = bill({ t: "A", amount: 50, day: 10, next: "2027-01-10" }), B = bill({ t: "B", amount: 50, day: 14, next: "2027-01-14" }), E = bill({ t: "E", amount: 9, day: undefined, next: undefined });
const jan = (d: number) => `2027-01-${String(d).padStart(2, "0")}`;
test("a charge that can't be placed costs itself alone, is counted, and is told by place with what to write", async () => {
  const good = { t: "Zebra day", amount: 5, on: "2027-02-01", own: true };
  for (const [odd, said] of [[null, "not one"], ["zebra", "not one"], [{ ...good, t: "See zebra.example/pay" }, "t: not right"], [{ ...good, amount: 0 }, "amount: not right"], [{ ...good, on: null }, "on: not right"], [{ ...good, own: false }, "own: not right"], [{ ...good, holds: "zebra" }, "holds: not right"], [{ ...good, turn: "2027-13" }, "turn: not right"], [{ ...good, t: "Zebra feed" }, "own: a bill has this charge's name: write of and turn if it pays that bill, or call the charge something else"], [{ ...good, own: undefined, of: "No such zebra" }, "of: no bill has that name"]] as const) {
    const { got, left: told } = await through(money({ coming: [odd, good] }));
    expect(told).toHaveLength(1);
    expect(told[0]).toStartWith(`money: coming[0]: ${said}`);
    expect(told[0]!.toLowerCase()).not.toContain("zebra");
    expect([got.moneyOff, got.money!.coming, got.money!.unplaced]).toEqual([undefined, [good], 1] as never);
    // What a device was sent it takes as it is, and the count of an earlier step is kept.
    expect([unplaced(got.money!), knownMoney(got.money!)]).toEqual([[], got.money!]);
    expect(knownMoney({ ...money({ coming: [odd, good] }), unplaced: 2 }).unplaced).toBe(3);
  }
  for (const n of [0, 61, 1.5, "zebra"]) expect(moneyProblem(money({ unplaced: n }))).toBe("unplaced: not a count");
  expect(moneyProblem(money({ coming: Array(61).fill(good) }))).toBe("coming: not a list of at most 60");
});
test("a charge says whose it is, its bill's or its own, and never neither or both", () => {
  expect([left([A], {}), left([A], { of: "A", own: true, turn: jan(10) }), left([A], { of: "A", turn: jan(10) }), left([A], { own: true })]).toEqual([["coming[0]: of"], ["coming[0]: of"], [], []]);
  expect([left([A], { own: true, turn: jan(10) }), left([A], { own: true, part: true })]).toEqual([["coming[0]: turn"], ["coming[0]: part"]]);
  // Another bill's name on it, or a bill's on one of its own.
  expect([left([A, B], { of: "A", t: "B", turn: jan(10) }), left([A, B], { of: "A", t: "A", turn: jan(10) }), left([A], { own: true, t: "A", on: jan(30) })]).toEqual([["coming[0]: t"], [], ["coming[0]: own"]]);
});
test("a charge of a bill says which turn it pays, as a day that bill is due", () => {
  for (const turn of [undefined, "2027-01", jan(9), jan(14), "2027-02-28"]) expect(left([A, B], { of: "A", turn })).toEqual(["coming[0]: turn"]);
  expect(why([A], { of: "A" })[0]).toBe("coming[0]: turn: write the day the bill it pays was due, like 2027-01-14");
  // Before the one its paper names too, and in the month's last day for one of day 29 to 31.
  for (const [day, turn] of [[31, "2026-11-30"], [31, "2027-02-28"], [29, "2027-02-28"], [30, "2028-02-29"], [31, "2028-02-29"], [31, "2027-04-30"], [31, jan(31)]] as const) expect(left([bill({ t: "A", day, next: undefined })], { of: "A", on: turn, turn })).toEqual([]);
  for (const [day, turn] of [[31, "2027-03-03"], [30, "2027-03-02"], [31, "2027-03-30"], [29, "2028-02-28"]] as const) expect(left([bill({ t: "A", day, next: undefined })], { of: "A", on: turn, turn })).toEqual(["coming[0]: turn"]);
  const half = bill({ t: "A", per: "half", day: 31, next: "2026-08-31" });
  expect([left([half], { of: "A", on: "2027-02-27", turn: "2027-02-28" }), left([half], { of: "A", on: jan(31), turn: jan(31) })]).toEqual([[], ["coming[0]: turn"]]);
  // The very day the paper names, though a weekend moved it.
  const moved = bill({ t: "A", day: 9, next: jan(11) });
  expect([left([moved], { of: "A", turn: jan(11) }), left([moved], { of: "A", turn: jan(9) })]).toEqual([[], ["coming[0]: turn"]]);
  // However far apart two days are, it ends.
  expect(left([bill({ t: "A", day: 10, next: "1971-01-10" })], { of: "A", on: "9999-12-31", turn: "9999-12-31" })).toEqual(["coming[0]: turn"]);
});
test("a charge falls within two weeks of the turn it pays", () => {
  for (const on of ["2026-12-26", jan(25), "2027-02-10"]) expect(left([A], { of: "A", turn: jan(10), on })).toEqual(["coming[0]: on"]);
  for (const on of ["2026-12-27", jan(10), jan(24)]) expect(left([A], { of: "A", turn: jan(10), on })).toEqual([]);
  for (const [on, ok] of [["2027-01-17", false], ["2027-01-18", true], ["2027-02-28", true], ["2027-03-14", true], ["2027-03-15", false]] as const) expect(left([E], { of: "E", turn: "2027-02", on })).toEqual(ok ? [] : ["coming[0]: on"]);
});
test("two swapped names are each refused by the turn their own paper gives, whichever stands first", () => {
  const of31 = bill({ t: "A", amount: 50, day: 31, next: jan(31) }), of2 = bill({ t: "B", amount: 50, day: 2, next: "2027-02-02" });
  for (const [bills, a, b] of [[[A, B], jan(10), jan(14)], [[of31, of2], jan(31), "2027-02-02"]] as const) {
    const two = (x: string, y: string) => [{ t: "One", of: x, on: a, turn: a }, { t: "Two", of: y, on: b, turn: b }];
    expect([left(bills as never, ...two("A", "B")), left(bills as never, ...two("A", "B").reverse())]).toEqual([[], []]);
    expect([left(bills as never, ...two("B", "A")), left(bills as never, ...two("B", "A").reverse())]).toEqual([["coming[0]: turn", "coming[1]: turn"], ["coming[0]: turn", "coming[1]: turn"]]);
  }
});
test("no other bill's amount, day or paid turn has a say in a charge that names its own", () => {
  // Nearer the other's day; a turn of the other's already paid, and then the next charge; the same amount on the other's very day.
  expect(left([A, B], { of: "A", turn: jan(10), on: jan(14) })).toEqual([]);
  expect(left([A, B], { t: "One", of: "B", turn: jan(14), on: jan(9) }, { t: "Two", of: "A", turn: jan(10), on: jan(13) })).toEqual([]);
  expect(left([A, E], { of: "E", turn: "2027-01", on: jan(10) })).toEqual([]);
  expect(left([A], { own: true })).toEqual([]);
  // A card's payment beside a bill of its amount, both ways.
  const card = bill({ t: "Card", amount: 50, day: 12, next: jan(12), holds: true });
  expect(left([A, card], { of: "Card", turn: jan(12), on: jan(10), holds: true }, { t: "D", of: "A", turn: jan(10), on: jan(12) })).toEqual([]);
});
// The limit, as the README says it: a wrong bill, and a real turn of that bill within two weeks, is a file that can be so. No amount
// and no near day overrules it, so whoever writes the file takes the name from the paper when another bill fits as well.
test("what no check can tell: a charge that names a wrong bill and a day that bill is due is taken at its word", () => {
  const m = money({ bills: [A, B], coming: [{ t: "C", amount: 50, on: jan(10), of: "B", turn: jan(14) }] });
  expect([moneyProblem(m), unplaced(m), knownMoney(m).coming.map((c) => [c.of, c.turn])]).toEqual([null, [], [["B", jan(14)]]]);
});
test("a charge whose day and turn are both over is no fault, though its bill has rolled on from a day a weekend moved", () => {
  const was = { of: "A", on: jan(11), turn: jan(11) }, then = bill({ t: "A", day: 9, next: jan(11) }), now = bill({ t: "A", day: 9, next: "2027-02-09" });
  const told = (day: string, b: unknown, c: object) => { const m = money({ at: day, bills: [b], coming: [{ t: "C", amount: 50, ...c }] }), k = knownMoney(m); return [k.coming.length, k.unplaced ?? 0]; };
  expect([told(jan(11), then, was), told(jan(12), then, was), told(jan(12), now, was)]).toEqual([[1, 0], [1, 0], [0, 0]]);
  // Until both are over it is told: it may hide a bill that is still to come, or be a charge that is.
  expect([told(jan(11), now, was), told(jan(12), now, { ...was, on: jan(13) }), told(jan(12), now, { ...was, turn: "2027-02-10" }), told(jan(12), now, { ...was, turn: undefined })]).toEqual([[0, 1], [0, 1], [0, 1], [0, 1]]);
  expect([told(jan(31), E, { of: "No", on: jan(5), turn: "2027-01" }), told("2027-02-01", E, { of: "No", on: jan(5), turn: "2027-01" })]).toEqual([[0, 1], [0, 0]]);
});
test("a card that holds other bills is named by its charge, so its payment can't be there twice", () => {
  const card = (o: object = {}) => bill({ t: "Zebra card", day: 20, next: jan(20), ...o }), due = (o: object = {}) => ({ t: "Zebra card, January", amount: 75, on: jan(20), of: "Zebra card", turn: jan(20), ...o }), own = { own: true, of: undefined, turn: undefined, holds: true };
  expect([left([card({ holds: true })], due({ holds: true })), left([card({ holds: true })]), left([bill()], due(own))]).toEqual([[], [], []]); // the last is a card that is no bill here
  // A second card that is no bill here stands beside the first, and what is said of a name never sends its payment to the first.
  expect(left([card({ holds: true })], due({ holds: true }), due({ t: "Another", ...own }))).toEqual([]);
  expect(why([card({ holds: true })], due({ ...own, t: "Zebra card" }))).toEqual(["coming[0]: own: a bill has this charge's name: write of and turn if it pays that bill, or call the charge something else"]);
  expect([left([card()], due({ holds: true })), left([card({ holds: true })], due())]).toEqual([["coming[0]: holds"], ["coming[0]: holds"]]);
});
test("one turn has one charge, and of two that can't both be right neither is taken", () => {
  const one = { of: "A", turn: jan(10) }, both = (f: string) => [`coming[0]: ${f}`, `coming[1]: ${f}`];
  expect([left([A], one, { ...one, t: "D", on: jan(12) }), left([A], one, { ...one, t: "D", on: "2027-02-10", turn: "2027-02-10" })]).toEqual([both("turn"), []]);
  // One name on one day is one charge, whatever the amounts and whoever it pays; an old guess beside the right amount too.
  for (const amount of [50, 7]) expect(left([A], { own: true }, { own: true, amount })).toEqual(both("t"));
  expect(left([A, B], { ...one }, { of: "B", turn: jan(14) })).toEqual(both("t"));
  expect([left([A], { own: true }, { own: true, t: "D" }), left([A], { own: true }, { own: true, on: jan(11) })]).toEqual([[], []]);
  // A third that is right stays, and one refused for itself takes no other with it.
  expect(left([A], one, { ...one, t: "D" }, { own: true, t: "F" })).toEqual(both("turn"));
  expect(left([A], { ...one, on: "2027-03-10" }, { ...one, t: "D" })).toEqual(["coming[0]: on"]);
  // A bill with no known day: one a month, and no nearer than it comes.
  const year = { ...E, per: "year" }, in2 = (a: string, b: string) => [{ of: "E", turn: a, on: `${a}-10` }, { of: "E", turn: b, on: `${b}-10`, t: "D" }];
  expect([left([E], ...in2("2027-01", "2027-02")), left([E], ...in2("2027-01", "2027-01")), left([year], ...in2("2027-01", "2027-12")), left([year], ...in2("2027-01", "2028-01"))]).toEqual([[], both("turn"), both("turn"), []]);
});
test("a turn paid in parts says so on each, and they come to the bill, no less and no more", () => {
  const p = (t: string, amount: number, o: object = {}) => ({ of: "A", turn: jan(10), t, amount, part: true, ...o });
  expect([left([A], p("1", 30), p("2", 20)), left([A], p("1", 30), p("2", 20, { on: jan(20) })), left([A], p("1", 0.1), p("2", 0.2), p("3", 49.7))]).toEqual([[], [], []]);
  expect([left([A], p("1", 30)), left([A], p("1", 30), p("2", 19.99)), left([A], p("1", 30), p("2", 20, { part: undefined }))]).toEqual([["coming[0]: part"], ["coming[0]: part", "coming[1]: part"], ["coming[0]: turn", "coming[1]: turn"]]);
  for (const more of [20.01, 50]) expect(left([A], p("1", more === 50 ? 50 : 30), p("2", more))).toEqual(["coming[0]: part", "coming[1]: part"]);
  // A part that can't stand leaves the others short, so the bill is never shown as paid by them.
  expect(left([A], p("1", 30), p("2", 20, { turn: jan(11) }))).toEqual(["coming[0]: part", "coming[1]: turn"]);
});
// What comes of it, over many made-up files: each is first written right, from days counted here by hand (a short month's last day
// for 29 to 31, a leap year, a first day moved by a weekend), then some charges are spoiled in a known way, then all are shuffled.
const dice = (seed: number) => (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
const WRITTEN = [2026, 2027, 2028, 2029].flatMap((y) => [31, y % 4 ? 28 : 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31].map((long, i) => ({ mo: `${y}-${String(i + 1).padStart(2, "0")}`, long })));
const dayOf = (i: number, n: number) => `${WRITTEN[i]!.mo}-${String(Math.min(n, WRITTEN[i]!.long)).padStart(2, "0")}`;
const after = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
test("of any file, what is right stays, what was spoiled goes, and each turn is there once: as what names it, or as its bill", () => {
  const roll = dice(1110), wrong: unknown[] = [], seen: Record<string, number> = {}, per = { month: 1, quarter: 3, half: 6, year: 12 } as const;
  for (let n = 0; n < 1500; n++) {
    const first = 14 + roll(12), all = ["A", "B", "D"].map((t, i) => {
      const day = roll(3) ? 27 + roll(5) : 1 + roll(31), each = (["month", "month", "quarter", "half", "year"] as const)[roll(5)]!, none = i === 2 && !roll(2), moved = roll(2) ? 0 : roll(11) - 5;
      const next = after(dayOf(first, day), moved), plainly = each === "month" && !moved && roll(2);
      const turns = [-1, 0, 1, 2, 3].map((k) => first + k * per[each]).filter((k) => WRITTEN[k]).map((k) => (none ? WRITTEN[k]!.mo : k === first ? next : dayOf(k, day)));
      return { turns, none, moved, b: bill({ t, amount: 50, per: each, day: none ? undefined : day, next: none || plainly ? undefined : next }) as Bill };
    });
    const at = after(`${WRITTEN[first]!.mo}-01`, roll(45)), fine: Coming[] = [], spoiled: Coming[] = [];
    for (const { b, turns, none } of all) for (const [k, turn] of turns.entries()) {
      const c = (o: object = {}): Coming => ({ t: `${b.t}${k}`, amount: [50, 62.5][roll(2)]!, on: after(none ? `${turn}-15` : turn, roll(29) - 14), of: b.t, turn, ...o }), two = (x: number, y: number) => [c({ t: `${b.t}${k} one`, amount: x, part: true }), c({ t: `${b.t}${k} two`, amount: y, part: true })];
      const how = ["none", "parts", "moved", "no such bill", "another day", "far", "both", "no turn", "twice", "short", "over"][roll(3) ? roll(2) : roll(11)]!;
      if (how === "none" && roll(3)) fine.push(c());
      else if (how === "parts") fine.push(...two(30, 20));
      else if (how === "moved") { if (!k && !none) spoiled.push(c({ turn: after(turn, 2) })); } // as its paper gave it then, now that the bill has rolled on
      else if (how !== "none") spoiled.push(...(how === "twice" ? [c(), c({ t: `${b.t}${k} again` })] : how === "short" ? two(30, 19.99) : how === "over" ? two(50, 50)
        : [c(how === "no such bill" ? { of: "F" } : how === "another day" ? { turn: none ? `${turn}-15` : after(turn, 6) } : how === "far" ? { on: after(none ? `${turn}-15` : turn, roll(2) ? 32 : -32) } : how === "both" ? { own: true } : { turn: undefined })]));
      seen[how] = (seen[how] ?? 0) + 1;
    }
    const own: Coming = { t: "Own", amount: 50, on: fine[0]?.on ?? at, own: true, ...(roll(2) && { holds: true as const }) };
    const coming = [...fine, ...spoiled, own].map((c) => [roll(1000), c] as const).sort((x, y) => x[0] - y[0]).map(([, c]) => c), m = money({ at, bills: all.map((x) => x.b), coming });
    const got = knownMoney(m), names = (list: Coming[]) => list.map((c) => c.t).sort().join(), told = spoiled.filter((c) => !(c.turn && c.on < at && c.turn < at.slice(0, c.turn.length)));
    if (moneyProblem(m) || names(got.coming) !== names([...fine, own]) || (got.unplaced ?? 0) !== told.length || unplaced(got).length) wrong.push([at, moneyProblem(m), unplaced(m), names(got.coming), names([...fine, own]), m.bills.map((b) => [b.t, b.per, b.day, b.next]), coming]);
    // As the page reads it: a bill's turn is gone only for what names it, and that comes to one charge, or to the bill in parts.
    for (const { b, turns, none } of all) {
      const left = none ? turns : turns.filter((d) => d >= at && d >= (b.next ?? "")), by = (d: string) => got.coming.filter((c) => c.of === b.t && c.turn === d);
      if (!none && left.some((d, k) => nextDue(b, at, k) !== d)) wrong.push(["days", at, b, left]);
      for (const d of left) if (by(d).length > 1 && (by(d).some((c) => !c.part) || by(d).reduce((s, c) => s + c.amount, 0) !== 50)) wrong.push(["more than once", d, by(d)]);
      if (got.coming.some((c) => c.of === b.t && !turns.includes(c.turn!))) wrong.push(["no turn of it", b, got.coming]);
    }
  }
  expect(wrong.slice(0, 1)).toEqual([]);
  expect([Object.keys(seen).length, Math.min(...Object.values(seen)) > 100]).toEqual([11, true]);
}, 60_000);
test("a bill's next day stands near its day of the month, or one of them is wrong", () => {
  for (const [day, next] of [[9, "2027-01-14"], [31, "2027-02-28"], [31, "2027-03-01"], [1, "2026-12-30"], [30, "2027-02-28"]] as const) expect(at([bill({ day, next })])).toBeNull();
  for (const [day, next] of [[9, "2027-01-15"], [25, "2027-01-10"], [1, "2027-01-20"]] as const) expect(at([bill({ day, next })])).toBe("bills[0]: next: not near its day");
});
test("an amount is whole cents, and two are one when their cents are", () => {
  for (const amount of [0.1 + 0.2, 9_999_999.99, 1.005 - 0.005]) expect(at([bill({ amount })])).toBeNull();
  for (const amount of [40.255, 40.2500005, 40.2499995]) expect(at([bill({ amount })])).toBe("bills[0]: amount: not right");
  expect(moneyProblem(money({ owed: [debt({ balance: 0.3, history: [{ on: "2027-01-01", balance: 0.1 + 0.2 }] })] }))).toBeNull();
});
test("what it takes, a device takes too: a field it doesn't know steers nothing", () => {
  expect(moneyProblem(money({ owed: [debt({ on: "2027-01-07", seen: "2020-01-01" })] }))).toBe("owed[0]: on: later than at");
  const odd = { on: "zebra", seen: "9999-01-01", own: "zebra", zebra: 1 }, { on: _o, ...debtOdd } = odd, { seen: _s, own: _w, ...billOdd } = odd;
  const m = money({ owed: [debt(debtOdd)], bills: [bill(billOdd), bill({ t: "Zebra vet", day: null, next: null, kind: "zoo" })], coming: [{ t: "C", amount: 5, on: "2027-02-09", of: "Zebra feed", turn: "2027-02-09", own: null, seen: "zebra" }] });
  expect(moneyProblem(m)).toBeNull();
  const got = onlyKnownLife(cleanLife(life(m)).list);
  expect([moneyProblem(got.money), got.moneyOff, got.money!.coming.length, got.money!.unplaced]).toEqual([null, undefined, 1, undefined]);
});
test("with no room for both, his money goes first and whole, his things stay, and it is said by place", async () => {
  const thing = (i: number, n = 160) => ({ k: `made-up-key-${String(i).padStart(10, "0")}`, t: "Fix the roof", a: "farm", who: "me", when: "week", about: "\u{1F993}".repeat(n) });
  const size = (l: Life) => sealed.bodyBytes(onlyKnownLife(l)).length, full = (n: number, m?: unknown) => ({ ...life(m), things: Array.from({ length: n }, (_, i) => thing(i)) }) as Life;
  const n = Math.floor((LIFE_BYTES_MAX - size(full(0))) / (size(full(2)) - size(full(1))));
  const tight = cleanLife(full(n, money()));
  expect(tight.left).toEqual(["money: no room for it beside his things"]);
  const out = onlyKnownLife(fitLife(tight.list));
  expect([lifeProblem(out), "money" in out, out.moneyOff]).toEqual([null, false, true]);
  expect(out.things.length).toBeGreaterThanOrEqual(fitLife(full(n)).things.length - 1); // the word that it is off has its own few letters
  // Even where things stay home for their number alone.
  const many = cleanLife({ ...full(0, money()), things: Array.from({ length: 450 }, (_, i) => thing(i, 1)) } as Life), fit = fitLife(many.list);
  expect([many.left, fit.things.length, fit.more, "money" in fit]).toEqual([[], 400, 50, true]);
  // And alone with nothing else, one too long by itself.
  const long = money({ bills: Array.from({ length: 120 }, (_, i) => bill({ t: `${i}${"\u{1F993}".repeat(60)}`, note: "\u{1F993}".repeat(240) })), coming: [], missing: Array(40).fill("\u{1F993}".repeat(240)), owed: [], in: [] });
  const c = cleanLife({ ...life(long), things: [] });
  expect(lifeProblem(onlyKnownLife(c.list))).toBeNull();
});
