import type { DayEvent } from "../../shared/calendar";
import type { Thing } from "../../shared/life";
import type { Matter } from "../../shared/mail";
import { laid } from "../src/life";
import { NO_NAME, bare, costLine, hidden, hiddenDuty, hiddenEvents, hiddenMail, hide, isBlind, isHidden, moneyOf, ofMoney, titled } from "../src/sums";

// Taking amounts out of what is said, and what the list holds on money. Everything here is made up.
const today = "2027-01-05";
const thing = (t: string, over: Partial<Thing> = {}): Thing => ({ k: `made-up-${t.replace(/\W/g, "")}-0000000000`, t, a: "money", who: "me", when: "week", ...over });
const ones = (...things: Thing[]) => laid({ things }, [], today);

const WORDS = "zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\\w+teen|(?:twen|thir|for|four|fif|six|seven|eigh|nine)ty|hundred|thousand|million|dozen|half";
// A digit of any script, a currency's sign, or a number in words.
const LEFT = new RegExp(`[\\p{N}\\p{Sc}]|\\b(?:${WORDS})(?:s|th|ish)?\\b`, "iu");
// Every word of a thing, with what is his page's own ("Choice 2") and the fields that are days or keys left out.
const said = (t: object): string[] =>
  Object.entries(t).flatMap(([key, v]) => (["k", "a", "who", "when", "by", "back", "moved", "on", "end", "ended", "safe"].includes(key) ? [] : typeof v === "string" ? [v] : v && typeof v === "object" ? said(v) : [])).filter((v) => !/^Choice \d$/.test(v));
// The same words in every field that holds words.
const full = (s: string, over: Partial<Thing> = {}): Thing =>
  thing(s, { whom: s, about: s, next: s, mine: s, can: s, cost: s, time: s, ends: s, from: s, choice: { q: s, opts: [{ t: s, cost: s, time: s, crowds: s, good: s, bad: s }, { t: s }], why: s, none: s, lacks: [s] }, ...over });
const clean = (s: string, over?: Partial<Thing>) => {
  const [t] = ones(full(s, over));
  const h = hidden(t);
  expect([s, said(h).filter((v) => LEFT.test(v))]).toEqual([s, []]);
  for (const name of [h.t, h.next!, h.mine!, h.choice!.q, ...h.choice!.opts.map((o) => o.t)]) expect([s, name]).toEqual([s, expect.not.stringMatching(/[[\]()\u0001]|^\W|\s$/)]);
  const d = hiddenDuty({ a: "home", t: s, how: s });
  expect([s, LEFT.test(d.t), LEFT.test(d.how)]).toEqual([s, false, false]);
};

// Every spelling a review found left something, and the ones found before them.
test("nothing is left of any spelling a review named", () => {
  const FORMS = [
    "Price dropped from $400 to 350 yesterday", "$400 to 350 including tax", "Pay $400 or 350 cash", "$20 a month or 200 a year", "$5/mo or 50/yr", "$20 each or 35 for two", "the 400-dollar deposit", "400 US dollars", "400 (USD)", "400 pounds",
    "$1 500.75", "1 500,75 €", "Pay $5 to 10 vendors", "Invoice 1042 ($400)", "Room 12 - $400", "$400 by 7/14", "$400 on 12 Jan", "$1 500 to 2 100", "$20 or 35", "between 20 and $35", "USD 20-35", "20-35 USD", "400$", "15,50 €", "CAD40", "$-400",
    "$(400)", "€20–35", "20/35 euros", "$7, 8 or 9", "A$40", "from $20 up to 35", "₹900", "$1.2k to 1.5k", "$.50", "$2½ million", "$20 (was 35)", "$20; 35", "$20 now, 35 later", "four hundred dollars", "a grand", "twenty-five bucks", "$400 for the twenty-first",
    "one hundred and five dollars", "a couple hundred dollars", "Fourhundred euros", "$400, or three-fifty cash", "half of $400", "$400 by 5 PM", "$1,500 to $2,100", "400 quid", "50 cents", "pay 400", "it costs 400 or so", "400 dólares", "45 loonies", "$4OO even", "①⓪⓪ dollars", "R$ 1.234,56", "1'250 CHF", "$150x3", "nineteen oh five dollars", "$1e3", "forty-two-fifty cash",
  ];
  for (const s of FORMS) clean(s);
});

