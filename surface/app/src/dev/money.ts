// Dev only: made-up money for the sample list (fixture.ts). A debt whose balance is old, one that is a guess, one with no rate; a
// yearly bill the file also names by itself; small subscriptions; a card that holds some of the bills.
import type { Bill, Money } from "../../../shared/money";

export function makeMoney(on: (n: number) => string): Money {
  const bill = (t: string, amount: number, kind: Bill["kind"], n: number | null, over: Partial<Bill> = {}): Bill => ({ t, amount, per: "month", kind, sure: "seen", seen: on(-12), ...(n === null ? {} : { next: on(n), day: Number(on(n).slice(8)) }), ...over });
  return {
    at: on(-1),
    in: [{ t: "Sample pay", amount: 6000, per: "month", seen: on(-9), note: "A new amount may start next month." }],
    bills: [
      bill("Sample mortgage", 1500, "home", 4, { seen: on(-90), note: "Taxes are in it." }), bill("Sample cleaner", 120, "home", null, { sure: "guess" }),
      bill("Sample car loan", 310.55, "debt", 11), bill("Sample card payment", 90, "debt", 19, { sure: "worked", holds: true }),
      bill("Sample power", 140, "utilities", 8, { sure: "guess" }), bill("Sample water", 90, "utilities", 33, { per: "quarter" }), bill("Sample phones", 105, "phones", 15),
      bill("Sample car cover", 600, "insurance", 25, { per: "half" }), bill("Sample house cover", 960, "insurance", 200, { per: "year" }),
      bill("Sample lessons", 80, "kids", 2), bill("Sample films", 22.99, "subscriptions", 6), bill("Sample songs", 10.99, "subscriptions", 9), bill("Sample storage", 2.99, "subscriptions", 17), bill("Sample news", 48, "subscriptions", 40, { per: "year" }),
      bill("Sample hay", 200, "other", 13, { farm: true, sure: "guess" }), bill("Sample fence loan", 75.5, "other", 21, { farm: true }),
    ],
    owed: [
      { t: "Sample mortgage", balance: 182000, on: on(-20), rate: 3.5, pays: 1500, more: true, ends: "2049-06", sure: "seen", history: [{ on: on(-110), balance: 183900 }, { on: on(-50), balance: 182700 }, { on: on(-20), balance: 182000 }] },
      { t: "Sample car loan", balance: 7400, on: on(-15), rate: 5, pays: 310.55, sure: "seen", history: [{ on: on(-75), balance: 7950 }, { on: on(-15), balance: 7400 }] },
      { t: "Sample card", balance: 2100, on: on(-80), pays: 90, sure: "seen" }, { t: "Sample fence loan", balance: 900, on: on(-30), sure: "guess" },
    ],
    coming: [{ t: "Sample car cover, half a year", amount: 612.4, on: on(24), of: "Sample car cover", turn: on(25) }, { t: "Sample card, this month", amount: 260, on: on(19), of: "Sample card payment", turn: on(19), holds: true }],
    missing: ["No paper shows what groceries cost.", "The sample card's rate isn't on its mail."],
  };
}
