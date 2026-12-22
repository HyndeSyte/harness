import { readFileSync } from "fs";
import { join } from "path";

const app = join(__dirname, "..");
const read = (p: string) => readFileSync(join(app, p), "utf8");

describe("what the web build ships", () => {
  test("the manifest is fetched with credentials (the site is behind Cloudflare Access)", () => {
    expect(read("public/index.html")).toMatch(/<link rel="manifest" href="\/manifest\.webmanifest" crossorigin="use-credentials" \/>/);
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
