// The app's service worker (surface/README.md, Opening with no signal): with no signal the app opens from
// this phone, and shows the last view the app itself saved.
//
// It keeps the files of one build and nothing else. Only fill() writes to the cache, and only what SHELL
// lists: each file by its SHA-256, the page only if it names this build's scripts. A sign-in page, a
// redirect, an error or another build's file fits neither, so it can't be kept; /snapshot, /answers and the
// other data addresses are never listed and never pass through here. A post is never held or sent again.
//
// Every opening asks the network first, so a sign-in, a new version and the off switch
// (scripts/make-sw.mjs --off) always reach him; the kept page answers only when the network doesn't.
//
// Alerts, when they are built, add their own "push" and "notificationclick" listeners here.

// scripts/make-sw.mjs fills this line in dist after the web export.
const SHELL = { version: "", scripts: [], files: {} };

const PREFIX = "shell-";
const CACHE = PREFIX + SHELL.version;
const PAGE = "/";
// With a signal too weak to answer, the kept page opens after this long.
const SLOW_MS = 4000;
const PATIENT_MS = 60_000;
const STUCK_MS = 2000;
const ASK = { cache: "no-store", credentials: "same-origin", redirect: "error" };

const after = (ms) => new Promise((done) => setTimeout(done, ms));
// Never waits long on the phone's storage. An opening this worker never answered would also hold back the
// worker that replaces it, so every wait here ends.
const kept = (path, cacheName) => Promise.race([caches.match(path, { ignoreVary: true, cacheName }).catch(() => undefined), after(STUCK_MS)]);

async function fits(res, sha256) {
  if (!res || !res.ok) return false;
  const sum = await crypto.subtle.digest("SHA-256", await res.clone().arrayBuffer());
  return [...new Uint8Array(sum)].map((b) => b.toString(16).padStart(2, "0")).join("") === sha256;
}

// Keeps this build whole or not at all. The page goes in last, so a cache with a page is a whole one.
async function build() {
  if (await kept(PAGE, CACHE)) return;
  try {
    const cache = await caches.open(CACHE);
    await Promise.all(
      Object.entries(SHELL.files).map(async ([path, sha256]) => {
        let res = await kept(path);
        if (!(await fits(res, sha256))) res = await fetch(path, ASK);
        if (!(await fits(res, sha256))) throw new Error(`${path} is not this build's`);
        await cache.put(path, res);
      }),
    );
    const page = await fetch(PAGE, ASK);
    const html = page.ok ? await page.clone().text() : "";
    if (!SHELL.scripts.length || !SHELL.scripts.every((s) => html.includes(`src="${s}"`))) throw new Error("the page is not this build's");
    await cache.put(PAGE, page);
  } catch (e) {
    await caches.delete(CACHE);
    throw e;
  }
}
let filling = null;
const fill = () => (filling ??= build().finally(() => (filling = null)));

const shells = async () => (await caches.keys()).filter((k) => k.startsWith(PREFIX));

// Signing out (Access's own address) drops the kept app, so with no signal nothing opens until he has
// signed in again.
async function drop() {
  await filling?.catch(() => {});
  for (const k of await shells()) await caches.delete(k);
}

// A new build takes over as soon as all of it is here; if any of it fails, the one before stays. That one's
// files are kept too, so a page still open on it can load the rest of itself.
self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(fill());
});
self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      for (const k of (await shells()).filter((k) => k !== CACHE).slice(0, -1)) await caches.delete(k);
      await self.clients.claim();
      for (const c of await self.clients.matchAll({ type: "window" })) c.postMessage({ shell: SHELL.scripts });
    })(),
  ),
);

// "Sign in again" (src/offline.ts) waits a minute for the network: the kept page can't sign him in.
let patient = false;
self.addEventListener("message", (e) => {
  if (e.data === "network") patient = true;
});

async function open(e) {
  const net = fetch(e.request);
  // Safari may clear the cache; a signed-in opening puts it back.
  e.waitUntil(net.then((r) => (r.ok ? fill() : undefined)).catch(() => {}));
  const slow = after(patient ? PATIENT_MS : SLOW_MS);
  patient = false;
  try {
    return (await Promise.race([net, slow])) ?? (await kept(PAGE, CACHE)) ?? (await net);
  } catch {
    return (await kept(PAGE, CACHE)) ?? Response.error();
  }
}

self.addEventListener("fetch", (e) => {
  const { method, mode, url } = e.request;
  const { origin, pathname } = new URL(url);
  if (method !== "GET" || origin !== self.location.origin) return;
  if (mode === "navigate") {
    // Access's own addresses go straight to the network.
    if (!pathname.startsWith("/cdn-cgi/")) e.respondWith(open(e));
    else if (pathname === "/cdn-cgi/access/logout") e.waitUntil(drop());
  } else if (/^\/(_expo|assets)\//.test(pathname)) {
    // These names carry their content's hash; this build's own copy first, then the one before's.
    e.respondWith((async () => (await kept(url, CACHE)) ?? (await kept(url)) ?? fetch(e.request))());
  }
});
