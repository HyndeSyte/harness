import type { Thing } from "../../shared/life";
import { laid } from "../src/life";
import { bare, costLine, hidden, hiddenDuty, hide, isBlind, isHidden, moneyOf, titled } from "../src/sums";

// Taking amounts out of what is said, and what the list holds on money.
const today = "2027-01-05";
const thing = (t: string, over: Partial<Thing> = {}): Thing => ({ k: `made-up-${t.replace(/\W/g, "")}-0000000000`, t, a: "money", who: "me", when: "week", ...over });
const ones = (...things: Thing[]) => laid({ things }, [], today);

test.each([
  ["Pay $400 by Friday", "Pay [amount] by Friday"],
  ["$1,500 to $2,100 for the shed", "[amount] for the shed"],
  ["$20-35 each", "[amount] each"],
  ["about $1.2k", "about [amount]"],
  ["-$40.50 back", "-[amount] back"],
  ["300 dollars, or USD 40", "[amount], or [amount]"],
  ["£12 and 15 euros", "[amount] and [amount]"],
  ["$3 million", "[amount]"],
])("%s", (said, left) => expect(hide(said)).toBe(left));

// Every way he or Cain may write one: gone from the text, from a title, from an option and from a row's line.
const FORMS = [
  "$20 or 35", "between $20 and 35", "between 20 and $35", "between 20 and 35 dollars", "USD 20-35", "USD 20 to USD 35", "20-35 USD", "400$", "15€", "15,50 €", "40 CAD", "CAD 40", "CAD40", "$-400", "-$400", "$ -400",
  "($400)", "$(400)", "€20–35", "20 or $35", "20/35 euros", "$20/35", "$7, 8 or 9", "7, 8 or 9 dollars", "$1 500", "1 500 €", "A$40", "CA$40", "$40 CAD", "$20 vs 35", "from $20 up to 35", "$20 or maybe 35",
  "₹900", "$1.2k to 1.5k", "$900 to 1.1k", "$.50", "12 $ 40", "40 USD 20", "$400,000", "$2½ million", "$20 instead of 35", "$20 or 35 a month", "$20 to 35 each", "USD: 40", "£20 & 35", "$20 (was 35)", "$20 or -35", "$20; 35", "$20 now, 35 later",
];
test.each(FORMS)("nothing of %s is left anywhere", (sum) => {
  const [t] = ones(thing(`Hay for ${sum}`, { next: `Send ${sum} to the shop`, mine: `Pay ${sum}`, about: `It was ${sum}, they said.`, choice: { q: `Hay at ${sum}?`, opts: [{ t: `Hay, ${sum}` }, { t: `${sum}`, good: `${sum} by mail` }], lacks: [`Whether ${sum} is right`], why: `It is ${sum}.` } }));
  const all = { ...hidden(t), k: "" };
  expect(JSON.stringify(all).replace(/Choice \d/g, "")).not.toMatch(/[\d$€£₹½]|USD|CAD|euro|dollar/);
  expect(all.t).toMatch(/^Hay/);
  expect(bare(sum)).toBeNull();
  expect(hidden(t).choice!.opts.map((o) => o.t)).toEqual([expect.stringMatching(/^Hay/), "Choice 2"]);
});
test.each([
  ["Pay $400 to 2 vendors", "Pay [amount] to 2 vendors", "Pay to 2 vendors"],
  ["$400 and 12 bales", "[amount] and 12 bales", "12 bales"],
  ["$40 or 90 minutes", "[amount] or 90 minutes", "90 minutes"],
  ["Pay $400 by 5 PM", "Pay [amount] by 5 PM", "Pay by 5 PM"],
  ["Room 12 $400", "Room 12 [amount]", "Room 12"],
  ["Jan 12 - $400", "Jan 12 - [amount]", "Jan 12"],
  ["$400 or 20% off", "[amount] or 20% off", "20% off"],
  ["$20-35 for 4 people", "[amount] for 4 people", "4 people"],
])("what only stands beside an amount stays: %s", (said, left, title) => expect([hide(said), bare(said)]).toEqual([left, title]));

test("what isn't money is left as it is", () => {
  for (const s of ["3 hours", "Jan 12", "2027-01-08", "Ship Cain 0.28.0?", "4 to 6 weeks", "500 square feet", "Room 12", "$ sign", "20-35 minutes"]) expect(hide(s)).toBe(s);
});

