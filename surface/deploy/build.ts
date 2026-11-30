// The trusted job's bundler (surface/README.md, Deploy; review round 1 of pull request 97, items 5 and
// 6). Both things the deploy uploads are bundled here, in the trusted job, from this checkout, by the
// pinned Bun with --no-install and an empty pinned config, and nothing else:
// - the Worker, from surface/worker/src/index.ts, with no third-party package at all;
// - the web app, from surface/app/web/entry.tsx, with its third-party packages resolved only from the
//   vendored folder surface/app/vendor, whose every file is pinned by sha256 in the committed manifest
//   surface/app/vendor.manifest.json (no install scripts, no node_modules at bundle time).
// Every import is resolved here, never by Bun's own resolver (so no tsconfig paths alias, package.json
// field or node_modules lookup takes part): a relative import by its path, a package only through the
// manifest's map. Every resolved path is made real (realpath) before it is compared with the allowed
// roots, any symbolic link refuses, and after the bundle the build's own list of inputs is read back and
// each input's real path must be under the allowed roots and outside any node_modules. Bun runs with the
// empty pinned config (bun --config=surface/deploy/pinned.bunfig.toml), and a bunfig.toml anywhere in
// the checkout that preloads code refuses the run, as does a preload in the process's own arguments.
// Macros never run (review round 2 of pull request 97, item 7): every bundle is built with macros off
// (Bun.build's macros: false, so an import "with { type: 'macro' }" fails the build instead of running
// code at bundle time), and every bun the surface workflow starts carries --no-macros, which runProblems
// requires of the process too.
//
// The web build is pinned to a reviewed digest (item 7): surface/app/web.pin.json holds the sha256 of
// the web build (treeDigest of its four files) and the talk link it is built with. The build jobs and the
// deploy refuse any other bytes, so a change to the browser code, the vendored folder or the key list
// needs that file changed too, and check_pr.py then needs "Browser code changed" in the pull request's
// description: the owner's Ship tap approves exactly that code.
//
// Run (the build jobs and the deploy job, nothing installed):
//   bun --no-install --no-macros --config=surface/deploy/pinned.bunfig.toml surface/deploy/build.ts web-digest
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const SURFACE_DIR = realpathSync(join(import.meta.dir, ".."));
export const REPO_DIR = realpathSync(join(SURFACE_DIR, ".."));
export const PINNED_CONFIG = join(SURFACE_DIR, "deploy", "pinned.bunfig.toml");
export const WORKER_ENTRY = join(SURFACE_DIR, "worker", "src", "index.ts");
export const APP_DIR = join(SURFACE_DIR, "app");
export const WEB_ENTRY = join(APP_DIR, "web", "entry.tsx");
export const WEB_HTML = join(APP_DIR, "web", "index.html");
export const WEB_FAVICON = join(APP_DIR, "assets", "favicon.png");
export const VENDOR_DIR = join(APP_DIR, "vendor");
export const VENDOR_MANIFEST = join(APP_DIR, "vendor.manifest.json");
export const HEADERS_FILE = join(APP_DIR, "public", "_headers");
export const WEB_PIN = join(APP_DIR, "web.pin.json");

const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const under = (root: string, p: string) => p === root || p.startsWith(root + sep);
const inNodeModules = (p: string) => p.split(sep).includes("node_modules");

// --- the run's own conditions (item 6) -------------------------------------------------------------

// The pinned config is empty: comments and blank lines only, so it sets nothing (no preload, no
// registry, no define).
export function pinnedConfigProblem(text: string): string | null {
  const lines = text.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim());
  return lines.every((l) => !l || l.startsWith("#")) ? null : "surface/deploy/pinned.bunfig.toml is not empty; the trusted job's Bun config must set nothing";
}

// A bunfig.toml that preloads code (preload = [...], at the top or in any table) would run before this
// repository's code in any bun started without --config; refused wherever it is in the checkout.
export function preloadsIn(text: string): boolean {
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(text);
  } catch {
    return true; // one that doesn't parse can't be shown to preload nothing
  }
  const walk = (v: unknown): boolean => !!v && typeof v === "object" && Object.entries(v as object).some(([k, x]) => k === "preload" || walk(x));
  return walk(parsed) || /\bpreload\b/.test(text);
}

