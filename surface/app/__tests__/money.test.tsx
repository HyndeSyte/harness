import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Life } from "../../shared/life";
import { type Bill, daysTo, type Debt, knownMoney, type Money, moneyProblem, nextDue, unplaced } from "../../shared/money";
import { makeFixture, makeLife } from "../src/dev/fixture";
import type { Live } from "../src/sealed-live";
import { toBoard } from "../src/snapshot";

// His money page, over made-up money: what it says is the file's or a sum of it, and behind the lock none of it is anywhere.
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, replace: mockPush, back: jest.fn(), canGoBack: () => false }), useNavigation: () => ({ getState: () => ({ routes: [], index: 0 }) }), useRoute: () => ({ key: "k", name: "part/[id]" }), useLocalSearchParams: () => ({ id: "money" }), usePathname: () => "/part/money", useFocusEffect: () => {}, Stack: { Screen: () => null } }));
const mockNow = new Date(2027, 0, 5, 9, 0);
const mockBoard = toBoard(makeFixture(mockNow));
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ board: mockBoard, now: mockNow, condition: "ready", reason: null, refreshing: false, refresh: async () => {} }), useNow: () => mockNow }));
// The tests' own drawing shows nothing; here a debt's line says how high each of its days stands.
jest.mock("react-native-svg", () => {
  const { createElement } = jest.requireActual<typeof import("react")>("react");
  return { __esModule: true, default: (p: { children?: import("react").ReactNode }) => createElement("svg", null, p.children), Circle: (p: { cy: number }) => createElement("circle", { cy: p.cy }), Path: () => null, Line: () => null, Rect: () => null, G: () => null };
});
let mockWide = false;
jest.mock("../src/components/Page", () => {
  const real = jest.requireActual<typeof import("../src/components/Page")>("../src/components/Page");
  return { ...real, useContent: () => (mockWide ? { width: 1000, two: true } : { width: 343, two: false }) };
});
let mockList: Live<Life>;
jest.mock("../src/life-live", () => ({ ...jest.requireActual("../src/life-live"), useLife: () => mockList }));
jest.mock("../src/config", () => ({ config: { ...jest.requireActual<typeof import("../src/config")>("../src/config").config, fixture: false } }));
jest.mock("../src/house-live", () => ({ useHouse: () => ({ state: "add", body: null, reason: null, offline: false, busy: false, refresh: async () => {} }) }));

import Part from "../src/app/part/[id]";
import HousePage from "../src/app/house";
import { longDay, plusDays } from "../src/calendar";
import { shut, unlock } from "../src/lock";
import { comingOf, dayless, endOf, groupsOf, owedLine, oweOf, topOf, weeksOf } from "../src/money";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const today = "2027-01-05";
const life = makeLife(mockNow), money = life.money!;
const bill = (over: Partial<Bill>): Bill => ({ t: "Made-up bill", amount: 30, per: "month", kind: "other", sure: "seen", seen: "2026-12-20", ...over });
const debt = (over: Partial<Debt>): Debt => ({ t: "Made-up loan", balance: 1000, on: "2026-12-20", sure: "seen", ...over });
const all = (over: Partial<Money>): Money => ({ at: today, in: [], bills: [], owed: [], coming: [], missing: [], ...over });
const pay = { t: "Made-up pay", amount: 1000, per: "month", seen: "2026-12-20" } as const;

