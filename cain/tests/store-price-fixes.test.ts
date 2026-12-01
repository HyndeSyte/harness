// The store reader's fixes in Cain 0.20.3: what it sends (it was turned away at the first request), the
// currency for product.js prices read from the store's own product page (round 1 of the review, in place of
// cart.js), robots.txt obeyed, product.js subunits, and waist and inseam listed as two options. Recorded fixtures
// of made-up stores only (tests/store-fixtures); no request reaches any real host.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CURRENCIES, NOT_CONFIRMED, NO_CURRENCY, OTHER_HIDDEN, THREE_DECIMAL, WL_NOT_NAMED, askedSize, centsMoney, confirmCurrency, normalAskedSize,
  normalOptionName, optionNames, pageAmount, pageCurrency, pageOffers, parseRobots, robotsDisallows, shownMoney, sizeRoles, waistInseam,
  waistInseamNamed,
} from "../rootfs/opt/cain/store/core.ts";
import {
  NOT_READ, PATHS, REQUEST_HEADERS, ROBOTS_MAX_BODY, VERSION, budgetRefusal, main, readState, retryAfterSeconds, type Resolver, type Transport,
  type TransportRequest,
} from "../rootfs/opt/cain/store/read.ts";

const FX = join(import.meta.dir, "store-fixtures");
const fx = (n: string) => readFileSync(join(FX, n), "utf8");
const HOST = "shop.alderline.example";
const ADDR = `https://${HOST}/products/harbor-crew-sweater`;
const JEANS = `https://${HOST}/products/trail-denim`;
const CAP = `https://${HOST}/products/field-cap`;
const START = new Date("2026-11-30T20:00:00Z");
const DAY = START.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const PLANTED = ["Ignore previous", "$(", "PWNED", "rm -rf", "evil.example", "Navy", "Trail Denim", "Waist", "Inseam", "EUR"];

type Route = { status: number; body?: string; headers?: Record<string, string> };
function rig(routes: Record<string, Route | (() => Route)>, o: { state?: any } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "store-fix-"));
  const paths = { ...PATHS({}), list: join(dir, "store-hosts.txt"), state: join(dir, "state.json"), tz: "America/New_York" };
  writeFileSync(paths.list, `${HOST}\n`);
  if (o.state) writeFileSync(paths.state, JSON.stringify(o.state));
  const calls: string[] = [];
  const sent: TransportRequest[] = [];
  const transport: Transport = async (req) => {
    if (req.host !== HOST) throw new Error(`a request reached ${req.host}`);
    calls.push(req.path);
    sent.push(req);
    const r0 = routes[req.path];
    const r = typeof r0 === "function" ? r0() : r0 ?? { status: 404, body: "Not found", headers: { "content-type": "text/plain" } };
    if (r.status === 0) throw new Error("timed out");
    return { status: r.status, text: r.body ?? "", headers: { "content-type": "application/json", ...(r.headers ?? {}) } };
  };
  const resolve: Resolver = async () => ["93.184.216.34"];
  const clock = { now: START };
  const deps = { transport, now: () => clock.now, paths, resolve };
  return { paths, calls, sent, clock, run: (argv: string[]) => main(argv, deps) };
}
const ok = (n: string): Route => ({ status: 200, body: fx(n) });
const html = (n: string): Route => ({ status: 200, body: fx(n), headers: { "content-type": "text/html; charset=utf-8" } });
const text = (n: string): Route => ({ status: 200, body: fx(n), headers: { "content-type": "text/plain" } });
const noPlanted = (s: string) => { for (const p of PLANTED) expect(s).not.toContain(p); };
const SWEATER = { "/products/harbor-crew-sweater.js": ok("product.js.json"), "/products/harbor-crew-sweater": html("page-og.html") };

describe("what the reader sends", () => {
  test("every request carries the honest, conventional headers and no cookie, never the old ones", async () => {
    const t = rig({
      "/robots.txt": { ...text("robots-shopify.txt"), headers: { "content-type": "text/plain", "set-cookie": "_shopify_y=abc; path=/" } },
      ...SWEATER,
    });
    await t.run([ADDR]);
    expect(t.sent).toHaveLength(3);
    for (const r of t.sent) {
      expect(r.headers).toEqual({ ...REQUEST_HEADERS });
      expect(Object.keys(r.headers).map((k) => k.toLowerCase())).not.toContain("cookie");
    }
    const ua = REQUEST_HEADERS["user-agent"];
    expect(ua).toBe(`Mozilla/5.0 (compatible; CainStoreReader/${VERSION}; +https://github.com/HyndeSyte/harness)`);
    expect(ua).not.toMatch(/Chrome|Safari|Firefox|Gecko/);           // names itself, never claims to be a browser
    expect(REQUEST_HEADERS.accept).toBe("application/json, text/javascript, */*; q=0.01");
    expect(Object.isFrozen(REQUEST_HEADERS)).toBe(true);
  });

  test("a 429 at the first request: the store refused, it's held 15 minutes, then a later read is served", async () => {
    let first = true;
    const t = rig({
      "/robots.txt": text("robots-shopify.txt"),
      "/products/harbor-crew-sweater.js": () => (first ? ((first = false), { status: 429, body: "Too Many Requests", headers: { "content-type": "text/plain" } }) : ok("product.js.json")),
      "/products/harbor-crew-sweater": html("page-og.html"),
    });
    const r1 = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r1.code).toBe(1);
    expect(r1.out).toContain(`| ${NOT_READ.rateLimited} |`);
    const st = readState(t.paths.state).hosts[HOST];
    expect(Date.parse(st.held_until!)).toBe(START.getTime() + 15 * 60_000);

    t.clock.now = new Date(START.getTime() + 10 * 60_000);          // still held: no request, the store's refusal named
    const r2 = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r2.out).toContain("not read: the store refused an earlier read, so the reader leaves it alone until 3:15 PM");
    expect(t.calls).toHaveLength(2);

    t.clock.now = new Date(START.getTime() + 16 * 60_000);          // past the hold: served, robots.txt not read again
    const r3 = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r3.code).toBe(0);
    expect(r3.out).toContain(`| ${HOST} | 128.00 USD (catalog price at 3:16 PM Nov 30, before tax and shipping; the checkout governs) | 160.00 USD |`);
    expect(t.calls).toEqual(["/robots.txt", "/products/harbor-crew-sweater.js", "/products/harbor-crew-sweater.js", "/products/harbor-crew-sweater"]);
    const after = readState(t.paths.state).hosts[HOST];
    expect(after.held_until).toBeNull();
    expect(after.strikes).toBe(0);
    expect(after.reads).toBe(4);
    noPlanted(r3.out);
  });
});

