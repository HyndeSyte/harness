// Amounts of money in words he or Cain wrote. Which number is the amount can't be told from its shape, so nothing here
// tries: what speaks of money has every number in it taken out, dates, counts and all. What doesn't is never touched.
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

// The text with every number in it, and what it is counted in, as `mark`. Neighbours are one mark.
export function without(text: string, mark: string): string {
  const all = bits(text);
  const gap = (i: number) => text.slice(all[i].end, all[i + 1]?.at ?? text.length); // what stands between this and the next
  const near = (i: number) => /^[^\p{L}\p{N}\n]{0,3}$/u.test(gap(i));
  const unit = (i: number) => !!all[i] && (UNIT.test(all[i].w) || CODE.test(all[i].w) || (NATION.test(all[i].w) && !!all[i + 1] && UNIT.test(all[i + 1].w)));
  const word = (i: number) => all[i]?.w.toLowerCase() ?? "";
  const counted = (i: number): boolean => !!all[i] && (all[i].digits || all[i].sign || NUMBER.test(all[i].w));
  const on = all.map((b, i) => {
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
      if (!on[i] && on[by] && ((gap(between) === "" && (all[by].digits || all[by].sign)) || (near(between) && unit(i)) || (way > 0 && /^\s?$/.test(gap(between)) && AFTER.test(all[i].w)))) on[i] = true;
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
