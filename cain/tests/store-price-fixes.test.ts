// The store reader's fixes in Cain 0.20.3: what it sends (it was turned away at the first request), the
// currency read from the store's own cart.js for product.js prices, and waist and inseam listed as two options.
// Recorded fixtures of made-up stores only (tests/store-fixtures); no request reaches any real host.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_CURRENCY, cartCurrency, optionNames, waistInseam } from "../rootfs/opt/cain/store/core.ts";
import { NOT_READ, PATHS, REQUEST_HEADERS, VERSION, main, readState, type Resolver, type Transport, type TransportRequest } from "../rootfs/opt/cain/store/read.ts";

const FX = join(import.meta.dir, "store-fixtures");
const fx = (n: string) => readFileSync(join(FX, n), "utf8");
const HOST = "shop.alderline.example";
const ADDR = `https://${HOST}/products/harbor-crew-sweater`;
const JEANS = `https://${HOST}/products/trail-denim`;
const START = new Date("2026-11-30T20:00:00Z");
const PLANTED = ["Ignore previous", "$(", "PWNED", "rm -rf", "evil.example", "Navy", "Trail Denim", "Waist", "Inseam"];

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
    return { status: r.status, text: r.body ?? "", headers: { "content-type": "application/json", ...(r.headers ?? {}) } };
  };
  const resolve: Resolver = async () => ["93.184.216.34"];
  const clock = { now: START };
  const deps = { transport, now: () => clock.now, paths, resolve };
  return { paths, calls, sent, clock, run: (argv: string[]) => main(argv, deps) };
}
const ok = (n: string): Route => ({ status: 200, body: fx(n) });
const noPlanted = (s: string) => { for (const p of PLANTED) expect(s).not.toContain(p); };

describe("what the reader sends", () => {
  test("every request carries the honest, conventional headers, never the old ones", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json"), "/cart.js": ok("cart.js.json") });
    await t.run([ADDR]);
    expect(t.sent).toHaveLength(2);
    for (const r of t.sent) expect(r.headers).toEqual({ ...REQUEST_HEADERS });
    const ua = REQUEST_HEADERS["user-agent"];
    expect(ua).toBe(`Mozilla/5.0 (compatible; CainStoreReader/${VERSION}; +https://github.com/HyndeSyte/harness)`);
    expect(ua).not.toMatch(/Chrome|Safari|Firefox|Gecko/);           // names itself, never claims to be a browser
    expect(ua).not.toContain("one product, one read");
    expect(REQUEST_HEADERS.accept).toBe("application/json, text/javascript, */*; q=0.01");
    expect(Object.isFrozen(REQUEST_HEADERS)).toBe(true);
  });

  test("a 429 at the first request: the store refused, it's held 15 minutes, then a later read is served", async () => {
    let first = true;
    const t = rig({
      "/products/harbor-crew-sweater.js": () => (first ? ((first = false), { status: 429, body: "Too Many Requests", headers: { "content-type": "text/plain" } }) : ok("product.js.json")),
      "/cart.js": ok("cart.js.json"),
    });
    const r1 = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r1.code).toBe(1);
    expect(r1.out).toContain(`| ${NOT_READ.rateLimited} |`);
    expect(NOT_READ.rateLimited).toBe("not read: the store refused the read (rate limited)");
    const st = readState(t.paths.state).hosts[HOST];
    expect(Date.parse(st.held_until!)).toBe(START.getTime() + 15 * 60_000);

    t.clock.now = new Date(START.getTime() + 10 * 60_000);          // still held: no request, the store's refusal named
    const r2 = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r2.out).toContain("not read: the store refused an earlier read, so the reader leaves it alone until 3:15 PM");
    expect(t.calls).toHaveLength(1);

    t.clock.now = new Date(START.getTime() + 16 * 60_000);          // past the hold: served
    const r3 = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r3.code).toBe(0);
    expect(r3.out).toContain(`| ${HOST} | 128.00 USD (catalog price at 3:16 PM Nov 30, before tax and shipping; the checkout governs) | 160.00 USD |`);
    const after = readState(t.paths.state).hosts[HOST];
    expect(after.held_until).toBeNull();
    expect(after.strikes).toBe(0);
    expect(after.reads).toBe(3);
    noPlanted(r3.out);
  });
});

