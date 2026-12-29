// After the web export: fills dist/sw.js (public/sw.js) with this build's files, so the service worker keeps
// exactly them (surface/README.md, Opening with no signal). check-dist.mjs fails a dist where this wasn't run.
//   bun scripts/make-sw.mjs          fill it in
//   bun scripts/make-sw.mjs --off    the off switch: a worker that removes itself and all it kept
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const LINE = /^const SHELL = .*;$/m;
// Where the reminder code goes (src/sw-remind.ts, which a worker can't import): between these two lines of sw.js.
const REMIND = /^\/\/ REMIND-BEGIN$[\s\S]*?^\/\/ REMIND-END$/m;
// Bundled by the Bun that runs this script, as one function that runs where it stands.
export function bundle(entry) {
  const r = Bun.spawnSync([process.execPath, "build", entry, "--target=browser", "--format=iife", "--minify"], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0 || !r.stdout.length) throw new Error(`the reminder code could not be built: ${r.stderr.toString().slice(-500)}`);
  return r.stdout.toString().trim();
}
let built;
const remindCode = () => (built ??= bundle(join(import.meta.dirname, "..", "src", "sw-remind.ts")));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export const OFF = `// The off switch (scripts/make-sw.mjs --off): takes over from any earlier worker, removes what it kept, this device's alerts and itself.
// All start at once, and none is waited on for long.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) =>
  e.waitUntil(
    Promise.race([
      Promise.allSettled([
        self.registration.pushManager?.getSubscription().then((s) => s?.unsubscribe()),
        self.registration.unregister(),
        caches.keys().then((ks) => Promise.all(ks.filter((k) => /^(shell-|signed-out$)/.test(k)).map((k) => caches.delete(k)))),
      ]),
      new Promise((done) => setTimeout(done, 5000)),
    ]),
  ),
);
`;

// What the worker keeps besides the page: the build's code, fonts and images. Each name must carry its
// content's hash, since a page may be answered from the build before.
export function shellOf(dist) {
  const under = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? under(join(d, e.name)) : [join(d, e.name)]));
  const files = {};
  for (const dir of ["_expo", "assets"])
    if (existsSync(join(dist, dir)))
      for (const f of under(join(dist, dir)).sort()) {
        const path = "/" + relative(dist, f).split("\\").join("/");
        if (!/[.-][0-9a-f]{32}(@\d(\.\d+)?x)?\.\w+$/.test(path)) throw new Error(`dist${path} has no hash in its name`);
        files[new URL(path, "https://x.example").pathname] = sha256(readFileSync(f));
      }
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const scripts = [...html.matchAll(/<script\b[^>]*\ssrc="([^"]+)"/gi)].map((m) => m[1]);
  if (!scripts.length || !scripts.every((s) => files[s])) throw new Error("dist/index.html names no script, or one that dist doesn't have");
  return { version: sha256(html + JSON.stringify(files)).slice(0, 16), scripts, files };
}

const line = (dist) => `const SHELL = ${JSON.stringify(shellOf(dist))};`;

export function makeSw(dist) {
  const sw = join(dist, "sw.js");
  const text = readFileSync(sw, "utf8");
  if (!LINE.test(text)) throw new Error("dist/sw.js has no SHELL line to fill in: export again first");
  if (!REMIND.test(text)) throw new Error("dist/sw.js has no place for the reminder code: export again first");
  writeFileSync(sw, text.replace(LINE, () => line(dist)).replace(REMIND, () => `// REMIND-BEGIN\n${remindCode()}\n// REMIND-END`));
}

// For check-dist.mjs. A missing sw.js is a fault, never a way to turn it off: Pages would answer /sw.js with
// the app's page, which a browser refuses as a worker, so the old one would stay.
export function swProblems(dist) {
  const sw = join(dist, "sw.js");
  if (!existsSync(sw)) return ["dist/sw.js is missing; to turn the service worker off, run scripts/make-sw.mjs --off"];
  const text = readFileSync(sw, "utf8");
  if (text === OFF) return [];
  try {
    if (LINE.exec(text)?.[0] !== line(dist)) return ["dist/sw.js doesn't list this build's files: run bun scripts/make-sw.mjs after the export"];
    return REMIND.exec(text)?.[0].includes(`\n${remindCode()}\n`) ? [] : ["dist/sw.js doesn't hold this build's reminder code: run bun scripts/make-sw.mjs after the export"];
  } catch (e) {
    return [e.message];
  }
}

if (import.meta.main) {
  const dist = join(import.meta.dirname, "..", "dist");
  if (process.argv.includes("--off")) writeFileSync(join(dist, "sw.js"), OFF);
  else makeSw(dist);
  console.log(process.argv.includes("--off") ? "dist/sw.js is the off switch" : "dist/sw.js lists this build's files");
}
