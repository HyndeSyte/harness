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
  const good = { t: "Zebra day", amount: 5, on: "2027-02-01", own: true }, fine = { ...good, t: "Zebra night" };
  for (const [odd, said] of [[null, "not one"], ["zebra", "not one"], [{ ...good, t: "See zebra.example/pay" }, "t: not right"], [{ ...good, amount: 0 }, "amount: not right"], [{ ...good, on: null }, "on: not right"], [{ ...good, own: false }, "own: not right"], [{ ...good, holds: "zebra" }, "holds: not right"], [{ ...good, turn: "2027-13" }, "turn: not right"], [{ ...good, t: "Zebra feed" }, "own: a bill has this charge's name: write of and turn if it pays that bill, or call the charge something else"], [{ ...good, own: undefined, of: "No such zebra" }, "of: no bill has that name"]] as const) {
    const { got, left: told } = await through(money({ coming: [odd, fine] }));
    expect(told).toHaveLength(1);
    expect(told[0]).toStartWith(`money: coming[0]: ${said}`);
    expect(told[0]!.toLowerCase()).not.toContain("zebra");
    expect([got.moneyOff, got.money!.coming, got.money!.unplaced]).toEqual([undefined, [fine], 1] as never);
    // What a device was sent it takes as it is, and the count of an earlier step is kept.
    expect([unplaced(got.money!), knownMoney(got.money!)]).toEqual([[], got.money!]);
    expect(knownMoney({ ...money({ coming: [odd, fine] }), unplaced: 2 }).unplaced).toBe(3);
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
  for (const turn of [undefined, "2027-01", jan(4), jan(16), "2027-02-28"]) expect(left([A, B], { of: "A", turn })).toEqual(["coming[0]: turn"]);
  expect(why([A], { of: "A" })[0]).toBe("coming[0]: turn: write the day the bill it pays was due, like 2027-01-14");
  // Before the one its paper names too, and in the month's last day for one of day 29 to 31.
  for (const [day, turn] of [[31, "2026-11-30"], [31, "2027-02-28"], [29, "2027-02-28"], [30, "2028-02-29"], [31, "2028-02-29"], [31, "2027-04-30"], [31, jan(31)]] as const) expect(left([bill({ t: "A", day, next: undefined })], { of: "A", on: turn, turn })).toEqual([]);
  for (const [day, turn] of [[31, "2027-03-06"], [30, "2027-03-06"], [31, "2027-03-25"], [29, "2028-02-23"]] as const) expect(left([bill({ t: "A", day, next: undefined })], { of: "A", on: turn, turn })).toEqual(["coming[0]: turn"]);
  const half = bill({ t: "A", per: "half", day: 31, next: "2026-08-31" });
  expect([left([half], { of: "A", on: "2027-02-27", turn: "2027-02-28" }), left([half], { of: "A", on: jan(31), turn: jan(31) })]).toEqual([[], ["coming[0]: turn"]]);
  // Up to five days off a day it is due, as its paper may give it: with its next day or only a day of the month, past or ahead. It is that one turn, once.
  for (const next of [undefined, jan(9), jan(11), "2027-02-09", "2026-12-09"]) for (const mo of ["2027-01", "2027-02", "2027-03"]) {
    const b = [bill({ t: "A", day: 9, next })], on = (d: string) => ({ of: "A", turn: `${mo}-${d}`, on: `${mo}-17` });
    expect(["09", "05", "14", "17"].map((d) => left(b, on(d)).length)).toEqual(next === jan(11) && mo === "2027-01" ? [0, 1, 0, 1] : [0, 0, 0, 1]);
    if (mo > "2027-01") expect(left(b, { ...on("09"), t: "C" }, { ...on("11"), t: "D" })).toEqual(["coming[0]: turn", "coming[1]: turn"]);
  }
  // Two that say so and fall are told till the day the bill shows is over, not only the one they write.
  const early = (at: string) => unplaced(money({ at, bills: [bill({ t: "A", day: 9, next: undefined })], coming: ["C", "D"].map((t) => ({ t, amount: 50, of: "A", turn: jan(7), on: jan(7) })) })).length;
  expect([early(jan(8)), early(jan(9)), early(jan(10))]).toEqual([2, 2, 0]);
  // However far apart two days are, it ends.
  expect(left([bill({ t: "A", day: 10, next: "1971-01-10" })], { of: "A", on: "9999-12-31", turn: "9999-12-31" })).toEqual(["coming[0]: turn"]);
});
test("a charge falls within two weeks of the turn it pays", () => {
  for (const on of ["2026-12-26", jan(25), "2027-02-10"]) expect(left([A], { of: "A", turn: jan(10), on })).toEqual(["coming[0]: on"]);
  for (const on of ["2026-12-27", jan(10), jan(24)]) expect(left([A], { of: "A", turn: jan(10), on })).toEqual([]);
  for (const [on, ok] of [["2027-01-17", false], ["2027-01-18", true], ["2027-02-28", true], ["2027-03-14", true], ["2027-03-15", false]] as const) expect(left([E], { of: "E", turn: "2027-02", on })).toEqual(ok ? [] : ["coming[0]: on"]);
});
test("two swapped names are each refused by the turn their own paper gives, unless the two are due within five days", () => {
  const of31 = bill({ t: "A", amount: 50, day: 31, next: jan(31) }), of6 = bill({ t: "B", amount: 50, day: 6, next: "2027-02-06" });
  for (const [bills, a, b, n] of [[[A, { ...B, day: 16, next: jan(16) }], jan(10), jan(16), 2], [[of31, of6], jan(31), "2027-02-06", 2], [[A, B], jan(10), jan(14), 0]] as const) {
    const two = (x: string, y: string) => [{ t: "One", of: x, on: a, turn: a }, { t: "Two", of: y, on: b, turn: b }];
    expect([left(bills as never, ...two("A", "B")), left(bills as never, ...two("A", "B").reverse())]).toEqual([[], []]);
    expect([left(bills as never, ...two("B", "A")), left(bills as never, ...two("B", "A").reverse())]).toEqual(Array(2).fill(["coming[0]: turn", "coming[1]: turn"].slice(0, n)));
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
  expect([told(jan(11), then, was), told(jan(12), then, was), told(jan(12), now, was)]).toEqual([[1, 0], [1, 0], [1, 0]]);
  // It is that bill's turn still when its charge comes late, once, and no more than five days off.
  expect([told(jan(12), now, { ...was, on: jan(13) }), told(jan(11), now, was), told(jan(10), now, was), told(jan(14), now, { ...was, on: jan(15), turn: jan(14) }), told(jan(15), now, { ...was, on: jan(16), turn: jan(15) }), told(jan(12), { ...now, next: undefined }, { ...was, on: jan(13) })]).toEqual([[1, 0], [1, 0], [1, 0], [1, 0], [0, 1], [1, 0]]);
  const same = { at: jan(12), bills: [now], coming: [{ ...was, t: "C", amount: 50, on: jan(12) }, { ...was, t: "D", amount: 50, on: jan(12), turn: jan(9) }] };
  expect(unplaced(money(same)).map((w) => w.slice(0, 15))).toEqual(["coming[0]: turn", "coming[1]: turn"]);
  // What can't be placed is told until both are over: it may hide a bill that is still to come, or be a charge that is.
  const no = { ...was, of: "No" };
  expect([told(jan(11), now, no), told(jan(12), now, no), told(jan(12), now, { ...no, on: jan(13) }), told(jan(12), now, { ...no, turn: "2027-02-10" }), told(jan(12), now, { ...no, turn: undefined })]).toEqual([[0, 1], [0, 0], [0, 1], [0, 1], [0, 1]]);
  // A day badly written is no day, and never over (Cain's check of this rule).
  for (const o of [{ on: "01/20/2027" }, { turn: "01/20/2027" }, { on: "0" }, { on: "2027-1-5" }, { turn: "2026" }, { on: "2026-02-30" }, { turn: "2026-13" }]) expect(told(jan(12), now, { ...was, ...o })).toEqual([0, 1]);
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
  // One name on one day is one charge, whatever the amounts: an old guess beside the right amount too.
  for (const amount of [50, 7]) expect(left([A], { own: true }, { own: true, amount })).toEqual(both("t"));
  // But each that names its own bill, or its own turn, is that one's, as two rows called "Autopay" are. One that is no bill's may be any of them.
  const b = { of: "B", turn: jan(14) }, own = { own: true };
  expect([left([A, B], one, b), left([A, B], one, b, own), left([A, B], own, one, own), left([A], { ...one, on: jan(25), turn: jan(14) }, { ...one, on: jan(25), turn: "2027-02-08" })]).toEqual([[], ["coming[2]: t"], ["coming[0]: t", "coming[2]: t"], []]);
  // So one that is wrong takes nothing of another bill with it.
  expect([left([A, B], one, { ...b, turn: undefined }), left([A, B], one, b, b), left([A, B], one, { ...b, of: "No" })]).toEqual([["coming[1]: turn"], ["coming[1]: t", "coming[2]: t"], ["coming[1]: of"]]);
  expect([left([A], { own: true }, { own: true, t: "D" }), left([A], { own: true }, { own: true, on: jan(11) })]).toEqual([[], []]);
  // One of another turn stays. One refused for itself takes those of its own turn with it: the file says two things of that turn.
  expect(left([A], one, { ...one, t: "D" }, { own: true, t: "F" })).toEqual(both("turn"));
  expect(left([A], { ...one, on: "2027-03-10" }, { ...one, t: "D" })).toEqual(["coming[0]: on", "coming[1]: turn"]);
  // A bill with no known day: one a month, and no nearer than it comes.
  const year = { ...E, per: "year" }, in2 = (a: string, b: string) => [{ of: "E", turn: a, on: `${a}-10` }, { of: "E", turn: b, on: `${b}-10`, t: "D" }];
  expect([left([E], ...in2("2027-01", "2027-02")), left([E], ...in2("2027-01", "2027-01")), left([year], ...in2("2027-01", "2027-12")), left([year], ...in2("2027-01", "2028-01"))]).toEqual([[], both("turn"), both("turn"), []]);
});
test("a turn paid in parts says so on each, and they come to the bill, no less and no more", () => {
  const p = (t: string, amount: number, o: object = {}) => ({ of: "A", turn: jan(10), t, amount, part: true, ...o });
  expect([left([A], p("1", 30), p("2", 20)), left([A], p("1", 30), p("2", 20, { on: jan(20) })), left([A], p("1", 0.1), p("2", 0.2), p("3", 49.7))]).toEqual([[], [], []]);
  expect([left([A], p("1", 30)), left([A], p("1", 30), p("2", 19.98)), left([A], p("1", 30), p("2", 20, { part: undefined }))]).toEqual([["coming[0]: part"], ["coming[0]: part", "coming[1]: part"], ["coming[0]: turn", "coming[1]: turn"]]);
  for (const more of [20.01, 50]) expect(left([A], p("1", more === 50 ? 50 : 30), p("2", more))).toEqual(["coming[0]: part", "coming[1]: part"]);
  // A part that can't stand leaves the others short, so the bill is never shown as paid by them.
  expect(left([A], p("1", 30), p("2", 20, { turn: jan(16) }))).toEqual(["coming[0]: part", "coming[1]: turn"]);
  // Nor can anyone say which is old when the bill's amount is another by now: the line names both.
  expect(why([{ ...A, amount: 55 }], p("1", 30), p("2", 20))[0]).toBe("coming[0]: part: its parts here aren't two or more that come to the bill: write what is missing, take out the rest, or put the bill's amount right if that changed");
});
// What comes of it, over many made-up files: each is first written right, from days counted here by hand (a short month's last day
// for 29 to 31, a leap year, a first day moved by a weekend), then some charges are spoiled in a known way, then all are shuffled.
const dice = (seed: number) => (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
const WRITTEN = [2026, 2027, 2028, 2029].flatMap((y) => [31, y % 4 ? 28 : 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31].map((long, i) => ({ mo: `${y}-${String(i + 1).padStart(2, "0")}`, long })));
const dayOf = (i: number, n: number) => `${WRITTEN[i]!.mo}-${String(Math.min(n, WRITTEN[i]!.long)).padStart(2, "0")}`;
const gap = (x: string, y: string) => Math.abs(Date.parse(x) - Date.parse(y)) / 86_400_000;
const after = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
test("of any file, what is right stays, what was spoiled goes, and each turn is there once: as what names it, or as its bill", () => {
  const roll = dice(1110), one = <T,>(l: readonly T[]) => l[roll(l.length)]!, wrong: unknown[] = [], seen: Record<string, number> = {}, per = { month: 1, quarter: 3, half: 6, year: 12 } as const;
  for (let n = 0; n < 1500; n++) {
    const first = 14 + roll(12), all = ["A", "B", "D"].map((t, i) => {
      const day = roll(3) ? 27 + roll(5) : 1 + roll(31), each = (["month", "month", "quarter", "half", "year"] as const)[roll(5)]!, none = i === 2 && !roll(2), moved = roll(2) ? 0 : roll(11) - 5;
      const next = after(dayOf(first, day), moved), plainly = each === "month" && !moved && roll(2);
      const turns = [-1, 0, 1, 2, 3].map((k) => first + k * per[each]).filter((k) => WRITTEN[k]).map((k) => (none ? WRITTEN[k]!.mo : k === first ? next : dayOf(k, day)));
      return { turns, none, day, b: bill({ t, amount: 50, per: each, day: none ? undefined : day, next: none || plainly ? undefined : next }) as Bill };
    });
    const at = after(`${WRITTEN[first]!.mo}-01`, roll(45)), fine: Coming[] = [], spoiled: Coming[] = [];
    for (const { b, turns, none, day } of all) for (const [k, turn] of turns.entries()) {
      const c = (o: object = {}): Coming => ({ t: `${b.t}${k}`, amount: [50, 62.5][roll(2)]!, on: after(none ? dayOf(WRITTEN.findIndex((w) => w.mo === turn), day) : turn, roll(29) - 14), of: b.t, turn, ...o }), two = (x: number, y: number) => [c({ t: `${b.t}${k} one`, amount: x, part: true }), c({ t: `${b.t}${k} two`, amount: y, part: true })];
      const how = ["none", "parts", "moved", "no such bill", "another day", "far", "both", "no turn", "twice", "short", "over"][roll(3) ? roll(3) : roll(11)]!, by = one([-5, -2, -1, 1, 2, 5]), t = roll(3) ? `${b.t}${k}` : "Autopay";
      if (how === "none" && roll(3)) fine.push(c({ t }));
      else if (how === "parts") fine.push(...two(30, 20));
      else if (how === "moved") { if (!none) fine.push(c({ t, on: after(turn, by + roll(29) - 14), turn: after(turn, by) })); } // as its paper gives it, whatever the bill counts
      else if (how !== "none" && !(none && how === "far")) spoiled.push(...(how === "twice" ? [c(), c({ t: `${b.t}${k} again` })] : how === "short" ? two(29, 20.99) : how === "over" ? two(50, 50)
        : [c(how === "no such bill" ? { of: "F" } : how === "another day" ? { turn: none ? `${turn}-15` : after(turn, 6) } : how === "far" ? { on: after(turn, roll(2) ? 32 : -32) } : how === "both" ? { own: true } : { turn: undefined })]));
      seen[how] = (seen[how] ?? 0) + 1;
    }
    const own: Coming = { t: "Own", amount: 50, on: fine[0]?.on ?? at, own: true, ...(roll(2) && { holds: true as const }) };
    const coming = [...fine, ...spoiled, own].map((c) => [roll(1000), c] as const).sort((x, y) => x[0] - y[0]).map(([, c]) => c), m = money({ at, bills: all.map((x) => x.b), coming });
    const got = knownMoney(m), names = (list: Coming[]) => list.map((c) => [c.t, c.of, c.turn, c.on]).sort().join(), told = spoiled.filter((c) => !(c.turn && c.on < at && c.turn < at.slice(0, c.turn.length)));
    if (moneyProblem(m) || names(got.coming) !== names([...fine, own]) || (got.unplaced ?? 0) !== told.length || unplaced(got).length) wrong.push([at, moneyProblem(m), unplaced(m), names(got.coming), names([...fine, own]), m.bills.map((b) => [b.t, b.per, b.day, b.next]), coming]);
    // As the page reads it: a bill's turn is gone only for what names it, and that comes to one charge, or to the bill in parts.
    for (const { b, turns, none } of all) {
      const left = none ? turns : turns.filter((d) => d >= at && d >= (b.next ?? "")), by = (d: string) => got.coming.filter((c) => c.of === b.t && (none ? c.turn === d : gap(c.turn!, d) <= 5));
      if (!none && left.some((d, k) => nextDue(b, at, k) !== d)) wrong.push(["days", at, b, left]);
      for (const d of left) if (by(d).length > 1 && (by(d).some((c) => !c.part) || by(d).reduce((s, c) => s + c.amount, 0) !== 50)) wrong.push(["more than once", d, by(d)]);
      if (got.coming.some((c) => c.of === b.t && !turns.some((d) => d === c.turn || gap(d, c.turn!) <= 5))) wrong.push(["no turn of it", b, got.coming]);
    }
  }
  expect(wrong.slice(0, 1)).toEqual([]);
  expect([Object.keys(seen).length, Math.min(...Object.values(seen)) > 100]).toEqual([11, true]);
}, 60_000);
test("no charge stands on what is left of a group that fell, and a bill's months are whole periods apart", () => {
  const p = (t: string, amount: number, o: object = {}) => ({ of: "A", turn: jan(10), t, amount, part: true, ...o }), all = (f: string, n = 2) => Array.from({ length: n }, (_, i) => `coming[${i}]: ${f}`);
  // Two that can't both be, and a third that comes to the bill by itself: the file's parts come to more.
  const three = [p("1", 25), p("1", 25), p("2", 50)];
  expect([left([A], ...three), left([A], ...three.reverse())]).toEqual([["coming[0]: t", "coming[1]: t", "coming[2]: part"], ["coming[0]: part", "coming[1]: t", "coming[2]: t"]]);
  // They come to it all together, and yet two of them are one or nobody knows; and a part by itself is none.
  expect(left([A], p("1", 10), p("1", 10), p("2", 30))).toEqual(["coming[0]: t", "coming[1]: t", "coming[2]: turn"]);
  expect([left([A], p("1", 50)), left([A], p("1", 20, { on: "2027-02-20" }), p("2", 30))]).toEqual([["coming[0]: part"], ["coming[0]: on", "coming[1]: turn"]]);
  // One not well formed is nothing to the others.
  expect(left([A], { of: "A", turn: jan(10) }, { of: "A", turn: jan(10), amount: 0 })).toEqual(["coming[1]: amount"]);
  const e = (per: string, ...on: [string, string][]) => [on, [...on].reverse()].map((l) => left([{ ...E, per }], ...l.map(([turn, day], i) => ({ of: "E", turn, on: day, t: `C${i}` }))));
  for (const [per, a, b] of [["year", "2027-01", "2028-02"], ["year", "2027-01", "2027-07"], ["half", "2027-01", "2027-10"], ["quarter", "2027-01", "2027-05"]] as const) expect(e(per, [a, `${a}-10`], [b, `${b}-10`])).toEqual([all("turn"), all("turn")]);
  for (const [per, a, b] of [["year", "2027-01", "2029-01"], ["half", "2027-01", "2028-01"], ["quarter", "2026-11", "2027-02"], ["month", "2027-01", "2027-02"]] as const) expect(e(per, [a, `${a}-10`], [b, `${b}-10`])).toEqual([[], []]);
  // It has one day of the month, though no paper tells which: none is within two weeks of both of these, and the 15th is of the last two.
  expect([e("month", ["2027-01", "2026-12-20"], ["2027-02", "2027-02-25"]), e("month", ["2027-01", "2027-01-31"], ["2027-02", "2027-01-25"]), e("month", ["2027-01", jan(1)], ["2027-02", "2027-03-01"])]).toEqual([[all("turn"), all("turn")], [all("turn"), all("turn")], [[], []]]);
  // A yearly bill of the 25th whose month nobody wrote.
  for (const [on, ok] of [[jan(12), true], [jan(8), false]] as const) expect(left([{ ...E, per: "year", day: 25 }], { of: "E", turn: "2027-01", on })).toEqual(ok ? [] : ["coming[0]: turn"]);
});
// An independent reckoning: nothing of money.ts is used to say what is right. Files of a few rows that clash often, with days badly
// written, names doubled and parts of any count. Counted by what went wrong, so a failure says what it is.
test("whatever the file, each charge is shown, told, or over, and a bill is paid only by what the whole file has for that turn", () => {
  const roll = dice(636), wrong: Record<string, number> = {}, seen = { shown: 0, told: 0, over: 0, parts: 0, late: 0, broken: 0, shared: 0, spoiled: 0 }, one = <T,>(l: readonly T[]) => l[roll(l.length)]!;
  const oops = (what: string) => void (wrong[what] = (wrong[what] ?? 0) + 1);
  const real = (v: unknown, tail = "") => { const d = new Date(`${v}${tail}T00:00:00Z`); return typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v + tail) && !Number.isNaN(+d) && d.toISOString().slice(0, 10) === v + tail; };
  const MONTHS = ["2026-11", "2026-12", "2027-01", "2027-02", "2027-03"], LONG = { month: 1, quarter: 3, half: 6, year: 12 } as const, key = (c: Coming) => JSON.stringify([c.t, c.amount, c.on, c.of, c.turn, c.part, c.own]);
  for (let n = 0; n < 5000; n++) {
    const at = one([jan(5), jan(12), jan(28), "2027-02-12"]), bills = [["A", one([10, 31])], ["B", 24], ["E", 0]].map(([t, day]) => bill({ t, amount: one([100, 100, 100, 150]), farm: undefined, per: day ? "month" : one(["month", "quarter", "half", "year"]), day: day || undefined, next: day === 10 ? one([undefined, jan(10), jan(11), "2027-02-08", "2027-02-10"]) : day === 24 ? one([undefined, jan(24), "2027-02-24"]) : undefined })) as Bill[];
    // The bill's days by hand: its day in each month, but the one its paper names in that month.
    const days = (b: Bill) => MONTHS.map((mo) => (b.next?.startsWith(mo) ? b.next : `${mo}-${Math.min(b.day!, mo === "2027-02" ? 28 : mo === "2026-11" ? 30 : 31)}`));
    const which = (b: Bill, turn: string) => (!b.day ? (real(turn, "-01") ? turn : null) : days(b).find((d) => d === turn) ?? days(b).find((d) => real(turn) && gap(d, turn) <= 5) ?? null);
    const rowsOf: Coming[] = [];
    for (let k = 1 + roll(6); k > 0; k--) {
      const b = one(bills), turn = one(b.day ? days(b).slice(1, 4) : [...MONTHS.slice(1), "2027-06", "2028-02"]), c: Coming = { t: one(["C", "D", "F", "G"]), amount: one([100, 50, 50, 25]), on: after(b.day ? turn : `${turn}-15`, one([0, 0, 1, -3, 9, 14])), of: b.t, turn, ...(roll(3) && { part: true as const }) };
      const last = rowsOf.at(-1), odd = roll(30);
      const made = last && !roll(4) ? { ...last, ...one([{}, { t: "H" }, { amount: 50 }, { amount: 100, t: "H" }, { on: after(jan(10), roll(9)) }]) } : odd === 0 ? { ...c, of: undefined, turn: undefined, part: undefined, own: true as const } : odd === 1 ? { ...c, of: one(["A", "B", "E", "No"]) } : odd === 2 || odd > 26 ? { ...c, turn: after(real(turn) ? turn : `${turn}-15`, one([2, -4, 6])) }
        : odd === 3 ? { ...c, on: one(["01/20/2027", "0", "2026-02-30", "2027-1-5"]) } : odd === 4 ? { ...c, turn: one(["01/20/2027", "2026", "2026-13", "0"]) } : odd === 5 ? { ...c, t: one(["", "A"]) } : odd < 12 ? { ...c, t: "Autopay", on: jan(17), turn: b.day ? days(b)[2]! : "2027-01" } : c;
      rowsOf.push(made as Coming);
    }
    const fine = (c: Coming) => real(c.on) && (!c.turn || real(c.turn) || real(c.turn, "-01")) && c.t !== "", file = rowsOf.filter(fine);
    const look = (coming: Coming[]) => {
      const m = money({ at, bills, coming, owed: [] }), says = unplaced(m).map((w) => [coming[Number(/\d+/.exec(w)![0])]!, w.replace(/^\S+ /, "")] as const), got = knownMoney(m);
      if (moneyProblem(m) || (got.unplaced ?? 0) !== says.length) oops("the count");
      return { shown: got.coming, told: says.map(([c]) => c), all: [...got.coming.map(key), ...says.map(([c, w]) => key(c) + w)].sort().join() };
    };
    const pays = (c: Coming) => { const b = bills.find((x) => x.t === c.of); return b && c.turn ? which(b, c.turn) : null; };
    const { shown, told, all } = look(rowsOf), rest = [...shown.map(key), ...told.map(key)];
    for (const c of rowsOf) {
      const i = rest.indexOf(key(c));
      if (i >= 0) rest.splice(i, 1);
      else if (!fine(c) || !c.turn || c.on >= at || [c.turn, pays(c) ?? ""].some((d) => d >= at.slice(0, c.turn!.length))) oops("gone without a word");
      else seen.over++;
      if (!fine(c)) seen.broken++;
    }
    if (rest.length) oops("shown and told");
    for (const c of shown) {
      const named = file.filter((o) => o.t === c.t && o.on === c.on);
      if (named.filter((o) => c.own || (o.of === c.of && pays(o) === pays(c))).length !== 1) oops("one name twice on a day");
      if (named.length > 1) seen.shared++;
      if (c.own) continue;
      const b = bills.find((x) => x.t === c.of)!, turn = b && which(b, c.turn!), its = file.filter((o) => o.of === c.of && o.turn && which(b, o.turn) === turn);
      if (!b || !turn) { oops("no turn of a bill"); continue; }
      if (!(its.length === 1 ? !c.part : its.every((o) => o.part) && its.reduce((s, o) => s + o.amount, 0) === b.amount)) oops("paid by less or more than the file has for it");
      const mo = (v: string) => Number(v.slice(0, 4)) * 12 + Number(v.slice(5));
      if (!b.day && file.some((o) => o.of === c.of && real(o.turn, "-01") && (mo(o.turn!) - mo(c.turn!)) % LONG[b.per])) oops("out of step");
      if (c.part) seen.parts++;
      if (c.turn !== turn) seen.late++;
    }
    seen.shown += shown.length; seen.told += told.length;
    if (look(rowsOf.map((c) => [roll(1000), c] as const).sort((x, y) => x[0] - y[0]).map(([, c]) => c)).all !== all) oops("the order matters");
    // Spoil any one: no charge of another bill, and none that is no bill's but for one of its name and day, is the worse for it.
    const bad = one(rowsOf), to = { ...bad, ...one([{ turn: undefined }, { amount: 0 }, { amount: 70 }, { on: "0" }, { of: "No" }, { part: true as const }, { turn: jan(3) }, { own: true as const }]) } as Coming, then = look(rowsOf.map((c) => (c === bad ? to : c))).shown.map(key);
    for (const c of shown) if (c.own ? c.t !== bad.t || c.on !== bad.on : c.of !== bad.of) { seen.spoiled++; if (!then.includes(key(c))) oops("one spoiled costs another bill's"); }
    for (const c of shown) if (look(rowsOf.filter((o) => key(o) !== key(c))).shown.some((o) => !(o.own && o.t === c.t && o.on === c.on) && !shown.some((x) => key(x) === key(o)))) oops("a right one gone makes a wrong one right");
  }
  expect(wrong).toEqual({});
  expect([Math.min(...Object.values(seen)) > 50, seen]).toEqual([true, seen]);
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
