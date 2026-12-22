// The service worker (public/sw.js) against a stand-in browser and site, and the build step that fills it in.
// Run with Bun (the surface-bun job): bun test surface/app/scripts
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-ignore: a plain .mjs script, checked here by its behaviour.
import { makeSw, OFF, shellOf, swProblems } from "./make-sw.mjs";

const ORIGIN = "https://app.example";
const hash = (c: string) => c.repeat(32);

// A dist as the export leaves it: a page naming its script, a lazy screen, a font and the unfilled worker.
function distOf(mark: string) {
  const dir = mkdtempSync(join(tmpdir(), "surface-sw-"));
  mkdirSync(join(dir, "_expo"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "_expo", `entry-${hash(mark)}.js`), `entry ${mark}`);
  writeFileSync(join(dir, "_expo", `[id]-${hash(mark)}.js`), `screen ${mark}`);
  writeFileSync(join(dir, "assets", `Serif.${hash("f")}.ttf`), "font");
  writeFileSync(join(dir, "index.html"), `<html><script src="/_expo/entry-${hash(mark)}.js" defer></script></html>`);
  writeFileSync(join(dir, "sw.js"), readFileSync(join(import.meta.dir, "..", "public", "sw.js"), "utf8"));
  writeFileSync(join(dir, "_headers"), "");
  return dir;
}

// The site, behind a sign-in: what a path answers, and every path asked.
type Site = { dist: string; signedIn: boolean; up: boolean; slow?: Promise<void>; asked: string[] };
let site: Site;
const store = new Map<string, Map<string, Response>>();

async function net(req: string | { url: string }, init: { redirect?: string } = {}) {
  const url = new URL(typeof req === "string" ? req : req.url, ORIGIN);
  site.asked.push(url.pathname);
  await site.slow;
  if (!site.up) throw new TypeError("offline");
  if (!site.signedIn) {
    if (init.redirect === "error") throw new TypeError("redirected");
    return { ok: false, status: 0, type: "opaqueredirect" } as Response;
  }
  const path = decodeURI(url.pathname).slice(1);
  try {
    if (path) return new Response(readFileSync(join(site.dist, path)));
  } catch {}
  return new Response(readFileSync(join(site.dist, "index.html"))); // Pages answers any other path with the page.
}

const caches = {
  keys: async () => [...store.keys()],
  delete: async (k: string) => store.delete(k),
  match: async (path: string, { cacheName }: { cacheName?: string } = {}) => {
    const at = new URL(path, ORIGIN).pathname;
    for (const [k, c] of store) if ((!cacheName || cacheName === k) && c.has(at)) return c.get(at)!.clone();
  },
  open: async (k: string) => {
    const c = store.get(k) ?? new Map<string, Response>();
    store.set(k, c);
    return { put: async (path: string, r: Response) => void c.set(path, r) };
  },
};

// One worker, as a browser runs dist/sw.js.
function workerOf(dist: string, slowMs = 5) {
  const on: Record<string, (e: unknown) => void> = {};
  const told: unknown[] = [];
  const self = {
    location: { origin: ORIGIN },
    skipWaiting() {},
    addEventListener: (k: string, f: (e: unknown) => void) => void (on[k] = f),
    clients: { claim: async () => {}, matchAll: async () => [{ postMessage: (m: unknown) => told.push(m) }] },
    registration: { unregister: async () => void told.push("gone") },
  };
  const text = readFileSync(join(dist, "sw.js"), "utf8").replace("SLOW_MS = 4000", `SLOW_MS = ${slowMs}`).replace("STUCK_MS = 2000", "STUCK_MS = 50");
  new Function("self", "caches", "fetch", text)(self, caches, net);
  const fire = async (k: string, e: Record<string, unknown> = {}) => {
    const waits: Promise<unknown>[] = [];
    let answer: Promise<Response> | undefined;
    on[k]?.({ ...e, waitUntil: (p: Promise<unknown>) => waits.push(p), respondWith: (p: Promise<Response>) => (answer = p) });
    const res = await answer;
    await Promise.all(waits);
    return res;
  };
  const get = (path: string, mode = "navigate", method = "GET") => fire("fetch", { request: { url: ORIGIN + path, mode, method } });
  return { fire, get, told, start: async () => (await fire("install"), await fire("activate")) };
}

const built = (mark: string) => {
  const d = distOf(mark);
  makeSw(d);
  return d;
};
const words = async (r: Response | undefined) => (r && r.type !== "error" && r.status ? r.text() : (r?.type ?? "not handled"));
const everything = async () => (await Promise.all([...store.values()].flatMap((c) => [...c.values()].map((r) => r.clone().text())))).join("\n");

let a: string;
let b: string;
beforeEach(() => {
  store.clear();
  a = built("a");
  b = built("b");
  site = { dist: a, signedIn: true, up: true, asked: [] };
});

describe("the build step", () => {
  test("lists the build's own files, each with its hash, and the check passes only a filled worker or the off switch", () => {
    expect(Object.keys(shellOf(a).files)).toEqual([`/_expo/[id]-${hash("a")}.js`, `/_expo/entry-${hash("a")}.js`, `/assets/Serif.${hash("f")}.ttf`]);
    expect(swProblems(a)).toEqual([]);
    makeSw(a);
    expect(swProblems(a)).toEqual([]);
    expect(swProblems(distOf("c"))).toEqual(["dist/sw.js doesn't list this build's files: run bun scripts/make-sw.mjs after the export"]);
    writeFileSync(join(a, "_expo", `entry-${hash("a")}.js`), "changed after");
    expect(swProblems(a).length).toBe(1);
    writeFileSync(join(a, "sw.js"), OFF);
    expect(swProblems(a)).toEqual([]);
  });
  test("a file with no hash in its name, or no sw.js, is refused", () => {
    writeFileSync(join(a, "assets", "logo.png"), "x");
    expect(swProblems(a)[0]).toContain("dist/assets/logo.png has no hash in its name");
    expect(swProblems(mkdtempSync(join(tmpdir(), "surface-sw-")))[0]).toContain("dist/sw.js is missing");
  });
});

