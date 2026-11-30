// The store price and stock reader's pure parts (Cain 0.20.1): the address, the allowed stores, the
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

// Retailers whose dated listings may stand for stock or price in the indexed fallback, besides the store
// itself. Cain adds more to the same list file as "retailer <host>" lines.
export const BUILTIN_RETAILERS = ["huckberry.com", "nordstrom.com", "zappos.com", "rei.com", "backcountry.com", "bloomingdales.com", "dillards.com", "mrporter.com"] as const;
export function readRetailers(text: string | null): Set<string> {
  const s = new Set<string>(BUILTIN_RETAILERS);
  for (const line of (text ?? "").split("\n")) {
    const m = line.replace(/#.*/, "").trim().match(/^retailer\s+(\S+)$/i);
    const h = m ? plainHost(m[1]) : null;
    if (h && !isAmazonHost(h)) s.add(h);
  }
  return s;
}
export function storesOnly(text: string | null): Set<string> {
  return readStoreList((text ?? "").split("\n").filter((l) => !/^\s*retailer\s/i.test(l)).join("\n"));
}

// ---- strict facts ---------------------------------------------------------------------------------

export type Facts = {
  observed_product_id: string;
  observed_handle: string;
  observed_variant_id: string;
  observed_host: string;
  price: string;                 // money, two decimals
  was_price: string | null;      // the compare-at price, only when above the price
  stock_ship: Stock;
  stock_pickup: "unknown";
  stock_store: "unknown";
  size: string | null;           // a closed size token, or null
  read_at: string;               // the Pi's clock, ISO
  endpoint: Endpoint;
};
export type Endpoint = "product.js" | "product.json" | "collection products.json" | "products.json";

const MONEY = /^\d{1,6}\.\d{2}$/;
export const FACT_PATTERNS: Record<keyof Omit<Facts, "was_price" | "size" | "stock_pickup" | "stock_store" | "endpoint">, RegExp> = {
  observed_product_id: ID, observed_handle: HANDLE, observed_variant_id: ID, observed_host: HOST,
  price: MONEY, stock_ship: /^(in_stock|out_of_stock|unknown)$/, read_at: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/,
};

// Money from the catalog: a string "128.00" (products.json, product.json) or whole cents (product.js).
export function money(v: unknown, cents: boolean): string | null | undefined {
  if (v === null || v === undefined || v === "") return null;
  if (cents) {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > 99_999_999) return undefined;
    return `${Math.floor(v / 100)}.${String(v % 100).padStart(2, "0")}`;
  }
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
export function sizeToken(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim().toLowerCase();
  if (t in SIZE_WORDS) return SIZE_WORDS[t];
  if (/^\d{1,2}(\.5)?$/.test(t)) return t;                 // shoe and numeric sizes
  if (/^\d{2}\s?x\s?\d{2}$/.test(t)) return t.replace(/\s/g, "");   // waist x inseam
  return null;
}
export function askedSize(v: string | null | undefined): string | null | undefined {
  if (v === null || v === undefined) return null;
  return sizeToken(v) ?? undefined;
}

type RawProduct = { id: unknown; handle: unknown; variants: unknown };

// Which product in a catalog answer is the one asked for, by handle. Only that product's own fields
// are looked at; every other product in a products.json page is skipped unread.
export function findProduct(body: unknown, endpoint: Endpoint, handle: string): { found: RawProduct | null; shape: boolean } {
  const b = body as any;
  if (endpoint === "product.js") return b && typeof b === "object" && !Array.isArray(b) && "variants" in b ? { found: b, shape: true } : { found: null, shape: false };
  if (endpoint === "product.json") return b?.product && typeof b.product === "object" ? { found: b.product, shape: true } : { found: null, shape: false };
  if (!b || !Array.isArray(b.products)) return { found: null, shape: false };
  return { found: b.products.find((p: any) => p && p.handle === handle) ?? null, shape: true };
}

// The facts for every variant of the product read, or the reason the whole read is refused.
export function factsFrom(p: RawProduct, endpoint: Endpoint, host: string, readAt: Date): { ok: true; facts: Facts[] } | Refusal {
  const pid = idOf(p.id);
  const handle = typeof p.handle === "string" ? p.handle : "";
  if (!pid) return { ok: false, why: "not read: the product id breaks its pattern" };
  if (!HANDLE.test(handle)) return { ok: false, why: "not read: the product handle breaks its pattern" };
  if (!Array.isArray(p.variants) || !p.variants.length) return { ok: false, why: "not read: the product lists no variants" };
  if (p.variants.length > 250) return { ok: false, why: "not read: the product lists more variants than a catalog allows" };
  const isCents = endpoint === "product.js";
  const out: Facts[] = [];
  for (const v of p.variants as any[]) {
    const vid = idOf(v?.id);
    if (!vid) return { ok: false, why: "not read: a variant id breaks its pattern" };
    const price = money(v.price, isCents);
    if (!price) return { ok: false, why: `not read: variant ${vid}'s price breaks its pattern` };
    const cmp = money(v.compare_at_price, isCents);
    if (cmp === undefined) return { ok: false, why: `not read: variant ${vid}'s compare-at price breaks its pattern` };
    let stock: Stock = "unknown";
    if (v.available === true) stock = "in_stock";
    else if (v.available === false) stock = "out_of_stock";
    else if (v.available !== undefined && v.available !== null) return { ok: false, why: `not read: variant ${vid}'s availability breaks its pattern` };
    const sizes = [v.option1, v.option2, v.option3, ...(Array.isArray(v.options) ? v.options : [])].map(sizeToken).filter(Boolean) as string[];
    const f: Facts = {
      observed_product_id: pid, observed_handle: handle, observed_variant_id: vid, observed_host: host,
      price, was_price: cmp && cents(cmp) > cents(price) ? cmp : null,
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

export const HEADER = "Item | Store | Price | Was | Stock (the store's website says) | Read";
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
const STOCK_WORDS: Record<Stock, string> = { in_stock: "in stock", out_of_stock: "out of stock", unknown: "unknown" };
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
    `$${f.price} (catalog price at ${clock(f.read_at, tz)}, before tax and shipping; the checkout governs)`,
    f.was_price ? `$${f.was_price}` : "none",
    `ships: ${STOCK_WORDS[f.stock_ship]}; pickup: unknown; in store: unknown`,
    `${clock(f.read_at, tz)}, ${a.words}`,
  ].join(" | ");
}
