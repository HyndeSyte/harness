// The store price and stock reader's pure parts (Cain 0.20.1, fixed in 0.20.3): the address, the allowed stores, the
// strict facts read from a Shopify store's own catalog JSON, the comparison step that decides what is
// shown, and the one output row. No network and no files here: read.ts does those.
//
// What it reports is fixed fields only, each with a pattern. Any value that breaks its pattern refuses
// the whole read. No product name, description, tag or other page text reaches the output: the size
// is shown only when a variant's option is one of a closed list of size words, and then as that word's
// fixed token, never the store's text.

export const STALE_MS = 2 * 3_600_000;          // past 2 hours a read is "stale for a store trip"
export const DAILY_READS_PER_STORE = 30;        // the daily cap of requests to one store, in code
export const MAX_READS_PER_CALL = 6;            // one product, one store: at most this many requests in a call
export const PRODUCTS_PAGES = 4;                // products.json pages read at most (250 a page)
export const MAX_ROWS = 20;                     // more variants than this with none asked: "pick a variant"
export const BACKOFF_FIRST_MS = 15 * 60_000;    // a 429 or a challenge holds the store this long, doubling
export const BACKOFF_MAX_MS = 24 * 3_600_000;

export type Stock = "in_stock" | "out_of_stock" | "unknown";
export const STOCKS: readonly Stock[] = ["in_stock", "out_of_stock", "unknown"];

// ---- the address ------------------------------------------------------------------------------------

// Every Amazon host is refused in code, whatever the allowed list says: amazon.<any region>, and the
// short hosts a.co, amzn.to and amzn.com (and the regional amzn.eu, amzn.asia), with any subdomain.
export function isAmazonHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.+$/, "");
  const labels = h.split(".");
  // amazon as any label but the last: amazon.com, amazon.co.uk, www.amazon.de, smile.amazon.com,
  // amazon.com.au. A host whose own name merely contains the word (notamazon.com) is not Amazon.
  if (labels.slice(0, -1).includes("amazon")) return true;
  return ["a.co", "amzn.to", "amzn.com", "amzn.eu", "amzn.asia"].some((s) => h === s || h.endsWith(`.${s}`));
}

const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const HANDLE = /^[a-z0-9](?:[a-z0-9-]{0,198}[a-z0-9])?$/;
const ID = /^[1-9][0-9]{0,19}$/;

export function plainHost(raw: string): string | null {
  const h = String(raw ?? "").trim().toLowerCase().replace(/\.+$/, "");
  if (!HOST.test(h) || h.split(".").some((l) => l.startsWith("xn--"))) return null;
  return h;
}

export type Expected = { host: string; handle: string; variant_id: string | null; product_id: string | null; collection: string | null };
export type Refusal = { ok: false; why: string };

// The expected ids, from the address alone, before any request is made.
export function parseAddress(raw: string, o: { variant?: string | null; productId?: string | null } = {}): { ok: true; expected: Expected } | Refusal {
  let u: URL;
  try { u = new URL(String(raw ?? "").trim()); } catch { return { ok: false, why: "not read: that isn't a web address" }; }
  if (isAmazonHost(u.hostname)) return { ok: false, why: "not read: Amazon is refused in code, whatever the list says" };
  if (u.protocol !== "https:") return { ok: false, why: "not read: only https addresses are read" };
  if (u.username || u.password) return { ok: false, why: "not read: an address with a user name or password isn't read" };
  if (u.port && u.port !== "443") return { ok: false, why: "not read: an address with a port isn't read" };
  const host = plainHost(u.hostname);
  if (!host) return { ok: false, why: "not read: the store's host isn't a plain name" };
  const m = u.pathname.match(/^\/(?:collections\/([a-z0-9][a-z0-9-]{0,198})\/)?products\/([^/]+?)(?:\.(?:js|json|oembed))?\/?$/i);
  if (!m) return { ok: false, why: "not read: the address isn't a store's product page (/products/<handle>)" };
  let handle: string;
  try { handle = decodeURIComponent(m[2]).toLowerCase(); } catch { return { ok: false, why: "not read: the product handle can't be read" }; }
  if (!HANDLE.test(handle)) return { ok: false, why: "not read: the product handle isn't a plain handle" };
  const inAddress = u.searchParams.getAll("variant");
  if (inAddress.length > 1) return { ok: false, why: "not read: the address names more than one variant" };
  const fromAddress = inAddress[0] ?? null;
  const given = o.variant ?? null;
  for (const v of [fromAddress, given]) if (v !== null && !ID.test(v)) return { ok: false, why: "not read: a variant id is digits only" };
  if (fromAddress && given && fromAddress !== given) return { ok: false, why: `not read: the address names variant ${fromAddress} but ${given} was asked` };
  const pid = o.productId ?? null;
  if (pid !== null && !ID.test(pid)) return { ok: false, why: "not read: a product id is digits only" };
  return { ok: true, expected: { host, handle, variant_id: given ?? fromAddress, product_id: pid, collection: m[1]?.toLowerCase() ?? null } };
}

// ---- the addresses a host resolves to (round 1) -------------------------------------------------------

