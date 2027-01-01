// After the web export: Pages needs dist/_headers to apply the content policy, and the policy
// must hold. Fails if dist/_headers is missing, if its Content-Security-Policy, parsed directive
// by directive, doesn't have script-src 'self' alone (no 'unsafe-inline', no 'unsafe-eval'),
// connect-src 'self', frame-ancestors 'none', form-action 'none', base-uri 'none' and object-src 'none', or if any .html file under dist has a <script>
// without a src (the policy allows no inline script). Seventh round: the artifact is synthetic only,
// so it fails too if any file under dist holds a snapshot (a snapshot.json, or a file carrying the
// signed snapshot's purpose): the build ships code and public settings, never record data. Areas
// (surface/README.md, Areas): an address like /area/garden has no file of its own, since the build is
// one page (web.output "single", pinned in app.json); Pages serves dist/index.html for it only while
// no file in dist answers that path and dist has no 404.html, and the page loads there only if every
// script it names is from the root. So it fails too if app.json's web.output is not "single", if any
// of the sample addresses below (dotted ones included) would be served anything but index.html, or if
// index.html names a script by a relative path. And if the training app's link was set to one the site refuses, since the
// buttons would be gone without a word.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isTrainLink } from "../src/train-link";
import { swProblems } from "./make-sw.mjs";

// The policy's directives: name to its list of sources.
export function parseCsp(value) {
  const out = new Map();
  for (const part of value.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/).filter(Boolean);
    if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), sources);
  }
  return out;
}

export function cspProblems(headersText) {
  const lines = headersText.split(/\r?\n/).filter((l) => /^\s+Content-Security-Policy:/i.test(l));
  if (!lines.length) return ["dist/_headers has no Content-Security-Policy line"];
  const problems = [];
  for (const line of lines) {
    const csp = parseCsp(line.replace(/^\s+Content-Security-Policy:\s*/i, ""));
    const exactly = (name, want) => {
      const got = csp.get(name);
      if (!got) problems.push(`the content policy has no ${name}`);
      else if (got.length !== 1 || got[0] !== want) problems.push(`${name} must be ${want} alone, not: ${got.join(" ")}`);
    };
    exactly("script-src", "'self'");
    exactly("connect-src", "'self'");
    exactly("frame-ancestors", "'none'");
    // Review round 1 of pull request 97, item 4: no form may post anywhere, no <base> may move the
    // page's relative links, and no plugin object may load.
    exactly("form-action", "'none'");
    exactly("base-uri", "'none'");
    exactly("object-src", "'none'");
    for (const [name, sources] of csp)
      for (const bad of ["'unsafe-inline'", "'unsafe-eval'"])
        if (name.startsWith("script-src") && sources.includes(bad)) problems.push(`${name} allows ${bad}`);
  }
  return problems;
}

export function inlineScripts(html) {
  return (html.match(/<script\b[^>]*>/gi) ?? []).filter((tag) => !/\ssrc\s*=/i.test(tag));
}

// Files under dist that look like a snapshot: named snapshot.json, or holding the purpose string
// with a signature field beside it.
export function snapshotFiles(dir) {
  const all = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(join(d, e.name)) : [join(d, e.name)]));
  return all(dir).filter((f) => {
    // Either separator: the path is the platform's own (Windows writes backslashes).
    if (/(^|[\\/])snapshot\.json$/i.test(f)) return true;
    const text = readFileSync(f, "latin1");
    return text.includes('"purpose":"in-motion-snapshot"') || (text.includes('"in-motion-snapshot"') && /"sig"\s*:/.test(text));
  });
}

// Addresses a reload or a direct link must get the app at: every screen's own (In motion, Needs you,
// each of the nine areas), the old address that now redirects (/everything-else), an unknown
// area, and dotted ones typed by hand, which the app shows as no area.
export const SAMPLE_PATHS = [
  "/cain",
  "/house",
  "/plan",
  "/load",
  "/part/farm",
  "/aside/all",
  "/decide/some-choice",
  "/in-motion",
  "/overdue",
  "/needs-you",
  "/area/farm",
  "/area/family",
  "/area/home",
  "/area/money",
  "/area/health",
  "/area/vehicles",
  "/area/outdoors",
  "/area/dock",
  "/area/else",
  "/roadmap",
  "/everything-else",
  "/area/garden",
  "/area/index",
  "/area/a.b",
  "/area/v1.2.json",
  "/area/index.html",
];

// The dev fixture's mark (src/dev/fixture.ts): sample data for dev and tests, which must never ship.
export const FIXTURE_MARK = "surface-dev-fixture-v4";

export function fixtureFiles(dir) {
  const all = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(join(d, e.name)) : [join(d, e.name)]));
  return all(dir).filter((f) => readFileSync(f, "latin1").includes(FIXTURE_MARK));
}

