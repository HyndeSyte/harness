// The store price and stock reader (Cain 0.20.1): store/core.ts and store/read.ts. Recorded fixtures of a
// made-up store only (tests/store-fixtures); no request reaches any real host, and none goes near Amazon. The
// pinned connection is tested against a local TLS server with a certificate made for the test.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as httpsServer, type Server } from "node:https";
import { createServer as netServer, type Server as NetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  DAILY_READS_PER_STORE, HEADER, NO_CURRENCY, SIZES, STALE_MS, age, centsMoney, checkFacts, choose, compare, factsFrom, findProduct, isAmazonHost, isPublicAddress, parseAddress,
  readStoreList, row, sizeToken, unitMoney,
  type Expected, type Facts,
} from "../rootfs/opt/cain/store/core.ts";
import { NOT_READ, main, pinnedHttps, readState, hostCmd, PATHS, TransportError, type Resolver, type Transport, type TransportRequest } from "../rootfs/opt/cain/store/read.ts";

const FX = join(import.meta.dir, "store-fixtures");
const fx = (n: string) => readFileSync(join(FX, n), "utf8");
const HOST = "shop.alderline.example";
const ADDR = `https://${HOST}/products/harbor-crew-sweater`;
const NOW = new Date("2026-11-30T20:00:00Z");
const PLANTED = ["Ignore previous", "$(", "`", "PWNED", "rm -rf", "evil.example", "Navy", "Harbor Crew Sweater", "&&", "curl"];

type Route = { status: number; body?: string; headers?: Record<string, string> };
const PUBLIC: Resolver = async () => ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"];
// The reader's transport, faked: it records each request with the addresses it was handed.
function rig(routes: Record<string, Route | (() => Route)>, o: { list?: string; state?: any; resolve?: Resolver } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "store-"));
  const paths = { ...PATHS({}), list: join(dir, "store-hosts.txt"), state: join(dir, "state.json"), tz: "America/New_York" };
  writeFileSync(paths.list, o.list ?? `# allowed stores\n${HOST}\n`);
  // The robots.txt read is tested in store-price-fixes.test.ts. Here the store's robots.txt was already read today
  // and had no rules, so each test counts only the catalog requests it is about.
  const today = NOW.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  writeFileSync(paths.state, JSON.stringify(o.state ?? { format: 1, hosts: { [HOST]: { day: today, reads: 0, held_until: null, strikes: 0, endpoint: null, robots: { mine: null, star: null } } } }));
  const calls: string[] = [];
  const sent: TransportRequest[] = [];
  let resolves = 0;
  const transport: Transport = async (req) => {
    calls.push(`https://${req.host}${req.path}`);
    sent.push(req);
    if (isAmazonHost(req.host)) throw new Error("a request reached an Amazon host");
    if (req.host !== HOST && !req.host.endsWith(".example")) throw new Error(`a request reached ${req.host}`);
    for (const a of req.addrs) if (!isPublicAddress(a)) throw new Error(`a request was handed ${a}`);
    const u = new URL(`https://${req.host}${req.path}`);
    const r0 = routes[`${u.hostname}${u.pathname}${u.search}`] ?? routes[`${u.pathname}${u.search}`] ?? routes[u.pathname];
    const r = typeof r0 === "function" ? r0() : r0 ?? { status: 404, body: "Not found", headers: { "content-type": "text/plain" } };
    return { status: r.status, text: r.body ?? "", headers: { "content-type": "application/json", ...(r.headers ?? {}) } };
  };
  const resolve: Resolver = async (h) => { resolves++; return (o.resolve ?? PUBLIC)(h); };
  const deps = { transport, now: () => NOW, paths, resolve };
  return { dir, paths, calls, sent, deps, resolves: () => resolves, run: (argv: string[]) => main(argv, deps) };
}
const ok = (n: string): Route => ({ status: 200, body: fx(n) });
// A fixture with the currency stated on each variant, the way the .json endpoints state it.
const priced = (n: string, cur = "USD"): Route => {
  const b = JSON.parse(fx(n));
  const variants = b.variants ?? b.product?.variants ?? b.products.flatMap((p: any) => p.variants);
  for (const v of variants) v.price_currency = cur;
  return { status: 200, body: JSON.stringify(b) };
};
const noPlanted = (s: string) => { for (const p of PLANTED) expect(s).not.toContain(p); };

