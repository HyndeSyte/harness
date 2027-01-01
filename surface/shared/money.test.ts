// His money beside the list (money.ts): the shape, what stays home, and that a wrong part costs him nothing else.
// Made-up bills only.
import { expect, test } from "bun:test";
import { cleanLife, fitLife, type Life, LIFE_BYTES_MAX, lifeProblem, onlyKnownLife, openLife, LIFE, sealLife } from "./life";
import { type Money, moneyProblem } from "./money";
import * as sealed from "./sealed";
import { makeBoxPair, rawOf } from "./talk";

const DEV = "0123456789abcdef", N = Date.parse("2027-01-07T14:06:00Z");
const bill = (over: object = {}) => ({ t: "Zebra feed", amount: 40.25, per: "month", kind: "other", sure: "seen", seen: "2027-01-02", day: 9, next: "2027-01-09", farm: true, note: "Paid by card.", ...over });
const debt = (over: object = {}) => ({ t: "Zebra barn loan", balance: 900, on: "2027-01-01", sure: "seen", rate: 4.5, pays: 100, ends: "2027-11", history: [{ on: "2026-12-01", balance: 1000 }, { on: "2027-01-01", balance: 900 }], ...over });
const money = (over: object = {}): Money => ({ at: "2027-01-06", in: [{ t: "Zebra rides", amount: 500, per: "month", seen: "2026-12-31" }], bills: [bill(), bill({ t: "Zebra vet", per: "year", day: undefined, next: undefined, farm: undefined })], owed: [debt(), { t: "A quagga", balance: 0, on: "2027-01-01", sure: "guess" }], coming: [{ t: "The vet comes", amount: 40.25, on: "2027-02-01", of: "Zebra vet" }, { t: "Zebra card", amount: 75, on: "2027-01-20", own: true, holds: true }], missing: ["Nobody knows what hay costs."], ...over }) as Money;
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
  const b = (o: object) => money({ bills: [bill(o)], coming: [] }), d = (o: object) => money({ owed: [debt(o)] }), c = (o: object) => money({ coming: [{ t: "Zebra", amount: 5, on: "2027-02-01", own: true, ...o }] });
  const bad: [string, unknown][] = [
    ["not what", "zebra"], ["at:", money({ at: "zebra" })], ["in: not", money({ in: undefined })], ["in[0]: per:", money({ in: [{ t: "Zebra", amount: 5, per: "zebra", seen: "2027-01-01" }] })],
    ["bills: not", money({ bills: Array(121).fill(bill()) })], ["bills[0]: not", money({ bills: ["zebra"] })], ["bills[1]: not", money({ bills: [bill(), null] })], ["owed[1]: not", money({ owed: [debt(), null] })], ["owed[0]: history[1]: not", d({ history: [{ on: "2027-01-01", balance: 900 }, null] })], ["coming[1]: not", money({ coming: [{ t: "Zebra", amount: 5, on: "2027-02-01", own: true }, null] })], ["coming[0]: own: it may be", c({ t: "Zebra feed" })], ["coming[0]: of: this or own", c({ own: undefined })], ["coming[0]: on: more than", c({ own: undefined, of: "Zebra feed", on: "2027-02-20" })], ["bills[0]: next: not near", b({ day: 20 })], ["can't be read", new Proxy(money(), { ownKeys: () => { throw new Error("zebra"); }, get: () => { throw new Error("zebra"); } })], ["bills[1]: t: twice", money({ bills: [bill(), bill()] })],
    ["bills[0]: t:", b({ t: "See zebra.example/pay" })], ["bills[0]: t:", b({ t: "zebra@farm.example" })], ["bills[0]: t:", b({ t: "z".repeat(71) })], ["bills[0]: t:", b({ t: null })],
    ["bills[0]: amount:", b({ amount: 0 })], ["bills[0]: amount:", b({ amount: "40" })], ["bills[0]: amount:", b({ amount: 40.255 })], ["bills[0]: amount:", b({ amount: Number.NaN })],
    ["bills[0]: per:", b({ per: "week" })], ["bills[0]: kind:", b({ kind: "Zebra feed" })], ["bills[0]: sure:", b({ sure: "maybe" })], ["bills[0]: seen:", b({ seen: "2027-01" })], ["bills[0]: seen: later", b({ seen: "2027-01-07" })],
    ["bills[0]: day:", b({ day: 32 })], ["bills[0]: next:", b({ next: "the 9th" })], ["bills[0]: farm:", b({ farm: false })], ["bills[0]: note:", b({ note: "z".repeat(241) })],
    ["owed[0]: on:", d({ on: "zebra" })], ["owed[0]: on: later", d({ on: "2027-01-07" })], ["owed[0]: balance:", d({ balance: -1 })], ["owed[0]: rate:", d({ rate: 101 })], ["owed[0]: pays:", d({ pays: 0 })], ["owed[0]: ends:", d({ ends: "2027-13" })],
    ["owed[0]: history", d({ history: [{ on: "2027-01-01" }] })], ["owed[0]: history[1]: on: not after", d({ history: [{ on: "2027-01-01", balance: 900 }, { on: "2026-12-01", balance: 1000 }] })], ["owed[0]: history: doesn't", d({ history: [{ on: "2026-12-01", balance: 1000 }] })],
    ["coming[0]: of:", c({ own: undefined, of: "No such zebra" })], ["coming[0]: on:", c({ on: null })], ["coming[0]: holds:", c({ holds: "zebra" })], ["missing:", money({ missing: "zebra" })], ["missing[0]:", money({ missing: ["zebra\nzebra"] })],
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
const at = (bills: unknown[], ...coming: object[]) => moneyProblem(money({ bills, coming: coming.map((c) => ({ t: "C", amount: 50, on: "2027-01-10", ...c })) }));
test("a charge says whose it is, its bill's or its own, and never neither or both", () => {
  const one = [bill({ t: "A" })];
  for (const o of [{}, { of: "A", own: true }]) expect(at(one, o)).toBe("coming[0]: of: this or own, one of the two");
  for (const o of [{ of: "A" }, { own: true }]) expect(at(one, o)).toBeNull();
  expect(at(one, { own: false })).toBe("coming[0]: own: not right");
});
test("a card that holds other bills is named by its charge, so its payment can't be there twice", () => {
  const card = (o: object = {}) => bill({ t: "Zebra card", day: 20, next: "2027-01-20", ...o }), due = (o: object = {}) => ({ t: "Zebra card, January", amount: 75, on: "2027-01-20", ...o });
  expect(at([card({ holds: true })], due({ holds: true, of: "Zebra card" }))).toBeNull();
  expect(at([card({ holds: true })])).toBeNull();
  expect(at([bill()], due({ holds: true, own: true }))).toBeNull(); // a card that is no bill here
  expect(at([card({ holds: true })], due({ holds: true, of: "Zebra card" }), due({ t: "Another", holds: true, own: true }))).toStartWith("coming[1]: own: it may be");
  expect(at([card()], due({ holds: true, of: "Zebra card" }))).toStartWith("coming[0]: holds: not as its bill says");
  expect(at([card({ holds: true })], due({ of: "Zebra card" }))).toStartWith("coming[0]: holds: not as its bill says");
});
test("a charge of its own is no bill: not by name, nor by day and amount to the cent", () => {
  const two = [bill({ t: "A", amount: 50, day: 10, next: "2027-01-10" })], only = (o: object) => [bill({ amount: 50, next: undefined, day: undefined, ...o })], own = (bills: unknown[], o: object) => at(bills, { own: true, ...o });
  for (const o of [{ on: "2027-01-10" }, { on: "2027-02-10" }, { on: "2029-12-10" }, { amount: 49.99999999999999 }, { t: "A", on: "2027-01-20" }]) expect(own(two, o)).toStartWith("coming[0]: own: it may be");
  for (const o of [{ amount: 50.01 }, { on: "2027-01-11" }]) expect(own(two, o)).toBeNull();
  expect(own(only({ day: 31 }), { on: "2027-02-28" })).toStartWith("coming[0]: own: it may be");
  expect(own(only({ next: "2027-01-10", per: "half" }), { on: "2027-07-10" })).toStartWith("coming[0]: own: it may be");
  for (const over of [{ next: "2027-01-10", per: "half" }, {}]) expect(own(only(over), { on: "2027-04-10" })).toBeNull();
  // However far apart the two days are, it ends.
  expect(own(only({ next: "1971-01-10" }), { on: "9999-12-31" })).toBeNull();
});
test("the bill a charge names is held against the others, and against its days", () => {
  const bills = [bill({ t: "A", amount: 50, day: 10, next: "2027-01-10" }), bill({ t: "B", amount: 50, day: 10, next: "2027-01-10" }), bill({ t: "D", amount: 20, day: 12, next: "2027-01-12" }), bill({ t: "E", amount: 9, day: undefined, next: undefined })];
  for (const o of [{ of: "B" }, { of: "D", on: "2027-01-11" }, { of: "D", on: "2027-01-05" }, { of: "D", on: "2027-02-19" }, { of: "E", on: "2027-05-30" }]) expect(at(bills, o)).toBeNull();
  for (const o of [{ of: "D" }, { of: "B", t: "A" }]) expect(at(bills, o)).toStartWith("coming[0]: of: it may be another");
  for (const on of ["2027-01-04", "2027-01-20", "2027-02-04"]) expect(at(bills, { of: "D", on })).toStartWith("coming[0]: on: more than a week");
});
test("one charge stands there once, and one turn of a bill has one charge", () => {
  const a = [bill({ t: "A", day: 10, next: "2027-01-10" }), bill({ t: "E", amount: 9, day: undefined, next: undefined })];
  for (const two of [[{ of: "A" }, { of: "A", t: "D" }], [{ of: "A" }, { of: "A", t: "D", on: "2027-01-12" }], [{ of: "E" }, { of: "E", amount: 7 }], [{ own: true }, { own: true, amount: 7 }]]) expect(at(a, ...two)).toStartWith("coming[1]: on: there already");
  for (const two of [[{ of: "A" }, { of: "A", on: "2027-02-10" }], [{ of: "E" }, { of: "E", on: "2027-02-10" }], [{ own: true }, { own: true, t: "D" }], [{ own: true }, { own: true, on: "2027-01-11" }]]) expect(at(a, ...two)).toBeNull();
});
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
  const m = money({ owed: [debt(debtOdd)], bills: [bill(billOdd), bill({ t: "Zebra vet", day: null, next: null, kind: "zoo" })], coming: [{ t: "C", amount: 5, on: "2027-02-09", of: "Zebra feed", own: null, seen: "zebra" }] });
  expect(moneyProblem(m)).toBeNull();
  const got = onlyKnownLife(cleanLife(life(m)).list);
  expect([moneyProblem(got.money), got.moneyOff]).toEqual([null, undefined]);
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