// The checkout's tracked files, by git, with their modes (git ls-files -s): a symbolic link is mode
// 120000. Run with config and attributes pinned off, so nothing in the checkout steers git.
export function trackedFiles(repo: string, under_: string): { mode: string; path: string }[] {
  const out = execFileSync("git", ["-c", "core.symlinks=true", "-c", "core.fsmonitor=false", "-C", repo, "ls-files", "-s", "-z", "--", under_], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", HOME: "/nonexistent" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return out
    .split("\0")
    .filter(Boolean)
    .map((l) => {
      const m = /^(\d{6}) [0-9a-f]+ \d+\t(.*)$/s.exec(l);
      if (!m) throw new Error(`git ls-files gave a line this can't read`);
      return { mode: m[1], path: m[2] };
    });
}

// Everything about the run that would let code other than this checkout's decide a bundle: a symbolic
// link tracked under surface/ (or one on disk there, tracked or not), a bunfig.toml in the checkout or
// the working folder that preloads, the pinned config not empty, a preload in Bun's own arguments or in
// BUN_OPTIONS. Empty when none.
// The one Bun every surface job runs (review round 3 of pull request 97, item 8): the workflow pins it
// exactly (workflow.test.ts keeps every setup-bun at this version), and the run refuses any other, so
// "macros off" is known for exactly the Bun that ran it.
export const BUN_VERSION = "1.4.4";
export function runProblems(o: { repo?: string; cwd?: string; execArgv?: string[]; env?: Record<string, string | undefined>; bunVersion?: string } = {}): string[] {
  const repo = o.repo ?? REPO_DIR;
  const problems: string[] = [];
  for (const f of trackedFiles(repo, "surface")) if (f.mode === "120000") problems.push(`${f.path} is a symbolic link (git mode 120000); nothing under surface/ may be one`);
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".git") continue;
      const full = join(dir, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) problems.push(`${relative(repo, full)} is a symbolic link on disk; nothing under surface/ may be one`);
      else if (st.isDirectory()) walk(full);
    }
  };
  if (existsSync(join(repo, "surface"))) walk(join(repo, "surface"));
  const configs = new Set(trackedFiles(repo, ".").filter((f) => /(^|\/)bunfig\.toml$/.test(f.path)).map((f) => join(repo, f.path)));
  for (const d of [o.cwd ?? process.cwd(), repo]) if (existsSync(join(d, "bunfig.toml"))) configs.add(join(d, "bunfig.toml"));
  for (const c of configs) if (preloadsIn(readFileSync(c, "utf8"))) problems.push(`${relative(repo, c) || c} preloads code (or doesn't parse); refused`);
  const pinned = join(repo, "surface", "deploy", "pinned.bunfig.toml");
  if (!existsSync(pinned)) problems.push("surface/deploy/pinned.bunfig.toml is missing");
  else {
    const p = pinnedConfigProblem(readFileSync(pinned, "utf8"));
    if (p) problems.push(p);
  }
  const argv = o.execArgv ?? process.execArgv;
  if (argv.some((a) => /^(--preload|-r)(=|$)/.test(a))) problems.push("Bun was started with a preload");
  if (!argv.includes("--no-macros")) problems.push("Bun was started without --no-macros");
  const version = o.bunVersion ?? Bun.version;
  if (version !== BUN_VERSION) problems.push(`Bun ${version} is running, not the pinned ${BUN_VERSION}`);
  const env = o.env ?? process.env;
  if ((env.BUN_OPTIONS ?? "").trim()) problems.push("BUN_OPTIONS is set; the trusted job's Bun takes no options from the environment");
  return problems;
}

// --- resolving, sealed ---------------------------------------------------------------------------

export const WORKER_EXTS = [".ts", ".js"] as const;
// React Native's web convention: a .web file wins over the plain one.
export const WEB_EXTS = [".web.tsx", ".web.ts", ".web.js", ".tsx", ".ts", ".js", ".mjs", ".cjs", ".json"] as const;