// Made-up amounts, each spelled many ways, joined by many words.
const { sums, JOINS } = (() => {
  const spell = (n: number, words: string): string[] => {
    const s = String(n);
    const by = (sep: string) => s.replace(/\B(?=(\d{3})+$)/g, sep);
    return [`$${s}`, `$${by(",")}`, `${by(" ")} €`, `£${by(".")},75`, `${s} dollars`, `USD ${s}`, `${s}CAD`, `$${s}.50`, `$${n / 1000}k`, `-$${s}`, `($${s})`, `${words} dollars`, `${words.replace(/[ -]/g, "")} euros`, `$${s}/mo`, `$${s} each`, `${[...s].map((c) => String.fromCharCode(0xff10 + Number(c))).join("")} yen`];
  };
  const plain = (n: number, words: string) => [`${n}`, words, `${n / 1000}k`, `${n}.75`];
  const sums = ([[1, "one"], [18, "eighteen"], [99, "ninety-nine"], [365, "three hundred sixty-five"], [1250, "twelve hundred and fifty"], [40000, "forty thousand"], [2600000, "two million six hundred thousand"]] as const).map(([n, w]) => ({ spelled: spell(n, w), plain: plain(n, w) }));
  const JOINS = [" to ", "-", " – ", " or ", " and ", ", ", "/", " vs ", "; ", " instead of ", ", down from ", ". Last year it was ", " now, then ", " (was ", " by Jan 12, or ", " for the first and ", " plus ", " → ", "\n", " with 3 people at "];
  return { sums, JOINS };
})();
test("no digit and no number word is left of any amount, however it is spelled or joined", () => {
  let tried = 0;
  sums.forEach((a, i) =>
    a.spelled.forEach((x, j) =>
      JOINS.forEach((join, n) => {
        const b = sums[(i + n + 1) % sums.length];
        const y = [...b.plain, ...b.spelled][(j + n) % (b.plain.length + b.spelled.length)];
        const s = n % 2 ? `Hay at ${y}${join}${x}` : `Hay at ${x}${join}${y}`;
        clean(join === " (was " ? `${s})` : s, { a: n % 3 ? "home" : "money" });
        tried++;
      }),
    ),
  );
  expect(tried).toBeGreaterThan(2000);
});

// A date stays, so an amount right after a month must not pass for one. The one that does is a bare 1 to 31 (or 2000 to 2099)
// with nothing beside it to say otherwise: "hay in May 18".
test("an amount right after a month is still gone, unless it is a bare 1 to 31 that nothing beside it gives away", () => {
  const APART = [". Last year it was ", " by Jan 12, or ", " for the first and ", " with 3 people at "]; // the second amount isn't said of the first
  const left = (s: string) => [hide(s, true), bare(s, true) ?? ""].filter((v) => LEFT.test(v));
  let tried = 0;
  const passed = new Set<string>();
  sums.forEach((a, i) =>
    [...a.plain, ...a.spelled].forEach((x, j) => {
      for (const month of ["May", "Jan", "Jan.", "December"])
        for (const end of ["", ".", " each", " a month", "/mo", " or so", " cash", " in cash", " dollars", " US dollars", " (USD)", "k", " k", ".50", ",000", " 000", "%", "+", ".-", " to 35 dollars", "-35 dollars", " to Feb 19 dollars"]) {
          if (end === "k" && /\p{L}$/u.test(x)) continue; // "dollarsk" is nothing
          const s = `Hay in ${month} ${x}${end}`;
          if (/^(?:1|18)$/.test(x) && /^\.?$/.test(end)) passed.add(s);
          else expect([s, left(s)]).toEqual([s, []]);
          tried++;
        }
      JOINS.forEach((join, n) => {
        const { spelled } = sums[(i + n + 1) % sums.length];
        const y = spelled[(j + n) % spelled.length];
        const close = join === " (was " ? ")" : "";
        for (const s of [`Hay in May ${x}${join}${y}${close}`, `Hay in ${y}${join}May ${x}${close}`, `Hay in May ${x}${join}May ${y}${close}`]) {
          if (/^(?:1|18)$/.test(x) && APART.includes(join)) passed.add(s);
          else expect([s, left(s)]).toEqual([s, []]);
          tried++;
        }
      });
    }),
  );
  expect(tried).toBeGreaterThan(15000);
  expect([passed.size, left("Hay in May 18")]).toEqual([40, ["Hay in May 18", "Hay in May 18"]]);
});