describe("the sums", () => {
  test("the sample passes the strict check", () => expect([moneyProblem(money), unplaced(money)]).toEqual([null, []]));

  test("a month: bills against pay, every guess apart and named, the rest never free or left over", () => {
    const m = all({ in: [pay], bills: [bill({ amount: 300 }), bill({ t: "B", amount: 120, per: "year" }), bill({ t: "C", amount: 90, per: "quarter" }), bill({ t: "D", amount: 50, sure: "guess" }), bill({ t: "E", amount: 40, farm: true }), bill({ t: "F", amount: 20, farm: true, sure: "guess" })] });
    const top = topOf(m, today);
    expect(top.parts.map((p) => [p.name, p.line])).toEqual([["Bills", "$340"], ["Guessed bills", "about $50"], ["The farm", "$40"], ["The farm, guessed", "about $20"], ["The rest", "about $550"]]);
    expect(top.parts.reduce((s, p) => s + p.share, 0)).toBeCloseTo(1);
    expect([top.title, top.said]).toEqual(["Bills take about 45% of your pay", "About $450 of the $1,000 you take home goes to bills, $70 of it guessed."]);
    expect(topOf({ ...m, bills: m.bills.filter((b) => b.sure === "seen") }, today).parts.at(-1)!.line).toBe("$620");
    // Guesses alone can make it more than the pay, and the title says when they do. What was seen is $380 here.
    expect([380, 379].map((amount) => topOf({ ...m, in: [{ ...pay, amount }] }, today).title)).toEqual(["With the guesses, bills come to more than your pay", "Bills come to more than your pay"]);
    // More than the pay leaves no rest; and with no pay there is nothing to hold it against.
    expect(topOf({ ...m, in: [{ ...pay, amount: 400 }] }, today)).toMatchObject({ title: "With the guesses, bills come to more than your pay", said: expect.stringContaining("more than the $400 you take home"), parts: [{ id: "bills" }, { id: "guess" }, { id: "farm" }, { id: "farm-guess" }] });
    expect(topOf({ ...m, in: [] }, today)).toMatchObject({ pay: null, title: "Your bills, month by month", said: expect.stringMatching(/No paper here shows your pay\.$/), parts: [{ id: "bills" }, { id: "guess" }, { id: "farm" }, { id: "farm-guess" }] });
  });

  test("a card other bills are paid on is listed and on its day, and in no sum", () => {
    const m = all({ in: [pay], bills: [bill({ amount: 300 }), bill({ t: "Card", amount: 200, kind: "debt", next: "2027-01-09", holds: true, sure: "guess", seen: "2026-01-09" })] });
    expect(moneyProblem(m)).toBeNull();
    expect(topOf(m, today)).toMatchObject({ known: 300, old: null, said: "About $300 of the $1,000 you take home goes to bills." });
    const [, card] = groupsOf(m, today);
    expect([card!.v, card!.guess, card!.rows[0]!.facts]).toEqual([0, 0, expect.arrayContaining(["Other bills here are paid with this card, so it isn't counted in the month."])]);
    expect(comingOf(m, today)[0]).toMatchObject({ name: "Card", as: "holds", under: "Other bills here are paid with this card" });
    // And alone, it is not said that no bill is here.
    const said = (n: number) => topOf({ ...m, bills: Array.from({ length: n }, (_, i) => ({ ...m.bills[1]!, t: `Card ${i}` })) }, today).said;
    expect([said(0), said(1), said(2)]).toEqual(["No paper here shows a bill yet.", expect.stringMatching(/^The only bill here is a card that/), expect.stringMatching(/^The only bills here are cards that/)]);
  });

  test("the oldest big number is said once it is old, and a small or a fresh one is not", () => {
    const old = (over: Partial<Bill>) => topOf(all({ in: [pay], bills: [bill({ t: "Made-up rent", amount: 400, seen: "2026-09-20", ...over })] }), today).old;
    expect(old({})).toBe("Made-up rent is a big part of this, and was last seen Sep 20, 2026.");
    expect(old({ sure: "guess" })).toBe("Made-up rent is a big part of this, and is a guess from Sep 20, 2026.");
    expect([old({ amount: 20 }), old({ seen: "2026-12-01" }), old({ per: "year", amount: 4800 })]).toEqual([null, null, null]);
  });

  test("a bill's next day is counted on from its paper, and keeps the month's last day", () => {
    expect(nextDue(bill({ next: "2026-10-31", day: 31 }), "2027-02-02")).toBe("2027-02-28");
    expect(nextDue(bill({ next: "2026-10-31", day: 31 }), "2027-03-01")).toBe("2027-03-31");
    expect(nextDue(bill({ next: "2026-11-10", per: "quarter" }), today)).toBe("2027-02-10");
    expect(nextDue(bill({ next: today }), today)).toBe(today);
    expect(nextDue(bill({}), today)).toBeNull();
    // February's 31st fell on March 1, and March has one of its own; January's 1st was taken on December 30.
    expect([0, 1, 2].map((n) => nextDue(bill({ next: "2027-03-01", day: 31 }), today, n))).toEqual(["2027-03-01", "2027-03-31", "2027-04-30"]);
    expect([0, 1].map((n) => nextDue(bill({ next: "2026-12-30", day: 1 }), "2026-12-30", n))).toEqual(["2026-12-30", "2027-02-01"]);
  });

  test("a monthly bill with only its day is counted on from it, and one with no day at all is told by number", () => {
    expect([0, 1].map((n) => nextDue(bill({ day: 3 }), today, n))).toEqual(["2027-02-03", "2027-03-03"]);
    expect(nextDue(bill({ day: 31 }), "2027-02-02")).toBe("2027-02-28");
    const yearly = bill({ t: "Yearly", per: "year", day: 9 });
    expect(nextDue(yearly, today)).toBeNull();
    expect(groupsOf(all({ bills: [yearly] }), today)[0]!.rows[0]!.facts).toContain("Leaves around day 9, but no paper here says which month.");
    const m = all({ bills: [bill({ day: 3 }), yearly, bill({ t: "None" }), bill({ t: "Named" }), bill({ t: "Was named" })], coming: [{ t: "N", amount: 30, on: "2027-01-08", of: "Named", turn: "2027-01" }, { t: "W", amount: 30, on: "2027-01-02", of: "Was named", turn: "2027-01" }] });
    expect(dayless(m, today)).toBe(3);
  });

  test("kinds go biggest first with the farm apart, a yearly bill is shown as such, and small subscriptions fold", () => {
    const g = groupsOf(money, today);
    expect(g.map((x) => x.id).at(-1)).toBe("farm");
    expect(g.slice(0, -1).map((x) => x.v)).toEqual(g.slice(0, -1).map((x) => x.v).sort((x, y) => y - x));
    const cover = g.find((x) => x.id === "insurance")!;
    expect(cover.v).toBe(180);
    expect(cover.rows.map((r) => r.line)).toEqual(["$600 every six months", "$960 a year"]);
    const subs = g.find((x) => x.id === "subscriptions")!;
    expect([subs.rows.map((r) => r.name), subs.small!.name, subs.small!.line]).toEqual([["Sample films"], "3 small ones", "$18 a month"]);
    expect(g.find((x) => x.id === "home")!.rows.some((r) => r.name.includes("hay"))).toBe(false);
  });

  test("a guess says so, by its amount and in words", () => {
    const [row] = groupsOf(all({ bills: [bill({ sure: "guess" })] }), today)[0]!.rows;
    expect([row!.line, row!.facts.at(-1)]).toEqual(["about $30 a month", "Nobody has seen this on a paper. It is a guess from Dec 20, 2026."]);
  });

  test("coming: 45 days, today counts, the past never, and nothing twice", () => {
    const m = all({
      bills: [bill({ t: "Monthly", next: "2026-12-07", amount: 10 }), bill({ t: "Cover", per: "half", next: "2027-01-20", amount: 600 }), bill({ t: "Same", next: "2027-01-12", amount: 75 }), bill({ t: "Dayless" }), bill({ t: "Today", next: today, amount: 5 }), bill({ t: "Paid early", per: "year", next: "2027-01-10", amount: 90 }), bill({ t: "Early too", next: "2027-01-08", day: 8, amount: 20 })],
      coming: [{ t: "Cover, the new amount", amount: 620, on: "2027-01-22", of: "Cover", turn: "2027-01-20" }, { t: "The same one", amount: 75, on: "2027-01-12", of: "Same", turn: "2027-01-12" }, { t: "Gone", amount: 40, on: "2027-01-04", own: true }, { t: "Far", amount: 40, on: "2027-02-19", own: true }, { t: "Last", amount: 40, on: "2027-02-18", own: true, holds: true }, { t: "Paid", amount: 90, on: "2027-01-03", of: "Paid early", turn: "2027-01-10" }, { t: "Paid too", amount: 20, on: "2027-01-03", of: "Early too", turn: "2027-01-08" }],
    });
    expect([moneyProblem(m), unplaced(m)]).toEqual([null, []]);
    expect(comingOf(m, today).map((c) => [c.day, c.name])).toEqual([["2027-01-05", "Today"], ["2027-01-07", "Monthly"], ["2027-01-12", "The same one"], ["2027-01-22", "Cover, the new amount"], ["2027-02-05", "Today"], ["2027-02-07", "Monthly"], ["2027-02-08", "Early too"], ["2027-02-12", "Same"], ["2027-02-18", "Last"]]);
    expect(weeksOf(comingOf(m, today), today).map((w) => w.rows.length).reduce((s, n) => s + n)).toBe(9);
  });

  test("when a debt ends: the file's word, or about, and only with its balance, rate and payment", () => {
    expect(endOf(debt({ ends: "2030-04" }), today)).toBe("It will be paid off in April 2030.");
    expect(endOf(debt({ ends: "2027-01" }), today)).toBe("It will be paid off in January 2027.");
    expect(endOf(debt({ rate: 0, pays: 100 }), today)).toBe("At this rate it is paid off about October 2027.");
    expect(endOf(debt({ rate: 12, pays: 100 }), today)).toBe("At this rate it is paid off about November 2027.");
    // No rate, no payment, a payment its interest eats or that holds more than the loan, or a guessed balance: nothing is said.
    expect([endOf(debt({ pays: 100 }), today), endOf(debt({ rate: 5 }), today), endOf(debt({ rate: 24, pays: 20 }), today), endOf(debt({ rate: 5, pays: 100, more: true }), today), endOf(debt({ rate: 5, pays: 100, sure: "guess" }), today)]).toEqual([null, null, null, null, null]);
    expect(oweOf(all({ owed: [debt({ rate: 5, pays: 100, more: true })] }), today)[0]!.facts[0]).toBe("You pay $100 a month, and some of it isn't for the loan.");
  });

  test("a debt says its day, how old that is, a guess, and which way it goes", () => {
    const [a, b, c] = oweOf(all({ owed: [debt({ history: [{ on: "2026-09-20", balance: 1300 }, { on: "2026-12-20", balance: 1000 }] }), debt({ t: "B", balance: 900, on: "2026-10-01" }), debt({ t: "C", balance: 800, sure: "guess" })] }), today);
    expect([a!.when, a!.trend]).toEqual(["On Dec 20, 2026", "Down $300 since Sep 20, 2026."]);
    expect(b!.when).toBe("On Oct 1, 2026, about 3 months ago, so it has likely changed");
    expect([c!.line, c!.when, c!.trend]).toEqual(["about $800", "A guess from Dec 20, 2026", null]);
    expect(owedLine(all({ owed: [a!.d, b!.d, c!.d] }), today)).toBe("About $2,700 in all, $800 of it a guess. The oldest balance is from Oct 1, 2026.");
    expect(owedLine(all({ owed: [a!.d, { ...b!.d, sure: "worked" }] }), today)).toBe("About $1,900 in all, $900 of it worked out. The oldest balance is from Oct 1, 2026.");
    expect(owedLine(all({ owed: [a!.d, { ...b!.d, sure: "worked" }, c!.d] }), today)).toBe("About $2,700 in all, $800 of it a guess, $900 of it worked out. The oldest balance is from Oct 1, 2026.");
    expect(owedLine(all({ owed: [a!.d] }), today)).toBe("$1,000 in all. All from Dec 20, 2026.");
  });

  test("which way a debt goes is from the paper before, about when worked out, and never of a guess or to $0", () => {
    const at = (balance: number, before: number, over: Partial<Debt> = {}) => oweOf(all({ owed: [debt({ balance, history: [{ on: "2026-11-20", balance: before }, { on: "2026-12-20", balance }], ...over })] }), today)[0]!.trend;
    expect([at(1000, 900), at(1000, 1200), at(1000, 1200, { sure: "worked" }), at(1000, 1200, { sure: "guess" })]).toEqual(["Up $100 since Nov 20, 2026.", "Down $200 since Nov 20, 2026.", "Down about $200 since Nov 20, 2026.", null]);
    expect([at(1000, 1000), at(1000, 1000.3), at(1000, 999.2), at(1000, 1000, { sure: "worked" })]).toEqual(["The same as on Nov 20, 2026.", "About the same as on Nov 20, 2026.", "About the same as on Nov 20, 2026.", "About the same as on Nov 20, 2026."]);
    expect(at(1000, 0, { history: [{ on: "2026-12-20", balance: 1000 }] })).toBeNull();
  });

  test("with more days than two, its words say they are of the last step alone", () => {
    const at = (before: number) => oweOf(all({ owed: [debt({ history: [{ on: "2026-08-20", balance: 5000 }, { on: "2026-11-20", balance: before }, { on: "2026-12-20", balance: 1000 }] })] }), today)[0]!.trend;
    expect([at(1200), at(1000)]).toEqual(["Down $200 since Nov 20, 2026, the balance before this one.", "The same as on Nov 20, 2026, the balance before this one."]);
  });

  test("the total's words add up as they are read, and no guess is $0 or the whole when it isn't", () => {
    const said = (...list: [Debt["sure"], number][]) => owedLine(all({ owed: list.map(([sure, balance]) => debt({ sure, balance })) }), today).split(". All from")[0];
    expect(said(["seen", 1000], ["guess", 0.4])).toBe("About $1,000 in all, with a guess in it");
    expect(said(["seen", 1000], ["guess", 0], ["worked", 0])).toBe("About $1,000 in all, with a guess in it, with a worked number in it");
    expect(said(["guess", 1000], ["worked", 0.4])).toBe("About $1,000 in all, nearly all of it a guess, with a worked number in it");
    expect(said(["guess", 0.4], ["worked", 1000])).toBe("About $1,000 in all, with a guess in it, nearly all of it worked out");
    expect(said(["guess", 1000])).toBe("About $1,000 in all, all of it a guess");
    expect(said(["worked", 1000], ["seen", 0])).toBe("About $1,000 in all, all of it worked out");
    expect(said(["guess", 800.5], ["worked", 199.5])).toBe("About $1,000 in all, $801 of it a guess, $199 of it worked out");
    expect(said(["guess", 100.4], ["worked", 100.4])).toBe("About $201 in all, $100 of it a guess, $101 of it worked out");
    expect(said(["guess", 0])).toBe("About $0 in all, with a guess in it");
  });

  test("a debt paid off says that and no more of paying, and two of one name are told apart", () => {
    const paid = oweOf(all({ owed: [debt({ balance: 0, on: "2026-06-20", rate: 5, pays: 100, ends: "2029-01" }), debt({ t: "B", balance: 0, sure: "guess" }), debt({ t: "C", balance: 0, sure: "worked" }), debt({ t: "D", balance: 0.3, sure: "worked" })] }), today);
    // Only a paper that shows $0 says it is paid off. What is old says its age, at $0 too.
    expect(paid.map((o) => [o.line, o.when, o.facts])).toEqual([["about $0.30", "Worked out for Dec 20, 2026", []], ["Paid off", "On Jun 20, 2026, about 7 months ago, so check it is still $0", []], ["Likely paid off", "A guess from Dec 20, 2026", []], ["Likely paid off", "Worked out for Dec 20, 2026", []]]);
    const two = all({ owed: [debt({}), debt({ balance: 3000 }), debt({ t: "B", balance: 2000 })] });
    expect(moneyProblem(two)).toBeNull();
    expect(oweOf(two, today).map((o) => [o.name, o.line, o.facts])).toEqual([["Made-up loan, 2 of 2", "$3,000", ["2 debts here share this name."]], ["B", "$2,000", []], ["Made-up loan, 1 of 2", "$1,000", ["2 debts here share this name."]]]);
    // The number is the debt's own: it keeps it when the balances change places.
    expect(oweOf({ ...two, owed: two.owed.map((d, i) => ({ ...d, balance: [4000, 3000, 2000][i]! })) }, today).map((o) => [o.name, o.d.balance])).toEqual([["Made-up loan, 1 of 2", 4000], ["Made-up loan, 2 of 2", 3000], ["B", 2000]]);
    expect(owedLine(two, today)).toMatch(/^\$6,000 in all\./);
  });

  // The one rule (shared/money.ts), over a year of days and through a leap February: whatever day it is looked at, each turn of a
  // bill is there once, as itself or as its charge on the charge's own day, and the bill's words name the same next day.
  test.each([["month", 5, 1, 0], ["month", 31, 1, 0], ["month", 30, 1, 0], ["month", 29, 1, 0], ["month", 1, 1, 0], ["quarter", 30, 3, 0], ["half", 12, 6, 0], ["year", 12, 12, 0], ["month", 12, 1, 2], ["month", 1, 1, -2], ["year", 31, 12, 3]] as const)("each %s of a bill of day %i is there once all year, its charge early, late or not there (every %i months, the next one moved by %i)", (per, day, step, moved) => {
    const turns = Array.from({ length: Math.max(3, 24 / step) }, (_, i) => {
      const last = new Date(Date.UTC(2027, 6 + i * step + 1, 0));
      return new Date(Math.min(Date.UTC(2027, 6 + i * step, day), last.getTime())).toISOString().slice(0, 10);
    }).map((t, i) => (i ? t : plusDays(t, moved)));
    const off = [3, null, -14, 14, 0, null, -1, 13, 7, -7, -3, null];
    const wrong: unknown[] = [];
    for (let shift = 0; shift < off.length; shift++) {
      const charged = turns.map((t, i) => ({ t, by: off[(i + shift) % off.length]! })).map(({ t, by }) => ({ t, on: by === null ? null : plusDays(t, by) }));
      // Last first in the file: its order says nothing.
      const m = all({ bills: [bill({ t: "A", per, day, next: turns[0]!, amount: 30 })], coming: charged.flatMap(({ t, on }) => (on ? [{ t: `Charge for ${t}`, amount: 31, on, of: "A", turn: t }] : [])).reverse() });
      expect([moneyProblem(m), unplaced(m)]).toEqual([null, []]);
      for (let n = 0; n < 365; n++) {
        const now = plusDays("2027-07-01", n), want = charged.map(({ t, on }) => [on ?? t, on ? `Charge for ${t}` : "A"]).filter(([d]) => d! >= now).sort(([x], [y]) => x!.localeCompare(y!));
        const got = comingOf(m, now).map((c) => [c.day, c.name]), last = plusDays(now, 44);
        const same = JSON.stringify(got.sort()) === JSON.stringify(want.filter(([d]) => d! <= last).sort()) && groupsOf(m, now)[0]!.rows[0]!.facts.some((f) => f.startsWith(`Next on ${longDay(want[0]![0]!)}`)) && dayless(m, now) === 0;
        if (!same) wrong.push([shift, now, got, want]);
      }
    }
    expect(wrong.slice(0, 2)).toEqual([]);
  });
  test("a charge written twice with only its turn changed: neither is taken, and the later turn is still due", () => {
    const at = "2027-02-20", row = { t: "Made-up charge", amount: 30, on: "2027-02-24", of: "A", turn: "2027-02-10" };
    const m = all({ at, bills: [bill({ t: "A", day: 10 })], coming: [row, { ...row, turn: "2027-03-10" }] });
    expect(unplaced(m).map((w) => w.slice(0, 13))).toEqual(["coming[0]: t:", "coming[1]: t:"]);
    expect(comingOf(knownMoney(m), at).map((c) => [c.day, c.name])).toEqual([["2027-03-10", "A"]]);
  });
  // Two bills of one amount, every turn with its charge, and a writer who gets some wrong: another bill's name, no turn, a turn that
  // is none, one charge twice. Some turns stand up to five days off, as their paper gives them. What is right is taken, and a turn whose charge is left out is its bill again, never missing or twice.
  test("whatever a charge gets wrong, each turn of two like bills is there once, as its charge or as the bill", () => {
    let seed = 1110;
    const roll = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
    const wrong: unknown[] = [], took = { all: 0, some: 0 }, months = [["2027-12", 31], ["2028-01", 31], ["2028-02", 29], ["2028-03", 31], ["2028-04", 30]] as const;
    for (let n = 0; n < 3000; n++) {
      // Every third file has a bill whose next was moved off a weekend.
      const days = [1 + roll(31), 1 + roll(31)], moved = [roll(3) ? 0 : 2, 0], due = (i: number, k: number) => plusDays(`${months[k]![0]}-${String(Math.min(days[i]!, months[k]![1])).padStart(2, "0")}`, k ? 0 : moved[i]!);
      if (days[0] === days[1]) continue;
      const bills = ["A", "B"].map((t, i) => bill({ t, day: days[i]!, ...((moved[i] || roll(2)) && { next: due(i, 0) }) }));
      const real = [0, 1].flatMap((i) => months.map((_, k) => ({ t: `${"AB"[i]}${k}`, amount: 30, on: plusDays(due(i, k), roll(15) - 7), of: "AB"[i]!, turn: plusDays(due(i, k), roll(3) ? 0 : roll(11) - 5) }))).filter(() => roll(4));
      const coming = real.flatMap((c): Money["coming"] => {
        const other = c.of === "A" ? "B" : "A", bad = roll(24);
        if (bad === 0 && !["2027-11", ...months.map(([mo]) => mo), "2028-05"].some((mo, k) => Math.abs(daysTo(k % 6 ? due("AB".indexOf(other), k - 1) : plusDays(`${mo}-01`, Math.min(days["AB".indexOf(other)]!, k ? 31 : 30) - 1), c.turn)) <= 5)) return [{ ...c, of: other }];
        return bad === 1 ? [{ ...c, turn: undefined }] : bad === 2 ? [{ ...c, turn: plusDays(due("AB".indexOf(c.of), Number(c.t[1])), 8) }] : bad === 3 ? [c, { ...c, t: `${c.t} again`, amount: 31 }] : [c];
      }).map((c) => [roll(1000), c] as const).sort((x, y) => x[0] - y[0]).map(([, c]) => c);
      const right = coming.filter((c) => real.includes(c as never) && !coming.some((o) => o !== c && o.t.startsWith(c.t)));
      const m = all({ bills, coming });
      if (moneyProblem(m)) wrong.push(["refused whole", m]);
      const got = knownMoney(m);
      took[got.unplaced ? "some" : "all"]++;
      if ((got.unplaced ?? 0) !== coming.length - right.length) wrong.push(["count", got.unplaced, coming, bills]);
      for (const now of ["2027-12-31", "2028-02-10"]) {
        const last = plusDays(now, 44), shows = comingOf(got, now).map((c) => `${c.day} ${c.name}`).sort();
        const want = [0, 1].flatMap((i) => months.map((_, k) => { const c = right.find((x) => x.t === `${"AB"[i]}${k}`); return [c?.on ?? due(i, k), c?.t ?? "AB"[i]!] as const; })).filter(([d]) => d >= now && d <= last).map((x) => x.join(" ")).sort();
        if (JSON.stringify(shows) !== JSON.stringify(want)) wrong.push([now, shows, want, coming, bills]);
      }
    }
    expect(wrong.slice(0, 1)).toEqual([]);
    expect(Math.min(...Object.values(took))).toBeGreaterThan(100);
  });
  test("a turn paid in parts is its parts, each on its day, and the bill is next due the turn after", () => {
    const m = all({ bills: [bill({ t: "A", day: 9 })], coming: [{ t: "First half", amount: 15, on: "2027-01-08", of: "A", turn: "2027-01-09", part: true }, { t: "Second half", amount: 15, on: "2027-01-20", of: "A", turn: "2027-01-09", part: true }] });
    expect([unplaced(m), comingOf(m, today).map((c) => [c.day, c.name])]).toEqual([[], [["2027-01-08", "First half"], ["2027-01-20", "Second half"], ["2027-02-09", "A"]]]);
    expect(groupsOf(m, "2027-01-21")[0]!.rows[0]!.facts).toContain(`Next on ${longDay("2027-02-09")}.`);
  });
  test("a bill no paper gives a day is next on its charge's day", () => {
    const m = all({ bills: [bill({ t: "A", per: "year" })], coming: [{ t: "N", amount: 30, on: "2027-01-08", of: "A", turn: "2027-01" }] });
    expect(groupsOf(m, today)[0]!.rows[0]!.facts).toContain(`Next on ${longDay("2027-01-08")}.`);
  });
});

