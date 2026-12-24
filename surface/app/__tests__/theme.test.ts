import { RAMP, TAP, TAP_MAIN, dark, elevate, light, tone, type Theme, type Tone } from "../src/theme";

// Every text colour against every surface it sits on reads at 4.5:1 or better, in both themes.
const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

describe.each([["light", light], ["dark", dark]] as [string, Theme][])("%s theme", (_n, t) => {
  const pairs: [keyof Theme, keyof Theme][] = [
    ...(["ink", "muted", "faint"] as const).flatMap((f) => (["app", "card", "raised", "sheet", "soft", "accentSoft"] as const).map((b) => [f, b] as [keyof Theme, keyof Theme])),
    ["accent", "app"], ["accent", "card"], ["accent", "accentSoft"], ["onAccent", "accent"],
    ["ok", "okSoft"], ["queue", "soft"], ["faint", "soft"], ["app", "ink"],
    // A row's state word sits on the row itself, raised (card) or flat (app).
    ["ok", "card"], ["ok", "app"], ["queue", "card"], ["queue", "app"],
    // Raised (a live row, the talk bar) carries each state word too; a sheet carries the moving pill's.
    ["accent", "raised"], ["ok", "raised"], ["queue", "raised"], ["accent", "sheet"], ["ok", "sheet"],
    // The chosen view's tab in dark, and a long trip's band.
    ["ink", "soft2"],
  ];
  test.each(pairs)("%s on %s is at least 4.5:1", (fg, bg) => {
    expect(ratio(t[fg] as string, t[bg] as string)).toBeGreaterThanOrEqual(4.5);
  });
});

// A control's boundary reads at 3:1 or better against what it sits on (WCAG 1.4.11): the outlined button
// on the Needs you card is edged in the accent, on the accent's soft fill.
test.each([["light", light], ["dark", dark]] as [string, Theme][])("an outlined control's edge is at least 3:1 on its surface, %s", (_n, t) => {
  expect(ratio(t.accent, t.accentSoft)).toBeGreaterThanOrEqual(3);
  // The message box, the talk bar and a notice's button: against their own fill and what they sit on.
  for (const on of ["app", "card", "raised", "sheet", "soft"] as const) expect([on, ratio(t.edge, t[on]) >= 3]).toEqual([on, true]);
});

// soft2 fails for faint and accent text, so the only text on it is ink. Outside the theme it is the skeleton's bars and
// the sheet's handle, with no text, and the chosen view's tab and a long trip's band, whose text is ink.
test("soft2 is under no text but ink", () => {
  const fs = require("fs") as typeof import("fs");
  const path = require("path") as typeof import("path");
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []));
  const src = path.join(__dirname, "..", "src");
  const uses = walk(src)
    .filter((f) => path.basename(f) !== "theme.ts")
    .flatMap((f) => fs.readFileSync(f, "utf8").split("\n").filter((l) => l.includes("soft2")));
  const known = [/height: 18, borderRadius: 8/, /handleIndicatorStyle/, /styles\.tab, on \? /, /testID="band"/];
  expect(uses.length).toBe(known.length);
  for (const k of known) expect(uses.filter((l) => k.test(l)).length).toBe(1);
  const days = fs.readFileSync(path.join(src, "components", "Days.tsx"), "utf8");
  expect(days).toContain('<T variant={on ? "subheadStrong" : "subhead"} color={on ? theme.ink : theme.muted}>');
  expect(days).toMatch(/const name = \(\s*<T variant="footnote" /);
  expect(days).not.toMatch(/const name = \(\s*<T [^\n]*color=/);
});

// A state reads without its colour: each of the four has a mark of its own shape.
test("each state has its own colour and its own mark", () => {
  for (const t of [light, dark]) {
    const all = (["you", "cain", "queued", "parked"] as Tone[]).map((k) => tone(t, k));
    expect(new Set(all.map((c) => c.color)).size).toBe(4);
    expect(all.map((c) => c.mark)).toEqual(["diamond", "dot", "ring", "bar"]);
  }
});

// Raised and flat mean something in both themes: flat has no fill; in dark each step up is a lighter fill
// with a lighter hairline (a shadow can't show there); in light the shadow deepens.
test("surfaces step up: flat, resting, raised", () => {
  for (const t of [light, dark]) {
    expect(elevate(t, 0)).toEqual({ backgroundColor: "transparent", borderColor: t.line });
    expect(elevate(t, 1).backgroundColor).toBe(t.card);
    expect(elevate(t, 2).backgroundColor).toBe(t.raised);
    expect(elevate(t, 2).shadowOpacity ?? 0).toBeGreaterThan(elevate(t, 1).shadowOpacity ?? 0);
  }
  const steps = [dark.bg, dark.app, dark.card, dark.raised].map(lum);
  for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeGreaterThan(steps[i - 1]);
  expect(ratio(dark.raised, dark.app)).toBeGreaterThanOrEqual(1.2);
  expect(lum(dark.lineRaised)).toBeGreaterThan(lum(dark.line));
  expect(dark.sheet).toBe(dark.card);
});

test("nothing he reads is under 14 points, and a control is at least 44", () => {
  for (const [name, v] of Object.entries(RAMP)) expect(`${name} ${v.fontSize >= 14}`).toBe(`${name} true`);
  expect(TAP).toBeGreaterThanOrEqual(44);
  expect(TAP_MAIN).toBeGreaterThan(TAP);
});
