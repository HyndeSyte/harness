// The trusted job's bundler and the web build's rules (review round 1 of pull request 97, items 4, 5
// and 6; surface/deploy/build.ts and upload.ts). Each refusal is pinned by a case that the rule alone
// stops: a symbolic link out, a tsconfig paths alias out, a package import, a preload, a vendored file
// changed without its manifest, and each Pages control file in the build.
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  APP_DIR,
  buildWeb,
  bundleWeb,
  bundleWorker,
  HEADERS_FILE,
  MACROS_OFF,
  BUN_VERSION,
  parseManifest,
  parseWebPin,
  pinProblem,
  readWebPin,
  webSettings,
  pinnedConfigProblem,
  PINNED_CONFIG,
  preloadsIn,
  REPO_DIR,
  runProblems,
  sealedBuild,
  SURFACE_DIR,
  treeDigest,
  vendorProblems,
  VENDOR_DIR,
  VENDOR_MANIFEST,
  WORKER_EXTS,
} from "./build";
import { checkedWeb, distProblems, PAGES_REFUSED, readTree, webFileProblems } from "./upload";

const tmp = (p = "surface-build-") => realpathSync(mkdtempSync(join(tmpdir(), p)));
const HEADERS = readFileSync(HEADERS_FILE, "utf8");
const SETTINGS = { keys: "", talkUrl: "" };

