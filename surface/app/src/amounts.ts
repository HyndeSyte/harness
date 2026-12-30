// Where the amounts of money are in a text, judged by its shape: a number with a currency's symbol, code or word on either
// side is one, and so is a bare number tied to one as its range or its other choice ("$20 or 35", "between 20 and $35").
// Where the two readings are both open the number counts as money, so nothing is left showing by a guess.
const NUM = String.raw`(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?!\d)|\d(?:[\d.,'’]*\d)?|\.\d+)[½¼¾]?(?:\s?(?:k|m|bn|hundred|thousand|million|billion)(?!\p{L}))?`;
const BARE = String.raw`(?:\d(?:[\d.,'’]*\d)?|\.\d+)[½¼¾]?(?:\s?(?:k|m|bn|hundred|thousand|million|billion)(?!\p{L}))?`;
const CODE = String.raw`(?:USD|EUR|GBP|CAD|AUD|NZD|CHF|JPY|CNY|INR|MXN|SEK|NOK|DKK)`;
const WORD = String.raw`(?:${CODE}|dollars?|bucks|cents|euros?)(?!\p{L})`;
const SYM = String.raw`(?:(?<!\p{L})\p{L}{1,3})?\p{Sc}`;
const LEAD = String.raw`(?:${SYM}|(?<!\p{L})${CODE})`;
const MARKS = String.raw`[^\p{L}\p{N}\p{Sc}\s]{0,3}\s?`; // "$-400", "$ (400", "USD: 40"
// In order: a currency with a number on both sides at one distance, which could belong to either; a number after it; one before.
const SURE = new RegExp(
  [
    String.raw`${NUM}(?:\s+\p{Sc}\s+|\p{Sc}|\s*${CODE}\s*)${NUM}(?:\s?${WORD})?`,
    String.raw`(?:${CODE}\s?)?${LEAD}\s?${MARKS}${NUM}(?:\s?(?:${WORD}|\p{Sc}(?!\s?\d)))?`,
    String.raw`${NUM}\s?(?:${WORD}|\p{Sc}(?!\d))`,
  ].join("|"),
  "giu",
);
const DASH = String.raw`\s?(?:to|-|–|—)\s?`;
const TIE = String.raw`(?:\s+(?:now|today|down|first|up front|upfront)\b)?(?:\s*[-–—/&+,;]\s*|\s*\(\s*(?:was|now|not|from)?\s*|,?\s+(?:up to|to|or|and|vs\.?|versus|not|from|than|instead of|rather than)\s+)(?:(?:maybe|about|around|roughly|even|just|only|up to|then)\s+|~\s?)?[-−+(]?`;
const AFTER = new RegExp(`^(${TIE})(${BARE})(?![\\p{L}\\d])`, "iu");
const BEFORE = new RegExp(`(?<![\\p{L}\\d.,/:-])(${BARE})(${TIE})$`, "iu");
const MONTH = /\b(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\.?\s*$/i;
// What follows a number that isn't money: a clock, a date, a percent, a stretch of time.
const OTHER = /^(?:\s?%|:\d|[-/]\d{1,2}[-/]\d|\s?[ap]\.?m\b|[\s-]?(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b)/i;
// Nothing the number could be counting: the end, a mark, or one of the small words that go on from a price.
const ALONE = /^\s*(?:$|(?!-\p{L})[^\p{L}\p{N}\s]|(?:an?|per|each|every|for|by|on|at|in|from|if|is|was|or|and|to|total|apiece|monthly|yearly|weekly|now|then|with|before|after|but|depending|more|less|later|down|today|due|left)\b)/iu;
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, hundred: 100, m: 1e6, million: 1e6, bn: 1e9, billion: 1e9 };
const size = (s: string) => {
  const digits = Number(/[\d.,]*\d/.exec(s)?.[0].replace(/,/g, ""));
  return { digits, whole: digits * (SCALE[/([a-z]+)\s*$/i.exec(s)?.[1].toLowerCase() ?? ""] ?? 1) };
};

export function amounts(text: string): [from: number, to: number][] {
  const out: [number, number][] = [];
  for (const m of text.matchAll(SURE)) {
    let [from, to] = [m.index, m.index + m[0].length];
    const last = out[out.length - 1];
    if (last && from < last[1]) continue;
    const floor = last?.[1] ?? 0;
    for (let tied = false; ; tied = true) {
      const b = BEFORE.exec(text.slice(floor, from));
      if (!b || MONTH.test(text.slice(floor, floor + b.index)) || (!tied && b[2].trim() === ",")) break;
      from = floor + b.index;
    }
    const between = /\bbetween\s*$/i.test(text.slice(0, from));
    let low = size(m[0]);
    for (;;) {
      const rest = text.slice(to);
      const a = AFTER.exec(rest);
      if (!a) break;
      const after = rest.slice(a[0].length);
      if (OTHER.test(after)) break;
      const next = size(a[2]);
      // "$400 to 2 vendors" is no range: it goes down, and the 2 counts something. "$20 to 35 shipping" goes up.
      const up = next.digits >= low.digits || next.whole >= low.whole;
      const loose = !between && /^\s*,?\s*(?:and\b|,|&|\+)/i.test(a[1]);
      if (!ALONE.test(after) && (loose || !up)) break;
      // The next amount's own number is that amount's to take.
      if (/^\s?(?:\p{Sc}|USD)/iu.test(after)) break;
      to += a[0].length + (a[1].includes("(") && after.startsWith(")") ? 1 : /^\s+(?:now|today|down|first|up ?front)\b/i.test(a[1]) ? /^(?:\s+(?:later|after|then)\b)?/i.exec(after)![0].length : 0);
      low = next;
    }
    // "$1,500 to $2,100" is one amount; two that are only named together stay two.
    if (last && new RegExp(`^${DASH}$`, "iu").test(text.slice(last[1], from))) last[1] = to;
    else out.push([from, to]);
  }
  return out;
}
export function without(text: string, mark: string): string {
  let [out, at] = ["", 0];
  for (const [from, to] of amounts(text)) [out, at] = [out + text.slice(at, from) + mark, to];
  return out + text.slice(at);
}