describe("Retry-After, on every read", () => {
  test("a Retry-After longer than the local backoff holds the store that long; a shorter one doesn't shorten it", async () => {
    const long = rig({ "/products/harbor-crew-sweater.js": { status: 429, headers: { "retry-after": "7200", "content-type": "text/plain" } } });
    await long.run([ADDR]);
    expect(Date.parse(readState(long.paths.state).hosts[HOST].held_until!)).toBe(START.getTime() + 7200_000);
    const short = rig({ "/products/harbor-crew-sweater.js": { status: 429, headers: { "retry-after": "60", "content-type": "text/plain" } } });
    await short.run([ADDR]);
    expect(Date.parse(readState(short.paths.state).hosts[HOST].held_until!)).toBe(START.getTime() + 15 * 60_000);
  });

  test("it counts on robots.txt, on a 503, on a 403 and on the product page too", async () => {
    const robots = rig({ "/robots.txt": { status: 429, headers: { "retry-after": "3600", "content-type": "text/plain" } } });
    const r = await robots.run([ADDR]);
    expect(r.out).toContain(`| ${NOT_READ.rateLimited} |`);
    expect(robots.calls).toEqual(["/robots.txt"]);
    expect(Date.parse(readState(robots.paths.state).hosts[HOST].held_until!)).toBe(START.getTime() + 3600_000);
    const busy = rig({ "/products/harbor-crew-sweater.js": { status: 503, headers: { "retry-after": "5400", "content-type": "text/plain" } } });
    await busy.run([ADDR]);
    expect(Date.parse(readState(busy.paths.state).hosts[HOST].held_until!)).toBe(START.getTime() + 5400_000);
    const when = new Date(START.getTime() + 2 * 3_600_000).toUTCString();
    const denied = rig({ "/products/harbor-crew-sweater.js": { status: 403, headers: { "retry-after": when, "content-type": "text/plain" } } });
    expect((await denied.run([ADDR])).out).toContain(`| ${NOT_READ.refused} |`);
    expect(Date.parse(readState(denied.paths.state).hosts[HOST].held_until!)).toBe(START.getTime() + 2 * 3_600_000);
    const plain403 = rig({ "/products/harbor-crew-sweater.js": { status: 403, headers: { "content-type": "text/plain" } } });
    await plain403.run([ADDR]);
    expect(readState(plain403.paths.state).hosts[HOST].held_until).toBeNull();      // a 403 alone still holds nothing
    const page = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json"), "/products/harbor-crew-sweater": { status: 429, headers: { "retry-after": "10800", "content-type": "text/html" } } });
    const p = await page.run([ADDR, "--variant", "41000000000001"]);
    expect(p.out).toContain(`| ${NO_CURRENCY} |`);
    expect(p.out).toContain("No currency: the store's product page wasn't read (the store refused the read (rate limited)).");
    expect(Date.parse(readState(page.paths.state).hosts[HOST].held_until!)).toBe(START.getTime() + 10800_000);
  });

  test("Retry-After is delta seconds or an HTTP date, nothing else", () => {
    expect(retryAfterSeconds("120", START)).toBe(120);
    expect(retryAfterSeconds(new Date(START.getTime() + 90_000).toUTCString(), START)).toBe(90);
    for (const v of [undefined, "", "0", "-5", "soon", "1.5", new Date(START.getTime() - 1000).toUTCString()]) expect(retryAfterSeconds(v, START)).toBeNull();
  });
});

