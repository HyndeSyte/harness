import type { Thing } from "../../shared/life";
import { laid } from "../src/life";
import { bare, costLine, hidden, hiddenDuty, hide, isHidden, moneyOf, titled } from "../src/sums";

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
  expect(hiddenDuty({ a: "money", t: "Rent, $900", how: "$900 a month" })).toEqual({ a: "money", t: "Rent", how: "[amount] a month" });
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