// Whether an address is a public one. Private, loopback, link-local, unique-local, shared (CGNAT), multicast,
// documentation and reserved ranges are refused, for IPv4 and IPv6 alike, and so is an IPv6 address that
// carries an IPv4 one (mapped, NAT64, 6to4) whose IPv4 address isn't public. Anything that doesn't parse is
// refused too.
function v4(ip: string): number[] | null {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((x) => x <= 255) ? o : null;
}
function publicV4(o: number[]): boolean {
  const [a, b, c] = o;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;            // this net, private, loopback, multicast, reserved
  if (a === 100 && b >= 64 && b <= 127) return false;                         // shared address space (CGNAT)
  if (a === 169 && b === 254) return false;                                   // link-local
  if (a === 172 && b >= 16 && b <= 31) return false;                          // private
  if (a === 192 && b === 168) return false;                                   // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;             // IETF protocol assignments, documentation
  if (a === 198 && (b === 18 || b === 19)) return false;                      // benchmarking
  if (a === 198 && b === 51 && c === 100) return false;                       // documentation
  if (a === 203 && b === 0 && c === 113) return false;                        // documentation
  return true;
}
function v6(ip: string): number[] | null {
  let t = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (t.includes("%")) return null;                                           // a zone id: link-local by nature
  const tail = t.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (tail) {
    const o = v4(tail[2]);
    if (!o) return null;
    t = `${tail[1]}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = t.split("::");
  if (halves.length > 2) return null;
  const part = (x: string) => (x ? x.split(":") : []);
  const l = part(halves[0]), r = halves.length === 2 ? part(halves[1]) : [];
  if (halves.length === 1 && l.length !== 8) return null;
  if (halves.length === 2 && l.length + r.length > 7) return null;
  const all = [...l, ...Array(8 - l.length - r.length).fill("0"), ...r];
  if (all.length !== 8 || all.some((h) => !/^[0-9a-f]{1,4}$/.test(h))) return null;
  return all.map((h) => parseInt(h, 16));
}
export function isPublicAddress(ip: string): boolean {
  const o4 = v4(ip);
  if (o4) return publicV4(o4);
  const h = v6(ip);
  if (!h) return false;
  const embedded = (hi: number, lo: number) => publicV4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  if (h.slice(0, 6).every((x) => x === 0)) return false;                      // ::, ::1 and the old IPv4-compatible form
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) return embedded(h[6], h[7]);    // ::ffff:a.b.c.d
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) return embedded(h[6], h[7]);   // NAT64
  if (h[0] === 0x2002) return embedded(h[1], h[2]);                           // 6to4
  if ((h[0] & 0xfe00) === 0xfc00) return false;                               // unique-local fc00::/7
  if ((h[0] & 0xffc0) === 0xfe80) return false;                               // link-local fe80::/10
  if ((h[0] & 0xffc0) === 0xfec0) return false;                               // old site-local
  if ((h[0] & 0xff00) === 0xff00) return false;                               // multicast
  if (h[0] === 0x2001 && h[1] === 0x0db8) return false;                       // documentation
  if (h[0] === 0x0100 && h.slice(1, 4).every((x) => x === 0)) return false;   // discard
  if ((h[0] & 0xe000) !== 0x2000) return false;                               // only global unicast 2000::/3
  return true;
}

// ---- the allowed stores ---------------------------------------------------------------------------

// The list file's text: one host a line, # for notes. Exact hosts only (www.example.com and
// example.com are two entries); an Amazon host on it never counts.
export function readStoreList(text: string | null): Set<string> {
  const s = new Set<string>();
  for (const line of (text ?? "").split("\n")) {
    const h = plainHost(line.replace(/#.*/, ""));
    if (h && !isAmazonHost(h)) s.add(h);
  }
  return s;
}

// ---- strict facts ---------------------------------------------------------------------------------

export type Facts = {
  observed_product_id: string;
  observed_handle: string;
  observed_variant_id: string;
  observed_host: string;
  price: string;                 // money, two decimals, in the endpoint's own scale (see the parsers below)
  was_price: string | null;      // the same variant's compare-at price, only in the price's currency and above it
  currency: string | null;       // the ISO code the endpoint states for this answer, from CURRENCIES; null: no price is shown (round 2)
  currency_unconfirmed?: true;   // product.js: the product page named a currency, but no amount of its own for this variant agreed
  stock_ship: Stock;             // the catalog's "available": orderable on the store's site, never "in stock"
  stock_pickup: "unknown";
  stock_store: "unknown";
  size: string | null;           // a closed size token, or null
  others?: string[] | null;      // a waist x inseam variant's other option values (OTHER_VALUE), shown when one size has several
  read_at: string;               // the Pi's clock, ISO
  endpoint: Endpoint;
};
export type Endpoint = "product.js" | "product.json" | "collection products.json" | "products.json";

const MONEY = /^\d{1,6}\.\d{2}$/;
export const FACT_PATTERNS: Record<keyof Omit<Facts, "was_price" | "size" | "currency" | "stock_pickup" | "stock_store" | "endpoint">, RegExp> = {
  observed_product_id: ID, observed_handle: HANDLE, observed_variant_id: ID, observed_host: HOST,
  price: MONEY, stock_ship: /^(in_stock|out_of_stock|unknown)$/, read_at: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/,
};
// The currencies a row may name. A store's code outside this list counts as not stated, and then no price shows.
// Every one has two decimals or none (JPY, KRW). Currencies with three (BHD, KWD, OMR, JOD, TND, IQD, LYD) are kept
// off it on purpose (round 2 of 0.20.3's review): product.js always counts hundredths, so their prices would be
// read at the wrong scale.
export const THREE_DECIMAL: readonly string[] = ["BHD", "KWD", "OMR", "JOD", "TND", "IQD", "LYD"];
export const CURRENCIES: ReadonlySet<string> = new Set(["USD", "CAD", "EUR", "GBP", "AUD", "NZD", "CHF", "SEK", "DKK", "NOK", "MXN", "JPY", "KRW"]);
// Currencies with no minor unit (round 1 of 0.20.3's review). Shopify's product.js still gives their prices in
// hundredths (two digits appended: 1,000 yen is 100000), so the read divides by 100 as for every currency, and a
// row shows them as whole amounts. A price in one of these with anything but .00 after the point isn't shown.
export const ZERO_DECIMAL: ReadonlySet<string> = new Set(["JPY", "KRW"]);
// Money as a row shows it: thousands grouped, and no decimals for a currency without a minor unit.
export function shownMoney(m: string, currency: string): string {
  const [whole, frac] = m.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return ZERO_DECIMAL.has(currency) ? grouped : `${grouped}.${frac}`;
}

// Money, one scale per endpoint (round 1). product.js gives subunits as integers, always hundredths whatever the
// currency (Shopify appends two digits even for JPY and KRW), so it is always divided by 100; product.json and
// products.json give unit strings ("128.00"). Each parser takes only its own form, so a string handed to the
// cents parser, or an integer handed to the unit parser, is refused rather than read at the wrong scale.
export function centsMoney(v: unknown): string | null | undefined {
  if (v === null || v === undefined) return null;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > 99_999_999) return undefined;
  return `${Math.floor(v / 100)}.${String(v % 100).padStart(2, "0")}`;
}
export function unitMoney(v: unknown): string | null | undefined {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || !/^\d{1,6}(\.\d{1,2})?$/.test(v)) return undefined;
  const [whole, frac = ""] = v.split(".");
  return `${String(Number(whole))}.${frac.padEnd(2, "0")}`;
}
const cents = (m: string) => Number(m.replace(".", ""));

// An id from the JSON: a safe integer, or digits.
function idOf(v: unknown): string | null {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
  if (typeof v === "string" && ID.test(v)) return v;
  return null;
}

// A closed list of size words. The token shown is this list's, never the store's text.
const SIZE_WORDS: Record<string, string> = {
  xxs: "XXS", "2xs": "XXS", xs: "XS", "x-small": "XS", "extra small": "XS", s: "S", small: "S", sm: "S",
  m: "M", medium: "M", med: "M", md: "M", l: "L", large: "L", lg: "L", xl: "XL", "x-large": "XL", "extra large": "XL",
  xxl: "XXL", "2xl": "XXL", "xx-large": "XXL", xxxl: "XXXL", "3xl": "XXXL", "xxx-large": "XXXL",
};
// Every size token there is (round 1): the letter sizes, whole sizes 0 to 60, half sizes 1.5 to 19.5
// (shoes), and waist x inseam from 24x26 to 50x38. A size outside this set is refused, wherever it comes from.
export const SIZES: ReadonlySet<string> = (() => {
  const s = new Set<string>(Object.values(SIZE_WORDS));
  for (let n = 0; n <= 60; n++) s.add(String(n));
  for (let n = 1; n < 20; n++) s.add(`${n}.5`);
  for (let w = 24; w <= 50; w++) for (let l = 26; l <= 38; l++) s.add(`${w}x${l}`);
  return s;
})();
export function sizeToken(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 20) return null;
  const t = v.trim().toLowerCase();
  const tok = t in SIZE_WORDS ? SIZE_WORDS[t] : /^\d{1,2}(\.5)?$/.test(t) ? String(Number(t)) : /^\d{2}\s?x\s?\d{2}$/.test(t) ? t.replace(/\s/g, "") : null;
  return tok !== null && SIZES.has(tok) ? tok : null;
}
// Waist and inseam as two options (Cain 0.20.3, rules tightened in its review's round 1). A store may list them
// apart ("Waist" 32, "Inseam" 32). They are joined into the one WxL token only when the catalog's option names
// say which is which: one option named as a waist and one as an inseam or length. Names are normalized before
// matching (case, punctuation, a unit in brackets such as "Waist (in)"), and matched against closed lists, never
// shown. A generic "Size" never counts as the waist (round 2 of the review): Size 48 with Length 32 is a European
// size and a length, not 48x32. Both values must be bare whole numbers, or numbers tagged W and L ("W32", "L32");
// words (Regular, Long), decimals and centimetres give no token. There is no fallback by the numbers' ranges:
// without the names, no token.
const WAIST_NAMES: ReadonlySet<string> = new Set(["waist", "waist size", "w"]);
const LENGTH_NAMES: ReadonlySet<string> = new Set(["inseam", "length", "leg", "leg length", "inseam length", "l"]);
// One option name, normalized: lower case, a unit in brackets taken off (inches kept as no mark, centimetres
// marked), punctuation to spaces. Other words in brackets stay, so "Size (EU)" is "size eu", not "size".
export function normalOptionName(n: string | null): { name: string; cm: boolean } | null {
  if (n === null || n.length > 40) return null;
  let cm = false;
  const t = n.toLowerCase().replace(/[(\[{]\s*([^)\]}]*?)\s*[)\]}]/g, (all, unit: string) => {
    if (/^(in|ins|inch|inches|"|'')$/.test(unit)) return " ";
    if (/^(cm|cms|centimet(er|re)s?)$/.test(unit)) { cm = true; return " "; }
    return ` ${unit} `;
  }).replace(/[^a-z0-9]+/g, " ").trim();
  return t ? { name: t, cm } : null;
}
// A waist or length value: a bare two-digit whole number, or one tagged with its own letter (W32, 32W, L 30).
function sizeNumber(v: unknown, tag: "w" | "l"): number | null {
  if (typeof v === "number") return Number.isInteger(v) && v >= 10 && v <= 99 ? v : null;
  if (typeof v !== "string" || v.length > 8) return null;
  const t = v.trim().toLowerCase();
  const m = t.match(/^(\d{2})$/) ?? t.match(tag === "w" ? /^w\s?(\d{2})$|^(\d{2})\s?w$/ : /^l\s?(\d{2})$|^(\d{2})\s?l$/);
  return m ? Number(m[1] ?? m[2]) : null;
}
// The option names a product lists, in order: product.js gives strings (or objects), the .json endpoints objects
// with a name.
export function optionNames(options: unknown): (string | null)[] {
  if (!Array.isArray(options)) return [];
  return options.slice(0, 3).map((o: any) => {
    const n = typeof o === "string" ? o : typeof o?.name === "string" ? o.name : null;
    return n && n.length <= 40 ? n.trim().toLowerCase() : null;
  });
}
// Whether the store names a waist and an inseam: exactly one option named as a waist (waist, W) and exactly one as
// an inseam (inseam, length, leg, L), whatever their units. Without that, a waist x inseam size asked is reported as
// "waist and inseam not named by the store", apart from a plain no-match.
function namedRoles(names: (string | null)[]): { wi: number; li: number; cm: boolean } | null {
  const n = names.map(normalOptionName);
  const idx = (set: ReadonlySet<string>) => n.map((x, i) => (x && set.has(x.name) ? i : -1)).filter((i) => i >= 0);
  const waists = idx(WAIST_NAMES), lengths = idx(LENGTH_NAMES);
  if (waists.length !== 1 || lengths.length !== 1 || waists[0] === lengths[0]) return null;
  return { wi: waists[0], li: lengths[0], cm: n[waists[0]]!.cm || n[lengths[0]]!.cm };
}
export function waistInseamNamed(names: (string | null)[]): boolean {
  return namedRoles(names) !== null;
}
// Which options are the waist and the length, by name alone, among any number of options; null when the names
// don't say it unambiguously (no waist, no length, or two of either) or either is in centimetres.
export function sizeRoles(names: (string | null)[]): { wi: number; li: number } | null {
  const r = namedRoles(names);
  return r && !r.cm ? { wi: r.wi, li: r.li } : null;
}
export function waistInseam(values: unknown[], names: (string | null)[]): string | null {
  const roles = sizeRoles(names);
  if (!roles) return null;
  const w = sizeNumber(values[roles.wi], "w"), l = sizeNumber(values[roles.li], "l");
  if (w === null || l === null) return null;
  return SIZES.has(`${w}x${l}`) ? `${w}x${l}` : null;
}
// A variant's other option values, for telling apart several variants in one waist x inseam size (a colour).
// Each is store text, so it is shown only when it is a short plain value (letters, digits, spaces, hyphen,
// apostrophe), quoted, and otherwise as OTHER_HIDDEN.
export const OTHER_VALUE = /^[A-Za-z0-9][A-Za-z0-9 '-]{0,23}$/;
export const OTHER_HIDDEN = "(a value not shown)";
export function otherValues(values: unknown[], names: (string | null)[]): string[] | null {
  const roles = sizeRoles(names);
  if (!roles) return null;
  const out: string[] = [];
  values.slice(0, 3).forEach((v, i) => {
    if (i === roles.wi || i === roles.li || v === null || v === undefined) return;
    const t = typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
    out.push(OTHER_VALUE.test(t) ? t : OTHER_HIDDEN);
  });
  return out;
}

// The size asked (--size), normalized: 32x32, 32X32, 32 x 32, 32/32 and W32L32 are all 32x32.
export function normalAskedSize(v: string): string {
  const t = v.trim().toLowerCase();
  const m = t.match(/^(\d{2})\s*[x\/]\s*(\d{2})$/) ?? t.match(/^w\s*(\d{2})\s*l\s*(\d{2})$/);
  return m ? `${m[1]}x${m[2]}` : t;
}
export function askedSize(v: string | null | undefined): string | null | undefined {
  if (v === null || v === undefined) return null;
  return sizeToken(normalAskedSize(v)) ?? undefined;
}

type RawProduct = { id: unknown; handle: unknown; variants: unknown; options?: unknown };
type Money = (v: unknown) => string | null | undefined;
type Parser = { money: Money; find: (body: unknown, handle: string) => { found: RawProduct | null; shape: boolean }; currency: (variant: any) => string | null };

// The currency a store's own product page states (round 1 of 0.20.3's review, in place of cart.js), always with an
// amount it agrees with (round 2): its JSON-LD offers (price and priceCurrency together, and the variant when the
// offer's url names one) and its og:price:amount with og:price:currency, and nothing else of the page. Every
// currency found must be on the closed list and they must agree; otherwise none is taken, with the reason. Page
// amounts are decimals as written ("128.00", 128, "1,280.00"), never divided. Never guessed.
const MAX_SCAN = 2 * 1024 * 1024;
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return out;
}
// A page amount in hundredths of the unit, or null: digits with at most two decimals, thousands commas allowed
// only in the plain "1,280.00" form. A decimal comma ("128,00") or anything else is no amount.
export function pageAmount(v: unknown): number | null {
  let t: string;
  if (typeof v === "number") { if (!Number.isFinite(v) || v < 0) return null; t = String(v); }
  else if (typeof v === "string") t = v.trim();
  else return null;
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(t)) t = t.replace(/,/g, "");
  const m = t.match(/^(\d{1,9})(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}
export type PageOffer = { amount: number | null; currency: string; variant: string | null };
export type PageOffers = { currency: string | null; why: string | null; offers: PageOffer[] };
const variantNamed = (o: any): string | null => {
  for (const k of ["url", "@id"]) {
    const m = typeof o?.[k] === "string" ? o[k].match(/[?&]variant=(\d{1,20})(?:&|#|$)/) : null;
    if (m && ID.test(m[1])) return m[1];
  }
  return null;
};
export function pageOffers(html: string): PageOffers {
  const text = html.slice(0, MAX_SCAN);
  const found: string[] = [];
  const offers: PageOffer[] = [];
  const ogCur: string[] = [], ogAmt: string[] = [];
  let tags = 0;
  for (const m of text.matchAll(/<meta\b[^>]*>/gi)) {
    if (++tags > 2000) break;
    const a = attrs(m[0]);
    const prop = (a.property ?? a.name ?? "").trim().toLowerCase();
    if (prop === "og:price:currency") ogCur.push((a.content ?? "").trim());
    if (prop === "og:price:amount") ogAmt.push((a.content ?? "").trim());
  }
  found.push(...ogCur);
  // og's pair counts only when the page has exactly one of each; a currency without an amount still counts as stated.
  if (ogCur.length === 1) offers.push({ amount: ogAmt.length === 1 ? pageAmount(ogAmt[0]) : null, currency: ogCur[0], variant: null });
  let blocks = 0;
  for (const m of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if ((attrs(m[1]).type ?? "").trim().toLowerCase() !== "application/ld+json") continue;
    if (++blocks > 50) break;
    let j: unknown;
    try { j = JSON.parse(m[2]); } catch { continue; }
    let seen = 0;
    const offer = (o: any) => {
      if (!o || typeof o !== "object" || Array.isArray(o) || !("priceCurrency" in o)) return;
      const c = typeof o.priceCurrency === "string" ? o.priceCurrency.trim() : "";
      found.push(c);
      if (offers.length < 500) offers.push({ amount: "price" in o ? pageAmount(o.price) : null, currency: c, variant: variantNamed(o) });
    };
    const walk = (x: any, depth: number) => {
      if (depth > 8 || ++seen > 5000 || !x || typeof x !== "object") return;
      if (Array.isArray(x)) { for (const y of x) walk(y, depth + 1); return; }
      if ("offers" in x) { const o = x.offers; if (Array.isArray(o)) o.forEach(offer); else offer(o); }
      for (const [k, v] of Object.entries(x)) if (k !== "offers") walk(v, depth + 1);
    };
    walk(j, 0);
  }
  if (!found.length) return { currency: null, why: "the store's product page didn't state its currency", offers: [] };
  if (found.some((c) => !CURRENCIES.has(c))) return { currency: null, why: "the store's product page stated a currency off the list", offers: [] };
  if (new Set(found).size > 1) return { currency: null, why: "the store's product page stated more than one currency", offers: [] };
  return { currency: found[0], why: null, offers };
}
export function pageCurrency(html: string): { currency: string | null; why: string | null } {
  const p = pageOffers(html);
  return { currency: p.currency, why: p.why };
}
// The page's currency for one product.js variant, only when the same page states an amount for that variant equal
// to product.js's (its subunits divided by 100). An offer that names a variant speaks only for that variant, and
// when any offer names this one, only those count; otherwise an amount naming no variant (og's, or an offer's
// without a variant) must equal the price. No amount, or none that agrees: null.
export const NOT_CONFIRMED_WHY = "the store's currency could not be confirmed";
export function confirmCurrency(page: PageOffers, variantId: string, price: string): string | null {
  if (!page.currency) return null;
  const want = cents(price);
  const named = page.offers.filter((o) => o.variant === variantId);
  if (named.length) return named.every((o) => o.amount === want) ? page.currency : null;
  return page.offers.some((o) => o.variant === null && o.amount === want) ? page.currency : null;
}

// ---- robots.txt (round 1 of 0.20.3's review) ----------------------------------------------------------

// The reader's product token for robots.txt, from its user agent. As RFC 9309 says, the most specific group wins:
// the groups naming this token (merged) when there are any, otherwise the "*" groups, otherwise no rules. Within
// it the longest matching rule wins, and an allow wins a tie; "*" matches anything and a final "$" anchors the end.
// A group with no rules (or only an empty Disallow) allows everything.
export const ROBOTS_AGENT = "cainstorereader";
export type RobotsRule = { allow: boolean; path: string };
export type Robots = { mine: RobotsRule[] | null; star: RobotsRule[] | null };
export const NO_ROBOTS: Robots = { mine: null, star: null };
export function parseRobots(text: string): Robots {
  const out: Robots = { mine: null, star: null };
  let agents: string[] = [];
  let inRules = false;
  let n = 0;
  for (const raw of text.slice(0, 512 * 1024).split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === "user-agent") {
      if (inRules) { agents = []; inRules = false; }
      const token = val.toLowerCase().split(/[\s/]/)[0];
      agents.push(token);
      if (token === "*") out.star ??= [];
      if (token === ROBOTS_AGENT) out.mine ??= [];
      continue;
    }
    if (key !== "allow" && key !== "disallow") continue;
    inRules = true;
    if (!val || val.length > 512 || ++n > 4000) continue;     // an empty Disallow allows everything
    const rule = { allow: key === "allow", path: val };
    if (agents.includes("*")) (out.star ??= []).push(rule);
    if (agents.includes(ROBOTS_AGENT)) (out.mine ??= []).push(rule);
  }
  return out;
}
function ruleMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = new RegExp(`^${body.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}${anchored ? "$" : ""}`);
  return re.test(path);
}
function groupDisallows(rules: RobotsRule[] | null, path: string): boolean {
  if (!rules) return false;
  let best: RobotsRule | null = null;
  for (const r of rules) {
    if (!ruleMatches(r.path, path)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return best !== null && !best.allow;
}
// Whether robots.txt disallows a path (with its query) for this reader: only the most specific group counts.
export function robotsDisallows(r: Robots, path: string): boolean {
  return groupDisallows(r.mine ?? r.star, path);
}

// The currency an answer states for a variant (round 2): the variant's own price_currency, from the closed list.
// The .json endpoints carry it; Shopify's product.js usually doesn't, and then no price is shown. Nothing is
// assumed from the store's country, its address or another variant.
const statedCurrency = (v: any): string | null => (typeof v?.price_currency === "string" && CURRENCIES.has(v.price_currency) ? v.price_currency : null);
// A was price is in the price's currency only when the variant names no other one for it: a compare-at
// currency that is present and differs (or isn't on the list) drops the was price.
const wasCurrencyOk = (v: any, currency: string | null): boolean =>
  currency !== null && (v?.compare_at_price_currency === undefined || v?.compare_at_price_currency === null || v.compare_at_price_currency === currency);
const productsFind = (body: unknown, handle: string) => {
  const b = body as any;
  if (!b || typeof b !== "object" || !Array.isArray(b.products)) return { found: null, shape: false };
  return { found: b.products.find((p: any) => p && p.handle === handle) ?? null, shape: true };
};
// One parser per endpoint (round 1).
export const PARSERS: Record<Endpoint, Parser> = {
  "product.js": {
    money: centsMoney, currency: statedCurrency,
    find: (body) => { const b = body as any; return b && typeof b === "object" && !Array.isArray(b) && "variants" in b ? { found: b, shape: true } : { found: null, shape: false }; },
  },
  "product.json": {
    money: unitMoney, currency: statedCurrency,
    find: (body) => { const b = body as any; return b?.product && typeof b.product === "object" && !Array.isArray(b.product) ? { found: b.product, shape: true } : { found: null, shape: false }; },
  },
  "collection products.json": { money: unitMoney, currency: statedCurrency, find: productsFind },
  "products.json": { money: unitMoney, currency: statedCurrency, find: productsFind },
};

// Which product in a catalog answer is the one asked for, by handle. Only that product's own fields
// are looked at; every other product in a products.json page is skipped unread.
export function findProduct(body: unknown, endpoint: Endpoint, handle: string): { found: RawProduct | null; shape: boolean } {
  return PARSERS[endpoint].find(body, handle);
}

// The facts for every variant of the product read, or the reason the whole read is refused.
// page (Cain 0.20.3, rounds 1 and 2): what the same store's own product page states, at the same host and locale
// path the product.js read ended at. It applies only to product.js, which states no currency of its own, and only
// per variant, when the page's own amount for it agrees (confirmCurrency); a variant whose page amount doesn't
// agree is marked unconfirmed and shows no price. A variant that states its own currency keeps it. Never guessed.
export function factsFrom(p: RawProduct, endpoint: Endpoint, host: string, readAt: Date, page: PageOffers | null = null): { ok: true; facts: Facts[] } | Refusal {
  const parser = PARSERS[endpoint];
  const names = optionNames(p.options);
  const pid = idOf(p.id);
  const handle = typeof p.handle === "string" ? p.handle : "";
  if (!pid) return { ok: false, why: "not read: the product id breaks its pattern" };
  if (!HANDLE.test(handle)) return { ok: false, why: "not read: the product handle breaks its pattern" };
  if (!Array.isArray(p.variants) || !p.variants.length) return { ok: false, why: "not read: the product lists no variants" };
  if (p.variants.length > 250) return { ok: false, why: "not read: the product lists more variants than a catalog allows" };
  const out: Facts[] = [];
  for (const v of p.variants as any[]) {
    const vid = idOf(v?.id);
    if (!vid) return { ok: false, why: "not read: a variant id breaks its pattern" };
    const price = parser.money(v.price);
    if (!price) return { ok: false, why: `not read: variant ${vid}'s price breaks its pattern` };
    const cmp = parser.money(v.compare_at_price);
    if (cmp === undefined) return { ok: false, why: `not read: variant ${vid}'s compare-at price breaks its pattern` };
    // Only a true or false says orderable or not (round 2); missing, null or anything else is "orderable: unknown".
    const stock: Stock = v.available === true ? "in_stock" : v.available === false ? "out_of_stock" : "unknown";
    const own = parser.currency(v);
    const fromPage = own === null && endpoint === "product.js" && page?.currency ? confirmCurrency(page, vid, price) : null;
    const currency = own ?? (fromPage !== null && CURRENCIES.has(fromPage) ? fromPage : null);
    const unconfirmed = own === null && endpoint === "product.js" && !!page?.currency && currency === null;
    const opts = [v.option1, v.option2, v.option3];
    const wl = waistInseam(opts, names);
    const others = wl ? otherValues(opts, names) : null;
    const sizes = wl ? [wl] : [...opts, ...(Array.isArray(v.options) ? v.options : [])].map(sizeToken).filter(Boolean) as string[];
    const f: Facts = {
      observed_product_id: pid, observed_handle: handle, observed_variant_id: vid, observed_host: host,
      price, was_price: cmp && wasCurrencyOk(v, currency) && cents(cmp) > cents(price) ? cmp : null, currency,
      ...(unconfirmed ? { currency_unconfirmed: true as const } : {}),
      stock_ship: stock, stock_pickup: "unknown", stock_store: "unknown",
      size: sizes.length === 1 || new Set(sizes).size === 1 ? sizes[0] ?? null : null,
      others: others && others.length ? others : null,
      read_at: readAt.toISOString(), endpoint,
    };
    const bad = checkFacts(f);
    if (bad) return { ok: false, why: bad };
    out.push(f);
  }
  return { ok: true, facts: out };
}

