// The app's service worker (surface/README.md, Opening with no signal): with no signal the app opens from
// this phone, and shows the last view the app itself saved.
//
// Only build() keeps anything, and only what SHELL lists: each file by its SHA-256, the page only if it names
// this build's scripts. A sign-in page, a redirect or an error fits neither. /snapshot, /answers and the other
// data addresses never pass through here, and a post is never held or sent again.
//
// Every opening asks the network first, so a sign-in, a new version and the off switch
// (scripts/make-sw.mjs --off) always reach him; the kept page answers only when the network doesn't.

// scripts/make-sw.mjs fills this line in dist after the web export.
const SHELL = { version: "", scripts: [], files: {} };

const PREFIX = "shell-";
const CACHE = PREFIX + SHELL.version;
const PAGE = "/";
// When he last signed out, kept where every version of this worker can read it.
const OUT = "signed-out";
const ASK = { cache: "no-store", credentials: "same-origin", redirect: "error" };

// Every wait here ends: an opening, or a step of its own, that this worker never finished would also hold back
// the worker that replaces it. within() gives nothing when the time is up.
const SLOW_MS = 4000; // a signal too weak to answer: the kept page opens
const LONG_MS = 60_000; // the longest wait for the network
const STUCK_MS = 2000; // the phone's storage
const FILL_MS = 120_000; // keeping a build
const within = (ms, work) => Promise.race([work, new Promise((done) => setTimeout(done, ms))]);

const kept = (path, cacheName) => within(STUCK_MS, caches.match(path, { ignoreVary: true, cacheName }).catch(() => undefined));

async function fits(res, sha256) {
  if (!res || !res.ok) return false;
  const sum = await crypto.subtle.digest("SHA-256", await res.clone().arrayBuffer());
  return [...new Uint8Array(sum)].map((b) => b.toString(16).padStart(2, "0")).join("") === sha256;
}

// Keeps this build whole or not at all. The page goes in last, so a cache with a page is a whole one. Signing
// out meanwhile, in this worker or another, wins: he is marked signed out before anything is dropped (drop), so
// either this sees the mark or the drop comes after the page.
async function build() {
  if (await kept(PAGE, CACHE)) return true;
  const began = Date.now();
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
    if (Number(await (await kept(PAGE, OUT))?.text()) >= began) throw new Error("he signed out");
    return true;
  } catch (e) {
    await caches.delete(CACHE);
    throw e;
  }
}
async function fill() {
  if (!(await within(FILL_MS, build()))) throw new Error("keeping the build took too long");
}

const shells = async () => (await caches.keys()).filter((k) => k.startsWith(PREFIX));

// Signing out (Access's own address) drops the kept app, so with no signal nothing opens until he has
// signed in again.
async function drop() {
  await (await caches.open(OUT)).put(PAGE, new Response(String(Date.now())));
  for (const k of await shells()) await caches.delete(k);
}

// A new build takes over as soon as all of it is here; if any of it fails, the one before stays. That one's
// files are kept too, so a page still open on it can load the rest of itself.
self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(fill());
});
async function tell() {
  await self.clients.claim();
  for (const c of await self.clients.matchAll({ type: "window" })) c.postMessage({ shell: SHELL.scripts });
}
async function prune() {
  for (const k of (await shells()).filter((k) => k !== CACHE).slice(0, -1)) await caches.delete(k);
}
self.addEventListener("activate", (e) => e.waitUntil(within(STUCK_MS, Promise.all([tell(), prune()]))));

const NOTHING = `<!doctype html><meta name="viewport" content="width=device-width"><title>Cain</title>
<p>No signal, and the app isn't saved on this phone right now.</p><p><a href="/">Try again</a></p>`;