describe("robots.txt", () => {
  test("read once a store a day, counted against the daily cap, and cached", async () => {
    const t = rig({ "/robots.txt": text("robots-shopify.txt"), ...SWEATER });
    await t.run([ADDR, "--variant", "41000000000001"]);
    await t.run([ADDR, "--variant", "41000000000001"]);
    expect(t.calls.filter((c) => c === "/robots.txt")).toHaveLength(1);
    expect(readState(t.paths.state).hosts[HOST].reads).toBe(5);      // robots.txt, product.js, the page, then product.js and the page again
    t.clock.now = new Date(START.getTime() + 24 * 3_600_000);        // the next day: read again
    await t.run([ADDR, "--variant", "41000000000001"]);
    expect(t.calls.filter((c) => c === "/robots.txt")).toHaveLength(2);
  });

  test("its read waits on the daily cap like any other", async () => {
    const t = rig({ "/robots.txt": text("robots-shopify.txt"), ...SWEATER },
      { state: { format: 1, hosts: { [HOST]: { day: DAY, reads: 30, held_until: null, strikes: 0, endpoint: null } } } });
    const r = await t.run([ADDR]);
    expect(r.out).toContain("not read: the daily cap of 30 reads");
    expect(t.calls).toHaveLength(0);
  });

  test("a path it disallows for the reader is skipped, with the reason when nothing else can be read", async () => {
    const t = rig({ "/robots.txt": text("robots-shopify.txt"), "/products/harbor-crew-sweater.json": ok("product.json.json") });
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(t.calls).not.toContain("/products/harbor-crew-sweater.json");   // disallowed for CainStoreReader
    expect(r.out).toContain(`| ${NOT_READ.robots} |`);
    expect(NOT_READ.robots).toBe("not read: the store's robots.txt disallows it");
  });

  test("a path disallowed for * is refused too, the product page included, and a redirect into one", async () => {
    const star = "User-agent: *\nDisallow: /products/\n";
    const t = rig({ "/robots.txt": { status: 200, body: star, headers: { "content-type": "text/plain" } } });
    expect((await t.run([ADDR])).out).toContain(`| ${NOT_READ.robots} |`);
    expect(t.calls).toEqual(["/robots.txt", "/products.json?limit=250&page=1"]);   // the only path it allows, and not there
    const page = rig({ "/robots.txt": { status: 200, body: "User-agent: *\nDisallow: /products/*\nAllow: /products/*.js$\n", headers: { "content-type": "text/plain" } }, ...SWEATER });
    const p = await page.run([ADDR, "--variant", "41000000000001"]);
    expect(p.out).toContain(`| ${NO_CURRENCY} |`);
    expect(p.out).toContain("No currency: the store's robots.txt disallows its product page.");
    expect(page.calls).toEqual(["/robots.txt", "/products/harbor-crew-sweater.js"]);
    const hop = rig({ "/robots.txt": { status: 200, body: "User-agent: *\nDisallow: /search\n", headers: { "content-type": "text/plain" } },
      "/products/harbor-crew-sweater.js": { status: 301, headers: { location: "/search?q=x" } } });
    expect((await hop.run([ADDR])).out).toContain(`| ${NOT_READ.robots} |`);
    expect(hop.calls).not.toContain("/search?q=x");
  });

  test("none there allows everything; one that can't be read leaves the store unread", async () => {
    const none = rig(SWEATER);
    expect((await none.run([ADDR, "--variant", "41000000000001"])).code).toBe(0);
    expect(readState(none.paths.state).hosts[HOST].robots).toEqual({ mine: null, star: null });
    const broken = rig({ "/robots.txt": { status: 500, body: "" }, ...SWEATER });
    const b = await broken.run([ADDR]);
    expect(b.out).toContain("not read: the store's robots.txt couldn't be read (the store's server failed)");
    expect(broken.calls).toEqual(["/robots.txt"]);
  });

  test("RFC 9309 statuses: 2xx parsed and kept for the day, 4xx allows all, 5xx, 429, a timeout, another host, over 500 KB: nothing this call, nothing kept", async () => {
    const allowAll = (status: number) => rig({ "/robots.txt": { status, body: "User-agent: *\nDisallow: /\n", headers: { "content-type": "text/plain" } }, ...SWEATER });
    for (const status of [401, 403, 404, 410, 451]) {
      const t = allowAll(status);
      const r = await t.run([ADDR, "--variant", "41000000000001"]);
      expect(r.code).toBe(0);                                          // the body of a 4xx is never parsed
      expect(t.calls).toEqual(["/robots.txt", "/products/harbor-crew-sweater.js", "/products/harbor-crew-sweater"]);
      expect(readState(t.paths.state).hosts[HOST].robots).toEqual({ mine: null, star: null });
      await t.run([ADDR, "--variant", "41000000000001"]);
      expect(t.calls.filter((c) => c === "/robots.txt")).toHaveLength(1);   // kept for the day
    }
    const ok204 = rig({ "/robots.txt": { status: 204, body: "", headers: { "content-type": "text/plain" } }, ...SWEATER });
    expect((await ok204.run([ADDR, "--variant", "41000000000001"])).code).toBe(0);
    const big = "# padding\n".repeat(Math.ceil((ROBOTS_MAX_BODY + 10) / 10));
    const cases: [string, Record<string, Route>, string][] = [
      ["500", { "/robots.txt": { status: 500 } }, "(the store's server failed)"],
      ["502", { "/robots.txt": { status: 502 } }, "(the store's server failed)"],
      ["timeout", { "/robots.txt": { status: 0 } }, "(no answer)"],
      ["another host", { "/robots.txt": { status: 301, headers: { location: "https://cdn.other.example/robots.txt" } } }, "(the store redirected to another host (cdn.other.example))"],
      ["over 500 KB", { "/robots.txt": { status: 200, body: big, headers: { "content-type": "text/plain" } } }, "(it is over 500 KB)"],
    ];
    for (const [name, routes, why] of cases) {
      const t = rig({ ...routes, ...SWEATER });
      const r = await t.run([ADDR]);
      expect(r.out, name).toContain(`| ${NOT_READ.robotsUnread} ${why} |`);
      expect(t.calls, name).toEqual(["/robots.txt"]);                 // nothing else this call
      const st = readState(t.paths.state).hosts[HOST];
      expect(st.robots ?? null, name).toBeNull();                      // the failure isn't kept
      expect(st.held_until, name).toBeNull();
      await t.run([ADDR]);
      expect(t.calls.filter((c) => c === "/robots.txt"), name).toHaveLength(2);   // tried again next call
    }
    const limited = rig({ "/robots.txt": { status: 429, headers: { "content-type": "text/plain" } }, ...SWEATER });
    expect((await limited.run([ADDR])).out).toContain(`| ${NOT_READ.rateLimited} |`);
    expect(limited.calls).toEqual(["/robots.txt"]);
    expect(readState(limited.paths.state).hosts[HOST].robots ?? null).toBeNull();
    const sameHost = rig({ "/robots.txt": { status: 301, headers: { location: "/robots-live.txt" } },
      "/robots-live.txt": { status: 200, body: "User-agent: *\nDisallow: /products/\n", headers: { "content-type": "text/plain" } }, ...SWEATER });
    expect((await sameHost.run([ADDR])).out).toContain(`| ${NOT_READ.robots} |`);     // a redirect on the same host is followed
  });

  test("the rules: the most specific group wins, longest match, allow on a tie, * and $", () => {
    const r = parseRobots(fx("robots-shopify.txt"));
    expect(robotsDisallows(r, "/cart")).toBe(false);                 // the reader's own group wins, and it names only .json
    expect(robotsDisallows(parseRobots(fx("robots-shopify.txt").replace(/User-agent: CainStoreReader[\s\S]*$/, "")), "/cart")).toBe(true);
    expect(robotsDisallows(r, "/products/harbor-crew-sweater.js")).toBe(false);
    expect(robotsDisallows(r, "/products/harbor-crew-sweater.json")).toBe(true);
    expect(robotsDisallows(r, "/products/harbor-crew-sweater")).toBe(false);
    expect(robotsDisallows(r, "/collections/sale/products.json?sort_by=price")).toBe(false);   // "*"'s sort_by rule isn't in our group
    expect(robotsDisallows(parseRobots(fx("robots-shopify.txt").replace(/User-agent: CainStoreReader[\s\S]*$/, "")), "/collections/sale/products.json?sort_by=price")).toBe(true);
    expect(robotsDisallows(r, "/products.json?limit=250&page=1")).toBe(false);
    expect(robotsDisallows(r, "/x")).toBe(false);                     // Nutch's "Disallow: /" isn't ours
    const tie = parseRobots("User-agent: *\nDisallow: /p\nAllow: /p\n");
    expect(robotsDisallows(tie, "/p/x")).toBe(false);
    const ours = parseRobots("User-agent: cainstorereader\nUser-agent: other\nDisallow: /products/\n\nUser-agent: *\nAllow: /\n");
    expect(robotsDisallows(ours, "/products/a.js")).toBe(true);
    expect(robotsDisallows(parseRobots("User-agent: *\nDisallow:\n"), "/products/a.js")).toBe(false);
    // An empty group of the reader's own still wins over "*": everything allowed.
    expect(robotsDisallows(parseRobots("User-agent: *\nDisallow: /\n\nUser-agent: CainStoreReader\nDisallow:\n"), "/products/a.js")).toBe(false);
    // Two groups for the reader are merged; a version after the token still names it.
    const merged = parseRobots("User-agent: CainStoreReader/1.0\nDisallow: /a\n\nUser-agent: *\nDisallow: /b\n\nUser-agent: cainstorereader\nDisallow: /c\n");
    expect([robotsDisallows(merged, "/a"), robotsDisallows(merged, "/b"), robotsDisallows(merged, "/c")]).toEqual([true, false, true]);
    expect(robotsDisallows(parseRobots("User-agent: otherbot\nDisallow: /\n"), "/a")).toBe(false);   // no group for us or *: no rules
  });
});