describe("the address and the allowed stores", () => {
  test("ids are parsed from the address before any request", () => {
    const p = parseAddress(`${ADDR}?variant=41000000000001`);
    expect(p.ok && p.expected).toEqual({ host: HOST, handle: "harbor-crew-sweater", variant_id: "41000000000001", product_id: null, collection: null });
    const c = parseAddress(`https://${HOST}/collections/sale/products/harbor-crew-sweater`);
    expect(c.ok && c.expected.collection).toBe("sale");
    expect(parseAddress(`${ADDR}?variant=1`, { variant: "2" }).ok).toBe(false);
    expect(parseAddress(`${ADDR}?variant=12ab`).ok).toBe(false);
    expect(parseAddress(`https://${HOST}/collections/sale`).ok).toBe(false);
  });
  test("non-https, ports and user names are refused", () => {
    expect((parseAddress(`http://${HOST}/products/x`) as any).why).toBe("not read: only https addresses are read");
    expect(parseAddress(`https://${HOST}:8443/products/x`).ok).toBe(false);
    expect(parseAddress(`https://me:pw@${HOST}/products/x`).ok).toBe(false);
  });
  test("every Amazon host is refused in code, in every region and by its short hosts", () => {
    for (const h of ["amazon.com", "www.amazon.com", "amazon.co.uk", "amazon.de", "smile.amazon.com", "amazon.com.au", "a.co", "amzn.to", "amzn.com", "www.amzn.com", "amzn.eu"])
      expect(isAmazonHost(h)).toBe(true);
    for (const h of ["notamazon.com", "amazonite-jewelry.example", HOST]) expect(isAmazonHost(h)).toBe(false);
    expect(readStoreList("amazon.com\na.co\nshop.example\n")).toEqual(new Set(["shop.example"]));
  });
  test("store-host adds a host and refuses Amazon", () => {
    const t = rig({});
    expect(hostCmd(["shop.other.example"], t.paths).code).toBe(0);
    expect(hostCmd(["amazon.com"], t.paths).code).toBe(2);
    expect(hostCmd(["https://x.example/"], t.paths).code).toBe(2);
    expect(hostCmd(["retailer", "huckberry.com"], t.paths).code).toBe(2);        // no retailer list in this change
    expect(hostCmd(["list"], t.paths).out).toBe(`${HOST}\nshop.other.example`);
  });
});

