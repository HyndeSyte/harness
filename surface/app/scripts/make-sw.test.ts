// The service worker (public/sw.js) against a stand-in browser and site, and the build step that fills it in.
// Run with Bun (the surface-bun job): bun test surface/app/scripts
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-ignore: a plain .mjs script, checked here by its behaviour.
import { bundle, makeSw, OFF, shellOf, swProblems } from "./make-sw.mjs";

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
type Site = { dist: string; signedIn: boolean; up: boolean; slow?: Promise<void>; gone?: string; asked: string[] };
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
  if (site.gone === url.pathname) return new Response(null, { status: 410 });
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
let page: { answers: boolean; focus: () => Promise<void>; navigate?: () => Promise<void> } = { answers: true, focus: async () => {}, navigate: async () => {} };
// One worker, as a browser runs dist/sw.js.
function workerOf(dist: string) {
  const on: Record<string, (e: unknown) => void> = {};
  const told: unknown[] = [];
  const self = {
    location: { origin: ORIGIN },
    skipWaiting() {},
    addEventListener: (k: string, f: (e: unknown) => void) => void (on[k] = f),
    clients: {
      claim: async () => {},
      // The page open, when there is one: a worker is told of one it doesn't control only when it asks.
      matchAll: async (o: { includeUncontrolled?: boolean }) =>
        pages && (controlled || o.includeUncontrolled) ? [{ url: pages, postMessage: (m: unknown, [port]: MessagePort[] = []) => (told.push(m), page.answers && port?.postMessage(true)), focus: async () => (told.push("focus"), page.focus()), ...(page.navigate && { navigate: async (to: string) => (told.push(`navigate ${to}`), page.navigate?.()) }) }] : [],
      openWindow: async (to: string) => void told.push(to),
    },
    registration: {
      unregister: async () => void told.push("gone"),
      showNotification: async (...n: unknown[]) => void told.push(n),
      pushManager: { getSubscription: async () => ({ endpoint: "https://push.example/1", unsubscribe: async () => void told.push("alerts off") }) },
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
  return { fire, get, told, self: self as typeof self & { remind: { noted: (n: unknown[]) => Promise<void> } }, start: async () => (await fire("install"), await fire("activate")) };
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
    for (const p of ["/snapshot", "/answers", "/devices", "/outages", "/calendar", "/build-id.txt"]) expect([p, await words(await w.get(p, "cors"))]).toEqual([p, "not handled"]);
    expect(await words(await w.get("/answers", "cors", "POST"))).toBe("not handled");
    expect(await words(await w.get("/cdn-cgi/access/authorized"))).toBe("not handled");
    // What a post asks first while the browser says there is no signal (src/answers.ts): only the site itself can answer
    // it, never a kept copy, even with one there.
    const ask = /const read = fetchImpl\("([^"]+)"/.exec(readFileSync(join(import.meta.dir, "..", "src", "answers.ts"), "utf8"))![1];
    const shell = [...store.values()][0];
    for (const p of [ask, "/manifest.webmanifest"]) shell.set(p, new Response("kept"));
    site.up = false;
    expect([ask, await words(await w.get(ask, "cors")), await words(await w.get(ask, "same-origin"))]).toEqual(["/snapshot/digest", "not handled", "not handled"]);
    site.up = true;
    for (const p of [ask, "/manifest.webmanifest"]) shell.delete(p);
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

  // The worker with other reminder code in place of the built one (its own tests: __tests__/remind.test.ts).
  const withRemind = (code: string) => {
    const d = distOf("r");
    writeFileSync(join(d, "sw.js"), readFileSync(join(d, "sw.js"), "utf8").replace("// REMIND-BEGIN\n", `// REMIND-BEGIN\n${code}\n`).replace("DECIDE_MS = 6000", "DECIDE_MS = 40"));
    return workerOf(d);
  };
  const ICON = { icon: "/icons/icon-192.png" };
  const PLAIN = ["Something on your calendar is coming up. Open to see.", { tag: "reminder", renotify: true, ...ICON, data: { url: "/days" } }];
  const REMINDER = { title: "Zebra dentist, 2:30 PM", body: "Leave at 2:05 PM.", tag: "r:a1:2:3", url: "/days#event=a1" };
  const SHOWN = [REMINDER.title, { tag: REMINDER.tag, renotify: true, ...ICON, data: { url: REMINDER.url }, body: REMINDER.body }];

  test("a push shows what the phone worked out, then notes what was shown and says it; what the push carries is never read", async () => {
    const w = withRemind(`self.remind = { decide: async () => ${JSON.stringify([REMINDER, { ...REMINDER, quiet: true }])}, noted: async (n) => self.clients.openWindow("noted " + n.length), say: async () => self.clients.openWindow("said") };`);
    await w.fire("push", { data: { text: () => "private words" } });
    expect(w.told.splice(0)).toEqual([SHOWN, [REMINDER.title, { ...(SHOWN[1] as object), renotify: false, silent: true }], "noted 2", "said"]);
    // Each visit says what is still owed.
    await w.fire("message", { data: "alerts?", ports: [] });
    await w.fire("message", { data: "else", ports: [] });
    expect(w.told).toEqual(["said"]);
  });

  test("never nothing: that code missing, throwing, slow or with nothing to show, or its words refused, the plain ones show, once", async () => {
    for (const decide of ["", "() => { throw new Error('no'); }", "() => new Promise(() => {})", "async () => []", "async () => null", `async () => [${JSON.stringify({ ...REMINDER, title: "refused" })}]`]) {
      const w = withRemind(decide && `self.registration.showNotification = ((f) => async (t, o) => { if (t === "refused") throw new Error(t); return f(t, o); })(self.registration.showNotification); self.remind = { decide: ${decide}, noted: async (n) => self.clients.openWindow("noted " + n.length), say: () => { throw new Error("no"); } };`);
      await w.fire("push");
      expect([decide, w.told]).toEqual([decide, decide ? [PLAIN, "noted 0"] : [PLAIN]]);
    }
  });

  test("two pushes at once are taken one after the other, also when the first fails", async () => {
    const w = withRemind(`let n = 0; const told = (t) => self.clients.openWindow(t); self.remind = { decide: async () => { const i = ++n; await told("in " + i); await new Promise((r) => setTimeout(r, 5)); return []; }, noted: () => told("noted"), say: async () => {} };`);
    await Promise.all([w.fire("push"), w.fire("push")]);
    expect(w.told).toEqual(["in 1", PLAIN, "noted", "in 2", PLAIN, "noted"]);
  });

  test("a reminder's tap opens its event: in the open page, or in a new one", async () => {
    page = { answers: false, focus: async () => {}, navigate: async () => {} };
    const w = withRemind(""), was = pages;
    const tap = () => w.fire("notificationclick", { notification: { close: () => {}, data: { url: REMINDER.url } } });
    await tap();
    expect(w.told.splice(0)).toEqual([{ go: REMINDER.url }, "focus", `navigate ${REMINDER.url}`]);
    delete page.navigate;
    await tap();
    expect(w.told.splice(0)).toEqual([{ go: REMINDER.url }, "focus", REMINDER.url]);
    pages = "";
    await tap();
    expect(w.told).toEqual([REMINDER.url]);
    pages = was;
  });

  test("the build puts the real reminder code in, which runs in a worker; the check knows when it isn't there", async () => {
    const d = distOf("d"), read = () => readFileSync(join(d, "sw.js"), "utf8"), empty = read();
    makeSw(d);
    const text = read();
    expect(swProblems(d)).toEqual([]);
    makeSw(d);
    expect(read()).toBe(text);
    writeFileSync(join(d, "sw.js"), text.replace(/(REMIND-BEGIN\n).*(\n\/\/ REMIND-END)/s, "$1$2"));
    expect(swProblems(d).join()).toMatch(/reminder code/);
    writeFileSync(join(d, "sw.js"), empty.replace("// REMIND-BEGIN", ""));
    expect(() => makeSw(d)).toThrow(/no place/);
    // One function, so its names never meet the worker's own; and code that doesn't build is no build.
    expect(text).toMatch(/REMIND-BEGIN\n\(\(\)\s*=>\s*\{/);
    expect(() => bundle(join(d, "none.ts"))).toThrow(/could not be built/);
    // No storage here, so nothing says which push it is: the vague words. It asks the site only for its count.
    writeFileSync(join(d, "sw.js"), text);
    site.asked = [];
    const w = workerOf(d);
    await w.fire("push");
    expect([w.told, site.asked]).toEqual([[PLAIN], ["/alerts"]]);
    // With storage (a stand-in: what one transaction reads and writes): the first push that finds the count may be for
    // either, and the count is kept, so the next, at the same count, is a reminder's.
    const rows = new Map<string, unknown>(), ends: string[] = [];
    const later = <T extends object>(r: T, on = "onsuccess") => (setTimeout(() => (r as Record<string, (() => void) | undefined>)[on]?.(), on === "onsuccess" ? 0 : 5), r);
    const open = (db: string) => {
      expect(db).toBe("cain-answers");
      const transaction = (name: string, mode: string) => {
        const objectStore = (at: string) => ({ get: (k: string) => later({ result: rows.get(k) }), put: (v: unknown, k: string) => mode === "readwrite" && rows.set(k, v), delete: (k: string) => mode === "readwrite" && rows.delete(k), ...(at === "device" && name === "device" ? null : { get: undefined }) });
        return later({ objectStore }, "oncomplete");
      };
      return later({ result: { transaction, close: () => void ends.push("closed"), objectStoreNames: { contains: () => true } } });
    };
    Object.assign(globalThis, { indexedDB: { open } });
    writeFileSync(join(site.dist, "alerts"), JSON.stringify({ asked: 3 }));
    w.told.length = 0;
    await w.fire("push");
    expect(rows.get("reminded")).toEqual({ device: null, shown: [], owed: [], asked: 3 });
    await w.fire("push");
    const told = w.told.splice(0);
    // What was shown is kept as owed, and said to the site at the next visit.
    const at = Math.floor(Date.now() / 60_000);
    await w.self.remind.noted([{ marks: [["r:a", [at, at + 10]]] }]);
    expect(rows.get("reminded")).toEqual({ device: null, shown: [["r:a", expect.any(Number)]], owed: [[at, at + 10, 0]], asked: 3 });
    site.asked = [];
    await w.fire("message", { data: "alerts?", ports: [] });
    expect(site.asked).toEqual(["/alerts/shown"]);
    expect(rows.get("reminded")).toEqual({ device: null, shown: [["r:a", expect.any(Number)]], owed: [], asked: 3 });
    // The site no longer knows this device: its kept copy goes.
    rows.set("this", { id: "one", box: { privateKey: {} } }).set("calendar", { device: "one", inbox: "x", parcel: null });
    site.gone = "/calendar";
    await w.fire("push");
    expect([...rows.keys()].sort()).toEqual(["reminded", "this"]);
    delete (globalThis as { indexedDB?: unknown }).indexedDB;
    expect(told).toEqual([["Cain has something for you. Open to see.", { tag: "either", renotify: true, ...ICON, data: { url: "/question" } }], PLAIN]);
    expect(ends.length).toBeGreaterThan(5);
  });

  test("a tap on a question's alert opens the question", async () => {
    page = { answers: true, focus: async () => {}, navigate: async () => {} };
    const w = workerOf(a);
    const tap = () => w.fire("notificationclick", { notification: { close: () => w.told.push("closed") } });
    await tap();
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
    // Nor can a browser that has no way to send a page elsewhere.
    delete page.navigate;
    await tap();
    expect(w.told.splice(0)).toEqual(["closed", { question: true }, "focus", "/question"]);
    page.focus = page.navigate = async () => Promise.reject(new Error("not this worker's page"));
    await tap();
    expect(w.told.splice(0)).toEqual(["closed", { question: true }, "focus", "navigate /question", "/question"]);
    expect([site.asked, store.size]).toEqual([[], 0]);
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
