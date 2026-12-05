// The ship-pending label (Cain 0.25.4, link/core.ts syncShipLabels): the link puts it on a pull request
// when it posts a Ship card for it and takes it off once that card settles (shipped, declined, expired,
// replaced, or its buttons came off), so the repository's daily stale sweep (.github/scripts/stale_prs.py)
// never closes a pull request waiting on Dane's install tap. A label that can't go on never holds the
// card back: Cain hears once, and the link tries again at each sweep.
import { describe, expect, test } from "bun:test";
import { DAY, MIN, PR, rig, SHA1, SHA2 } from "./link-rig";

const PR2 = "https://github.com/HyndeSyte/harness/pull/6";

function labelRig(o: { fail?: boolean; none?: boolean } = {}) {
  const github = { on: new Set<string>(), calls: [] as [string, boolean][], fail: o.fail ?? false };
  const r = rig(o.none ? {} : {
    prLabel: async (pr: string, on: boolean) => {
      github.calls.push([pr, on]);
      if (github.fail) return false;
      if (on) github.on.add(pr); else github.on.delete(pr);
      return true;
    },
  });
  return { r, github };
}
const ship = async (r: ReturnType<typeof rig>, pr = PR, head = SHA1) => {
  const id = ((await r.link.ship({ text: "Cain 0.25.4 is ready.", item: "P64", pr, head })) as any).message as string;
  await r.link.syncShipLabels();
  return id;
};

describe("the ship-pending label around a Ship card", () => {
  test("on when the card goes out; off when he taps Not now", async () => {
    const { r, github } = labelRig();
    const id = await ship(r);
    expect([...github.on]).toEqual([PR]);
    expect(r.state().shipLabels?.[PR]).toBeNumber();
    await r.tap(structuredClone(r.msg(id)), r.ids(id)[1]);       // Not now
    await r.link.sweep();
    expect([...github.on]).toEqual([]);
    expect(r.state().shipLabels?.[PR]).toBeUndefined();
  });

  test("stays on while his Ship tap lands, off once it landed", async () => {
    const { r, github } = labelRig();
    const id = await ship(r);
    r.github.hold = true;
    const tapped = r.tap(structuredClone(r.msg(id)), r.ids(id)[0]);   // Ship
    await new Promise((ok) => setTimeout(ok, 5));
    await r.link.syncShipLabels();
    expect([...github.on]).toEqual([PR]);                         // landing: still waiting on it
    r.go();
    await tapped;
    await r.link.sweep();
    expect([...github.on]).toEqual([]);
  });

  test("off when the card expires", async () => {
    const { r, github } = labelRig();
    await ship(r);
    r.later(2 * DAY);
    await r.link.sweep();
    expect([...github.on]).toEqual([]);
  });

  test("a newer card for the same pull request keeps it on; a card for another pull request labels that one", async () => {
    const { r, github } = labelRig();
    await ship(r);
    await ship(r, PR, SHA2);                                      // replaces the first
    expect(github.calls.filter(([p, on]) => p === PR && on).length).toBe(1);
    expect([...github.on]).toEqual([PR]);
    await ship(r, PR2);
    expect([...github.on].sort()).toEqual([PR, PR2]);
  });

  test("a label GitHub refused: the card still goes, Cain hears once, and the next sweep tries again", async () => {
    const { r, github } = labelRig({ fail: true });
    const id = await ship(r);
    expect(r.state().messages[id].buttons).toBe(true);
    const told = () => r.relayed.filter((l) => l.includes("couldn't put the ship-pending label")).length;
    expect(told()).toBe(1);
    await r.link.sweep();
    expect(told()).toBe(1);
    github.fail = false;
    await r.link.sweep();
    expect([...github.on]).toEqual([PR]);
    expect(r.state().shipLabelFailed?.[PR]).toBeUndefined();
  });

  test("a take-off GitHub refused is tried again until it's done", async () => {
    const { r, github } = labelRig();
    const id = await ship(r);
    github.fail = true;
    await r.tap(structuredClone(r.msg(id)), r.ids(id)[1]);
    await r.link.sweep();
    expect(r.state().shipLabels?.[PR]).toBeNumber();
    github.fail = false;
    await r.link.sweep();
    expect([...github.on]).toEqual([]);
    expect(r.state().shipLabels?.[PR]).toBeUndefined();
  });

  test("no token: the card goes, and nothing is labelled or said", async () => {
    const { r } = labelRig({ none: true });
    const id = await ship(r);
    expect(r.state().messages[id].buttons).toBe(true);
    expect(r.relayed.some((l) => l.includes("ship-pending"))).toBe(false);
    expect(r.state().shipLabels).toBeUndefined();
  });
});