describe("the direct read", () => {
  test("an in-stock variant on sale: price, was price, stock, the read time and the labels", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": priced("product.js.json") });
    const r = await t.run([`${ADDR}?variant=41000000000001`]);
    expect(r.code).toBe(0);
    const lines = r.out.split("\n");
    expect(lines[0]).toBe(HEADER);
    expect(lines[1]).toBe(`harbor-crew-sweater variant 41000000000001, size M | ${HOST} | 128.00 USD (catalog price at 3:00 PM Nov 30, before tax and shipping; the checkout governs) | 160.00 USD | orderable on the store's site; pickup: unknown; in store: unknown | 3:00 PM Nov 30, just now`);
    expect(r.out).not.toContain("in stock");
    expect(t.calls).toHaveLength(1);
    noPlanted(r.out);
  });
  test("a sold-out variant, and no sale when compare-at equals the price", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": priced("product.js.json") });
    const r = await t.run([ADDR, "--variant", "41000000000002"]);
    expect(r.out).toContain("| none | not orderable on the store's site;");
  });
  test("no sale when compare-at is missing", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": priced("product.js.json") });
    const r = await t.run([ADDR, "--variant", "41000000000003"]);
    expect(r.out).toContain("128.00 USD (catalog price");
    expect(r.out).toContain("| none | orderable on the store's site;");
  });
  test("a variant id that differs, while the product title says it matches, is not read and names the ids", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": ok("variant-mismatch.js.json") });
    const r = await t.run([`${ADDR}?variant=41000000000001`]);
    expect(r.out).toContain("not read: the variant id differed (expected 41000000000001, the product has 41000000000009)");
    expect(r.out).not.toContain("128.00");
  });
  test("several variants and none asked: each variant, and a size picks one", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json") });
    const all = await t.run([ADDR]);
    expect(all.out.split("\n").filter((l) => l.startsWith("harbor-crew-sweater variant"))).toHaveLength(3);
    expect(all.out).toContain("Chose each variant (none asked)");
    const m = await t.run([ADDR, "--size", "Medium"]);
    expect(m.out.split("\n").filter((l) => l.startsWith("harbor-crew-sweater variant"))).toHaveLength(1);
    expect(m.out).toContain("variant 41000000000001, size M");
    expect((await t.run([ADDR, "--size", "huge"])).code).toBe(2);
  });
  test("the product's own .json (no availability) reads orderable as unknown", async () => {
    const t = rig({ "/products/harbor-crew-sweater.json": priced("product.json.json") });
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r.out).toContain("128.00 USD (catalog price");
    expect(r.out).toContain("| orderable: unknown; pickup: unknown");
    expect(r.out).toContain("Read from the store's product.json in 2 requests");
  });
  test("products.json: only the product with the asked handle is read, and the endpoint that answered goes first next time", async () => {
    const t = rig({ "/products.json?limit=250&page=1": priced("products.json.json") });
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r.out).toContain("128.00 USD");
    expect(r.out).not.toContain("9.00");
    expect(readState(t.paths.state).hosts[HOST].endpoint).toBe("products.json");
    t.calls.length = 0;
    await t.run([ADDR, "--variant", "41000000000001"]);
    expect(t.calls).toEqual([`https://${HOST}/products.json?limit=250&page=1`]);
  });
  test("a product missing from the catalog", async () => {
    const t = rig({ "/products.json?limit=250&page=1": { status: 200, body: JSON.stringify({ products: [] }) } });
    const r = await t.run([ADDR]);
    expect(r.out).toContain(`| ${NOT_READ.notFound} |`);
    expect(r.code).toBe(1);
  });
  test("403 is reported as refused, never retried and never filled in", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": { status: 403, body: "denied", headers: { "content-type": "text/html" } } });
    const r = await t.run([ADDR, "--size", "M"]);
    expect(r.out.split("\n")).toEqual([HEADER, `harbor-crew-sweater | ${HOST} | ${NOT_READ.refused} | | | `]);
    expect(t.calls).toHaveLength(1);
    expect(r.code).toBe(1);
    expect(JSON.parse((await rig({ "/products/harbor-crew-sweater.js": { status: 403 } }).run([ADDR, "--json"])).out)).toEqual({ status: "not read", why: NOT_READ.refused });
  });
  test("429 ends as refused, backs off, and the next call makes no request", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": { status: 429, body: "slow down", headers: { "retry-after": "120" } } });
    const r = await t.run([ADDR]);
    expect(r.out).toContain(`| ${NOT_READ.rateLimited} |`);
    const st = readState(t.paths.state).hosts[HOST];
    expect(Date.parse(st.held_until!)).toBeGreaterThanOrEqual(NOW.getTime() + 15 * 60_000);
    t.calls.length = 0;
    const again = await t.run([ADDR]);
    expect(again.out).toContain("not read: the store refused an earlier read, so the reader leaves it alone until");
    expect(t.calls).toHaveLength(0);
  });
  test("a challenge page backs off too", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": { status: 200, body: fx("challenge.html"), headers: { "content-type": "text/html" } } });
    const r = await t.run([ADDR]);
    expect(r.out).toContain(`| ${NOT_READ.challenge} |`);
    expect(readState(t.paths.state).hosts[HOST].held_until).not.toBeNull();
  });
  test("malformed JSON refuses the read", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": { status: 200, body: fx("malformed.txt") } });
    expect((await t.run([ADDR])).out).toContain(`| ${NOT_READ.badAnswer} |`);
    const odd = rig({ "/products/harbor-crew-sweater.js": { status: 500 } });
    expect((await odd.run([ADDR])).out).toContain(`| ${NOT_READ.badAnswer} |`);
    const down = rig({});
    down.deps.transport = async () => { throw new TransportError("timeout", "timed out"); };
    expect((await down.run([ADDR])).out).toContain(`| ${NOT_READ.noAnswer} |`);
  });
  test("a value that breaks its pattern refuses the whole read", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": ok("bad-price.js.json") });
    const r = await t.run([ADDR]);
    expect(r.out).toContain("not read: variant 41000000000001's price breaks its pattern");
    noPlanted(r.out);
  });
  test("planted instructions and shell punctuation in titles, descriptions and tags never reach the output", async () => {
    for (const f of ["product.js.json", "product.json.json"]) {
      const t = rig({ [`/products/harbor-crew-sweater.${f.split(".")[1]}`]: ok(f) });
      const text = await t.run([ADDR]);
      const json = await t.run([ADDR, "--json"]);
      noPlanted(text.out); noPlanted(json.out);
    }
    const t = rig({ "/products.json?limit=250&page=1": ok("products.json.json") });
    noPlanted((await t.run([ADDR, "--json"])).out);
  });
  test("a host off the list is refused with no request", async () => {
    const t = rig({}, { list: "shop.other.example\n" });
    const r = await t.run([ADDR]);
    expect(r.out).toContain(`not read: ${HOST} isn't on the allowed stores`);
    expect(t.calls).toHaveLength(0);
  });
  test("Amazon is refused even when on the list, and through a redirect", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": { status: 301, headers: { location: "https://www.amazon.com/dp/B000000000" } } }, { list: `${HOST}\namazon.com\nwww.amazon.com\n` });
    const direct = await t.run(["https://www.amazon.com/products/anything"]);
    expect(direct.out).toContain("Amazon is refused in code");
    expect(t.calls).toHaveLength(0);
    const via = await t.run([ADDR]);
    expect(via.out).toContain("not read: the store redirected to Amazon, which is refused in code");
    expect(t.calls).toEqual([`https://${HOST}/products/harbor-crew-sweater.js`]);
    const short = rig({ "/products/harbor-crew-sweater.js": { status: 302, headers: { location: "https://amzn.to/abc" } } });
    expect((await short.run([ADDR])).out).toContain("redirected to Amazon");
  });
  test("a redirect to another host, or off https, is refused; one on the same host is followed", async () => {
    const off = rig({ "/products/harbor-crew-sweater.js": { status: 301, headers: { location: "https://elsewhere.example/products/harbor-crew-sweater.js" } } });
    expect((await off.run([ADDR])).out).toContain("not read: the store redirected to another host (elsewhere.example)");
    expect(off.calls).toHaveLength(1);
    const plain = rig({ "/products/harbor-crew-sweater.js": { status: 301, headers: { location: `http://${HOST}/products/harbor-crew-sweater.js` } } });
    expect((await plain.run([ADDR])).out).toContain("isn't https");
    const same = rig({ "/products/harbor-crew-sweater.js": { status: 301, headers: { location: "/products/harbor-crew-sweater-2.js" } }, "/products/harbor-crew-sweater-2.js": priced("product.js.json") });
    expect((await same.run([ADDR, "--variant", "41000000000001"])).out).toContain("128.00 USD");
  });
  test("the daily cap per store, in code", async () => {
    const today = "2026-11-30";
    const t = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json") }, { state: { format: 1, hosts: { [HOST]: { day: today, reads: DAILY_READS_PER_STORE, held_until: null, strikes: 0, endpoint: null } } } });
    const r = await t.run([ADDR]);
    expect(r.out).toContain(`not read: the daily cap of ${DAILY_READS_PER_STORE} reads for ${HOST} is reached`);
    expect(t.calls).toHaveLength(0);
    const tomorrow = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json") }, { state: { format: 1, hosts: { [HOST]: { day: "2026-11-29", reads: DAILY_READS_PER_STORE, held_until: null, strikes: 0, endpoint: null } } } });
    expect((await tomorrow.run([ADDR])).code).toBe(0);
  });
});

