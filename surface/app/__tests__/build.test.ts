import { readFileSync } from "fs";
import { join } from "path";

const app = join(__dirname, "..");
const read = (p: string) => readFileSync(join(app, p), "utf8");

describe("what the web build ships", () => {
  test("the manifest is fetched with credentials (the site is behind Cloudflare Access)", () => {
    expect(read("public/index.html")).toMatch(/<link rel="manifest" href="\/manifest\.webmanifest" crossorigin="use-credentials" \/>/);
  });

  test("the phone is asked not to make links of numbers, dates, addresses and emails in his lines", () => {
    const head = read("public/index.html").split("</head>")[0].replace(/<!--[^]*?-->/g, "");
    expect(head.match(/<meta name="format-detection"[^>]*>/g)).toEqual(['<meta name="format-detection" content="telephone=no, date=no, address=no, email=no" />']);
  });

  test("no icon link names the wrong type for its file", () => {
    for (const tag of read("public/index.html").match(/<link[^>]*rel="icon"[^>]*>/g) ?? []) {
      if (/href="[^"]*\.ico"/.test(tag)) expect(tag).not.toMatch(/type="image\/png"/);
      if (/href="[^"]*\.png"/.test(tag)) expect(tag).not.toMatch(/type="image\/x-icon"/);
    }
  });

  test("the serif loads from the app's own assets, never a package", () => {
    const layout = read("src/app/_layout.tsx");
    expect(layout).toContain('require("../../assets/fonts/InstrumentSerif_400Regular.ttf")');
    expect(layout).toContain('require("../../assets/fonts/InstrumentSerif_400Regular_Italic.ttf")');
    expect(layout).not.toMatch(/expo-google-fonts/);
    for (const f of ["InstrumentSerif_400Regular.ttf", "InstrumentSerif_400Regular_Italic.ttf", "OFL.txt"]) expect(readFileSync(join(app, "assets/fonts", f)).length).toBeGreaterThan(1000);
  });

  test("a package's asset exports under assets/vendor; dev addresses are left alone", () => {
    const plugin = require("../scripts/asset-path.js");
    const at = (httpServerLocation: string) => plugin({ httpServerLocation }).httpServerLocation;
    expect(at("/assets?export_path=/assets/node_modules/expo-router/assets")).toBe("/assets?export_path=/assets/vendor/expo-router/assets");
    expect(at("/assets?export_path=/assets/assets/fonts")).toBe("/assets?export_path=/assets/assets/fonts");
    expect(at("/assets/?unstable_path=./node_modules/expo-router/assets")).toBe("/assets/?unstable_path=./node_modules/expo-router/assets");
  });

  test("Metro runs that plugin", () => {
    expect(read("metro.config.js")).toContain('path.resolve(__dirname, "scripts/asset-path.js")');
  });
});

// On a slow line the app's code takes seconds to come: the page's own HTML says so until the app draws something, and
// offers to open it again when that takes too long or the code never starts.
test("the page says it is opening from its own HTML, with no script, until the app is there", () => {
  const html = read("public/index.html");
  const page = new DOMParser().parseFromString(html, "text/html");
  const line = page.querySelector("#root + #opening");
  const words = [...line!.children].map((n) => n.textContent);
  expect([words, page.querySelector("#root")?.childNodes.length]).toEqual([["Opening…", "The page hasn't opened yet. Open again"], 0]);
  // The link is this very address, so it opens the same page again; the second line waits, by the styles alone.
  expect(line!.querySelector("a")!.getAttribute("href")).toBe("");
  expect(html).toMatch(/#opening > \.late \{\s+visibility: hidden;/);
  document.head.innerHTML = page.head.querySelector("style")!.outerHTML;
  document.body.innerHTML = page.body.innerHTML;
  const shown = () => getComputedStyle(document.getElementById("opening")!).display !== "none";
  expect(shown()).toBe(true);
  // The app's code is there, its fonts aren't: only its empty wrappers. Then it draws.
  const wrap = document.createElement("div");
  document.getElementById("root")!.append(wrap);
  expect(shown()).toBe(true);
  wrap.innerHTML = '<div id="app"></div>';
  expect(shown()).toBe(false);
});
