import { RAMP, TAP, TAP_MAIN, dark, light, tone, type Theme, type Tone } from "../src/theme";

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
    ...(["ink", "muted", "faint"] as const).flatMap((f) => (["app", "card", "soft"] as const).map((b) => [f, b] as [keyof Theme, keyof Theme])),
    ["accent", "app"], ["accent", "card"], ["accent", "accentSoft"], ["onAccent", "accent"],
    ["ok", "okSoft"], ["queue", "soft"], ["faint", "soft"], ["app", "ink"],
    // A row's state word sits on the row itself, raised (card) or flat (app).
    ["ok", "card"], ["ok", "app"], ["queue", "card"], ["queue", "app"],
  ];
  test.each(pairs)("%s on %s is at least 4.5:1", (fg, bg) => {
    expect(ratio(t[fg] as string, t[bg] as string)).toBeGreaterThanOrEqual(4.5);
  });
});

// A state reads without its colour: his move and moving differ by colour and word, and each of the
// other two has a mark of its own shape.
test("each state has its own colour and mark", () => {
  for (const t of [light, dark]) {
    const all = (["you", "cain", "queued", "parked"] as Tone[]).map((k) => tone(t, k));
    expect(new Set(all.map((c) => c.color)).size).toBe(4);
    expect(all.map((c) => c.mark)).toEqual(["dot", "dot", "ring", "bar"]);
  }
});

test("nothing he reads is under 14 points, and a control is at least 44", () => {
  for (const [name, v] of Object.entries(RAMP)) if (name !== "caption") expect(v.fontSize).toBeGreaterThanOrEqual(14);
  expect(TAP).toBeGreaterThanOrEqual(44);
  expect(TAP_MAIN).toBeGreaterThan(TAP);
});