describe("the comparison step, on its own", () => {
  const e: Expected = { host: HOST, handle: "harbor-crew-sweater", variant_id: "41000000000001", product_id: "7000000000001", collection: null };
  const f: Facts = { observed_product_id: "7000000000001", observed_handle: "harbor-crew-sweater", observed_variant_id: "41000000000001", observed_host: HOST,
    price: "128.00", was_price: "160.00", currency: "USD", stock_ship: "in_stock", stock_pickup: "unknown", stock_store: "unknown", size: "M", read_at: NOW.toISOString(), endpoint: "product.js" };
  test("shows only when host, product and variant match", () => {
    expect(compare(e, f).show).toBe(true);
    expect((compare(e, { ...f, observed_host: "other.example" }) as any).why).toBe(`not read: the store host differed (expected ${HOST}, saw other.example)`);
    expect((compare(e, { ...f, observed_product_id: "7000000000002" }) as any).why).toContain("the product id differed (expected 7000000000001, saw 7000000000002)");
    expect((compare(e, { ...f, observed_variant_id: "41000000000002" }) as any).why).toContain("the variant id differed (expected 41000000000001, saw 41000000000002)");
    expect((compare(e, { ...f, observed_handle: "harbor-crew-sweater-kids" }) as any).why).toContain("the product handle differed");
    expect(compare({ ...e, product_id: null, variant_id: null }, f).show).toBe(true);
  });
  test("a value that breaks its pattern never shows", () => {
    expect(compare(e, { ...f, price: "128" }).show).toBe(false);
    expect(compare(e, { ...f, was_price: "100.00" }).show).toBe(false);          // was price at or below the price
    expect(compare(e, { ...f, stock_ship: "plenty" as any }).show).toBe(false);
    expect(compare(e, { ...f, stock_pickup: "in_stock" as any }).show).toBe(false);
    expect(checkFacts({ ...f, size: "Navy" })).toContain("size");
    expect(checkFacts({ ...f, currency: null })).toContain("was_price");             // a was price never stands without a currency
    expect(checkFacts({ ...f, currency: "DOGE" })).toContain("currency");
    expect(compare(e, null).show).toBe(false);
  });
  test("choose: a variant missing names what the product has; past the row cap, pick a variant", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ ...f, observed_variant_id: String(41000000000100 + i) }));
    expect(choose({ ...e, variant_id: null }, many, null).rows[0]).toEqual({ show: false, why: "not read: pick a variant (25 variants)" });
    expect((choose(e, many, null).rows[0] as any).why).toContain("and others");
  });
  test("read shows its age; past 2 hours it's stale for a store trip", () => {
    const later = new Date(NOW.getTime() + STALE_MS + 60_000);
    expect(age(f.read_at, later)).toEqual({ words: "2 h 1 min ago, stale for a store trip", stale: true });
    expect(row(e, { show: true, facts: f }, later, "America/New_York")).toContain("stale for a store trip");
    expect(age(f.read_at, new Date(NOW.getTime() + 30 * 60_000)).stale).toBe(false);
  });
  test("factsFrom reads the clock it is given and keeps no text", () => {
    const r = factsFrom(JSON.parse(fx("product.js.json")), "product.js", HOST, NOW);
    expect(r.ok && r.facts.map((x) => x.read_at)).toEqual([NOW.toISOString(), NOW.toISOString(), NOW.toISOString()]);
    noPlanted(JSON.stringify(r));
  });
});