test("only a plain date stays", () => {
  const DATES = [
    "Florida trip, Feb 12", "Denied claim from Nov 3", "Cain asks you on Jan 12 about the bill", "Pay the vet by Jan. 12.", "Feb 12 to Feb 19", "Feb 12-Feb 19", "Jan 8 to 12", "Rent for Jan 1–5", "Due January 5th, 2027", "Bill due May 2027", "Paid Nov 3 (Tuesday)", "Feb 3, Feb 10 or Mar 1", "Jan 8-12, 2027: rent",
  ];
  for (const s of DATES) expect([hide(s, true), bare(s, true)]).toEqual([s, s]);
  const NOT = [
    "May 20 or $25", "$25 or May 20", "May 20 to 35 dollars", "Jan 5 k", "Jan 5k", "Jan 5.50", "Jan 5,000", "may 20", "MAY 20", "Sept 5", "Jan 05", "Jan 32", "Jan-5", "Jan  5", "June. 5 left", "Jan 5\u200b00", "Jan 5'000", "May ２０", "May 20²", "May 5½", "~May 20", "$ May 20", "USD: May 20", "dollars for May 20",
    "May 20\n$25", "May 20, 35", "Jan 8, 12", "Jan 12 to 8", "May 20 -25", "May 20-ish", "May 20-a-month", "May 20 New Zealand dollars", "May 20 instead of only $25", "$5 each or May 20", "$5/mo or May 20", "Feb 12 to Feb 19 dollars", "Feb 12, Feb 13 or Feb 14 dollars", "Jan 5, 2027 dollars", "Jan 2027.50", "Jan 5 2027", "Give April 20", "Pay Jan 20", "May 20 and change", "May 20 out of $400", "$400, of which May 20", "May 20 for each", "May 20 and May $25",
  ];
  for (const s of NOT) expect([s, /\p{N}/u.test(hide(s, true) + bare(s, true))]).toEqual([s, false]);
});

test("one line that speaks of money takes the numbers out of all of its thing", () => {
  const cues: Partial<Thing>[] = [{ about: "It was $400." }, { cost: "free, they said" }, { a: "money" }, { choice: { q: "Which?", opts: [{ t: "Card, $400" }, { t: "350 cash" }] } }, { choice: { q: "Which?", opts: [{ t: "A", cost: "a lot" }, { t: "B" }] } }, { from: "an invoice" }, { can: "I would pay it" }];
  for (const cue of cues) {
    const [t] = ones(thing("Call about 350", { a: "home", next: "Send 350", time: "2 days", ...cue }));
    const h = hidden(t);
    expect([cue, said(h).filter((v) => LEFT.test(v))]).toEqual([cue, []]);
    expect([h.t, h.next, h.time]).toEqual(["Call", "Send", "[amount] days"]);
    expect(isHidden(h)).toBe(true);
  }
  // The same numbers with no such line are his own words, untouched.
  const [same] = ones(thing("Call about 350", { a: "home", next: "Send 350", time: "2 days" }));
  expect(hidden(same)).toBe(same);
});

