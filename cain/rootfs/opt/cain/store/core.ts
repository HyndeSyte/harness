// The store price and stock reader's pure parts (Cain 0.20.1, fixed in 0.20.2): the address, the allowed stores, the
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
  stock_ship: Stock;             // the catalog's "available": orderable on the store's site, never "in stock"
  stock_pickup: "unknown";
  stock_store: "unknown";
  size: string | null;           // a closed size token, or null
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
export const CURRENCIES: ReadonlySet<string> = new Set(["USD", "CAD", "EUR", "GBP", "AUD", "NZD", "CHF", "SEK", "DKK", "NOK", "MXN", "JPY"]);

// Money, one scale per endpoint (round 1). product.js gives whole cents as integers; product.json and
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
// Waist and inseam as two options (Cain 0.20.2): a store may list them apart ("Waist" 32, "Inseam" 32). They
// are joined into the one WxL token when the catalog's option names say which is which (a closed list of
// names, matched and never shown), or, with no names, when the two whole numbers can be told apart by range
// (waist 24 to 50, inseam 26 to 38). Two numbers that could be either way round and differ give no size.
const WAIST_NAMES = /^(waist|waist size|size|w)$/;
const LENGTH_NAMES = /^(inseam|length|leg|leg length|inseam length|l)$/;
const WHOLE = (v: unknown): number | null => (typeof v === "string" && /^\d{2}$/.test(v.trim()) ? Number(v.trim()) : typeof v === "number" && Number.isInteger(v) ? v : null);
const isWaist = (n: number) => n >= 24 && n <= 50;
const isLength = (n: number) => n >= 26 && n <= 38;
// The option names a product lists, in order: product.js gives strings, the .json endpoints objects with a name.
export function optionNames(options: unknown): (string | null)[] {
  if (!Array.isArray(options)) return [];
  return options.slice(0, 3).map((o: any) => {
    const n = typeof o === "string" ? o : typeof o?.name === "string" ? o.name : null;
    return n && n.length <= 40 ? n.trim().toLowerCase() : null;
  });
}
export function waistInseam(values: unknown[], names: (string | null)[]): string | null {
  const vals = values.slice(0, 3);
  const tok = (w: number | null, l: number | null) => (w !== null && l !== null && isWaist(w) && isLength(l) && SIZES.has(`${w}x${l}`) ? `${w}x${l}` : null);
  if (names.some((n) => n !== null)) {
    const wi = names.findIndex((n) => n !== null && WAIST_NAMES.test(n));
    const li = names.findIndex((n) => n !== null && LENGTH_NAMES.test(n));
    if (wi < 0 || li < 0 || wi === li) return null;
    return tok(WHOLE(vals[wi]), WHOLE(vals[li]));
  }
  const nums = vals.map(WHOLE);
  const idx = nums.map((n, i) => (n !== null ? i : -1)).filter((i) => i >= 0);
  if (idx.length !== 2) return null;
  const [a, b] = [nums[idx[0]]!, nums[idx[1]]!];
  const ab = tok(a, b), ba = tok(b, a);
  if (ab && ba) return ab === ba ? ab : null;
  return ab ?? ba;
}

export function askedSize(v: string | null | undefined): string | null | undefined {
  if (v === null || v === undefined) return null;
  return sizeToken(v) ?? undefined;
}

type RawProduct = { id: unknown; handle: unknown; variants: unknown; options?: unknown };
type Money = (v: unknown) => string | null | undefined;
type Parser = { money: Money; find: (body: unknown, handle: string) => { found: RawProduct | null; shape: boolean }; currency: (variant: any) => string | null };

// The currency a store's cart.js states (Cain 0.20.2): its top-level "currency", from the closed list, and
// nothing else of the cart is looked at. Anything else is not stated.
export function cartCurrency(body: unknown): string | null {
  const b = body as any;
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  return typeof b.currency === "string" && CURRENCIES.has(b.currency) ? b.currency : null;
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
// storeCurrency (Cain 0.20.2): the currency the same store stated for the same visitor in its own cart.js, read
// in the same call. It applies only to product.js, whose prices are in that visitor's currency and which
// states none of its own; a variant that states its own currency keeps it. Never guessed from the domain.
export function factsFrom(p: RawProduct, endpoint: Endpoint, host: string, readAt: Date, storeCurrency: string | null = null): { ok: true; facts: Facts[] } | Refusal {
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
    const currency = parser.currency(v) ?? (endpoint === "product.js" && storeCurrency !== null && CURRENCIES.has(storeCurrency) ? storeCurrency : null);
    const opts = [v.option1, v.option2, v.option3];
    const wl = waistInseam(opts, names);
    const sizes = wl ? [wl] : [...opts, ...(Array.isArray(v.options) ? v.options : [])].map(sizeToken).filter(Boolean) as string[];
    const f: Facts = {
      observed_product_id: pid, observed_handle: handle, observed_variant_id: vid, observed_host: host,
      price, was_price: cmp && wasCurrencyOk(v, currency) && cents(cmp) > cents(price) ? cmp : null, currency,
      stock_ship: stock, stock_pickup: "unknown", stock_store: "unknown",
      size: sizes.length === 1 || new Set(sizes).size === 1 ? sizes[0] ?? null : null,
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
  if (f.was_price !== null && f.currency === null) return "not read: was_price breaks its pattern";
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
export function choose(e: Expected, all: Facts[], size: string | null): { rows: Shown[]; chose: string } {
  if (e.variant_id) {
    const hit = all.find((f) => f.observed_variant_id === e.variant_id);
    if (hit) return { rows: [compare(e, hit)], chose: `variant ${e.variant_id}, as asked` };
    const seen = all.slice(0, 5).map((f) => f.observed_variant_id).join(", ");
    return { rows: [{ show: false, why: `not read: the variant id differed (expected ${e.variant_id}, the product has ${seen}${all.length > 5 ? " and others" : ""})` }], chose: `variant ${e.variant_id}, as asked` };
  }
  const pool = size ? all.filter((f) => f.size === size) : all;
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
export function itemCell(e: Expected, f?: Facts): string {
  const v = f?.observed_variant_id ?? e.variant_id;
  const size = f?.size ? `, size ${f.size}` : "";
  return `${e.handle}${v ? ` variant ${v}` : ""}${size}`;
}
export function row(e: Expected, s: Shown, now: Date, tz: string): string {
  if (!s.show) return `${itemCell(e, s.facts)} | ${e.host} | ${s.why} | | | `;
  const f = s.facts;
  const a = age(f.read_at, now);
  return [
    itemCell(e, f), f.observed_host,
    f.currency ? `${f.price} ${f.currency} (catalog price at ${clock(f.read_at, tz)}, before tax and shipping; the checkout governs)` : NO_CURRENCY,
    f.currency && f.was_price ? `${f.was_price} ${f.currency}` : "none",
    `${STOCK_WORDS[f.stock_ship]}; pickup: unknown; in store: unknown`,
    `${clock(f.read_at, tz)}, ${a.words}`,
  ].join(" | ");
}