// Every field against its pattern; the reason for the first that breaks, or null.
export function checkFacts(f: Facts): string | null {
  for (const [k, re] of Object.entries(FACT_PATTERNS)) if (typeof (f as any)[k] !== "string" || !re.test((f as any)[k])) return `not read: ${k} breaks its pattern`;
  if (f.was_price !== null && (!MONEY.test(f.was_price) || cents(f.was_price) <= cents(f.price))) return "not read: was_price breaks its pattern";
  if (f.stock_pickup !== "unknown" || f.stock_store !== "unknown") return "not read: pickup and store stock are always unknown";
  if (f.size !== null && sizeToken(f.size) !== f.size) return "not read: size breaks its pattern";
  if (f.currency !== null && !CURRENCIES.has(f.currency)) return "not read: currency breaks its pattern";
  if (f.currency !== null && ZERO_DECIMAL.has(f.currency) && (!f.price.endsWith(".00") || (f.was_price !== null && !f.was_price.endsWith(".00")))) return `not read: a ${f.currency} price has a fraction of a unit`;
  if (f.others !== undefined && f.others !== null && (!Array.isArray(f.others) || f.others.some((o) => o !== OTHER_HIDDEN && !OTHER_VALUE.test(o)))) return "not read: an option value breaks its pattern";
  if (f.was_price !== null && f.currency === null) return "not read: was_price breaks its pattern";
  if (f.currency_unconfirmed !== undefined && (f.currency_unconfirmed !== true || f.currency !== null)) return "not read: currency breaks its pattern";
  return null;
}