const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
// A relative import's file: the path with each extension in order, the path itself, then an index file.
export function resolveFile(base: string, exts: readonly string[]): string | null {
  for (const e of exts) if (isFile(base + e)) return base + e;
  if (isFile(base)) return base;
  for (const e of exts) if (isFile(join(base, "index" + e))) return join(base, "index" + e);
  return null;
}

export interface SealedBuild {
  entry: string;
  // The real folders every module must come from.
  roots: string[];
  exts: readonly string[];
  // A package import: the absolute file it is, or null (refused). The Worker refuses every one.
  bare: (spec: string, importer: string) => string | null;
  define?: Record<string, string>;
  minify?: boolean;
}

// Bun.build's switch for macros (its type list doesn't name it yet; Bun 1.4.4 honours it: a macro import
// then fails with "Macros are disabled").
export const MACROS_OFF: Record<string, unknown> = { macros: false };

// One bundle, sealed: one ES module and the real path of every input. Throws naming each refusal.
export async function sealedBuild(o: SealedBuild): Promise<{ text: string; inputs: string[] }> {
  const roots = o.roots.map((r) => realpathSync(r));
  const refused: string[] = [];
  const returned = new Set<string>();
  const check = (p: string, spec: string): string | null => {
    let real: string;
    try {
      real = realpathSync(p);
    } catch {
      refused.push(`${spec} (not there)`);
      return null;
    }
    if (real !== p) {
      refused.push(`${spec} (a symbolic link on its path, to ${real})`);
      return null;
    }
    if (!roots.some((r) => under(r, real)) || inNodeModules(relative(SURFACE_DIR, real))) {
      refused.push(`${spec} (${real}, outside the allowed folders)`);
      return null;
    }
    returned.add(real);
    return real;
  };
  const entry = realpathSync(o.entry);
  if (entry !== resolve(o.entry) || !roots.some((r) => under(r, entry))) throw new Error(`the entry ${o.entry} is a link or outside the allowed folders`);
  let built: Awaited<ReturnType<typeof Bun.build>>;
  try {
    built = await bundleOnce();
  } catch (e) {
    // A refused import can make the bundle fail too (its stand-in exports nothing): the refusal is the
    // reason given.
    if (refused.length) throw new Error(`the bundle of ${relative(SURFACE_DIR, entry)} imports something outside this checkout's allowed code: ${[...new Set(refused)].join(", ")}`);
    throw new Error(`${relative(SURFACE_DIR, entry)} did not bundle: ${e instanceof AggregateError ? e.errors.map(String).join("; ") : e instanceof Error ? e.message : String(e)}`);
  }
  function bundleOnce() {
    return Bun.build({
      entrypoints: [entry],
      target: "browser",
      format: "esm",
      minify: o.minify ?? false,
      metafile: true,
      define: o.define,
      // No macro runs at bundle time: an import with { type: "macro" } fails the build.
      ...MACROS_OFF,
      // Nothing from a tsconfig.json decides how an import resolves: every one goes through the plugin.
      plugins: [
        {
          name: "surface-sealed",
          setup(b) {
            b.onResolve({ filter: /.*/ }, (args) => {
              if (args.kind === "entry-point-build" || args.kind === "entry-point-run") return undefined;
              const spec = args.path;
              let got: string | null = null;
              if (spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..") {
                const file = resolveFile(resolve(dirname(args.importer), spec), o.exts);
                got = file ? check(file, spec) : (refused.push(`${spec} (no such file from ${relative(SURFACE_DIR, args.importer)})`), null);
              } else if (isAbsolute(spec)) refused.push(`${spec} (an absolute import)`);
              else {
                const file = o.bare(spec, args.importer);
                got = file ? check(file, spec) : (refused.push(`${spec} (a package this bundle may not import)`), null);
              }
              return got ? { path: got } : { path: spec, namespace: "surface-refused" };
            });
            b.onLoad({ filter: /.*/, namespace: "surface-refused" }, () => ({ contents: "export {};", loader: "js" }));
          },
        },
      ],
    });
  }
  if (refused.length) throw new Error(`the bundle of ${relative(SURFACE_DIR, entry)} imports something outside this checkout's allowed code: ${[...new Set(refused)].join(", ")}`);
  if (!built.success || built.outputs.length !== 1) throw new Error(`${relative(SURFACE_DIR, entry)} did not bundle into one module${built.logs.length ? `: ${built.logs.map(String).join("; ")}` : ""}`);
  // The build's own list of inputs, read back: each one's real path must be allowed, and one the plugin
  // gave (nothing Bun found by itself).
  const meta: { inputs?: Record<string, unknown> } | undefined = Reflect.get(built, "metafile");
  const listed = Object.keys(meta?.inputs ?? {});
  if (!listed.length) throw new Error("the build gave no list of its inputs");
  const inputs: string[] = [];
  for (const i of listed) {
    let real: string;
    try {
      real = realpathSync(resolve(process.cwd(), i));
    } catch {
      throw new Error(`the build read ${i}, which is not a file here`);
    }
    if (!roots.some((r) => under(r, real)) || inNodeModules(relative(SURFACE_DIR, real))) throw new Error(`the build read ${real}, outside the allowed folders`);
    if (real !== entry && !returned.has(real)) throw new Error(`the build read ${real}, which no import resolved here`);
    inputs.push(real);
  }
  return { text: await built.outputs[0].text(), inputs: inputs.sort() };
}