test.each([
  ["Sample plan: $7 or $9", "Sample plan"],
  ["Sample plan ($7/mo, $8/mo or $9/mo)?", "Sample plan?"],
  ["Pay $400 by Friday", "Pay by Friday"],
  ["Pay the $400 bill", "Pay the bill"],
  ["Pay for $400 tires", "Pay for tires"],
  ["An $80 deposit", "A deposit"],
  ["Hay for about $400 from the neighbor", "Hay from the neighbor"],
  ["$1,500 to $2,100 for the shed", "The shed"],
  ["$40 a month - storage", "Storage"],
  ["Storage - $40 a month", "Storage"],
  ["Pay the made-up shop $1,250 today?", "Pay the made-up shop today?"],
  ["Is it done, or not?", "Is it done, or not?"],
  ["$400", null],
  ["$7 or $9?", null],
  ["about $1.2k each", null],
])("a title: %s", (said, left) => expect(bare(said)).toBe(left));

test("a title that is only an amount is called by its next step, then by what kind of thing it is, and no title has a bracket", () => {
  expect([titled("$400", "Send $400 to the shop"), titled("$400", "$20"), titled("$400")]).toEqual(["Send to the shop", "A money choice", "A money choice"]);
  const [t] = ones(thing("$400", { next: "Pay the $400 bill", choice: { q: "$7 or $9?", opts: [{ t: "$7" }, { t: "$9" }], lacks: ["Whether $7 is enough"] } }));
  const h = hidden(t);
  expect([h.t, h.next, h.choice!.q, h.choice!.opts.map((o) => o.t), h.choice!.lacks]).toEqual(["Pay the bill", "Pay the bill", "A money choice", ["Choice 1", "Choice 2"], ["Whether [amount] is enough"]]);
  expect(hiddenDuty({ a: "money", t: "Rent, $900", how: "$900 a month" })).toEqual({ a: "money", t: "Rent", how: "[amount] a month", cut: true });
  expect(isHidden(hiddenDuty({ a: "money", t: "Rent", how: "Monthly" }))).toBe(false);
});

test("a cost goes whole however it is put, a key never changes, and a thing with neither isn't said to be locked", () => {
  const [a, b, c] = ones(
    thing("Bill", { cost: "four hundred or so" }),
    thing("Pick", { about: "It was $90.", choice: { q: "Which?", opts: [{ t: "One", cost: "free" }, { t: "Two for $8" }] } }),
    thing("Plain"),
  );
  const [x, y] = [hidden(a), hidden(b)];
  expect(JSON.stringify(x)).not.toContain("hundred");
  expect([x.k, x.cost, costLine(x)]).toEqual([a.k, "Locked", "Cost: Locked"]);
  expect(y.about).toBe("It was [amount].");
  expect(y.choice!.opts).toEqual([{ t: "One", cost: "Locked" }, { t: "Two" }]);
  expect([a, x, y, hidden(c)].map(isHidden)).toEqual([false, true, true, false]);
  expect([x, y, b, hidden({ ...b, end: "done" })].map(isBlind)).toEqual([false, true, false, false]);
  expect(hidden(c)).toEqual(c);
});

test("money is its open choices, then what has a day, soonest first, then costs elsewhere, and Health's cost is never one", () => {
  const m = moneyOf(
    ones(
      thing("Late bill", { by: "2027-02-01" }),
      thing("Cain's bill", { by: "2027-01-09", who: "cain" }),
      thing("Choose", { by: "2027-01-20", choice: { q: "Which?", opts: [{ t: "A" }, { t: "B" }] } }),
      thing("No day"),
      thing("Done bill", { by: "2027-01-08", end: "done", ended: "2027-01-04" }),
      thing("Aside bill", { by: "2027-01-08", when: "parked" }),
      thing("Shed", { a: "home", cost: "$9" }),
      thing("Free", { a: "home" }),
      thing("Check-up", { a: "health", cost: "$9" }),
    ),
    today,
  );
  expect([m.choose, m.dated, m.costs].map((l) => l.map((t) => t.t))).toEqual([["Choose"], ["Cain's bill", "Late bill"], ["Shed"]]);
});