// ---- the comparison step --------------------------------------------------------------------------

export type Shown = { show: true; facts: Facts } | { show: false; why: string; facts?: Facts };

// Price and stock are shown only when the observed host, product and variant are the expected ones.
// Anything else is "not read", naming the id that differed. Titles and text never count.
export function compare(e: Expected, f: Facts | null): Shown {
  if (!f) return { show: false, why: "not read: nothing was observed" };
  const bad = checkFacts(f);
  if (bad) return { show: false, why: bad };
  if (f.observed_host !== e.host) return { show: false, why: `not read: the store host differed (expected ${e.host}, saw ${f.observed_host})`, facts: f };
  if (f.observed_handle !== e.handle) return { show: false, why: `not read: the product handle differed (expected ${e.handle}, saw ${f.observed_handle})`, facts: f };
  if (e.product_id && f.observed_product_id !== e.product_id) return { show: false, why: `not read: the product id differed (expected ${e.product_id}, saw ${f.observed_product_id})`, facts: f };
  if (e.variant_id && f.observed_variant_id !== e.variant_id) return { show: false, why: `not read: the variant id differed (expected ${e.variant_id}, saw ${f.observed_variant_id})`, facts: f };
  return { show: true, facts: f };
}

// Which variants a read shows. One asked: that one, through the comparison (a variant missing names
// the ids it saw). A size asked: the variants in that size. None asked: the only one, or each of them
// up to MAX_ROWS, past that "not read: pick a variant". Each row still goes through compare().
// wlNamed (round 2): whether the product's options name a waist and an inseam. A waist x inseam size asked of a
// product that doesn't is reported apart from a plain no-match.
export const WL_NOT_NAMED = "waist and inseam not named by the store";
export function choose(e: Expected, all: Facts[], size: string | null, o: { wlNamed?: boolean } = {}): { rows: Shown[]; chose: string } {
  if (e.variant_id) {
    const hit = all.find((f) => f.observed_variant_id === e.variant_id);
    if (hit) return { rows: [compare(e, hit)], chose: `variant ${e.variant_id}, as asked` };
    const seen = all.slice(0, 5).map((f) => f.observed_variant_id).join(", ");
    return { rows: [{ show: false, why: `not read: the variant id differed (expected ${e.variant_id}, the product has ${seen}${all.length > 5 ? " and others" : ""})` }], chose: `variant ${e.variant_id}, as asked` };
  }
  const pool = size ? all.filter((f) => f.size === size) : all;
  if (size && !pool.length && /x/.test(size) && o.wlNamed === false) return { rows: [{ show: false, why: `not read: no variant is in size ${size}: ${WL_NOT_NAMED}` }], chose: `size ${size}` };
  if (size && !pool.length) return { rows: [{ show: false, why: `not read: no variant is in size ${size} by the catalog's options` }], chose: `size ${size}` };
  if (pool.length > MAX_ROWS) return { rows: [{ show: false, why: `not read: pick a variant (${pool.length} variants)` }], chose: "none asked, too many to show" };
  return { rows: pool.map((f) => compare(e, f)), chose: pool.length === 1 ? (size ? `the one variant in size ${size}` : "the product's only variant") : size ? `each variant in size ${size}` : "each variant (none asked)" };
}