// --- the Worker ---------------------------------------------------------------------------------

// The Worker as one ES module, from src/index.ts: every module a file of this checkout under surface/
// (no package at all).
export async function bundleWorker(o: { entry?: string; roots?: string[] } = {}): Promise<string> {
  const r = await sealedBuild({ entry: o.entry ?? WORKER_ENTRY, roots: o.roots ?? [SURFACE_DIR], exts: WORKER_EXTS, bare: () => null });
  return r.text;
}

// --- the vendored packages (item 5) ---------------------------------------------------------------

export interface VendorManifest {
  // Each package vendored, by name, its version (the lockfile's).
  packages: Record<string, string>;
  // Each package import the web app's bundle makes, to the vendored file it is (relative to vendor/).
  resolve: Record<string, string>;
  // Every file under vendor/, by its path relative to it with "/" between parts, to its sha256.
  files: Record<string, string>;
}

export function parseManifest(text: string): VendorManifest {
  const m = JSON.parse(text) as VendorManifest;
  const strings = (o: unknown) => !!o && typeof o === "object" && !Array.isArray(o) && Object.values(o).every((v) => typeof v === "string");
  if (!strings(m.packages) || !strings(m.resolve) || !strings(m.files)) throw new Error("surface/app/vendor.manifest.json is not a manifest (packages, resolve, files)");
  for (const [p, h] of Object.entries(m.files)) if (!/^[0-9a-f]{64}$/.test(h) || p.startsWith("/") || p.split("/").includes("..")) throw new Error(`the manifest's entry ${p} is not a file and its sha256`);
  for (const [s, p] of Object.entries(m.resolve)) if (!(p in m.files)) throw new Error(`the manifest maps ${s} to ${p}, which it doesn't pin`);
  return m;
}

