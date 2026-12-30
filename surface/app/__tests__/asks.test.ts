import type { Choice, Thing } from "../../shared/life";
import { askThing } from "../src/asks";
import { shut, unlock } from "../src/lock";

// Which of Cain's questions borrows a thing's mark, with no page. The secret is a made-up number.
const NUM = "73915";
const thing = (over: Partial<Thing>): Thing => ({ k: "k", t: "The gate", a: "farm", who: "me", when: "week", ...over });

describe("a question of Cain's", () => {
  const choice: Choice = { q: "Which blue gate?", opts: [{ t: "Wide" }, { t: "Narrow" }], pick: 0 };
  const of = (over: Partial<Thing> = {}) => [thing({ choice, shows: "all", ...over })];
  const asks = (text: string, labels: string[] | null) => ({ text, offer: labels ? { card: "1", rev: "0", choices: labels.map((label) => ({ label, strong: false })) } : undefined });
  const same = asks(choice.q, ["Wide", "Narrow"]);
  test("is a thing's only when its words and its answers are exactly the same and the thing is marked all", () => {
    expect(askThing(same, of())?.k).toBe("k");
    expect(askThing(asks(choice.q, null), of())?.k).toBe("k"); // it can only be answered in Discord
    for (const [q, list] of [
      [same, of({ shows: "name" })],
      [same, of({ shows: undefined })],
      [same, null],
      [same, []],
      [asks("Which blue gate", ["Wide", "Narrow"]), of()],
      [asks("Which blue gate 2?", ["Wide", "Narrow"]), of()],
      [asks("The gate", null), of()],
      [asks(choice.q, ["Narrow", "Wide"]), of()],
      [asks(choice.q, ["Wide", `Narrow, ${NUM}`]), of()],
      [asks(choice.q, ["Wide"]), of()],
      [asks(choice.q, ["Wide", "Narrow", "Not needed"]), of()],
      [asks(choice.q, []), of()],
    ] as const)
      expect(askThing(q, list)).toBeNull();
  });
  test("about his health is shut whatever its mark, and one that has left needs the answer he gave to be there too", async () => {
    expect(askThing(same, of({ a: "health" }))).toBeNull();
    await unlock(async () => true);
    expect(askThing(same, of({ a: "health" }))).toBeNull(); // the open lock opens it on a page that asks, not the mark
    shut();
    expect(askThing({ text: choice.q, label: "Wide" }, of())?.k).toBe("k");
    expect(askThing({ text: choice.q, label: `Wide ${NUM}` }, of())).toBeNull();
    expect(askThing({ text: `${choice.q} 2`, label: "Wide" }, of())).toBeNull();
  });
});