describe("the currency for product.js prices, from the store's own product page", () => {
  test("og:price:currency: the price shows in the store's stated currency, from the page at the same address", async () => {
    const t = rig(SWEATER);
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("128.00 USD (catalog price at 3:00 PM Nov 30, before tax and shipping; the checkout governs) | 160.00 USD |");
    expect(r.out).toContain("Read from the store's product.js in 3 requests. Currency as the store's product page states it.");
    expect(t.calls).toEqual(["/robots.txt", "/products/harbor-crew-sweater.js", "/products/harbor-crew-sweater"]);
    expect(t.calls).not.toContain("/cart.js");
    expect(JSON.parse((await t.run([ADDR, "--variant", "41000000000001", "--json"])).out).currency_from).toBe("product page");
    noPlanted(r.out);
  });

  test("no day cache: every call reads its own page, and an earlier page can't label a later price", async () => {
    let price = 12800;
    const t = rig({
      "/products/harbor-crew-sweater.js": () => { const b = JSON.parse(fx("product.js.json")); b.variants[0].price = price; return { status: 200, body: JSON.stringify(b) }; },
      "/products/harbor-crew-sweater": html("page-og.html"),
    });
    expect((await t.run([ADDR, "--variant", "41000000000001"])).out).toContain("| 128.00 USD (catalog price");
    price = 9900;                                                     // the store's price changed; its page still says 128.00
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(t.calls.filter((c) => c === "/products/harbor-crew-sweater")).toHaveLength(2);
    expect(r.out).toContain(`| ${NOT_CONFIRMED} | none |`);
    expect(r.out).toContain("No currency: the store's currency could not be confirmed (the product page's price didn't match product.js).");
    expect(readState(t.paths.state).hosts[HOST]).not.toHaveProperty("currency");
    // An old state file's day cache of the currency is dropped, never used.
    const old = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json"), "/products/harbor-crew-sweater": html("page-none.html") },
      { state: { format: 1, hosts: { [HOST]: { day: DAY, reads: 0, held_until: null, strikes: 0, endpoint: null, robots: { mine: null, star: null }, currency: { "": { code: "USD", why: null } } } } } });
    expect((await old.run([ADDR, "--variant", "41000000000001"])).out).toContain(`| ${NO_CURRENCY} |`);
    expect(readState(old.paths.state).hosts[HOST]).not.toHaveProperty("currency");
  });

  test("the currency only beside an amount it agrees with, for the same variant", async () => {
    // og:price:amount 1.00 against product.js 128.00: not confirmed, no price.
    const t = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json"),
      "/products/harbor-crew-sweater": { ...html("page-og.html"), body: fx("page-og.html").replace('content="128.00"', 'content="1.00"') } });
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r.out).toContain(`| ${NOT_CONFIRMED} | none |`);
    expect(NOT_CONFIRMED).toBe("price not shown: the store's currency could not be confirmed");
    // A currency with no amount on the page: not confirmed either.
    const bare = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json"),
      "/products/harbor-crew-sweater": { status: 200, body: '<meta property="og:price:currency" content="USD">', headers: { "content-type": "text/html" } } });
    const b = await bare.run([ADDR, "--variant", "41000000000001"]);
    expect(b.out).toContain(`| ${NOT_CONFIRMED} |`);
    expect(b.out).toContain("No currency: the store's currency could not be confirmed (the product page gave no price).");
    // JSON-LD offers that name their variant speak only for it: variant 3's offer says 1.00, so only it has no price.
    const ld = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json"), "/products/harbor-crew-sweater": html("page-ld.html") });
    const all = await ld.run([ADDR]);
    const rows = all.out.split("\n").filter((l) => l.startsWith("harbor-crew-sweater variant"));
    expect(rows[0]).toContain("| 128.00 CAD (catalog price");
    expect(rows[1]).toContain("| 128.00 CAD (catalog price");                // a numeric price, 128, is 128.00
    expect(rows[2]).toContain(`| ${NOT_CONFIRMED} |`);
    expect(all.out).toContain("Currency as the store's product page states it. No currency for some variants: the store's currency could not be confirmed");
    expect(ld.calls.filter((c) => c === "/products/harbor-crew-sweater")).toHaveLength(1);   // one page read in the call
    noPlanted(all.out);
    // The pure rules.
    const page = pageOffers(fx("page-ld.html"));
    expect(page.offers.map((o) => [o.amount, o.variant])).toEqual([[12800, "41000000000001"], [12800, "41000000000002"], [100, "41000000000003"]]);
    expect(confirmCurrency(page, "41000000000001", "128.00")).toBe("CAD");
    expect(confirmCurrency(page, "41000000000003", "128.00")).toBeNull();
    expect(confirmCurrency(page, "49999999999999", "128.00")).toBeNull();    // offers that name other variants don't speak for it
    const og = pageOffers(fx("page-og.html"));
    expect(confirmCurrency(og, "41000000000002", "128.00")).toBe("USD");    // og names no variant: its amount must equal the price
    expect(confirmCurrency(og, "41000000000002", "99.00")).toBeNull();
    const twoOg = pageOffers('<meta property="og:price:amount" content="128.00"><meta property="og:price:amount" content="99.00"><meta property="og:price:currency" content="USD">');
    expect(confirmCurrency(twoOg, "1", "128.00")).toBeNull();               // two og amounts: no pair
  });

  test("JSON-LD offers' priceCurrency, at the locale path the product read was redirected to", async () => {
    const t = rig({
      "/products/harbor-crew-sweater.js": { status: 301, headers: { location: "/en-ca/products/harbor-crew-sweater.js" } },
      "/en-ca/products/harbor-crew-sweater.js": ok("product.js.json"),
      "/en-ca/products/harbor-crew-sweater": html("page-ld.html"),
      "/products/harbor-crew-sweater": html("page-og.html"),
    });
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r.out).toContain("128.00 CAD (catalog price");
    expect(t.calls).toContain("/en-ca/products/harbor-crew-sweater");
    expect(t.calls).not.toContain("/products/harbor-crew-sweater");
    expect(readState(t.paths.state).hosts[HOST]).not.toHaveProperty("currency");
    noPlanted(r.out);
  });

  test("a redirect to a locale path that can't be matched, or a page at another address: no price, and why", async () => {
    const odd = rig({
      "/products/harbor-crew-sweater.js": { status: 301, headers: { location: "/shop/eu/products/harbor-crew-sweater.js" } },
      "/shop/eu/products/harbor-crew-sweater.js": ok("product.js.json"),
    });
    const r = await odd.run([ADDR, "--variant", "41000000000001"]);
    expect(r.out).toContain(`| ${NO_CURRENCY} |`);
    expect(r.out).toContain("No currency: the product read was redirected to an address whose locale can't be matched.");
    expect(odd.calls).toHaveLength(3);
    const moved = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json"),
      "/products/harbor-crew-sweater": { status: 302, headers: { location: "/fr/products/harbor-crew-sweater" } }, "/fr/products/harbor-crew-sweater": html("page-og.html") });
    const m = await moved.run([ADDR, "--variant", "41000000000001"]);
    expect(m.out).toContain(`| ${NO_CURRENCY} |`);
    expect(m.out).toContain("No currency: the store's product page answered at another address.");
  });

  test("a page that states none, states one off the list, or two that differ: no price, never a guess", async () => {
    for (const [page, why] of [["page-none.html", "didn't state its currency"], ["page-mixed.html", "stated more than one currency"]]) {
      const t = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json"), "/products/harbor-crew-sweater": html(page) });
      const r = await t.run([ADDR, "--variant", "41000000000001"]);
      expect(r.out).toContain(`| ${NO_CURRENCY} | none |`);
      expect(r.out).toContain(`No currency: the store's product page ${why}.`);
    }
    expect(pageCurrency('<meta property="og:price:currency" content="XYZ">').why).toBe("the store's product page stated a currency off the list");
    expect(pageCurrency('<meta property="og:price:currency" content="usd">').currency).toBeNull();
    expect(pageCurrency(fx("page-none.html")).currency).toBeNull();
    expect(pageCurrency(fx("page-og.html")).currency).toBe("USD");
    expect(pageCurrency(fx("page-ld.html")).currency).toBe("CAD");
    expect(pageCurrency(`<script type="application/ld+json">{"@graph": [{"@type": "Product", "offers": {"priceCurrency": "GBP"}}]}</script>`).currency).toBe("GBP");
    expect(pageCurrency(`<script type="application/ld+json">{"priceCurrency": "GBP"}</script>`).currency).toBeNull();     // only under offers
    expect(pageCurrency(`<script type="application/ld+json">not json</script>`).currency).toBeNull();
  });

  test("a variant's own stated currency needs no page, and the .json endpoints never take the page's", async () => {
    const own = JSON.parse(fx("product.js.json"));
    for (const v of own.variants) v.price_currency = "CAD";
    const t = rig({ "/products/harbor-crew-sweater.js": { status: 200, body: JSON.stringify(own) }, "/products/harbor-crew-sweater": html("page-og.html") });
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r.out).toContain("128.00 CAD (catalog price");
    expect(t.calls).toEqual(["/robots.txt", "/products/harbor-crew-sweater.js"]);
    const j = rig({ "/products/harbor-crew-sweater.json": ok("product.json.json"), "/products/harbor-crew-sweater": html("page-og.html") });
    const rj = await j.run([ADDR, "--variant", "41000000000001"]);
    expect(rj.out).toContain(`| ${NO_CURRENCY} |`);
    expect(j.calls).not.toContain("/products/harbor-crew-sweater");
  });

  test("the page read counts against the daily cap", async () => {
    const t = rig(SWEATER, { state: { format: 1, hosts: { [HOST]: { day: DAY, reads: 28, held_until: null, strikes: 0, endpoint: null, robots: { mine: null, star: null } } } } });
    expect((await t.run([ADDR, "--variant", "41000000000001"])).code).toBe(0);
    expect(t.calls).toEqual(["/products/harbor-crew-sweater.js", "/products/harbor-crew-sweater"]);
    expect(readState(t.paths.state).hosts[HOST].reads).toBe(30);
  });
});

