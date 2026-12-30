// Amounts of money in words he or Cain wrote. Which number is the amount can't be told from its shape, so nothing here
// tries: what speaks of money has every number in it taken out, counts, clocks and all. What doesn't is never touched.
// One thing stays, a plain date (`dates` below).
// Whether it speaks of money is asked of the whole thing, never of one line of it (ofMoney in src/sums.ts).

const NUMBER = new RegExp(
  "^(?!and|ones$)(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|four|fif|six|seven|eigh|nine)t(?:y|ie)" +
    "|hund(?:red|erd|ered|erds)|thousand|thou|mill?ion|billion|trillion|dozen|hal(?:f|ve)|quarter|fiver|tenner|hundo|third|fif|eigh|nin|twelf|and)+(?:s|th|ths|ish|fold|k|something|odd)?$",
  "iu",
);
// What a number of money is counted in. It goes with the number beside it.
const UNIT = /^(?:doll[ae]r|buck|cent|pence|penn(?:y|ie)|euro|pound|quid|grand|rupee|yen|yuan|peso|franc|kron[aeo]r?|zloty|shekel|ringgit|dirham|ruble|bitcoin|sterling|loonie|toonie|d[oó]lare)s?$/iu;
const CODE = /^(?:usd|cad|aud|nzd|eur|gbp|jpy|cny|inr|chf|sek|nok|dkk|mxn|brl|zar|krw|sgd|hkd|twd|pln|czk|huf|ils|thb|php|idr|myr|aed|sar|uah|btc|eth|rs|kr|zł)$|^(?:TRY|RUB|COP)$/iu;
// The other words of money. A number under one of these is hidden, the word itself stays.
const MONEY = /^(?:cash|money|pay(?:s|ing|ments?|able|day|off|out|roll|back|check|pal)?|(?:un|pre|re)?paid|prepay|repay|ow(?:e|es|ed|ing)|pric(?:e|es|ed|ey|ing)|cost(?:s|ing|ly)?|fees?|bill(?:s|ed|ing)?|invoice[sd]?|deposit(?:s|ed)?|refund(?:s|ed|able)?|reimburse(?:d|s|ment)?|rent|loans?|mortgage|tax(?:es)?|salary|wages?|tuition|budget(?:s|ed)?|spen[dt]|spending|savings|worth|quote[sd]?|venmo|zelle|fiver|tenner)$/iu;
const NATION = /^(?:us|american|canadian|australian)$/iu;
const AFTER = /^(?:am|pm|k|m|mm|bn|mil)$/iu; // "400 k", "5 PM"
const JOINER = /^(?:to|or|and|vs|versus|point|through|thru)$/iu;

interface Bit {
  w: string;
  at: number;
  end: number;
  digits: boolean;
  sign: boolean;
}
const bits = (text: string): Bit[] =>
  [...text.matchAll(/\p{N}+|[\p{L}\p{M}]+|\p{Sc}/gu)].map((m) => ({ w: m[0], at: m.index, end: m.index + m[0].length, digits: /^\p{N}/u.test(m[0]), sign: /^\p{Sc}/u.test(m[0]) }));

// A currency's sign or code, or a word that names money.
export const speaksOfMoney = (text: string): boolean => bits(text).some((b) => b.sign || UNIT.test(b.w) || CODE.test(b.w) || MONEY.test(b.w));

const isUnit = (all: Bit[], i: number) => !!all[i] && (UNIT.test(all[i].w) || CODE.test(all[i].w) || (NATION.test(all[i].w) && !!all[i + 1] && UNIT.test(all[i + 1].w)));