// The network first; the kept page when it fails or is slow. "Sign in again" (src/offline.ts) says so in its
// address and waits longer, since the kept page can't sign him in.
async function open(e, signingIn) {
  const net = fetch(e.request).catch(() => undefined);
  // Safari may clear the cache; a signed-in opening puts it back.
  e.waitUntil(within(LONG_MS, net).then((r) => (r?.ok ? fill() : undefined)).catch(() => {}));
  return (
    (await within(signingIn ? LONG_MS : SLOW_MS, net)) ??
    (await kept(PAGE, CACHE)) ??
    (await within(LONG_MS, net)) ??
    new Response(NOTHING, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } })
  );
}

// These names carry their content's hash: this build's own copy first, then the one before's.
const file = async (req) => (await kept(req.url, CACHE)) ?? (await kept(req.url)) ?? (await within(LONG_MS, fetch(req))) ?? Response.error();

// Alerts (surface/README.md, Alerts and Reminders). A push carries nothing. What it shows is worked out on this phone
// (src/remind.ts, built in by scripts/make-sw.mjs between the two lines below): a question's fixed words, or a reminder
// worded from the phone's own sealed copy of his calendar. Safari takes the permission back from a worker that shows
// nothing for a push, so when that code fails or is slow, or its words can't be shown, the plain ones here are.
// REMIND-BEGIN
// REMIND-END
const PLAIN = { title: "Something on your calendar is coming up. Open to see.", tag: "reminder", url: "/days" };
const DECIDE_MS = 6000;
const reminding = (what, ...a) => Promise.resolve().then(() => self.remind[what](...a)).catch(() => undefined);
const show = (n) =>
  Promise.resolve()
    .then(() => self.registration.showNotification(n.title, { tag: n.tag, renotify: !n.quiet, icon: "/icons/icon-192.png", data: { url: n.url }, body: n.body, ...(n.quiet ? { silent: true } : null) }))
    .then(() => true, () => false);
async function pushed() {
  const notes = (await within(DECIDE_MS, reminding("decide"))) ?? [];
  const shown = [];
  for (const n of notes) if (await show(n)) shown.push(n);
  if (!shown.length) await show(PLAIN);
  await within(STUCK_MS, reminding("noted", shown));
}
// One push at a time, so the second knows what the first showed. What was shown is said to the site after, by itself.
let line = Promise.resolve();
self.addEventListener("push", (e) => e.waitUntil((line = line.then(pushed, pushed)).then(() => reminding("say"))));
// A tap opens the question, or the reminder's event: in the page already open, so nothing typed there is lost, or in a
// new one.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(toPage(e.notification.data?.url));
});
async function toPage(to = "/question") {
  // Any page of the site, one this worker doesn't control yet included; never Access's own.
  const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const page = open.find((c) => !new URL(c.url).pathname.startsWith("/cdn-cgi/"));
  if (!page) return self.clients.openWindow(to);
  const { port1, port2 } = new MessageChannel();
  const taken = new Promise((done) => (port1.onmessage = () => done(true)));
  page.postMessage(to === "/question" ? { question: true } : { go: to }, [port2]);
  await page.focus().catch(() => {});
  // A page that is still loading, or stuck, doesn't answer: it is sent there, or a new one opens when it can't be (a
  // browser may have no navigate at all).
  if (!(await within(STUCK_MS, taken))) await Promise.resolve().then(() => page.navigate(to)).catch(() => self.clients.openWindow(to));
}
// The page asks at each visit, and before it turns alerts on: the off switch and a worker from before alerts don't answer.
self.addEventListener("message", (e) => {
  if (e.data !== "alerts?") return;
  e.ports[0]?.postMessage(true);
  e.waitUntil(reminding("say"));
});

self.addEventListener("fetch", (e) => {
  const { method, mode, url } = e.request;
  const { origin, pathname, searchParams } = new URL(url);
  if (method !== "GET" || origin !== self.location.origin) return;
  if (mode === "navigate") {
    // Access's own addresses go straight to the network.
    if (!pathname.startsWith("/cdn-cgi/")) e.respondWith(open(e, searchParams.has("signin")));
    else if (pathname === "/cdn-cgi/access/logout") e.waitUntil(within(LONG_MS, drop()));
  } else if (/^\/(_expo|assets)\//.test(pathname)) e.respondWith(file(e.request));
});