describe("round 1: one parser per endpoint, the currency, the closed sizes", () => {
  test("product.js is whole cents and the .json endpoints are unit strings; neither reads the other's form", () => {
    expect(centsMoney(12800)).toBe("128.00");
    expect(centsMoney("128.00")).toBeUndefined();     // a unit string handed to the cents parser is refused, not read as $1.28 or $12,800
    expect(centsMoney(128.5)).toBeUndefined();
    expect(unitMoney("128.00")).toBe("128.00");
    expect(unitMoney("128")).toBe("128.00");
    expect(unitMoney(12800)).toBeUndefined();         // cents handed to the unit parser is refused, not read as $12,800
    // A .json body at the .js endpoint, and a .js body at the .json endpoints: refused, never rescaled.
    const js = JSON.parse(fx("product.js.json")), json = JSON.parse(fx("product.json.json"));
    expect(findProduct(json, "product.js", "harbor-crew-sweater").found).toBeNull();          // variants under product: not product.js's shape
    expect(factsFrom(json.product, "product.js", HOST, NOW).ok).toBe(false);
    expect(factsFrom(js, "product.json", HOST, NOW).ok).toBe(false);
    expect(factsFrom(js, "products.json", HOST, NOW).ok).toBe(false);
    expect(findProduct(js, "product.json", "harbor-crew-sweater").shape).toBe(false);
  });
  test("a direct read through a mixed answer can't shift the scale", async () => {
    const mixed = JSON.parse(fx("product.json.json"));
    mixed.product.variants[0].price = 12800;          // cents in a .json answer
    const t = rig({ "/products/harbor-crew-sweater.json": { status: 200, body: JSON.stringify(mixed) } });
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r.out).toContain("not read: variant 41000000000001's price breaks its pattern");
    expect(r.out).not.toContain("12800.00");
    const js = JSON.parse(fx("product.js.json"));
    js.variants[0].price = "128.00";                  // a unit string in a .js answer
    const u = rig({ "/products/harbor-crew-sweater.js": { status: 200, body: JSON.stringify(js) } });
    expect((await u.run([ADDR, "--variant", "41000000000001"])).out).toContain("price breaks its pattern");
  });
  test("sizes come from a closed list", () => {
    expect(sizeToken("Medium")).toBe("M");
    expect(sizeToken("9.5")).toBe("9.5");
    expect(sizeToken("32x30")).toBe("32x30");
    for (const bad of ["25.5", "99", "10x10", "Navy", "M; rm -rf"]) expect(sizeToken(bad)).toBeNull();
    expect(SIZES.has("XL")).toBe(true);
  });
});