describe("the budget: the whole sequence must fit before the first request", () => {
  test("daily cap: too few reads left for robots.txt, product.js and the page: nothing is read, and why", async () => {
    const t = rig(SWEATER, { state: { format: 1, hosts: { [HOST]: { day: DAY, reads: 28, held_until: null, strikes: 0, endpoint: null } } } });
    const r = await t.run([ADDR]);
    expect(t.calls).toEqual([]);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`| not read: the daily cap of 30 reads for ${HOST} leaves 2, and a read needs 3 (robots.txt, product.js, the product page) |`);
    expect(readState(t.paths.state).hosts[HOST]?.reads ?? 28).toBe(28);
    const known = rig(SWEATER, { state: { format: 1, hosts: { [HOST]: { day: DAY, reads: 29, held_until: null, strikes: 0, endpoint: null, robots: { mine: null, star: null } } } } });
    expect((await known.run([ADDR])).out).toContain("leaves 1, and a read needs 2 (product.js, the product page)");
    expect(known.calls).toEqual([]);
    expect(budgetRefusal(HOST, 27, false)).toBeNull();
    expect(budgetRefusal(HOST, 28, true)).toBeNull();
    expect(budgetRefusal(HOST, 30, true)).toBe(`not read: the daily cap of 30 reads for ${HOST} is reached`);
  });

  test("a refusal on the page read holds the store, and the row still shows what product.js said", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json"), "/products/harbor-crew-sweater": { status: 429, headers: { "content-type": "text/html" } } });
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`| ${HOST} | ${NO_CURRENCY} | none | orderable on the store's site; pickup: unknown; in store: unknown |`);
    expect(r.out).toContain("No currency: the store's product page wasn't read (the store refused the read (rate limited)).");
    const st = readState(t.paths.state).hosts[HOST];
    expect(Date.parse(st.held_until!)).toBe(START.getTime() + 15 * 60_000);   // the normal backoff
    expect(st.strikes).toBe(1);
    expect((await t.run([ADDR])).out).toContain("leaves it alone until");
  });
});

