// Run with Bun (the surface-bun job): bun test surface/app/scripts
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
// @ts-ignore: a plain .mjs script, checked here by its behaviour.
import { cspProblems, deepLinkProblems, FIXTURE_MARK, fixtureFiles, inlineScripts, nodeModulesPaths, SAMPLE_PATHS, servedAt, snapshotFiles, trainProblems } from "./check-dist.mjs";
import { AREAS } from "../../shared/v4";
import { FIXTURE_MARK as APP_FIXTURE_MARK } from "../src/dev/fixture";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const policy = (csp: string) => `/*\n  Content-Security-Policy: ${csp}\n`;
const good = "default-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'";

describe("the dist check", () => {
  test("a training app link that is set but refused fails, without being shown; a good or empty one passes", () => {
    const built = (v: string) => trainProblems(["zebra", `e.config={talkUrl:"x",trainUrl:${JSON.stringify(v)},fixture:!1}`]);
    for (const good of ["", "example.train://open"]) expect(built(good)).toEqual([]);
    for (const bad of ["example.train://open/", "example.train://open ", "example.train", "https://open", "zebra\"://open"]) {
      expect(built(bad)).toEqual([expect.stringContaining("set but refused")]);
      expect(built(bad)[0]).not.toContain(bad);
    }
    expect(trainProblems(["zebra"]).length).toBe(1); // not found is not fine
  });
  test("the app's own _headers passes", () => {
    expect(cspProblems(readFileSync(join(import.meta.dir, "..", "public", "_headers"), "utf8"))).toEqual([]);
  });
  test("script-src must be 'self' alone, never unsafe-inline or unsafe-eval", () => {
    expect(cspProblems(policy(good))).toEqual([]);
    expect(cspProblems(policy(good.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"))).length).toBeGreaterThan(0);
    expect(cspProblems(policy(good.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'"))).length).toBeGreaterThan(0);
    expect(cspProblems(policy(good + "; script-src-elem 'self' 'unsafe-inline'"))).toEqual(["script-src-elem allows 'unsafe-inline'"]);
    expect(cspProblems(policy(good.replace("script-src 'self'; ", "")))).toEqual(["the content policy has no script-src"]);
  });
  test("connect-src 'self' and frame-ancestors 'none'", () => {
    expect(cspProblems(policy(good.replace("connect-src 'self'", "connect-src 'self' https://x.example"))).length).toBe(1);
    expect(cspProblems(policy(good.replace("frame-ancestors 'none'", "frame-ancestors 'self'"))).length).toBe(1);
    expect(cspProblems("/*\n  X-Frame-Options: DENY\n")).toEqual(["dist/_headers has no Content-Security-Policy line"]);
  });
  test("review round 1 of pull request 97, item 4: form-action, base-uri and object-src each 'none', each failing alone", () => {
    for (const d of ["form-action", "base-uri", "object-src"]) {
      expect([d, cspProblems(policy(good.replace(`${d} 'none'`, `${d} 'self'`)))]).toEqual([d, [`${d} must be 'none' alone, not: 'self'`]]);
      expect([d, cspProblems(policy(good.replace(`; ${d} 'none'`, "")))]).toEqual([d, [`the content policy has no ${d}`]]);
    }
  });
  test("an inline script is found, a script with a src is not", () => {
    expect(inlineScripts('<script src="/a.js"></script><script>alert(1)</script><SCRIPT type="module">x</SCRIPT>').length).toBe(2);
    expect(inlineScripts('<script defer src="/a.js"></script>')).toEqual([]);
  });
});

describe("seventh round: the artifact holds no snapshot", () => {
  test("a snapshot.json, or a file with a signed snapshot inside it, is found; app code is not", () => {
    const dir = mkdtempSync(join(tmpdir(), "surface-dist-"));
    mkdirSync(join(dir, "_expo", "static"), { recursive: true });
    writeFileSync(join(dir, "index.html"), "<html></html>");
    // The app's own code names the purpose, as a constant, with no signature beside it.
    writeFileSync(join(dir, "_expo", "static", "app.js"), 'const P="in-motion-snapshot";');
    expect(snapshotFiles(dir)).toEqual([]);
    writeFileSync(join(dir, "snapshot.json"), "{}");
    writeFileSync(join(dir, "_expo", "static", "data.js"), 'x={"app":"harness-surface","purpose":"in-motion-snapshot","sig":"abc"}');
    expect(snapshotFiles(dir).map((f: string) => f.slice(dir.length + 1).split("\\").join("/")).sort()).toEqual(["_expo/static/data.js", "snapshot.json"]);
  });
});

describe("areas: a reload or a direct link to /area/<name> gets the app", () => {
  const page = '<script src="/_expo/static/js/web/entry-1.js" defer></script>';
  test("one page, no 404.html, scripts from the root: passes", () => {
    expect(deepLinkProblems(["index.html", "_headers", "_expo"], page)).toEqual([]);
  });
  test("a top-level 404.html would turn off Pages' single-page fallback", () => {
    const problems = deepLinkProblems(["index.html", "404.html"], page);
    expect(problems[0]).toBe("dist/404.html exists, so Pages would not serve the app at /area/<name>");
    expect(problems).toContain("Pages would serve dist/404.html at /area/garden, not the app");
  });
  test("a script by a relative path would not load at /area/<name>", () => {
    expect(deepLinkProblems(["index.html"], '<script src="_expo/entry.js"></script>').length).toBe(1);
    expect(deepLinkProblems(["index.html"], "<script defer src='./entry.js'></script>").length).toBe(1);
  });
  test("no index.html fails", () => {
    expect(deepLinkProblems([], null)).toContain("dist/index.html is missing");
  });
  test("the web output is pinned to a single page, in app.json and by the check", () => {
    const app = JSON.parse(readFileSync(join(import.meta.dirname, "..", "app.json"), "utf8"));
    expect(app.expo.web.output).toBe("single");
    expect(deepLinkProblems(["index.html"], page, "static")).toEqual(['app.json\'s web.output is "static", not "single"']);
    expect(deepLinkProblems(["index.html"], page, null).length).toBe(1);
  });
  test("the sample addresses are the app's own, dotted and index names included", () => {
    for (const id of AREAS) expect(SAMPLE_PATHS).toContain(`/area/${id}`);
    for (const p of ["/cain", "/house", "/in-motion", "/needs-you", "/roadmap", "/everything-else"]) expect(SAMPLE_PATHS).toContain(p);
    expect(SAMPLE_PATHS.filter((p: string) => p.includes("."))).toEqual(["/area/a.b", "/area/v1.2.json", "/area/index.html"]);
  });
  test("dotted paths get the app unless a file answers them", () => {
    const files = ["index.html", "_headers", "_expo/static/js/web/entry-1.js", "favicon.ico"];
    for (const p of SAMPLE_PATHS) expect(servedAt(files, p)).toBe("index.html");
    expect(servedAt(files, "/favicon.ico")).toBe("favicon.ico");
    expect(deepLinkProblems([...files, "area/a.b"], page)).toEqual(["Pages would serve dist/area/a.b at /area/a.b, not the app"]);
    expect(deepLinkProblems([...files, "area/index.html"], page)).toContain("Pages would serve dist/area/index.html at /area/index, not the app");
    expect(deepLinkProblems([...files, "area/404.html"], page)).toContain("Pages would serve dist/area/404.html at /area/garden, not the app");
    expect(deepLinkProblems([...files, "everything-else.html"], page)).toEqual(["Pages would serve dist/everything-else.html at /everything-else, not the app"]);
  });
});

describe("the dev fixture never ships", () => {
  test("the check's mark is the fixture's own", () => expect(FIXTURE_MARK).toBe(APP_FIXTURE_MARK));
  test("a file holding the mark is found", () => {
    const dir = mkdtempSync(join(tmpdir(), "dist-"));
    writeFileSync(join(dir, "a.js"), "var x=1;");
    writeFileSync(join(dir, "b.js"), `var m="${FIXTURE_MARK}";`);
    expect(fixtureFiles(dir).map((f: string) => basename(f))).toEqual(["b.js"]);
  });
});

describe("no node_modules path in dist", () => {
  test("a font or image exported under node_modules is caught; vendor and the app's own assets pass", () => {
    expect(
      nodeModulesPaths([
        "assets/node_modules/@expo-google-fonts/instrument-serif/400Regular/x.ttf",
        "assets/vendor/expo-router/assets/error.png",
        "assets/assets/fonts/InstrumentSerif_400Regular.ttf",
        "index.html",
      ]),
    ).toEqual(["assets/node_modules/@expo-google-fonts/instrument-serif/400Regular/x.ttf"]);
    expect(nodeModulesPaths(["node_modules/a.png", "x/node_modules_y/b.png"])).toEqual(["node_modules/a.png"]);
  });
});