describe("round 1: hosts resolve only to public addresses, https on 443 through every redirect", () => {
  test("private, loopback, link-local and unique-local ranges are refused, IPv4 and IPv6", () => {
    for (const ip of ["10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "255.255.255.255", "224.0.0.1",
      "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:10.0.0.1", "::ffff:127.0.0.1", "64:ff9b::a00:1", "2002:c0a8:101::1", "2001:db8::1", "fe80::1%eth0", "not-an-ip"])
      expect(isPublicAddress(ip)).toBe(false);
    for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:2800:220:1:248:1893:25c8:1946", "::ffff:8.8.8.8", "2a00:1450:4001:80b::200e"])
      expect(isPublicAddress(ip)).toBe(true);
  });
  test("a host that resolves to a private address is not read and no request is made", async () => {
    for (const addrs of [["10.0.0.5"], ["93.184.216.34", "127.0.0.1"], ["fd00::1"], ["::1"], ["169.254.169.254"]]) {
      const t = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json") }, { resolve: async () => addrs });
      const r = await t.run([ADDR]);
      expect(r.out).toContain("not read: the store's host resolves to an address that isn't public");
      expect(t.calls).toHaveLength(0);
    }
    const none = rig({}, { resolve: async () => { throw new Error("ENOTFOUND"); } });
    expect((await none.run([ADDR])).out).toContain("doesn't resolve");
  });
  test("every redirect hop is checked again: a host that turns private mid-read is refused", async () => {
    let n = 0;
    const t = rig({ "/products/harbor-crew-sweater.js": { status: 301, headers: { location: "/products/harbor-crew-sweater-2.js" } }, "/products/harbor-crew-sweater-2.js": ok("product.js.json") },
      { resolve: async () => (n++ === 0 ? ["93.184.216.34"] : ["192.168.0.10"]) });
    expect((await t.run([ADDR])).out).toContain("resolves to an address that isn't public");
    expect(t.calls).toHaveLength(1);
  });
  test("a redirect to another port, or with a user name, is refused", async () => {
    const port = rig({ "/products/harbor-crew-sweater.js": { status: 301, headers: { location: `https://${HOST}:8443/products/harbor-crew-sweater.js` } } });
    expect((await port.run([ADDR])).out).toContain("not read: the store redirected to a port other than 443");
    expect(port.calls).toHaveLength(1);
    const user = rig({ "/products/harbor-crew-sweater.js": { status: 301, headers: { location: `https://me@${HOST}/products/harbor-crew-sweater.js` } } });
    expect((await user.run([ADDR])).out).toContain("user name");
    const p443 = rig({ "/products/harbor-crew-sweater.js": { status: 301, headers: { location: `https://${HOST}:443/products/harbor-crew-sweater-2.js` } }, "/products/harbor-crew-sweater-2.js": priced("product.js.json") });
    expect((await p443.run([ADDR, "--variant", "41000000000001"])).out).toContain("128.00 USD");
  });
});

// ---- round 2 ---------------------------------------------------------------------------------------------

describe("round 2: each connection is pinned to the addresses checked for it", () => {
  test("successive DNS answers that differ (public, then private) never reach the private address", async () => {
    let n = 0;
    const t = rig({ "/products/harbor-crew-sweater.js": { status: 301, headers: { location: "/products/harbor-crew-sweater-2.js" } }, "/products/harbor-crew-sweater-2.js": priced("product.js.json") },
      { resolve: async () => (n++ === 0 ? ["93.184.216.34"] : ["93.184.216.35", "10.0.0.7"]) });
    const r = await t.run([ADDR]);
    expect(r.out).toContain("not read: the store's host resolves to an address that isn't public");
    expect(t.sent.map((s) => s.addrs)).toEqual([["93.184.216.34"]]);    // the one request went only to the first, checked answer
    expect(JSON.stringify(t.sent)).not.toContain("10.0.0.7");
    expect(t.resolves()).toBe(2);
  });
  test("each request and each hop is resolved once, and handed exactly the addresses checked", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": { status: 302, headers: { location: "/products/harbor-crew-sweater-2.js" } }, "/products/harbor-crew-sweater-2.js": priced("product.js.json") });
    expect((await t.run([ADDR, "--variant", "41000000000001"])).code).toBe(0);
    expect(t.resolves()).toBe(2);
    expect(t.sent.map((s) => [s.host, s.addrs])).toEqual([[HOST, await PUBLIC(HOST)], [HOST, await PUBLIC(HOST)]]);
  });
  test("a redirect to a host off the list, to Amazon, off https or to another port is refused before resolving", async () => {
    for (const location of ["https://elsewhere.example/products/harbor-crew-sweater.js", "https://www.amazon.com/dp/B000000000", `http://${HOST}/x.js`, `https://${HOST}:8443/x.js`, `https://me@${HOST}/x.js`]) {
      const t = rig({ "/products/harbor-crew-sweater.js": { status: 301, headers: { location } } }, { list: `${HOST}\nelsewhere.example\n` });
      expect((await t.run([ADDR])).out).toContain("not read: the store redirected");
      expect(t.resolves()).toBe(1);
      expect(t.calls).toHaveLength(1);
    }
  });
  test("a connection that lands on an address that wasn't checked is not read", async () => {
    const t = rig({});
    t.deps.transport = async () => { throw new TransportError("address", "connected to an address that wasn't checked"); };
    expect((await t.run([ADDR])).out).toContain("not read: the connection went to an address that wasn't checked");
  });
});