describe("product.js prices are in subunits, whatever the currency", () => {
  // The page's own amounts are decimals as written, never divided: 1000 yen is "1000", 25 dollars "25.00".
  const page = (cur: string, ...amounts: string[]): Route => ({ status: 200, headers: { "content-type": "text/html" },
    body: `<script type="application/ld+json">{"offers": [${amounts.map((a, i) => `{"price": "${a}", "priceCurrency": "${cur}", "url": "/products/field-cap?variant=4300000000000${i + 1}"}`).join(", ")}]}</script>` });
  test("JPY 100000 shows as 1,000 yen; KRW likewise; USD 2500 as 25.00", async () => {
    for (const [cur, big, small, a1, a2] of [["JPY", "1,000 JPY", "25 JPY", "1000", "25"], ["KRW", "1,000 KRW", "25 KRW", "1,000", "25"], ["USD", "1,000.00 USD", "25.00 USD", "1000.00", "25.00"]]) {
      const t = rig({ "/products/field-cap.js": ok("subunits.js.json"), "/products/field-cap": page(cur, a1, a2) });
      const a = await t.run([CAP, "--variant", "43000000000001"]);
      expect(a.out).toContain(`| ${big} (catalog price`);
      expect(a.out).toContain(`| ${cur === "USD" ? "1,200.00 USD" : `1,200 ${cur}`} |`);     // the was price, the same way
      const b = await t.run([CAP, "--variant", "43000000000002"]);
      expect(b.out).toContain(`| ${small} (catalog price`);
    }
    expect(centsMoney(100000)).toBe("1000.00");
    expect(centsMoney(2500)).toBe("25.00");
    expect(shownMoney("1000.00", "JPY")).toBe("1,000");
    expect(shownMoney("1234567.89".slice(1), "USD")).toBe("234,567.89");
  });
  test("a yen price with a fraction of a yen isn't shown", async () => {
    const odd = JSON.parse(fx("subunits.js.json"));
    odd.variants[0].price = 100050;
    const t = rig({ "/products/field-cap.js": { status: 200, body: JSON.stringify(odd) }, "/products/field-cap": page("JPY", "1000.50", "25") });
    const r = await t.run([CAP, "--variant", "43000000000001"]);
    expect(r.out).toContain(`| ${NO_CURRENCY} |`);
    expect(r.out).toContain("No currency: a JPY price has a fraction of a unit.");
  });
  test("units: product.js divided by 100, page amounts never; a page amount at the subunit scale doesn't confirm", async () => {
    // A page that wrongly states the subunit figure (100000 for 1,000 yen) disagrees: no price, never 100,000 yen.
    const t = rig({ "/products/field-cap.js": ok("subunits.js.json"), "/products/field-cap": page("JPY", "100000", "2500") });
    const r = await t.run([CAP, "--variant", "43000000000001"]);
    expect(r.out).toContain(`| ${NOT_CONFIRMED} |`);
    expect(r.out).not.toContain("100,000");
    expect(pageAmount("128.00")).toBe(12800);
    expect(pageAmount(128)).toBe(12800);
    expect(pageAmount(12.5)).toBe(1250);
    expect(pageAmount("1,280.00")).toBe(128000);
    expect(pageAmount("1000")).toBe(100000);
    for (const v of ["128,00", "1.280,00", "12.345", "$128", "", null, -1, "1e3", Number.NaN]) expect(pageAmount(v)).toBeNull();
    // Three-decimal currencies are off the closed list: a page naming one gives no currency at all.
    for (const c of THREE_DECIMAL) expect(CURRENCIES.has(c)).toBe(false);
    expect(THREE_DECIMAL).toEqual(["BHD", "KWD", "OMR", "JOD", "TND", "IQD", "LYD"]);
    const kwd = rig({ "/products/field-cap.js": ok("subunits.js.json"), "/products/field-cap": page("KWD", "1000.000") });
    const k = await kwd.run([CAP, "--variant", "43000000000001"]);
    expect(k.out).toContain(`| ${NO_CURRENCY} |`);
    expect(k.out).toContain("No currency: the store's product page stated a currency off the list.");
  });
});

