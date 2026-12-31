import { day, night, SAY, thin, type Look } from "../src/look";

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

describe.each([["light", day], ["dark", night]] as [string, Look][])("%s", (_n, t) => {
  test("every text pair is at least 4.5:1", () => {
    const pairs = [[t.ink, t.bg], [t.ink, t.soft], [t.mute, t.bg], [t.mute, t.soft], [t.onSky, t.sky], [t.muteSky, t.sky], [t.onSun, t.sun], [t.onAct, t.act]];
    // The words on a strip of standing duties, on each colour laid thin.
    for (const c of Object.values(t.area)) pairs.push([t.ink, thin(c, t.bg)]);
    expect(pairs.filter(([a, b]) => ratio(a, b) < 4.5)).toEqual([]);
  });
  test("a mark, and a control's outline, is at least 3:1", () => {
    const low = [...Object.entries(t.area), ["edge", t.edge]].filter(([, c]) => ratio(c, t.bg) < 3);
    expect(low).toEqual([]);
    expect(ratio(t.edge, t.soft)).toBeGreaterThanOrEqual(3);
  });
  test("the house's gold is as clear as words are. The darker one a step needs is Track's own (track.test)", () => {
    expect(ratio(t.area.home, t.bg)).toBeGreaterThanOrEqual(4.5);
  });
  test("six colours, then one neutral", () => {
    expect(new Set(Object.values(t.area)).size).toBe(7);
    expect(t.area.health).toBe(t.area.cain);
  });
});

test("nothing he reads is under 14 points", () => {
  for (const [name, v] of Object.entries(SAY)) expect([name, v.fontSize >= 14]).toEqual([name, true]);
});