describe("the service worker", () => {
  test("offline, any screen opens from the kept page, with its files; online, the network's page is used", async () => {
    const w = workerOf(a);
    await w.start();
    site.up = false;
    expect(await words(await w.get("/area/farm"))).toContain(`entry-${hash("a")}`);
    expect(await words(await w.get(`/_expo/[id]-${hash("a")}.js`, "cors"))).toBe("screen a");
    site.up = true;
    site.dist = b;
    expect(await words(await w.get("/"))).toContain(`entry-${hash("b")}`);
  });

  test("data, posts and Access's own addresses never pass through it, and nothing it answers is added to the cache", async () => {
    const w = workerOf(a);
    await w.start();
    const before = await everything();
    for (const p of ["/snapshot", "/answers", "/devices", "/outages", "/build-id.txt"]) expect([p, await words(await w.get(p, "cors"))]).toEqual([p, "not handled"]);
    expect(await words(await w.get("/answers", "cors", "POST"))).toBe("not handled");
    expect(await words(await w.get("/cdn-cgi/access/authorized"))).toBe("not handled");
    await w.get("/snapshot"); // typed as an address: the network's answer, kept nowhere
    await w.get(`/_expo/entry-${hash("e")}.js`, "cors");
    expect(await everything()).toBe(before);
  });

  test("signed out: it keeps nothing, passes the sign-in on, and leaves the kept app alone", async () => {
    site.signedIn = false;
    const w = workerOf(a);
    await expect(w.start()).rejects.toThrow();
    expect(store.size).toBe(0);
    site.signedIn = true;
    await w.start();
    site.signedIn = false;
    expect((await w.get("/"))?.type).toBe("opaqueredirect");
    await expect(workerOf(b).start()).rejects.toThrow();
    site.up = false;
    expect(await words(await w.get("/"))).toContain(`entry-${hash("a")}`);
  });

  test("a build that isn't all there is refused whole: the page for a missing file, another build's page, a dropped connection", async () => {
    site.dist = b;
    await expect(workerOf(a).start()).rejects.toThrow("is not this build's");
    expect(store.size).toBe(0);
    const half = built("a");
    writeFileSync(join(half, "index.html"), "<html>Sign in</html>");
    site.dist = half;
    await expect(workerOf(a).start()).rejects.toThrow("the page is not this build's");
    expect(store.size).toBe(0);
  });

  test("a new version replaces the page whole, keeps the files of the one before only, and tells open pages", async () => {
    await workerOf(a).start();
    site.dist = b;
    const w = workerOf(b);
    await w.start();
    expect(w.told).toEqual([{ shell: [`/_expo/entry-${hash("b")}.js`] }]);
    site.up = false;
    expect(await words(await w.get("/"))).toContain(`entry-${hash("b")}`);
    expect(await words(await w.get(`/_expo/[id]-${hash("a")}.js`, "cors"))).toBe("screen a");
    Object.assign(site, { up: true, dist: built("c") });
    await workerOf(site.dist).start();
    expect(store.size).toBe(2);
    expect(await everything()).not.toContain("screen a");
  });

  test("a signal too weak to answer opens the kept page; Sign in again waits for the network", async () => {
    const w = workerOf(a);
    await w.start();
    let answer = () => {};
    site.signedIn = false;
    site.slow = new Promise((r) => (answer = r));
    const slow = w.get("/");
    setTimeout(() => answer(), 40);
    expect(await words(await slow)).toContain(`entry-${hash("a")}`);
    site.slow = new Promise((r) => setTimeout(r, 40));
    await w.fire("message", { data: "network" });
    expect((await w.get("/"))?.type).toBe("opaqueredirect");
  });

  test("storage that never answers can't hold an opening: the network's page comes through", async () => {
    const w = workerOf(a);
    await w.start();
    const match = caches.match;
    caches.match = () => new Promise(() => {});
    site.slow = new Promise((r) => setTimeout(r, 20));
    const page = w.get("/");
    const file = w.get(`/_expo/entry-${hash("a")}.js`, "cors");
    expect([await words(await page), await words(await file)]).toEqual([expect.stringContaining("entry-"), "entry a"]);
    caches.match = match;
  });

  test("signing out drops the kept app, so nothing opens offline until he has signed in again; so does losing the cache", async () => {
    const w = workerOf(a);
    await w.start();
    await w.get("/cdn-cgi/access/logout");
    expect(store.size).toBe(0);
    site.up = false;
    expect(await words(await w.get("/"))).toBe("error");
    site.up = true;
    await w.get("/");
    site.up = false;
    expect(await words(await w.get("/"))).toContain(`entry-${hash("a")}`);
  });

  test("the off switch removes what was kept and itself, and answers nothing", async () => {
    await workerOf(a).start();
    writeFileSync(join(a, "sw.js"), OFF);
    const w = workerOf(a);
    await w.start();
    expect(store.size).toBe(0);
    expect(w.told).toEqual(["gone"]);
    expect(await words(await w.get("/"))).toBe("not handled");
  });
});