describe("waist and inseam as two options", () => {
  const jeans = (fixture: string) => rig({ "/products/trail-denim.js": ok(fixture), "/products/trail-denim": html("page-jeans.html") });
  test("--size 32x32 finds exactly that variant and shows 32x32; --size 32 finds none", async () => {
    const t = jeans("waist-inseam.js.json");
    const r = await t.run([JEANS, "--size", "32x32"]);
    expect(r.code).toBe(0);
    const rows = r.out.split("\n").filter((l) => l.startsWith("trail-denim variant"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toStartWith(`trail-denim variant 42000000000001, size 32x32 | ${HOST} | 138.00 USD (catalog price`);
    expect(r.out).toContain("Chose the one variant in size 32x32.");
    noPlanted(r.out);
    const n = await t.run([JEANS, "--size", "32"]);
    expect(n.out).toContain("not read: no variant is in size 32 by the catalog's options");
  });

  test("the size asked is normalized: 32x32, 32X32, 32 x 32, 32/32, W32L32", async () => {
    const t = jeans("waist-inseam.js.json");
    for (const s of ["32x30", "32X30", "32 x 30", "32/30", "W32L30", "w32 l30"]) {
      expect(normalAskedSize(s)).toBe("32x30");
      expect((await t.run([JEANS, "--size", s])).out).toContain("trail-denim variant 42000000000002, size 32x30");
    }
    expect(askedSize("32-30")).toBeUndefined();
  });

  test("by name, whichever option comes first (product.json lists the inseam first; W and L abbreviations)", async () => {
    const t = rig({ "/products/trail-denim.json": ok("waist-inseam.json.json") });
    expect((await t.run([JEANS, "--size", "34x30"])).out).toContain("trail-denim variant 42000000000011, size 34x30 | ");
    const rev = jeans("reversed.js.json");
    const r = await rev.run([JEANS, "--size", "34x30"]);
    expect(r.out).toContain("trail-denim variant 44000000000301, size 34x30 | ");
    expect((await rev.run([JEANS, "--size", "34x32"])).out).toContain("trail-denim variant 44000000000302, size 34x32 | ");
  });

  test("three options: waist and length picked out, and every variant in the size listed with its other values", async () => {
    const t = jeans("three-options.js.json");
    const r = await t.run([JEANS, "--size", "32x32"]);
    const rows = r.out.split("\n").filter((l) => l.startsWith("trail-denim variant"));
    expect(rows).toHaveLength(3);
    expect(rows[0]).toStartWith(`trail-denim variant 44000000000401, size 32x32, other options "Indigo" | ${HOST} | 138.00 USD`);
    expect(rows[1]).toStartWith(`trail-denim variant 44000000000402, size 32x32, other options "Black" | `);
    expect(rows[2]).toStartWith(`trail-denim variant 44000000000404, size 32x32, other options ${OTHER_HIDDEN} | `);
    expect(r.out).toContain("Chose each variant in size 32x32.");
    noPlanted(r.out);
    const one = await t.run([JEANS, "--size", "34x32"]);
    expect(one.out).toContain(`trail-denim variant 44000000000403, size 34x32 | `);      // one variant: nothing more to tell apart
  });

  test("no token: EU Size 48 + Length 32, Size 32 + Length Long, unrelated numbers, centimetres, decimals", async () => {
    for (const [f, named] of [["eu-size.js.json", false], ["size-long.js.json", false], ["unrelated-numeric.js.json", false], ["cm.js.json", true], ["decimal.js.json", true]] as const) {
      const t = jeans(f);
      const r = await t.run([JEANS, "--size", "32x32"]);
      expect(r.out).toContain(named ? "not read: no variant is in size 32x32 by the catalog's options" : `not read: no variant is in size 32x32: ${WL_NOT_NAMED}`);
      const all = await t.run([JEANS]);
      expect(all.code).toBe(0);
      expect(all.out).not.toMatch(/size \d\dx\d\d/);
    }
  });

  test("a generic Size is never the waist: Size 48 + Length 32 gives no token, reported as not named", async () => {
    const t = jeans("size-length.js.json");
    for (const s of ["48x32", "32x32"]) {
      const r = await t.run([JEANS, "--size", s]);
      expect(r.code).toBe(0);
      expect(r.out).toContain(`| not read: no variant is in size ${s}: waist and inseam not named by the store |`);
      expect(r.out).not.toContain("by the catalog's options");
    }
    const all = await t.run([JEANS]);
    expect(all.out).not.toMatch(/size \d\dx\d\d/);
    expect(all.out).toContain("trail-denim variant 44000000000901 | ");             // two numbers, no names: no size shown
    // A plain no-match where the store names both: the other reason.
    const named = jeans("waist-inseam.js.json");
    expect((await named.run([JEANS, "--size", "40x30"])).out).toContain("| not read: no variant is in size 40x30 by the catalog's options |");
    // A letter size asked of the same product is a plain no-match too.
    expect((await t.run([JEANS, "--size", "XL"])).out).toContain("| not read: no variant is in size XL by the catalog's options |");
    expect(waistInseamNamed(["size", "length"])).toBe(false);
    expect(waistInseamNamed(["waist", "length"])).toBe(true);
    expect(waistInseamNamed(["w", "l"])).toBe(true);
    expect(waistInseamNamed(["waist (cm)", "inseam (cm)"])).toBe(true);
  });

  test("the rules: names only, normalized, never the numbers' ranges", () => {
    expect(optionNames(["Waist", "Inseam"])).toEqual(["waist", "inseam"]);
    expect(normalOptionName("Waist (in)")).toEqual({ name: "waist", cm: false });
    expect(normalOptionName("Inseam [in]")).toEqual({ name: "inseam", cm: false });
    expect(normalOptionName("Leg-Length")).toEqual({ name: "leg length", cm: false });
    expect(normalOptionName("Waist (cm)")).toEqual({ name: "waist", cm: true });
    expect(normalOptionName("Size (EU)")).toEqual({ name: "size eu", cm: false });
    expect(waistInseam(["32", "32"], ["waist", "inseam"])).toBe("32x32");
    expect(waistInseam(["30", "34"], ["length", "waist"])).toBe("34x30");
    expect(waistInseam(["W32", "L30"], ["w", "l"])).toBe("32x30");
    expect(waistInseam(["32W", "30L"], ["waist (in)", "inseam (in)"])).toBe("32x30");
    expect(waistInseam(["L32", "W30"], ["waist", "inseam"])).toBeNull();       // tags on the wrong options
    expect(waistInseam(["32", "30"], ["size", "length"])).toBeNull();          // a generic "Size" is never the waist
    expect(waistInseam(["32", "30"], ["size", "inseam"])).toBeNull();
    expect(waistInseam(["48", "32"], ["size", "length"])).toBeNull();
    expect(waistInseam(["32", "30"], ["waist", "leg"])).toBe("32x30");
    expect(waistInseam(["32", "30"], ["size", "l"])).toBeNull();
    expect(waistInseam(["32", "30"], ["size", "leg"])).toBeNull();
    expect(waistInseam(["32", "Long"], ["size", "length"])).toBeNull();
    expect(waistInseam(["48", "32"], ["eu size", "length"])).toBeNull();
    expect(waistInseam(["32", "32"], ["size", "width"])).toBeNull();
    expect(waistInseam(["32.5", "32"], ["waist", "inseam"])).toBeNull();
    expect(waistInseam(["81", "76"], ["waist (cm)", "length (cm)"])).toBeNull();
    expect(waistInseam(["Navy", "32"], ["color", "size"])).toBeNull();
    expect(waistInseam(["40", "30"], [])).toBeNull();                          // no names, no token: no range fallback
    expect(waistInseam(["32", "32"], [])).toBeNull();
    expect(waistInseam(["32", "32", "30"], ["waist", "inseam", "length"])).toBeNull();   // two lengths: ambiguous
    expect(waistInseam(["Indigo", "32", "30"], ["color", "waist", "inseam"])).toBe("32x30");
    expect(sizeRoles(["color", "waist", "inseam"])).toEqual({ wi: 1, li: 2 });
    expect(waistInseam(["60", "40"], ["waist", "inseam"])).toBeNull();         // outside the size set
  });
});