const MONTH = /^(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/;
const DAY = /^(?:[1-9]|[12][0-9]|3[01])$/;
const YEAR = /^20[0-9]{2}$/;
// Words that lead from one amount to another, those that offer the other one instead, and those that follow a price.
const LEADS = /^(?:to|or|and|vs|versus|point|through|thru|till|until|instead|of|out|which|down|up|from|was|were|now|then|not|rather|than|plus|minus|less|more|over|under|but|maybe|even|only|just|about)$/iu;
const ELSE = /^(?:or|of|vs|versus|instead|than|was|not|down|up|plus|minus)$/iu;
const PRICED = /^(?:an?|each|ea|per|apiece|every|off|percent|pct|x|times|lakh|crore|mio|mln|fr|lei|even|flat|net|tops|max|extra|total|altogether|monthly|weekly|yearly|ish|odd|some|something)$/iu;
const SUM = /^(?:cash|total|altogether|each|apiece|most|fees|change|thereabouts)$/iu;
// "Give April 20", "Pay Jan 20": who it goes to, as likely as when.
const GIVES = /^(?:pay|pays|paid|paying|owe[sd]?|owing|give|gives|gave|giving|send|sends|sent|lend|lent|tip|tipped|hand|venmo|zelle|charge[sd]?|refund|reimburse)$/iu;
const NAME = /^(?:Jan|April|May|June|August)$/;
const PLAIN_GAP = /^[\s,.;:!?()[\]"'“”‘’…–—-]*$/u;

// The bits that are a date, and so stay where a number would go. What always holds:
// 1. It is a month with a capital, one space, then a day from 1 to 31, or a year 20xx; a day can end a short run ("Jan 8 to
//    12") and have ", 20xx" after it. Digits only, with nothing touching them but st, nd, rd or th.
// 2. Nothing beside it makes it an amount: no number, sign, code or unit next to it on either side or past words that lead
//    from one amount to another, unless that is a date that stays too. One that goes takes those it leads to with it.
// 3. In doubt it goes: "may 20", "Jan. 5.50", "Sept 5", "May 20 each".
// The known limit: an amount of 1 to 31, or 2000 to 2099, written bare right after a month ("hay in May 20") reads as a date.
function dates(text: string, all: Bit[]): Set<number> {
  const gap = (i: number) => text.slice(i < 0 ? 0 : all[i].end, all[i + 1]?.at ?? text.length);
  const is = (r: RegExp, i: number) => !!all[i] && r.test(all[i].w);
  const spans: [number, number][] = [];
  const day = (i: number) => (is(DAY, i) ? (gap(i) === "" && is(/^(?:st|nd|rd|th)$/, i + 1) ? i + 1 : i) : -1);
  for (let i = 0; i < all.length; i++) {
    if (!is(MONTH, i) || !(gap(i) === " " || (gap(i) === ". " && all[i].w.length === 3 && all[i].w !== "May"))) continue;
    let end = is(YEAR, i + 1) ? i + 1 : day(i + 1);
    if (end < 0) continue;
    if (!is(YEAR, i + 1)) {
      const next = /^(?:[-–—]| [-–—] )$/.test(gap(end)) ? end + 1 : is(/^(?:to|through|thru)$/, end + 1) && gap(end) === " " && gap(end + 1) === " " ? end + 2 : -1;
      if (day(next) > 0 && Number(all[next].w) > Number(all[i + 1].w)) end = day(next);
      if (gap(end) === ", " && is(YEAR, end + 1)) end++;
    }
    spans.push([i, end]);
  }
  const amount = (i: number): boolean =>
    !!all[i] && (all[i].digits || all[i].sign || NUMBER.test(all[i].w) || isUnit(all, i) || (i > 0 && (all[i - 1].digits || all[i - 1].sign || NUMBER.test(all[i - 1].w)) && (gap(i - 1) === "" || !PLAIN_GAP.test(gap(i - 1)) || AFTER.test(all[i].w))));
  const ok = ([from, to]: [number, number]): boolean => {
    const before = gap(from - 1);
    const after = gap(to);
    const dated = (i: number) => spans.some(([a, b]) => a <= i && i <= b);
    if (!PLAIN_GAP.test(before) || !PLAIN_GAP.test(after) || !/(?:^|[\s(["“–—-])$/u.test(before) || (/^(?:[.,]\s?)?[-–—]/u.test(after) && !dated(to + 1))) return false;
    if (is(AFTER, to + 1) || is(PRICED, to + 1) || (is(/^or$/i, to + 1) && is(/^(?:so|more|less)$/i, to + 2)) || (is(NAME, from) && is(GIVES, from - 1))) return false;
    for (const way of [1, -1]) {
      const beside = way > 0 ? to + 1 : from - 1;
      let i = beside;
      let other = false;
      for (; is(LEADS, i); i += way) other ||= is(ELSE, i);
      // Past the words that lead on: a number, or a month whose own number isn't a date.
      if (!dated(i) && (amount(i) || (way > 0 && is(MONTH, i) && amount(i + 1)))) return false;
      if (other) for (let n = i; n !== i + 4 * way; n += way) if (amount(n) && !dated(n)) return false;
      // A unit near it with no number of its own.
      for (let n = beside; n !== beside + 3 * way && !(all[n] && (all[n].digits || NUMBER.test(all[n].w))); n += way)
        if (is(SUM, n) || ((isUnit(all, n) || all[n]?.sign) && ![n - 1, n + 1].some((x) => all[x] && !dated(x) && (all[x].digits || NUMBER.test(all[x].w))))) return false;
    }
    return true;
  };
  for (;;) {
    const bad = spans.findIndex((s) => !ok(s));
    if (bad < 0) break;
    spans.splice(bad, 1);
  }
  return new Set(spans.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, n) => a + n)));
}

// The text with every number in it but a date's, and what it is counted in, as `mark`. Neighbours are one mark.
export function without(text: string, mark: string): string {
  const all = bits(text);
  const kept = dates(text, all);
  const gap = (i: number) => text.slice(all[i].end, all[i + 1]?.at ?? text.length); // what stands between this and the next
  const near = (i: number) => /^[^\p{L}\p{N}\n]{0,3}$/u.test(gap(i));
  const unit = (i: number) => isUnit(all, i);
  const word = (i: number) => all[i]?.w.toLowerCase() ?? "";
  const counted = (i: number): boolean => !!all[i] && (all[i].digits || all[i].sign || NUMBER.test(all[i].w));
  const on = all.map((b, i) => {
    if (kept.has(i)) return false;
    if (b.digits || b.sign) return true;
    // "The one", "no one", "one of them" and "one-time" count nothing.
    if (word(i) === "one" && !counted(i + 1) && !unit(i + 1)) return !(/^(?:no|the|this|that|which|each|every|any)$/.test(word(i - 1)) || word(i + 1) === "of" || (/^(?:time|off|way)$/.test(word(i + 1)) && gap(i) === "-"));
    if (NUMBER.test(b.w)) return true;
    // "A grand", "a couple of bucks", "twenty-first".
    if (UNIT.test(b.w) && /^(?:an?|couple|few)$/.test(word(word(i - 1) === "of" ? i - 2 : i - 1))) return true;
    return /^(?:first|second)$/i.test(b.w) && /ty$/i.test(word(i - 1)) && NUMBER.test(word(i - 1));
  });
  // What touches a number goes with it: "400k", "F150", "US$400", then "400 US dollars", "USD 400" and "5 PM".
  for (const way of [1, -1])
    for (let i = way > 0 ? 1 : all.length - 2; i >= 0 && i < all.length; i += way) {
      const by = i - way;
      const between = Math.min(i, by);
      if (!on[i] && !kept.has(i) && on[by] && ((gap(between) === "" && (all[by].digits || all[by].sign)) || (near(between) && unit(i)) || (way > 0 && /^\s?$/.test(gap(between)) && AFTER.test(all[i].w)))) on[i] = true;
    }
  let out = "";
  let from = 0; // up to where `text` is in `out`
  for (let i = 0; i < all.length; i++) {
    if (!on[i]) continue;
    const start = all[i].at;
    let end = all[i].end;
    for (;;) {
      const open = /^[^\p{L}\p{N}\n()]{0,3}$/u.test(gap(i)) && !/^[.!?]\s/.test(gap(i));
      if (on[i + 1] && open) i++;
      else if (on[i + 1] && /^\s?\(\s?$/.test(gap(i)) && /^\s?\)/.test(gap(i + 1))) i++; // "400 (USD)"
      else if (on[i + 2] && JOINER.test(all[i + 1].w) && open && near(i + 1)) i += 2;
      else break;
      end = all[i].end;
      if (text.slice(start, end).includes("(") && /^\s?\)/.test(text.slice(end))) end = text.indexOf(")", end) + 1;
    }
    end += /^\s?[%‰°]/.exec(text.slice(end))?.[0].length ?? 0;
    out += text.slice(from, start).replace(/(^|[\s(])[-−+~≈<>#№.]+$/u, "$1") + mark;
    from = end;
  }
  return out + text.slice(from);
}