const tree = (page: "part" | "house") => (
  <SafeAreaProvider>
    <ToastProvider>
      <SheetProvider>{page === "part" ? <Part /> : <HousePage />}</SheetProvider>
    </ToastProvider>
  </SafeAreaProvider>
);
const listOf = (body: Life) => void (mockList = { state: "open", body, reason: null, offline: false, busy: false, refresh: async () => {} });
const show = (page: "part" | "house" = "part", body: Life = life) => (listOf(body), render(tree(page)));
const open = () => act(async () => void (await unlock(async () => true)));
const tap = (id: string) => act(() => void fireEvent.click(screen.getByTestId(id)));
const text = (id: string) => screen.getByTestId(id).textContent!;
beforeEach(() => void (mockPush.mockClear(), (mockWide = false)));
afterEach(() => (cleanup(), act(shut)));

describe("the page", () => {
  test("top to bottom: the month, what leaves, what is coming, what he owes, his choices, what is missing", async () => {
    await open();
    show();
    const order = ["month", "leaves", "coming", "owed", "todo", "part-note", "not-seen"].map((id) => screen.getByTestId(id));
    for (let i = 1; i < order.length; i++) expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("month-bar").getAttribute("aria-label")).toBe(text("month-said"));
    expect(text("month")).toContain("It isn't money left over.");
    // The title is about money, and no sentence stands twice.
    expect(text("finding")).toMatch(/^Bills take about \d+% of your pay$/);
    expect(screen.queryByTestId("finding-sub")).toBeNull();
    expect(text("part").split(text("month-said"))).toHaveLength(2);
    expect(text("todo")).toMatch(/yours/);
    expect(screen.getByTestId("part").textContent).not.toMatch(/free|spare|available/i);
    expect(text("month")).toContain("A new amount may start next month.");
  });

  test("what his money brings and his other days ahead are two lists with two names, and no block's name stands twice", async () => {
    await open();
    show("part", { ...life, duties: [...life.duties, { a: "money", t: "A made-up yearly form", how: "once a year", day: "01-11" }] });
    expect(text("soon")).toBe("Also in the next two weeksA made-up yearly formBy Monday");
    expect(text("coming")).not.toContain("yearly form");
    const ids = [...screen.getByTestId("part").querySelectorAll("[data-testid]")].map((e) => e.getAttribute("data-testid")!).filter((id) => /^(month|leaves|coming|soon|owed|choose|dated|costs)$/.test(id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("a kind opens to its bills and a bill to its facts, in place", async () => {
    await open();
    show();
    expect(screen.queryByTestId("bill-home-0")).toBeNull();
    tap("open-home");
    expect(screen.getByTestId("open-home").getAttribute("aria-expanded")).toBe("true");
    tap("bill-home-0");
    expect(text("facts-home-0")).toMatch(/^Next on .*Last seen Oct 7, 2026\.Taxes are in it\.$/);
    tap("open-subscriptions");
    expect(screen.queryByTestId("bill-home-0")).toBeNull();
    tap("small");
    tap("bill-small-0");
    expect(text("facts-small-0")).toContain("Last seen");
    expect(mockPush).not.toHaveBeenCalled();
  });

  test("a guess is drawn apart from what was seen, in the month, in its kind and on its day", async () => {
    await open();
    show();
    const look = (id: string) => getComputedStyle(screen.getByTestId(id)).borderTopStyle;
    expect([look("part-guess"), look("guess-utilities"), look("day-8-guess")]).toEqual(["dashed", "dashed", "dashed"]);
    for (const id of ["part-bills", "day-4-seen"]) expect(look(id)).not.toBe("dashed");
    // Both have a broken edge: a guess is filled, what no paper shows is empty.
    const fill = (id: string) => getComputedStyle(screen.getByTestId(id)).backgroundColor;
    expect(fill("part-rest")).toMatch(/transparent|, 0(\.0+)?\)$/);
    expect(fill("part-guess")).not.toBe(fill("part-rest"));
    expect(screen.queryByTestId("guess-phones")).toBeNull();
  });

  test("the first week stands open, the others open at a tap, and a line of history only where there are two points", async () => {
    await open();
    show();
    expect(text("charges-0")).toContain("Sample mortgage");
    expect(screen.queryByTestId("charges-2")).toBeNull();
    tap("week-2");
    expect(text("charges-2")).toContain("Other bills here are paid with this card");
    expect(text("charges-0")).toBeTruthy();
    expect(screen.getAllByTestId("trace")).toHaveLength(2);
    tap("open-missing");
    expect(within(screen.getByTestId("missing-list")).getByText("No paper shows what groceries cost.")).toBeTruthy();
  });

  test("a debt's line is flat when all of it moved less than a dollar, and not when it moved more", async () => {
    await open();
    const path = (before: number) => {
      cleanup();
      show("part", { ...life, money: all({ owed: [debt({ history: [{ on: "2026-11-20", balance: before }, { on: "2026-12-20", balance: 1000 }] })] }) });
      return new Set(screen.getByTestId("trace").innerHTML.match(/cy="[^"]*"/g)).size;
    };
    expect([path(1000.99), path(999.01), path(1001)]).toEqual([1, 1, 2]);
  });

  test("wide, it stands in two columns and says the same", async () => {
    await open();
    show();
    const said = text("money");
    cleanup();
    mockWide = true;
    show();
    expect(text("money")).toBe(said);
    expect(getComputedStyle(screen.getByTestId("money-two")).flexDirection).toBe("row");
  });

  test("it only shows: nothing on it pays, moves or changes", async () => {
    await open();
    show();
    for (const b of within(screen.getByTestId("money")).getAllByRole("button")) expect(b.getAttribute("aria-expanded")).toMatch(/true|false/);
  });

  test("a list with no money, as an older home sends, draws the page as it was", async () => {
    await open();
    const { money: _, ...rest } = life;
    show("part", rest);
    expect(["money", "not-seen", "locked-sums", "money-off"].map((id) => screen.queryByTestId(id))).toEqual([null, null, null, null]);
    expect(text("finding")).toMatch(/^Money: /);
    expect(text("part-note")).toBeTruthy();
  });

  test("money that can't be used is said once it is open, and shut it is only locked", async () => {
    const { money: _, ...rest } = life;
    show("part", { ...rest, moneyOff: true });
    expect(screen.queryByTestId("money-off")).toBeNull();
    // Shut, it names no part of it, as there may be none.
    expect(text("locked-sums")).toContain("What your papers say about your money is locked");
    await open();
    expect(text("money-off")).toContain("couldn't be used");
    expect(text("part-note")).toBeTruthy();
    cleanup();
    show("house", { ...rest, moneyOff: true });
    expect(text("money-first")).toContain("couldn't be used");
    act(shut);
    expect(screen.queryByTestId("money-off")).toBeNull();
  });

  test("the strip of boxes stands only over four things or more", async () => {
    await open();
    const some = life.things.find((t) => t.a === "money")!;
    const of = (n: number) => ({ ...life, things: Array.from({ length: n }, (_, i) => ({ ...some, k: `made-${i}`, t: `Made-up ${i}` })) });
    show("part", of(3));
    expect(screen.queryByTestId("when")).toBeNull();
    cleanup();
    // Wide, his things then take the left, which the strip would have had.
    mockWide = true;
    show("part", of(3));
    expect(screen.getByTestId("dated").compareDocumentPosition(screen.getByTestId("part-note")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();
    mockWide = false;
    show("part", of(4));
    expect(screen.getByTestId("when")).toBeTruthy();
  });

  test("a bill that is open stays the one open when a newer list puts another in its place", async () => {
    await open();
    const two = [bill({ t: "First", amount: 50 }), bill({ t: "Second", amount: 40 })];
    const page = show("part", { ...life, money: all({ bills: two }) });
    tap("open-other");
    tap("bill-other-0");
    listOf({ ...life, money: all({ bills: [bill({ t: "New", amount: 90 }), ...two] }) });
    page.rerender(tree("part"));
    expect([0, 1].map((i) => !!screen.queryByTestId(`facts-other-${i}`))).toEqual([false, true]);
  });

  test("with a little of it, it says what there is", async () => {
    await open();
    show("part", { ...life, money: all({ bills: [bill({})] }) });
    expect(text("month-said")).toContain("No paper here shows your pay.");
    expect(text("dayless")).toBe("One bill isn't in this, since no paper shows when it is next due.");
    expect(text("coming")).toContain("No paper here names a charge in the next 45 days.");
    expect(screen.queryByTestId("owed")).toBeNull();
    cleanup();
    show("part", { ...life, money: all({ bills: [bill({ kind: "debt", holds: true })] }) });
    expect(text("open-debt")).toBe("Loans and cardsCounted in the bills paid on it");
    cleanup();
    show("part", { ...life, money: all({ in: [pay] }) });
    expect(["leaves", "month-bar", "part-rest"].map((id) => screen.queryByTestId(id))).toEqual([null, null, null]);
  });

  test("charges that can't be placed are counted under Coming, and nothing else of his money goes with them", async () => {
    await open();
    expect([screen.queryByTestId("unplaced")]).toEqual([null]);
    const odd = (n: number) => knownMoney(all({ bills: [bill({ t: "A", next: "2027-01-09" })], coming: Array.from({ length: n }, (_, i) => ({ t: `Odd ${i}`, amount: 30, on: "2027-01-08", of: "A" })) }));
    show("part", { ...life, money: odd(1) });
    expect(text("unplaced")).toBe("One charge can't be placed, so it isn't in this. If it paid a bill, that bill may still show here as due.");
    expect([text("charges-0").includes("Odd"), text("charges-0").includes("Sat Jan 9A$30")]).toEqual([false, true]);
    cleanup();
    show("part", { ...life, money: odd(2) });
    expect(text("unplaced")).toBe("2 charges can't be placed, so they aren't in this. A bill one of them paid may still show here as due.");
  });

  test("a card other bills are paid on is in the list and in no bar, and never the biggest", async () => {
    await open();
    const card = bill({ t: "Card", amount: 900, kind: "debt", next: "2027-01-09", holds: true });
    show("part", { ...life, money: all({ bills: [card, bill({ t: "Small", next: "2027-01-09" })] }) });
    expect(text("coming-said")).toContain("is Small, $30,");
    expect(text("charges-0")).toContain("Card");
    expect(screen.queryByTestId("day-4-holds")).toBeNull();
    expect(screen.getByTestId("day-4-seen").style.height).toBe("68px");
    cleanup();
    show("part", { ...life, money: all({ bills: [card] }) });
    expect(screen.queryByTestId("coming-said")).toBeNull();
    expect(text("charges-0")).toContain("Card");
  });
});

describe("behind the lock", () => {
  // Every name, note and number of it, in every way the page could tell it.
  const words = [...money.in, ...money.bills, ...money.owed, ...money.coming].flatMap((x) => [x.t, ...("note" in x && x.note ? [x.note] : [])]).concat(money.missing);
  const told = () => [document.documentElement.outerHTML, document.title, location.href].join("\n");
  test.each(["part", "house"] as const)("no name, amount or count of it is on the %s page, and it goes when the lock shuts", async (page) => {
    const log = (["log", "warn", "error", "info"] as const).map((k) => jest.spyOn(console, k).mockImplementation(() => {}));
    show(page);
    const none = () => {
      for (const w of words) expect(told()).not.toContain(w);
      expect(told()).not.toMatch(/\$\s?\d|% of your pay/);
      expect(["money", "month-bar", "not-seen"].map((id) => screen.queryByTestId(id))).toEqual([null, null, null]);
    };
    none();
    // One lock to tap for all of it, not one for each part.
    expect(screen.queryAllByTestId("locked-sums")).toHaveLength(page === "part" ? 1 : 0);
    await open();
    expect(screen.getByTestId("month-bar")).toBeTruthy();
    act(shut);
    none();
    expect(log.flatMap((s) => s.mock.calls).join(" ")).not.toMatch(/Sample/);
    log.forEach((s) => s.mockRestore());
  });

  test("Money stands first on Money and home: a bar without an amount, and one way in", async () => {
    await open();
    show("house");
    expect(screen.getByTestId("money-first").compareDocumentPosition(screen.getByTestId("open")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("month-bar").getAttribute("aria-label")).toBe("How much of your pay goes to bills");
    expect(text("house")).not.toMatch(/\$\s?\d/);
    for (const [over, words, bar] of [[{}, "No bills to add up yet", false], [{ in: [pay] }, "No bills to add up yet", false], [{ bills: [bill({})] }, "An ordinary month of bills", true], [{ in: [{ ...pay, amount: 20 }], bills: [bill({})] }, "An ordinary month of bills", true], [{ in: [pay], bills: [bill({})] }, "then the rest of your pay", true]] as const) {
      cleanup();
      show("house", { ...life, money: all(over as Partial<Money>) });
      expect([text("has-money").includes(words), !!screen.queryByTestId("month-bar")]).toEqual([true, bar]);
    }
    tap("has-money");
    expect(mockPush.mock.calls).toEqual([["/part/money"]]);
  });
});