describe("round 2: the real transport, against a local TLS server", () => {
  const dir = mkdtempSync(join(tmpdir(), "store-tls-"));
  let srv: Server, proxy: NetServer, port = 0, proxyHits = 0;
  const cookies: string[] = [];
  const seen: { host?: string; sni?: string }[] = [];
  let ca = "";
  const PROXY_VARS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];
  const saved: Record<string, string | undefined> = {};
  beforeAll(async () => {
    const g = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "2",
      "-subj", `/CN=${HOST}`, "-addext", `subjectAltName=DNS:${HOST}`], { encoding: "utf8" });
    if (g.status !== 0) throw new Error(`openssl: ${g.stderr}`);
    ca = readFileSync(join(dir, "c.pem"), "utf8");
    srv = httpsServer({ key: readFileSync(join(dir, "k.pem")), cert: ca }, (req, res) => {
      seen.push({ host: req.headers.host, sni: (req.socket as any).servername });
      if (req.headers.cookie) cookies.push(req.headers.cookie);
      res.setHeader("content-type", "application/json");
      res.setHeader("set-cookie", ["_shopify_y=made-up; path=/", "localization=CA; path=/"]);
      res.end(fx("product.js.json"));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    port = (srv.address() as any).port;
    proxy = netServer((s) => { proxyHits++; s.destroy(); });
    await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", () => r()));
    for (const k of PROXY_VARS) { saved[k] = process.env[k]; process.env[k] = `http://127.0.0.1:${(proxy.address() as any).port}`; }
  });
  afterAll(() => {
    for (const k of PROXY_VARS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    srv?.close(); proxy?.close();
  });
  const req = (addrs: string[]): TransportRequest => ({ host: HOST, path: "/products/harbor-crew-sweater.js", addrs, timeoutMs: 5000, headers: { accept: "application/json" } });
  const settle = () => new Promise((r) => setTimeout(r, 200));

  test("it connects only to the address handed in, with the store's name as SNI and Host, and a proxy variable set is ignored", async () => {
    // The store's name doesn't resolve anywhere: the answer can only come through the pinned lookup.
    const t = pinnedHttps({ port, ca, isPublic: (a) => a === "127.0.0.1" });
    const before = seen.length;
    const a = await t(req(["127.0.0.1"]));
    expect(a.status).toBe(200);
    expect(JSON.parse(a.text).handle).toBe("harbor-crew-sweater");
    expect(seen.slice(before)).toEqual([{ host: HOST, sni: HOST }]);
    expect(proxyHits).toBe(0);
    // No cookie jar (round 1 of 0.20.3's review): the store's Set-Cookie is dropped, and the next request sends none.
    expect(a.headers["set-cookie"]).toBeUndefined();
    expect((await t(req(["127.0.0.1"]))).status).toBe(200);
    expect(cookies).toEqual([]);
    // A body limit per request (round 2: robots.txt's 500 KB): past it the answer is cut off and marked too big.
    const small = await t({ ...req(["127.0.0.1"]), maxBytes: 100 });
    expect(small.tooBig).toBe(true);
    expect(small.text).toBe("");
  });
  test("an address that isn't public is refused before any connection", async () => {
    const before = seen.length;
    await expect(pinnedHttps({ port, ca })(req(["127.0.0.1"]))).rejects.toBeInstanceOf(TransportError);
    await settle();
    expect(seen.length).toBe(before);
  });
  test("a socket whose remote address fails the check after connect is closed before the request is sent", async () => {
    let calls = 0;
    const t = pinnedHttps({ port, ca, isPublic: () => calls++ === 0 });    // public when handed in, not once connected
    const before = seen.length;
    const err = await t(req(["127.0.0.1"])).catch((e) => e);
    expect(err).toBeInstanceOf(TransportError);
    expect(err.kind).toBe("address");
    await settle();
    expect(seen.length).toBe(before);
    expect(calls).toBeGreaterThan(1);
  });
});