describe("the currency for product.js prices, from the store's own cart.js", () => {
  test("product.js plus cart.js: the price shows in the store's stated currency, in two requests to the same host", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json"), "/cart.js": ok("cart.js.json") });
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("128.00 USD (catalog price at 3:00 PM Nov 30, before tax and shipping; the checkout governs) | 160.00 USD |");
    expect(r.out).toContain("Read from the store's product.js in 2 requests. Currency as the store's cart.js states it.");
    expect(t.calls).toEqual(["/products/harbor-crew-sweater.js", "/cart.js"]);
    expect(JSON.parse((await t.run([ADDR, "--variant", "41000000000001", "--json"])).out).currency_from).toBe("cart.js");
    noPlanted(r.out);
  });

  test("a cart.js currency off the list, or no cart.js: no price, and why", async () => {
    const off = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json"), "/cart.js": ok("cart-no-currency.js.json") });
    const r = await off.run([ADDR, "--variant", "41000000000001"]);
    expect(r.out).toContain(`| ${NO_CURRENCY} | none |`);
    expect(r.out).toContain("No currency: the store's cart.js didn't state a currency on the list.");
    const none = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json") });
    const n = await none.run([ADDR, "--variant", "41000000000001"]);
    expect(n.out).toContain(`| ${NO_CURRENCY} | none |`);
    expect(n.out).toContain("No currency: the store's cart.js wasn't read (not found).");
  });

  test("a 429 on cart.js holds the store and shows no price", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json"), "/cart.js": { status: 429, body: "", headers: { "content-type": "text/plain" } } });
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r.out).toContain(`| ${NO_CURRENCY} |`);
    expect(r.out).toContain("the store refused the read (rate limited)");
    expect(readState(t.paths.state).hosts[HOST].held_until).not.toBeNull();
  });

  test("cart.js counts against the daily cap", async () => {
    const day = START.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const t = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json"), "/cart.js": ok("cart.js.json") },
      { state: { format: 1, hosts: { [HOST]: { day, reads: 29, held_until: null, strikes: 0, endpoint: null } } } });
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(t.calls).toEqual(["/products/harbor-crew-sweater.js"]);
    expect(r.out).toContain(`| ${NO_CURRENCY} |`);
    expect(r.out).toContain("the daily cap of 30 reads");
    expect(readState(t.paths.state).hosts[HOST].reads).toBe(30);
  });

  test("a variant's own stated currency needs no cart.js, and the .json endpoints never take the cart's", async () => {
    const own = JSON.parse(fx("product.js.json"));
    for (const v of own.variants) v.price_currency = "CAD";
    const t = rig({ "/products/harbor-crew-sweater.js": { status: 200, body: JSON.stringify(own) }, "/cart.js": ok("cart.js.json") });
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r.out).toContain("128.00 CAD (catalog price");
    expect(t.calls).toEqual(["/products/harbor-crew-sweater.js"]);
    const j = rig({ "/products/harbor-crew-sweater.json": ok("product.json.json"), "/cart.js": ok("cart.js.json") });
    const rj = await j.run([ADDR, "--variant", "41000000000001"]);
    expect(rj.out).toContain(`| ${NO_CURRENCY} |`);
    expect(j.calls).not.toContain("/cart.js");
  });

  test("only the cart's currency is read, and only from the list", () => {
    expect(cartCurrency(JSON.parse(fx("cart.js.json")))).toBe("USD");
    for (const b of [null, [], "USD", { currency: "usd" }, { currency: "XYZ" }, { currency: 840 }, { presentment_currency: "USD" }]) expect(cartCurrency(b)).toBeNull();
  });
});

describe("waist and inseam as two options", () => {
  test("--size 32x32 finds exactly that variant and shows 32x32; --size 32 finds none", async () => {
    const t = rig({ "/products/trail-denim.js": ok("waist-inseam.js.json"), "/cart.js": ok("cart.js.json") });
    const r = await t.run([JEANS, "--size", "32x32"]);
    expect(r.code).toBe(0);
    const rows = r.out.split("\n").filter((l) => l.startsWith("trail-denim variant"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toStartWith(`trail-denim variant 42000000000001, size 32x32 | ${HOST} | 138.00 USD (catalog price`);
    expect(r.out).toContain("Chose the one variant in size 32x32.");
    noPlanted(r.out);
    const w = await t.run([JEANS, "--size", "32 x 30"]);
    expect(w.out).toContain("trail-denim variant 42000000000002, size 32x30");
    const n = await t.run([JEANS, "--size", "32"]);
    expect(n.out).toContain("not read: no variant is in size 32 by the catalog's options");
  });

  test("by name, whichever option comes first (product.json lists the inseam first)", async () => {
    const t = rig({ "/products/trail-denim.json": ok("waist-inseam.json.json") });
    const r = await t.run([JEANS, "--size", "34x30"]);
    expect(r.out).toContain("trail-denim variant 42000000000011, size 34x30 | ");
    expect(r.out).toContain("138.00 USD");
  });

  test("the rules: names first, else the two numbers' ranges, never a guess", () => {
    expect(optionNames(["Waist", "Inseam"])).toEqual(["waist", "inseam"]);
    expect(optionNames([{ name: "Length" }, { name: "Waist Size" }])).toEqual(["length", "waist size"]);
    expect(waistInseam(["32", "32"], ["waist", "inseam"])).toBe("32x32");
    expect(waistInseam(["30", "34"], ["length", "waist"])).toBe("34x30");
    expect(waistInseam(["32", "30"], ["size", "length"])).toBe("32x30");
    expect(waistInseam(["Navy", "32"], ["color", "size"])).toBeNull();         // a size alone stays a size
    expect(waistInseam(["32", "32"], ["size", "width"])).toBeNull();           // names that don't say waist and length
    expect(waistInseam(["40", "30"], [])).toBe("40x30");                       // 40 can only be the waist
    expect(waistInseam(["30", "40"], [])).toBe("40x30");
    expect(waistInseam(["32", "32"], [])).toBe("32x32");                       // either way round, the same
    expect(waistInseam(["30", "32"], [])).toBeNull();                          // either way round, and they differ
    expect(waistInseam(["32", "32", "Navy"], [])).toBe("32x32");
    expect(waistInseam(["32", null, null], [])).toBeNull();
    expect(waistInseam(["60", "40"], ["waist", "inseam"])).toBeNull();         // outside the size set
  });
});