// What Cloudflare Pages serves at a path, from dist's file list (paths relative to dist, "/"
// separated): the file itself, else <path>.html, else <path>/index.html; else the nearest 404.html up
// the tree, as a 404; else, with no 404.html anywhere, index.html (its single-page fallback).
export function servedAt(files, path) {
  const p = path.replace(/^\/+/, "").replace(/\/+$/, "");
  for (const f of [p, `${p}.html`, p ? `${p}/index.html` : "index.html"]) if (f && files.includes(f)) return f;
  const parts = p.split("/").slice(0, -1);
  for (let i = parts.length; i >= 0; i--) {
    const nf = [...parts.slice(0, i), "404.html"].join("/");
    if (files.includes(nf)) return nf;
  }
  return files.includes("index.html") ? "index.html" : null;
}

// Whether a reload or a direct link to a nested address (/roadmap, /area/<name>) still gets the app.
// files: every file under dist, relative; webOutput: app.json's expo.web.output (null when unset).
export function deepLinkProblems(files, indexHtml, webOutput = "single") {
  const problems = [];
  if (webOutput !== "single") problems.push(`app.json's web.output is ${JSON.stringify(webOutput)}, not "single"`);
  if (files.includes("404.html")) problems.push("dist/404.html exists, so Pages would not serve the app at /area/<name>");
  for (const path of SAMPLE_PATHS) {
    const served = servedAt(files, path);
    if (served !== "index.html") problems.push(`Pages would serve ${served === null ? "nothing" : `dist/${served}`} at ${path}, not the app`);
  }
  if (indexHtml === null) problems.push("dist/index.html is missing");
  else
    for (const tag of indexHtml.match(/<script\b[^>]*\ssrc\s*=\s*["']?([^"'\s>]+)/gi) ?? []) {
      const src = tag.replace(/^.*\ssrc\s*=\s*["']?/i, "");
      if (!src.startsWith("/")) problems.push(`dist/index.html names a script by a relative path (${src}), which fails at /area/<name>`);
    }
  return problems;
}

// Paths under dist with a node_modules segment: Cloudflare Pages deploys skip them, so the app would
// ask for files that 404 (a font, an image). Package assets export under assets/vendor/ instead
// (scripts/asset-path.js). files: relative paths, "/" separated.
export function nodeModulesPaths(files) {
  return files.filter((f) => f.split("/").includes("node_modules"));
}

function allFiles(dir, root = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? allFiles(join(dir, e.name), root) : [relative(root, join(dir, e.name)).split("\\").join("/")],
  );
}

function htmlFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? htmlFiles(join(dir, e.name)) : /\.html?$/i.test(e.name) ? [join(dir, e.name)] : [],
  );
}

// The training app's link as the build holds it (src/config.ts), since the setting itself is given to the export alone. It is
// never printed.
export function trainProblems(js) {
  const held = js.flatMap((text) => [...text.matchAll(/\btrainUrl:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)/g)].map((x) => x[1].slice(1, -1)));
  if (!held.length) return ["the training app's link setting isn't found in the build, so it can't be checked"];
  return held.some((v) => v && !isTrainLink(v)) ? ["EXPO_PUBLIC_SURFACE_TRAIN_URL is set but refused, so Start and Short would be gone: it must be exactly <scheme>://open, or empty"] : [];
}

if (import.meta.main) {
  const dist = join(import.meta.dirname, "..", "dist");
  const problems = [];
  const headers = join(dist, "_headers");
  if (!existsSync(headers)) problems.push("dist/_headers is missing");
  else problems.push(...cspProblems(readFileSync(headers, "utf8")));
  const files = existsSync(dist) ? htmlFiles(dist) : [];
  if (!files.length) problems.push("dist has no .html file");
  if (existsSync(dist)) problems.push(...swProblems(dist));
  for (const file of files)
    for (const tag of inlineScripts(readFileSync(file, "utf8")))
      problems.push(`dist/${relative(dist, file)} has an inline script: ${tag}`);
  if (existsSync(dist)) {
    const index = join(dist, "index.html");
    const app = JSON.parse(readFileSync(join(import.meta.dirname, "..", "app.json"), "utf8"));
    const every = allFiles(dist);
    problems.push(...deepLinkProblems(every, existsSync(index) ? readFileSync(index, "utf8") : null, app.expo?.web?.output ?? null));
    problems.push(...trainProblems(every.filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(dist, f), "utf8"))));
    for (const f of nodeModulesPaths(every)) problems.push(`dist/${f} is under node_modules, which a Pages deploy skips, so it would 404`);
  }
  if (existsSync(dist))
    for (const file of snapshotFiles(dist)) problems.push(`dist/${relative(dist, file)} holds a snapshot; the build artifact is synthetic only`);
  if (existsSync(dist))
    for (const file of fixtureFiles(dist)) problems.push(`dist/${relative(dist, file)} holds the dev fixture; a production build must resolve it to nothing`);
  if (problems.length) {
    for (const p of problems) console.error("dist check: " + p);
    process.exit(1);
  }
  console.log(`dist check: ${files.length} .html file(s) with no inline script; _headers' content policy holds; no snapshot, dev fixture or node_modules path in dist; nested addresses get the app`);
}