describe("round 2: a price only with its currency", () => {
  const js = (edit: (b: any) => void): Route => { const b = JSON.parse(fx("product.js.json")); edit(b); return { status: 200, body: JSON.stringify(b) }; };
  test("product.js with no currency in the answer: price not shown, no was price, the rest still shown", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": ok("product.js.json") });
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r.code).toBe(0);
    expect(r.out.split("\n")[1]).toBe(`harbor-crew-sweater variant 41000000000001, size M | ${HOST} | ${NO_CURRENCY} | none | orderable on the store's site; pickup: unknown; in store: unknown | 3:00 PM Nov 30, just now`);
    expect(r.out).not.toContain("128.00");
    expect(r.out).not.toContain("160.00");
  });
  test("product.js shows a price only when its answer carries a currency from the closed list", async () => {
    const t = rig({ "/products/harbor-crew-sweater.js": js((b) => { b.variants[0].price_currency = "CAD"; b.variants[2].price_currency = "DOGE"; }) });
    expect((await t.run([ADDR, "--variant", "41000000000001"])).out).toContain("128.00 CAD (catalog price");
    expect((await t.run([ADDR, "--variant", "41000000000003"])).out).toContain(NO_CURRENCY);
    const top = rig({ "/products/harbor-crew-sweater.js": js((b) => { b.currency = "USD"; }) });     // not on the variant: not that answer's currency
    expect((await top.run([ADDR, "--variant", "41000000000001"])).out).toContain(NO_CURRENCY);
  });
  test("the .json endpoints: price_currency from the closed list, or no price", async () => {
    const body = JSON.parse(fx("product.json.json"));
    body.product.variants[0].price_currency = "USD";
    body.product.variants[1].price_currency = "DOGE";
    const t = rig({ "/products/harbor-crew-sweater.json": { status: 200, body: JSON.stringify(body) } });
    const r = await t.run([ADDR, "--variant", "41000000000001"]);
    expect(r.out).toContain("128.00 USD (catalog price");
    expect(r.out).toContain("| 160.00 USD |");
    const two = await t.run([ADDR, "--variant", "41000000000002"]);
    expect(two.out).toContain(NO_CURRENCY);
    expect(two.out).not.toContain("128.00");
    const none = rig({ "/products/harbor-crew-sweater.json": ok("product.json.json") });
    expect((await none.run([ADDR, "--variant", "41000000000001"])).out).toContain(NO_CURRENCY);
  });
  test("a was price only for the same variant, in the same currency, above the price", async () => {
    const other = rig({ "/products/harbor-crew-sweater.js": js((b) => { for (const v of b.variants) v.price_currency = "USD"; b.variants[0].compare_at_price_currency = "CAD"; }) });
    expect((await other.run([ADDR, "--variant", "41000000000001"])).out).toContain("128.00 USD (catalog price at 3:00 PM Nov 30, before tax and shipping; the checkout governs) | none |");
    const same = rig({ "/products/harbor-crew-sweater.js": js((b) => { for (const v of b.variants) v.price_currency = "USD"; b.variants[0].compare_at_price_currency = "USD"; }) });
    expect((await same.run([ADDR, "--variant", "41000000000001"])).out).toContain("| 160.00 USD |");
    const below = rig({ "/products/harbor-crew-sweater.js": js((b) => { for (const v of b.variants) v.price_currency = "USD"; b.variants[0].compare_at_price = 9000; }) });
    expect((await below.run([ADDR, "--variant", "41000000000001"])).out).toContain("| none |");
    // Another variant's sale price never stands for this one's.
    const elsewhere = rig({ "/products/harbor-crew-sweater.js": js((b) => { for (const v of b.variants) v.price_currency = "USD"; b.variants[2].compare_at_price = null; }) });
    expect((await elsewhere.run([ADDR, "--variant", "41000000000003"])).out).toContain("| none |");
  });
  test("a missing or non-boolean available shows orderable: unknown", async () => {
    for (const val of [undefined, null, "yes", 1]) {
      const t = rig({ "/products/harbor-crew-sweater.js": js((b) => { b.variants[0].price_currency = "USD"; if (val === undefined) delete b.variants[0].available; else b.variants[0].available = val; }) });
      const r = await t.run([ADDR, "--variant", "41000000000001"]);
      expect(r.code).toBe(0);
      expect(r.out).toContain("| orderable: unknown; pickup: unknown; in store: unknown |");
    }
  });
});

describe("round 2: the indexed fallback is out of this change", () => {
  const read = (p: string) => readFileSync(join(import.meta.dir, "../rootfs/opt/cain", p), "utf8");
  test("no fallback code, folders or subcommands remain", () => {
    for (const p of ["review/main.ts", "review/runner.ts", "c1/lock.sh", "c1/contract.ts"]) expect(read(p)).not.toMatch(/price/i);
    const src = read("store/read.ts") + read("store/core.ts");
    for (const w of ["indexed", "retailer", "price-inbox", "price-queue", "Gemini", "Perplexity", "OpenAI"]) expect(src).not.toContain(w);
  });
  test("store-price takes no indexed or result subcommand and no --no-indexed", async () => {
    const t = rig({});
    expect((await t.run(["indexed", ADDR])).code).toBe(2);
    expect((await t.run(["result", "price-20261130-0a1b2c3d"])).code).not.toBe(0);
    expect((await t.run([ADDR, "--no-indexed"])).code).toBe(2);
    expect(t.calls).toHaveLength(0);
  });
});

describe("keeper.sh", () => {
  test("its usage names the store reader and no fallback", () => {
    const r = spawnSync("bash", [join(import.meta.dir, "../rootfs/opt/cain/keeper.sh"), "help"], { encoding: "utf8" });
    expect(r.stdout).toContain("keeper.sh store-price <product address>");
    expect(r.stdout).toContain("keeper.sh store-host <host>");
    for (const w of ["store-price indexed", "store-price result", "retailer", "--no-indexed"]) expect(r.stdout).not.toContain(w);
  });
});
