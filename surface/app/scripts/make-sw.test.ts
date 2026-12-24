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

// A dist as the export leaves it.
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
type Site = { dist: string; signedIn: boolean; up: boolean; slow?: Promise<void>; asked: string[]; posted?: unknown[] };
let site: Site;
const store = new Map<string, Map<string, Response>>();

async function net(req: string | { url: string }, init: { redirect?: string; method?: string } = {}) {
  const url = new URL(typeof req === "string" ? req : req.url, ORIGIN);
  site.asked.push(url.pathname);
  if (init.method === "POST") (site.posted ??= []).push(init);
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

let pages = "https://surface.example.com/roadmap";
let controlled = true;
// What that page does with a tapped alert: whether it answers, and whether this worker may bring it up or move it.
let locks: { name: string; clientId: string }[] | null = [];
let page: { answers: boolean; focus: () => Promise<void>; navigate?: () => Promise<void> } = { answers: true, focus: async () => {}, navigate: async () => {} };
// One worker, as a browser runs dist/sw.js.
function workerOf(dist: string) {
  const on: Record<string, (e: unknown) => void> = {};
  const told: unknown[] = [];
  const self = {
    location: { origin: ORIGIN },
    navigator: { locks: { query: async () => (locks ? { held: locks } : Promise.reject(new Error("no locks"))) } },
    skipWaiting() {},
    addEventListener: (k: string, f: (e: unknown) => void) => void (on[k] = f),
    clients: {
      claim: async () => {},
      // The page open, when there is one: a worker is told of one it doesn't control only when it asks.
      matchAll: async (o: { includeUncontrolled?: boolean }) =>
        pages && (controlled || o.includeUncontrolled) ? [{ id: "open", url: pages, postMessage: (m: unknown, [port]: MessagePort[] = []) => (told.push(m), page.answers && port?.postMessage(true)), focus: async () => (told.push("focus"), page.focus()), ...(page.navigate && { navigate: async (to: string) => (told.push(`navigate ${to}`), page.navigate?.()) }) }] : [],
      openWindow: async (to: string) => void told.push(to),
    },
    registration: {
      unregister: async () => void told.push("gone"),
      showNotification: async (...n: unknown[]) => void told.push(n),
      pushManager: { getSubscription: async () => ({ unsubscribe: async () => void told.push("alerts off") }) },
    },
  };
  const text = readFileSync(join(dist, "sw.js"), "utf8").replace("SLOW_MS = 4000", "SLOW_MS = 5").replace("LONG_MS = 60_000", "LONG_MS = 100").replace("STUCK_MS = 2000", "STUCK_MS = 30").replace("FILL_MS = 120_000", "FILL_MS = 1000").replace("5000", "50");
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
// The builds kept (a sign-out leaves only its own mark).
const kept = () => [...store.keys()].filter((k) => k.startsWith("shell-"));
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
    expect(swProblems(a)[0]).toContain("has no hash in its name");
    expect(swProblems(join(a, "assets"))[0]).toContain("is missing");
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

  test("a signal too weak to answer opens the kept page; only an opening that says Sign in again waits longer", async () => {
    const w = workerOf(a);
    await w.start();
    Object.assign(site, { signedIn: false, slow: new Promise((r) => setTimeout(r, 40)) });
    // Two tabs at once: the mark is the opening's own, so neither takes it from the other.
    const [signingIn, plain] = [w.get("/?signin=1"), w.get("/")];
    expect(await words(await plain)).toContain(`entry-${hash("a")}`);
    expect((await signingIn)?.type).toBe("opaqueredirect");
  });

  test("with the kept app gone and the network stalled, every answer still ends: a plain page, a failed file", async () => {
    const w = workerOf(a);
    await w.start();
    store.clear();
    site.slow = new Promise(() => {});
    const page = await w.get("/");
    expect([page?.status, await page?.text()]).toEqual([503, expect.stringContaining("No signal")]);
    expect((await w.get(`/_expo/entry-${hash("a")}.js`, "cors"))?.type).toBe("error");
  });

  test("storage that never answers holds nothing: not an opening, an install, a takeover, signing out or the off switch", async () => {
    const w = workerOf(a);
    await w.start();
    writeFileSync(join(b, "sw.js"), OFF);
    const off = workerOf(b);
    const real = { ...caches };
    const never = () => new Promise<never>(() => {});
    Object.assign(caches, { keys: never, delete: never, match: never, open: never });
    try {
      expect(await words(await w.get("/"))).toContain("entry-");
      expect(await words(await w.get(`/_expo/entry-${hash("a")}.js`, "cors"))).toBe("entry a");
      await expect(w.fire("install")).rejects.toThrow("took too long");
      await w.fire("activate");
      await w.get("/cdn-cgi/access/logout");
      await off.start();
      expect(off.told.sort()).toEqual(["alerts off", "gone"]);
    } finally {
      Object.assign(caches, real);
    }
  });

  test("signing out while a new version is being kept wins, wherever it falls", async () => {
    // The old worker takes the sign-out while the new one keeps its files.
    for (const at of [`/_expo/entry-${hash("b")}.js`, "/"]) {
      for (const when of ["opening", "before", "after"]) {
        store.clear();
        site.dist = a;
        const old = workerOf(a);
        await old.start();
        site.dist = b;
        const open = caches.open;
        let out = 0;
        caches.open = async (k: string) => {
          if (when === "opening" && k !== "signed-out" && !out++) await old.get("/cdn-cgi/access/logout");
          const c = await open(k);
          return {
            put: async (path: string, r: Response) => {
              if (when === "after") await c.put(path, r);
              if (when !== "opening" && k !== "signed-out" && path === at && !out++) await old.get("/cdn-cgi/access/logout");
              if (when !== "after") await c.put(path, r);
            },
          };
        };
        await workerOf(b).start().catch(() => {});
        caches.open = open;
        expect([at, when, out, kept()]).toEqual([at, when, 1, []]);
      }
    }
  });

  test("after signing out nothing opens offline until he has signed in again", async () => {
    const w = workerOf(a);
    await w.start();
    await w.get("/cdn-cgi/access/logout");
    expect(kept()).toEqual([]);
    site.up = false;
    expect(await words(await w.get("/"))).toContain("No signal");
    site.up = true;
    await new Promise((r) => setTimeout(r, 2));
    await w.get("/");
    site.up = false;
    expect(await words(await w.get("/"))).toContain(`entry-${hash("a")}`);
  });

  test("a push shows the fixed words and nothing else, whatever it carries; a tap opens the question", async () => {
    page = { answers: true, focus: async () => {}, navigate: async () => {} };
    const w = workerOf(a);
    await w.fire("push", { data: { text: () => "private words" } });
    expect(w.told.splice(0)).toEqual([["Cain has a question for you", { tag: "question", renotify: true, icon: "/icons/icon-192.png" }]]);
    let taps = 0;
    const tap = () => (taps++, w.fire("notificationclick", { notification: { close: () => w.told.push("closed") } }));
    await tap();
    expect(w.told.splice(0)).toEqual(["closed", { question: true }, "focus"]);
    // The tap is counted from the worker itself: the fixed word, and nothing of the device, the question or the page.
    const count = { method: "POST", headers: { "content-type": "application/json", "x-surface-reset": "counts" }, body: '{"screen":"from-alert"}', credentials: "same-origin", redirect: "manual", keepalive: true };
    expect([site.asked, site.posted]).toEqual([["/counts"], [count]]);
    // With no signal it opens all the same, and that tap is not counted.
    site.up = false;
    await tap();
    site.up = true;
    expect(w.told.splice(0)).toEqual(["closed", { question: true }, "focus"]);
    controlled = false;
    await tap();
    controlled = true;
    expect(w.told.splice(0)).toEqual(["closed", { question: true }, "focus"]);
    const was = pages;
    for (pages of ["", "https://surface.example.com/cdn-cgi/access/logout"]) {
      await tap();
      expect(w.told.splice(0)).toEqual(["closed", "/question"]);
    }
    pages = was;
    // A page that never answers (still loading, or stuck) is sent there itself, and one that can't be is left for a new one.
    page.answers = false;
    await tap();
    expect(w.told.splice(0)).toEqual(["closed", { question: true }, "focus", "navigate /question"]);
    // Never one that holds words he hasn't sent, nor one that can't be asked about.
    for (const [held, then] of [[[{ name: "unsent", clientId: "open" }], []], [[{ name: "unsent", clientId: "another" }], ["navigate /question"]], [null, ["/question"]]] as const) {
      locks = held && [...held];
      await tap();
      expect(w.told.splice(0)).toEqual(["closed", { question: true }, "focus", ...then]);
    }
    locks = [];
    // Nor can a browser that has no way to send a page elsewhere.
    delete page.navigate;
    await tap();
    expect(w.told.splice(0)).toEqual(["closed", { question: true }, "focus", "/question"]);
    page.focus = page.navigate = async () => Promise.reject(new Error("not this worker's page"));
    await tap();
    expect(w.told.splice(0)).toEqual(["closed", { question: true }, "focus", "navigate /question", "/question"]);
    // One count for each tap, whatever it opened, and nothing else asked of the site or kept.
    expect([site.asked, site.posted, store.size]).toEqual([Array(taps).fill("/counts"), Array(taps).fill(count), 0]);
  });

  test("only a worker that shows alerts says it can: the off switch doesn't", async () => {
    const said: unknown[] = [];
    const ports = [{ postMessage: (m: unknown) => said.push(m) }];
    await workerOf(a).fire("message", { data: "alerts?", ports });
    writeFileSync(join(a, "sw.js"), OFF);
    await workerOf(a).fire("message", { data: "alerts?", ports });
    expect(said).toEqual([true]);
  });

  test("the off switch removes what was kept, this device's alerts and itself, and answers nothing", async () => {
    await workerOf(a).start();
    await caches.open("another");
    writeFileSync(join(a, "sw.js"), OFF);
    const w = workerOf(a);
    await w.start();
    expect([...store.keys()]).toEqual(["another"]);
    expect(w.told.sort()).toEqual(["alerts off", "gone"]);
    expect(await words(await w.get("/"))).toBe("not handled");
  });
});