// The vendored folder against its manifest: every file there pinned with its exact sha256, none
// missing, none extra, no symbolic link, no package.json with an install script, no node_modules.
// The problems, empty when they agree (CI's lint: a change to the folder without its manifest fails).
export function vendorProblems(dir = VENDOR_DIR, manifestText = existsSync(VENDOR_MANIFEST) ? readFileSync(VENDOR_MANIFEST, "utf8") : ""): string[] {
  const problems: string[] = [];
  let m: VendorManifest;
  try {
    m = parseManifest(manifestText);
  } catch (e) {
    return [e instanceof Error ? e.message : String(e)];
  }
  const seen = new Set<string>();
  const walk = (at: string, rel: string) => {
    for (const name of readdirSync(at).sort()) {
      const full = join(at, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = lstatSync(full);
      if (st.isSymbolicLink()) problems.push(`vendor/${r} is a symbolic link`);
      else if (st.isDirectory()) {
        if (name === "node_modules") problems.push(`vendor/${r} is a node_modules folder`);
        walk(full, r);
      } else if (st.isFile()) {
        seen.add(r);
        const bytes = readFileSync(full);
        if (!(r in m.files)) problems.push(`vendor/${r} is not in the manifest`);
        else if (sha256(bytes) !== m.files[r]) problems.push(`vendor/${r} doesn't match its sha256 in the manifest`);
        if (name === "package.json") {
          try {
            const s = (JSON.parse(bytes.toString("utf8")) as { scripts?: Record<string, unknown> }).scripts ?? {};
            if (Object.keys(s).some((k) => /^(pre|post)?install$|^prepare$/.test(k))) problems.push(`vendor/${r} has an install script`);
          } catch {
            problems.push(`vendor/${r} is not JSON`);
          }
        }
      } else problems.push(`vendor/${r} is not a file`);
    }
  };
  if (!existsSync(dir)) problems.push("surface/app/vendor is missing");
  else walk(dir, "");
  for (const f of Object.keys(m.files)) if (!seen.has(f)) problems.push(`vendor/${f} is in the manifest but not there`);
  return problems;
}

// --- the web app (item 5) --------------------------------------------------------------------------

export interface WebSettings {
  // The key list's one line (surface/public-keys.txt, as check-keys.ts --line gives it).
  keys: string;
  // The talk link (surface/app/web.pin.json's talk_url, committed; blank: the app's placeholder).
  talkUrl: string;
}

// The reviewed web build (item 7): its digest and the talk link it is built with, both committed.
export interface WebPin {
  talkUrl: string;
  sha256: string;
}
export function parseWebPin(text: string): WebPin {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error("surface/app/web.pin.json is not JSON");
  }
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || Array.isArray(o) || Object.keys(o).sort().join(",") !== "sha256,talk_url") throw new Error("surface/app/web.pin.json must hold exactly talk_url and sha256");
  if (typeof o.talk_url !== "string" || typeof o.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(o.sha256)) throw new Error("surface/app/web.pin.json's talk_url is not text or its sha256 is not one");
  return { talkUrl: o.talk_url, sha256: o.sha256 };
}
export const readWebPin = (file = WEB_PIN): WebPin => parseWebPin(readFileSync(file, "utf8"));
// The build's digest against the pin; the problem, or null.
export function pinProblem(digest: string, pin: WebPin): string | null {
  return digest === pin.sha256
    ? null
    : `the web build's sha256 is ${digest}, not the reviewed one in surface/app/web.pin.json (${pin.sha256}): a change to the browser code, the vendored packages or the key list needs the pin changed in the same pull request, whose description then says "Browser code changed"`;
}

