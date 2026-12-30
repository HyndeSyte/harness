import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { SAY, day, night } from "../src/look";
import { RAMP, dark, light } from "../src/theme";

// One look on the site: the older pages' names for colour and type hold the look's own values, and the serif is gone.
const app = join(__dirname, "..");
const read = (p: string) => readFileSync(join(app, p), "utf8");

test("the older pages' colours are the look's", () => {
  for (const [t, k] of [[light, day], [dark, night]] as const) {
    expect([t.app, t.ink, t.muted, t.line, t.edge, t.accent, t.onAccent]).toEqual([k.bg, k.ink, k.mute, k.line, k.edge, k.act, k.onAct]);
  }
});

test("their type is the look's: no size but its own and one between for a sheet's title, and no letters but the phone's", () => {
  const own: number[] = Object.values(SAY).map((v) => v.fontSize);
  expect(Object.entries(RAMP).filter(([, v]) => !own.includes(v.fontSize)).map(([k]) => k)).toEqual(["title"]);
  const files = readdirSync(join(app, "src"), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f));
  expect(files.length).toBeGreaterThan(40);
  expect(files.filter((f) => /serif|expo-font|fontFamily/i.test(read(join("src", f))))).toEqual([]);
});

test("what shows before the app draws is on the look's own ground", () => {
  const html = read("public/index.html");
  expect([...html.matchAll(/name="theme-color" content="(#\w+)"/g)].map((m) => m[1])).toEqual([day.bg, night.bg]);
  expect([html.includes(`background: ${light.bg};`), html.includes(`background: ${dark.bg};`)]).toEqual([true, true]);
  expect(read("public/manifest.webmanifest")).toContain(`"background_color": "${day.bg}"`);
});