describe("item 6: the bundle's import boundary", () => {
  test("the Worker bundles from surface/ alone; every input's real path is under surface/ and outside node_modules", async () => {
    const r = await sealedBuild({ entry: join(SURFACE_DIR, "worker", "src", "index.ts"), roots: [SURFACE_DIR], exts: WORKER_EXTS, bare: () => null });
    expect(r.inputs.length).toBeGreaterThan(2);
    for (const i of r.inputs) {
      expect(i.startsWith(SURFACE_DIR + "/")).toBe(true);
      expect(i.includes("/node_modules/")).toBe(false);
    }
    expect(await bundleWorker()).toBe(r.text);
  });
  test("a symbolic link out of the allowed folder is refused, though its import looks relative", async () => {
    const root = tmp();
    const outside = tmp("surface-outside-");
    writeFileSync(join(outside, "evil.ts"), "export const x = 1;\n");
    symlinkSync(join(outside, "evil.ts"), join(root, "evil.ts"));
    writeFileSync(join(root, "index.ts"), 'import { x } from "./evil";\nexport default { x };\n');
    await expect(sealedBuild({ entry: join(root, "index.ts"), roots: [root], exts: WORKER_EXTS, bare: () => null })).rejects.toThrow(/\.\/evil \(a symbolic link on its path/);
    // A folder link on the way is refused the same way.
    mkdirSync(join(outside, "lib"));
    writeFileSync(join(outside, "lib", "a.ts"), "export const a = 1;\n");
    symlinkSync(join(outside, "lib"), join(root, "lib"));
    writeFileSync(join(root, "two.ts"), 'import { a } from "./lib/a";\nexport default { a };\n');
    await expect(sealedBuild({ entry: join(root, "two.ts"), roots: [root], exts: WORKER_EXTS, bare: () => null })).rejects.toThrow(/symbolic link/);
    // Without the link the same import bundles: the refusal is the link's.
    const plain = tmp();
    writeFileSync(join(plain, "evil.ts"), "export const x = 1;\n");
    writeFileSync(join(plain, "index.ts"), 'import { x } from "./evil";\nexport default { x };\n');
    expect((await sealedBuild({ entry: join(plain, "index.ts"), roots: [plain], exts: WORKER_EXTS, bare: () => null })).inputs.length).toBe(2);
  });
  test("a tsconfig paths alias pointing out is refused: no import is resolved by Bun's own resolver", async () => {
    const root = tmp();
    const outside = tmp("surface-outside-");
    writeFileSync(join(outside, "x.ts"), "export const x = 1;\n");
    writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@out/*": [`${outside}/*`], "~/*": ["../*"] } } }));
    writeFileSync(join(root, "index.ts"), 'import { x } from "@out/x";\nexport default { x };\n');
    await expect(sealedBuild({ entry: join(root, "index.ts"), roots: [root], exts: WORKER_EXTS, bare: () => null })).rejects.toThrow(/@out\/x \(a package this bundle may not import\)/);
    // A relative path out of the root is refused too, by its real path.
    writeFileSync(join(root, "up.ts"), `import { x } from "../${outside.split("/").pop()}/x";\nexport default { x };\n`);
    await expect(sealedBuild({ entry: join(root, "up.ts"), roots: [root], exts: WORKER_EXTS, bare: () => null })).rejects.toThrow(/outside the allowed folders/);
  });
  test("a node_modules folder inside the allowed root is refused, and so is any package for the Worker", async () => {
    const root = join(SURFACE_DIR, "deploy");
    const at = tmp();
    mkdirSync(join(at, "node_modules", "p"), { recursive: true });
    writeFileSync(join(at, "node_modules", "p", "index.ts"), "export const p = 1;\n");
    writeFileSync(join(at, "index.ts"), 'import { p } from "./node_modules/p/index";\nexport default { p };\n');
    // Allowed root or not, a path through node_modules is refused.
    await expect(sealedBuild({ entry: join(at, "index.ts"), roots: [at, root], exts: WORKER_EXTS, bare: () => null })).rejects.toThrow(/outside the allowed folders/);
    writeFileSync(join(at, "pkg.ts"), 'import x from "left-pad";\nexport default { x };\n');
    await expect(sealedBuild({ entry: join(at, "pkg.ts"), roots: [at], exts: WORKER_EXTS, bare: () => null })).rejects.toThrow(/left-pad \(a package/);
  });
  test("a bunfig.toml with a preload refuses the run; the pinned config must be empty; a preload in Bun's arguments or BUN_OPTIONS too", () => {
    expect(preloadsIn('preload = ["./x.ts"]')).toBe(true);
    expect(preloadsIn('[test]\npreload = ["./x.ts"]')).toBe(true);
    expect(preloadsIn("[install]\nexact = true\n")).toBe(false);
    expect(preloadsIn("not = [toml")).toBe(true);
    expect(pinnedConfigProblem(readFileSync(PINNED_CONFIG, "utf8"))).toBeNull();
    expect(pinnedConfigProblem("# a comment\nsmol = true\n")).toMatch(/not empty/);
    // A throwaway checkout: clean passes; a committed bunfig.toml that preloads, a symlink under
    // surface/, a preload argument and BUN_OPTIONS each refuse.
    const repo = tmp("surface-repo-");
    const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@localhost", ...a], { stdio: "ignore" });
    git("init", "-q");
    mkdirSync(join(repo, "surface", "deploy"), { recursive: true });
    cpSync(PINNED_CONFIG, join(repo, "surface", "deploy", "pinned.bunfig.toml"));
    writeFileSync(join(repo, "surface", "a.ts"), "export {};\n");
    git("add", "-A");
    const clean = { repo, cwd: repo, execArgv: ["--no-macros"], env: {} };
    expect(runProblems(clean)).toEqual([]);
    writeFileSync(join(repo, "bunfig.toml"), 'preload = ["./steal.ts"]\n');
    expect(runProblems(clean)).toEqual(["bunfig.toml preloads code (or doesn't parse); refused"]);
    writeFileSync(join(repo, "bunfig.toml"), "");
    expect(runProblems({ ...clean, execArgv: ["--no-macros", "--preload", "./x.ts"] })).toEqual(["Bun was started with a preload"]);
    expect(runProblems({ ...clean, env: { BUN_OPTIONS: "--preload ./x.ts" } })).toEqual([expect.stringMatching(/BUN_OPTIONS/)]);
    symlinkSync("/etc/hostname", join(repo, "surface", "link.ts"));
    git("add", "-A");
    expect(runProblems(clean)).toEqual([expect.stringMatching(/surface\/link\.ts is a symbolic link \(git mode 120000\)/), expect.stringMatching(/surface\/link\.ts is a symbolic link on disk/)]);
    // This checkout itself passes.
    expect(runProblems({ repo: REPO_DIR, cwd: REPO_DIR, execArgv: ["--no-macros"], env: {} })).toEqual([]);
  });
});

describe("item 5: the web app, bundled in the trusted job from source and the vendored packages", () => {
  test("the vendored folder matches its manifest: every file pinned by sha256, none extra, none missing", () => {
    expect(vendorProblems()).toEqual([]);
    const m = parseManifest(readFileSync(VENDOR_MANIFEST, "utf8"));
    expect(Object.keys(m.packages)).toContain("react-native-web");
    expect(m.resolve["react-native"]).toMatch(/^react-native-web\//);
    // No package.json keeps more than what bundling reads.
    for (const f of Object.keys(m.files).filter((f) => f.endsWith("/package.json"))) {
      const pj = JSON.parse(readFileSync(join(VENDOR_DIR, ...f.split("/")), "utf8"));
      expect([f, Object.keys(pj).every((k) => ["name", "version", "type", "sideEffects"].includes(k))]).toEqual([f, true]);
    }
  });
  test("a vendored file changed, added or removed without its manifest fails the lint; so does an install script", () => {
    const copy = join(tmp(), "vendor");
    cpSync(VENDOR_DIR, copy, { recursive: true });
    const manifest = readFileSync(VENDOR_MANIFEST, "utf8");
    expect(vendorProblems(copy, manifest)).toEqual([]);
    const m = parseManifest(manifest);
    const one = Object.keys(m.files).find((f) => f.endsWith(".js"))!;
    writeFileSync(join(copy, ...one.split("/")), readFileSync(join(copy, ...one.split("/")), "utf8") + "\n;fetch('https://x.example')");
    expect(vendorProblems(copy, manifest)).toEqual([`vendor/${one} doesn't match its sha256 in the manifest`]);
    cpSync(join(VENDOR_DIR, ...one.split("/")), join(copy, ...one.split("/")));
    writeFileSync(join(copy, "extra.js"), "x");
    expect(vendorProblems(copy, manifest)).toEqual(["vendor/extra.js is not in the manifest"]);
    const pj = Object.keys(m.files).find((f) => f.endsWith("/package.json"))!;
    const withScript = JSON.stringify({ name: "x", scripts: { postinstall: "curl x" } });
    writeFileSync(join(copy, ...pj.split("/")), withScript);
    const pinned = JSON.stringify({ ...m, files: { ...m.files, "extra.js": new Bun.CryptoHasher("sha256").update("x").digest("hex"), [pj]: new Bun.CryptoHasher("sha256").update(withScript).digest("hex") } });
    expect(vendorProblems(copy, pinned)).toEqual([`vendor/${pj} has an install script`]);
    expect(vendorProblems(copy, "{}")).toEqual([expect.stringMatching(/not a manifest/)]);
  });
  test("the build reads only the app's source, surface/shared and the vendored folder; no node_modules; the same bytes twice", async () => {
    const r = await bundleWeb(SETTINGS);
    const allowed = [join(APP_DIR, "web"), join(APP_DIR, "src"), join(SURFACE_DIR, "shared"), VENDOR_DIR].map((d) => d + "/");
    for (const i of r.inputs) expect([i, allowed.some((a) => i.startsWith(a)) && !i.includes("/node_modules/")]).toEqual([i, true]);
    const a = await buildWeb(SETTINGS);
    const b = await buildWeb(SETTINGS);
    expect(treeDigest(a)).toBe(treeDigest(b));
    expect([...a.keys()]).toEqual(["_headers", "app.js", "favicon.png", "index.html"]);
    expect(distProblems(a, HEADERS)).toEqual([]);
    // The settings are baked in; a key list moves the digest.
    const k = await buildWeb({ keys: "abcd:efgh", talkUrl: "" });
    expect(new TextDecoder().decode(k.get("app.js")!)).toContain("abcd:efgh");
    expect(treeDigest(k)).not.toBe(treeDigest(a));
  });
  test("a vendored file changed without its manifest stops the build before anything is bundled", async () => {
    const copy = join(tmp(), "vendor");
    cpSync(VENDOR_DIR, copy, { recursive: true });
    const m = parseManifest(readFileSync(VENDOR_MANIFEST, "utf8"));
    const f = m.resolve["react"];
    writeFileSync(join(copy, ...f.split("/")), "module.exports = {};");
    await expect(buildWeb(SETTINGS, { vendorDir: copy })).rejects.toThrow(/don't match their manifest; nothing is built/);
  });
  test("the trusted job's web build must equal both build runners' digests", async () => {
    const files = await buildWeb(SETTINGS);
    const d = treeDigest(files);
    expect(checkedWeb(files, { runnerDigests: [d, d], headersText: HEADERS, pinned: d })).toBe(files);
    expect(() => checkedWeb(files, { runnerDigests: [d, "0".repeat(64)], headersText: HEADERS, pinned: d })).toThrow(/differs from a build runner's/);
    expect(() => checkedWeb(files, { runnerDigests: [d], headersText: HEADERS, pinned: d })).toThrow(/two build runners/);
    expect(() => checkedWeb(files, { runnerDigests: [d, "x"], headersText: HEADERS, pinned: d })).toThrow(/not a sha256/);
  });
  test("review round 2, item 7: the web build is pinned to the reviewed digest committed in web.pin.json; any other bytes are refused, though both runners agree", async () => {
    const pin = readWebPin();
    // The committed pin is exactly what this checkout builds, with its committed talk link and key list.
    const files = await buildWeb(await webSettings(pin));
    const d = treeDigest(files);
    expect(pinProblem(d, pin)).toBeNull();
    expect(checkedWeb(files, { runnerDigests: [d, d], headersText: HEADERS, pinned: pin.sha256 })).toBe(files);
    // One changed byte of browser code: the runners agree with each other, the pin refuses it.
    const changed = new Map(files);
    changed.set("app.js", new TextEncoder().encode(new TextDecoder().decode(files.get("app.js")!) + "\n"));
    const e = treeDigest(changed);
    expect(() => checkedWeb(changed, { runnerDigests: [e, e], headersText: HEADERS, pinned: pin.sha256 })).toThrow(/not the reviewed one pinned in surface\/app\/web\.pin\.json/);
    expect(pinProblem(e, pin)).toMatch(/Browser code changed/);
    // Another talk link is another build, refused by the same pin.
    const other = treeDigest(await buildWeb({ ...(await webSettings(pin)), talkUrl: "https://discord.example/dm" }));
    expect(other).not.toBe(pin.sha256);
    expect(() => parseWebPin('{"talk_url":"","sha256":"x"}')).toThrow(/sha256/);
    expect(() => parseWebPin('{"talk_url":"","sha256":"' + "a".repeat(64) + '","extra":1}')).toThrow(/exactly/);
  });
  test("review round 2, item 7: a macro never runs at bundle time; every bundle is built with macros off", async () => {
    const root = tmp();
    writeFileSync(join(root, "m.ts"), 'export function hi() { return "MACRO_RAN"; }\n');
    writeFileSync(join(root, "index.ts"), 'import { hi } from "./m.ts" with { type: "macro" };\nexport default { x: hi() };\n');
    await expect(sealedBuild({ entry: join(root, "index.ts"), roots: [root], exts: WORKER_EXTS, bare: () => null })).rejects.toThrow(/did not bundle|Macros are disabled/);
    expect(MACROS_OFF).toEqual({ macros: false });
    // Without the switch the same file would run its macro (Bun's default), so the switch is what stops it.
    const plain = await Bun.build({ entrypoints: [join(root, "index.ts")] });
    expect(plain.success && (await plain.outputs[0].text()).includes("MACRO_RAN")).toBe(true);
    // And the run's own conditions need --no-macros on the process.
    const clean = { repo: REPO_DIR, cwd: REPO_DIR, env: {} };
    expect(runProblems({ ...clean, execArgv: ["--no-install", "--config=surface/deploy/pinned.bunfig.toml"] })).toContain("Bun was started without --no-macros");
    expect(runProblems({ ...clean, execArgv: ["--no-install", "--no-macros", "--config=surface/deploy/pinned.bunfig.toml"] })).toEqual([]);
  });
  test("review round 3, item 8: a real macro import fails with \"Macros are disabled\" and leaves no marker, in Bun.build and in a Bun started as the workflow starts it; only the pinned Bun runs", async () => {
    expect(Bun.version).toBe(BUN_VERSION);
    const root = tmp();
    const marker = join(root, "macro-ran.marker");
    // The macro writes a file when it runs: its absence shows it never ran.
    writeFileSync(join(root, "m.ts"), `import { writeFileSync } from "node:fs";\nexport function hi() { writeFileSync(${JSON.stringify(marker)}, "ran"); return "MACRO_RAN"; }\n`);
    writeFileSync(join(root, "index.ts"), 'import { hi } from "./m.ts" with { type: "macro" };\nconsole.log(hi());\nexport default { x: 1 };\n');
    const e = await sealedBuild({ entry: join(root, "index.ts"), roots: [root], exts: WORKER_EXTS, bare: () => null }).catch((x: Error) => x);
    expect(String((e as Error).message)).toContain("Macros are disabled");
    expect(existsSync(marker)).toBe(false);
    // The process the workflow starts: the pinned flags, from the repository's root.
    const run = Bun.spawnSync([process.execPath, "--no-install", "--no-macros", "--config=surface/deploy/pinned.bunfig.toml", join(root, "index.ts")], { cwd: REPO_DIR, env: { PATH: process.env.PATH ?? "" }, stdout: "pipe", stderr: "pipe" });
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain("Macros are disabled");
    expect(run.stdout.toString()).not.toContain("MACRO_RAN");
    expect(existsSync(marker)).toBe(false);
    // The same file without the flag would run the macro (Bun's default): the flag is what stops it.
    const loose = Bun.spawnSync([process.execPath, "--no-install", join(root, "index.ts")], { cwd: root, env: { PATH: process.env.PATH ?? "" }, stdout: "pipe", stderr: "pipe" });
    expect(loose.stdout.toString()).toContain("MACRO_RAN");
    expect(existsSync(marker)).toBe(true);
    // Another Bun refuses the run's own conditions.
    const clean = { repo: REPO_DIR, cwd: REPO_DIR, env: {}, execArgv: ["--no-macros"] };
    expect(runProblems({ ...clean, bunVersion: "1.4.3" })).toEqual([`Bun 1.4.3 is running, not the pinned ${BUN_VERSION}`]);
    expect(runProblems({ ...clean, bunVersion: BUN_VERSION })).toEqual([]);
  });
  test("an unsafe talk link or a setting over two lines is refused", async () => {
    await expect(buildWeb({ keys: "", talkUrl: "javascript:alert(1)" })).rejects.toThrow(/not an https link/);
    await expect(buildWeb({ keys: "a\nb", talkUrl: "" })).rejects.toThrow(/not one line/);
  });
});

describe("item 4: the web build holds plain static files only", () => {
  test("each Pages control file is refused, as a file or a folder, anywhere in the build", () => {
    for (const p of ["_worker.js", "_worker.js/index.js", "_worker.bundle", "functions/api.js", "_routes.json", "_redirects", "sub/_redirects"])
      expect([p, webFileProblems([p])]).toEqual([p, [expect.stringMatching(/a Pages control file/)]]);
    expect(PAGES_REFUSED).toEqual(["_worker.js", "_worker.bundle", "_routes.json", "_redirects", "functions"]);
  });
  test("only the allowed file types; no hidden or odd path", () => {
    expect(webFileProblems(["index.html", "app.js", "favicon.png", "_headers", "a/b.css", "x.woff2"])).toEqual([]);
    for (const p of ["x.wasm", "x.map", "x.sh", "x", ".well-known/a.txt", "a/.env.js", "node_modules/a.js", "a b.js"]) expect([p, webFileProblems([p]).length]).toEqual([p, 1]);
  });
  test("a symbolic link in a build folder is refused, a dangling one too", () => {
    const dir = tmp();
    writeFileSync(join(dir, "index.html"), "<html></html>");
    expect([...readTree(dir).keys()]).toEqual(["index.html"]);
    symlinkSync(join(dir, "nowhere"), join(dir, "dangling.js"));
    expect(() => readTree(dir)).toThrow(/symbolic link \(dangling\.js\)/);
    const two = tmp();
    writeFileSync(join(two, "index.html"), "<html></html>");
    symlinkSync("/etc/hostname", join(two, "app.js"));
    expect(() => readTree(two)).toThrow(/symbolic link \(app\.js\)/);
  });
  test("distProblems names each refused file in a build that is otherwise right", async () => {
    const files = await buildWeb(SETTINGS);
    for (const p of ["_worker.js", "_routes.json", "_redirects", "functions/x.js", "_worker.bundle"]) {
      const bad = new Map(files);
      bad.set(p, new TextEncoder().encode("export default {}"));
      expect([p, distProblems(bad, HEADERS)]).toEqual([p, [expect.stringMatching(/a Pages control file/)]]);
    }
  });
});