test("a day, a clock and a key from a field of their own stay, and a field nobody has thought of is words", () => {
  const [t] = ones(thing("Bill 400", { by: "2027-01-12", back: "2027-02-01", moved: "2027-01-03", on: "2027-01-02", guess: true }));
  const h = hidden({ ...t, note: "It is $400" } as typeof t);
  expect(h).toEqual({ ...t, t: "Bill", note: "It is [amount]", cut: true });
});

test("words that don't speak of money stay exactly as they are", () => {
  const PLAIN = [
    "3 hours", "Jan 12", "2027-01-08", "Ship Cain 0.28.0?", "4 to 6 weeks", "500 square feet", "Room 12", "20-35 minutes", "Twice a day, at 7 and 5", "Order 40 bales", "Two of the three gates", "The one by the barn", "Ring 555-0100 at 9 AM", "First and second cutting",
    "Half past nine", "Read chapter 12 (pages 40-62)", "Costume party, 5 PM", "Grade 4 recital", "  odd  spacing ", "Rental car, 3 days", "Set it to 68°", "Mix 2:1", "A dozen eggs", "Is it done, or not?", "Scent 5", "Centre 21", "Rough-cut 2x4s",
  ];
  for (const s of PLAIN) {
    expect(ofMoney(s)).toBe(false);
    const [t] = ones({ ...full(s, { a: "farm" }), cost: undefined, choice: { q: s, opts: [{ t: s, good: s }, { t: s }], lacks: [s] } });
    expect(hidden(t)).toBe(t);
    const duty = { a: "farm" as const, t: s, how: s };
    expect(hiddenDuty(duty)).toBe(duty);
    expect([hide(s, false), bare(s, false)]).toEqual([s, s]);
  }
});

test.each([
  ["Pay $400 by Friday", "Pay [amount] by Friday", "Pay by Friday"],
  ["$20-35 each", "[amount] each", null],
  ["-$40.50 back", "[amount] back", "Back"],
  ["300 dollars, or USD 40", "[amount]", null],
  ["$400 to 2 vendors", "[amount] vendors", "Vendors"],
  ["Pay $400 to the vendor by Jan 12 at 5 PM", "Pay [amount] to the vendor by Jan 12 at [amount]", "Pay to the vendor by Jan 12"],
  ["It was $80. 3 people came.", "It was [amount]. [amount] people came.", "It. people came."],
  ["$400 or 20% off", "[amount] off", "Off"],
  ["The one for $400, not the one from last year", "The one for [amount], not the one from last year", "The one, not the one from last year"],
  ["One of them is $9, a one-time fee", "One of them is [amount], a one-time fee", "One of them, a one-time fee"],
  ["400 (USD) for hay", "[amount] for hay", "Hay"],
  ["Hay (about $400)", "Hay (about [amount])", "Hay"],
])("how it reads: %s", (words, left, title) => expect([hide(words, true), bare(words, true)]).toEqual([left, title]));

test.each([
  ["Sample plan: $7 or $9", "Sample plan"],
  ["Sample plan ($7/mo, $8/mo or $9/mo)?", "Sample plan?"],
  ["Pay the $400 deposit", "Pay the deposit"],
  ["Pay the $400", "Pay"],
  ["Pay for $400 tires", "Pay for tires"],
  ["An $80 deposit", "A deposit"],
  ["Hay for about $400 from the neighbor", "Hay from the neighbor"],
  ["$1,500 to $2,100 for the shed", "The shed"],
  ["$40 a month - storage", "Storage"],
  ["Storage - $40 a month", "Storage"],
  ["Pay the made-up shop $1,250 today?", "Pay the made-up shop today?"],
  ["Pay it on the 12th", "Pay it"],
  ["Is it done, or not?", "Is it done, or not?"],
  ["$400", null],
  ["$7 or $9?", null],
  ["about $1.2k each", null],
])("a title: %s", (words, left) => expect(bare(words, true)).toBe(left));

