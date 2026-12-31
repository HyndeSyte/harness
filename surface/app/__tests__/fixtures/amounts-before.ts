// What was hidden as an amount before the list of words grew (December 2026). It may only ever hide more, so this stays as it was.
const CURRENCY = /\p{Sc}|(?:^|[^a-z])(?:usd|eur|gbp|dollars?|bucks?|euros?|cents?)(?![a-z])/iu;
const NUMBERED = /(?:#|\b(?:prs?|errors?)\s?#?)\s?\d+(?![\da-z]|[,.]\d|[\s-]?(?:k|grand|hundred|thousand|million)\b)/giu;
const SUM = /\d[,.]\d{3}(?!\d)|\d\s?k\b|\b(?!(?:19|20)\d\d\b)\d{3,}|\b(?:hundred|thousand|million)s?\b/iu;
const GRAND = /(?:\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|half a|(?:few|couple)(?: of)?))[\s-]?grand\b/iu;
// Any other "grand" is one too, whatever it stands before.
const A_GRAND = /\bgrands?\b/iu;
const PAY = "\\b(?:quot(?:e|es|ed|ing)|cost(?:s|ing)?|pay(?:s|ing|ments?)?|paid|ow(?:e|es|ed|ing)|deposit(?:s|ed)?|total(?:s|ed|ing|ling)?|rent(?:s|ed|al)?|(?:refund|fee|bill|loan)(?:s|ed|ing)?|(?:invoic|pric|charg)(?:e|es|ed|ing))\\b"; // beside one, no number is only a reference
const YEAR = "\\b(?:19|20)\\d\\d\\b";
const NEAR = "(?:[\\s,:=-]+[^\\s,:;.!?=-]+){0,3}[\\s,:=-]+"; // up to three words between, in one sentence
const PAID = new RegExp(`${PAY}${NEAR}${YEAR}|${YEAR}${NEAR}${PAY}`, "iu");
const PAYING = new RegExp(PAY, "iu");
export function hidBefore(words?: string | null): boolean {
  if (!words) return false;
  const rest = PAYING.test(words) ? words : words.replace(NUMBERED, " ");
  return CURRENCY.test(words) || [SUM, GRAND, A_GRAND, PAID].some((r) => r.test(rest));
}