// The app's public settings as the bundle bakes them in, and the switches React and React Native for
// Web read. Nothing secret: the key list and the talk link are public.
export function webDefines(s: WebSettings): Record<string, string> {
  if (/[\r\n]/.test(s.keys) || /[\r\n]/.test(s.talkUrl)) throw new Error("a web setting is not one line");
  if (s.talkUrl && !/^https:\/\/[^\s"'<>]+$/.test(s.talkUrl)) throw new Error("the pinned talk link (surface/app/web.pin.json) is not an https link");
  return {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __DEV__: "false",
    "process.env.EXPO_OS": JSON.stringify("web"),
    "process.env.EXPO_PUBLIC_SURFACE_SNAPSHOT_URL": JSON.stringify(""),
    "process.env.EXPO_PUBLIC_SURFACE_PUBLIC_KEY": JSON.stringify(s.keys),
    "process.env.EXPO_PUBLIC_SURFACE_TALK_URL": JSON.stringify(s.talkUrl),
  };
}

// The web app's files, as Pages serves them: the page, the one script, the icon, and the committed
// _headers. Every third-party module from the vendored folder only, checked against its manifest first.
export async function buildWeb(s: WebSettings, o: { vendorDir?: string; manifestText?: string } = {}): Promise<Map<string, Uint8Array>> {
  const { text } = await bundleWeb(s, o);
  const html = readFileSync(WEB_HTML, "utf8");
  if (/<script\b(?![^>]*\bsrc=)/i.test(html)) throw new Error("surface/app/web/index.html has an inline script");
  return new Map<string, Uint8Array>([
    ["_headers", new Uint8Array(readFileSync(HEADERS_FILE))],
    ["app.js", new TextEncoder().encode(text)],
    ["favicon.png", new Uint8Array(readFileSync(WEB_FAVICON))],
    ["index.html", new TextEncoder().encode(html)],
  ]);
}

// The web app's one script and the real path of every module in it.
export async function bundleWeb(s: WebSettings, o: { vendorDir?: string; manifestText?: string } = {}): Promise<{ text: string; inputs: string[] }> {
  const vendorDir = o.vendorDir ?? VENDOR_DIR;
  const manifestText = o.manifestText ?? readFileSync(VENDOR_MANIFEST, "utf8");
  const vp = vendorProblems(vendorDir, manifestText);
  if (vp.length) throw new Error(`the vendored packages don't match their manifest; nothing is built: ${vp.join("; ")}`);
  const m = parseManifest(manifestText);
  const realVendor = realpathSync(vendorDir);
  const roots = [join(APP_DIR, "web"), join(APP_DIR, "src"), join(SURFACE_DIR, "shared"), realVendor];
  return sealedBuild({
    entry: WEB_ENTRY,
    roots,
    exts: WEB_EXTS,
    bare: (spec) => (spec in m.resolve ? join(realVendor, ...m.resolve[spec].split("/")) : null),
    define: webDefines(s),
    minify: true,
  });
}

// A folder's (or a build's) digest: the sha256 of its listing, one line a file, "<sha256>  <path>\n",
// sorted by path (the shape sha256sum prints).
// The Worker module's digest: the sha256 of its UTF-8 bytes, the exact buffer the uploader sends.
export const workerDigest = (bundle: string) => createHash("sha256").update(new TextEncoder().encode(bundle)).digest("hex");

export function treeDigest(files: Map<string, Uint8Array>): string {
  return sha256([...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([p, b]) => `${sha256(b)}  ${p}\n`).join(""));
}

// The settings the build jobs and the deploy job build with: the committed key list and the pinned talk
// link. Nothing from the environment.
export async function webSettings(pin: WebPin = readWebPin()): Promise<WebSettings> {
  const { keysOfFile, keysLine, KEYS_FILE } = await import("../check-keys");
  const keys = await keysOfFile(readFileSync(KEYS_FILE, "utf8"));
  if (!keys) throw new Error("surface/public-keys.txt is not a key list");
  return { keys: keysLine(keys), talkUrl: pin.talkUrl };
}

if (import.meta.main) {
  (async () => {
    const cmd = process.argv[2];
    const problems = runProblems();
    if (problems.length) throw new Error(`refused: ${problems.join("; ")}`);
    if (cmd === "web-digest") {
      const pin = readWebPin();
      const files = await buildWeb(await webSettings(pin));
      const digest = treeDigest(files);
      const off = pinProblem(digest, pin);
      if (off) throw new Error(off);
      // Review round 2 of pull request 98, item 5: the Worker module's digest too, of its UTF-8 bytes,
      // exactly the bytes the trusted job's uploader sends (it refuses another digest).
      const worker = workerDigest(await bundleWorker());
      const out = process.env.GITHUB_OUTPUT;
      if (out) (await import("node:fs")).appendFileSync(out, `web_sha256=${digest}\nworker_sha256=${worker}\n`);
      console.log(`web-digest: the web app bundled from source and the vendored packages, ${files.size} files, sha256 ${digest}; the Worker module, sha256 ${worker}`);
      return 0;
    }
    if (cmd === "worker-digest") {
      console.log(`worker-digest: ${workerDigest(await bundleWorker())}`);
      return 0;
    }
    console.error("usage: bun --no-install --no-macros --config=surface/deploy/pinned.bunfig.toml surface/deploy/build.ts web-digest | worker-digest");
    return 2;
  })().then(
    (c) => process.exit(c),
    (e) => {
      console.error(`build: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
}