test("a title that is only an amount is called by its next step, then by what kind of thing it is", () => {
  expect([titled("$400", true, "Send $400 to the shop"), titled("$400", true, "$20"), titled("$400", true)]).toEqual(["Send to the shop", "A money choice", "A money choice"]);
  const [t] = ones(thing("$400", { next: "Pay the $400 bill", choice: { q: "$7 or $9?", opts: [{ t: "$7" }, { t: "$9" }], lacks: ["Whether $7 is enough"] } }));
  const h = hidden(t);
  expect([h.t, h.next, h.choice!.q, h.choice!.opts.map((o) => o.t), h.choice!.lacks]).toEqual(["Pay the bill", "Pay the bill", "A money choice", ["Choice 1", "Choice 2"], ["Whether [amount] is enough"]]);
  expect(hiddenDuty({ a: "money", t: "Rent, $900", how: "$900 a month" })).toEqual({ a: "money", t: "Rent", how: "[amount] a month", cut: true });
  expect(isHidden(hiddenDuty({ a: "money", t: "Rent", how: "Monthly" }))).toBe(false);
});

test("a cost goes whole however it is put, a key never changes, and a thing with neither isn't said to be locked", () => {
  const [a, b, c] = ones(
    thing("Bill", { cost: "four hundred or so" }),
    thing("Pick", { about: "It was $90.", choice: { q: "Which?", opts: [{ t: "Card", cost: "free" }, { t: "Cash, $8" }] } }),
    thing("Plain"),
  );
  const [x, y] = [hidden(a), hidden(b)];
  expect(JSON.stringify(x)).not.toContain("hundred");
  expect([x.k, x.cost, costLine(x)]).toEqual([a.k, "Locked", "Cost: Locked"]);
  expect(y.about).toBe("It was [amount].");
  expect(y.choice!.opts).toEqual([{ t: "Card", cost: "Locked" }, { t: "Cash" }]);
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

describe("his calendar and his mail on Today", () => {
  const ev = (k: string, t: string, over: Partial<DayEvent> = {}): DayEvent => ({ k, t, s: "2027-01-05T14:00:00Z", e: "2027-01-05T15:00:00Z", c: "me", ...over });
  const named = (...e: DayEvent[]) => hiddenEvents(e).map((x) => [x.t, x.p]);
  test("an event is one with its place and what it is a drive to; its times and a street stay", () => {
    expect(named(ev("a", "Made-up farrier, 95 cash", { p: "12 Sample Road, Sampleton" }), ev("d", "Drive to farrier 95", { c: "drive", o: "a" }))).toEqual([["Made-up farrier, cash", "12 Sample Road, Sampleton"], ["Drive to farrier", undefined]]);
    expect(named(ev("a", "Stall 4", { p: "Gate 9, bring $40" }), ev("b", "$40"))).toEqual([["Stall", "Gate [amount], bring [amount]"], [NO_NAME, undefined]]);
    const plain = [ev("a", "Stall 4", { p: "Gate 9" }), ev("b", "Class at 5")];
    expect(hiddenEvents(plain)).toEqual(plain);
  });
  test("an email is one with its sender and its subject, and one that costs him to leave speaks of money", () => {
    const m = (what: string, over: Partial<Matter> = {}): Matter => ({ k: "m", what, who: "Sample Shop 24", w: "office", n: "lapses", since: "2027-01-04", ...over });
    const [a, b, c, d] = hiddenMail({ v: 1, made: "2027-01-05T09:00:00Z", tz: "UTC", read: null, stop: null, more: 0, items: [m("Send the 95", { subj: "Your invoice" }), m("Answer about 3 bales", { n: "costs" }), m("95 dollars"), m("Answer about 3 bales")] }).items;
    expect([a, b, c, d].map((x) => [x.what, x.who])).toEqual([["Send", "Sample Shop"], ["Answer about bales", "Sample Shop"], [NO_NAME, "Sample Shop"], ["Answer about 3 bales", "Sample Shop 24"]]);
  });
});