// ---- the row -----------------------------------------------------------------------------------------

export const HEADER = "Item | Store | Price | Was | Orderable (the store's site says) | Read";
export function clock(iso: string, tz: string): string {
  const d = new Date(iso);
  const t = d.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  const day = d.toLocaleDateString("en-US", { timeZone: tz, month: "short", day: "numeric" });
  return `${t} ${day}`;
}
export function age(iso: string, now: Date): { words: string; stale: boolean } {
  const ms = Math.max(0, now.getTime() - Date.parse(iso));
  const stale = ms > STALE_MS;
  const min = Math.round(ms / 60_000);
  const words = min < 1 ? "just now" : min < 60 ? `${min} min ago` : `${Math.floor(min / 60)} h ${min % 60} min ago`;
  return { words: stale ? `${words}, stale for a store trip` : words, stale };
}
// The catalog's "available" says only that the store's site will take an order (round 1): never "in stock".
const STOCK_WORDS: Record<Stock, string> = { in_stock: "orderable on the store's site", out_of_stock: "not orderable on the store's site", unknown: "orderable: unknown" };
// A price shows only with the currency the store stated for that answer (round 2).
export const NO_CURRENCY = "price not shown: the store didn't state its currency";
// The page named a currency but no amount of its own agreed with product.js for this variant (round 2).
export const NOT_CONFIRMED = `price not shown: ${NOT_CONFIRMED_WHY}`;
// withOthers: several variants share the size asked, so each names its other option values (a colour).
export function itemCell(e: Expected, f?: Facts, withOthers = false): string {
  const v = f?.observed_variant_id ?? e.variant_id;
  const size = f?.size ? `, size ${f.size}` : "";
  const others = withOthers && f?.others?.length ? `, other options ${f.others.map((o) => (o === OTHER_HIDDEN ? o : `"${o}"`)).join(", ")}` : "";
  return `${e.handle}${v ? ` variant ${v}` : ""}${size}${others}`;
}
export function row(e: Expected, s: Shown, now: Date, tz: string, withOthers = false): string {
  if (!s.show) return `${itemCell(e, s.facts, withOthers)} | ${e.host} | ${s.why} | | | `;
  const f = s.facts;
  const a = age(f.read_at, now);
  return [
    itemCell(e, f, withOthers), f.observed_host,
    f.currency ? `${shownMoney(f.price, f.currency)} ${f.currency} (catalog price at ${clock(f.read_at, tz)}, before tax and shipping; the checkout governs)` : f.currency_unconfirmed ? NOT_CONFIRMED : NO_CURRENCY,
    f.currency && f.was_price ? `${shownMoney(f.was_price, f.currency)} ${f.currency}` : "none",
    `${STOCK_WORDS[f.stock_ship]}; pickup: unknown; in store: unknown`,
    `${clock(f.read_at, tz)}, ${a.words}`,
  ].join(" | ");
}
