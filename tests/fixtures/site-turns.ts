// Whose move a thing is, over every pair of whose it says it is and whose the step that is on is, and every next that can be
// written. Both copies run it, the page's (surface/shared) and home's (cain/rootfs/opt/cain/surface/shared), each with its own code.
import type { actSet, ActSet } from "../../surface/shared/act";
import type { cleanLife, Life, Step, Thing, whoOf } from "../../surface/shared/life";

// m his, c Cain's, w somebody else's: with nothing written, another move, the words of the step that is on, those of a step that is
// done, and those of one that is done and one to come. In the last column nothing is on, as every step is done.
const NEXT = [undefined, "Ring them", "Fill", "Dig", "Rake"], ON = ["me", "cain", "wait", undefined, null] as const;
const TURNS = {
  me: ["mmmmm", "cmccm", "wmwwm", "mmmmm", "mmmmm"],
  cain: ["mcmmc", "ccccc", "wcwwc", "ccccc", "ccccc"],
  wait: ["mwmmw", "cwccw", "wwwww", "wwwww", "wwwww"],
};
export function turns(own: { cleanLife: typeof cleanLife; whoOf: typeof whoOf; actSet: typeof actSet }): { n: number; wrong: unknown[] } {
  const wrong: unknown[] = [];
  let n = 0;
  for (const who of ["me", "cain", "wait"] as const) for (const [i, on] of ON.entries()) for (const [j, next] of NEXT.entries()) {
    const s = (open: Step["s"]) => (on === null ? "done" : open);
    const steps: Step[] = [{ t: "Dig", s: "done" }, { t: "Rake", s: "done" }, { t: "Fill", s: s("now"), ...(on && { who: on }) }, { t: "Rake", s: s("later") }, { t: "Plant", s: s("later") }];
    const t: Thing = { k: "A".repeat(22), t: "The bed", a: "farm", who, when: "now", steps, ...(next && { next }), ...(who === "wait" && { whom: "the mill" }) };
    const { list, left, odd } = own.cleanLife({ v: 1, made: "2027-01-07T14:00:00Z", tz: "America/New_York", things: [t], duties: [], more: 0 } as Life), got = list.things[0]!;
    const turn = { m: "me", c: "cain", w: "wait" }[TURNS[who][i]![j]!]!, old = next === "Dig" || (on === null && next !== undefined && next !== "Ring them");
    // Next is never words that are done while a step is on, whoever has the move, and Cain hears of an old one. His own is that step's
    // words too where none is written. Every other is as it was written.
    const says = on !== null && (old || (!next && turn === "me")) ? "Fill" : next;
    const names = [turn !== who && `who: ${who}, and its next step says ${turn}`, old && "next: a step already done"].filter(Boolean).join(", ");
    // His tap on it is on the step that is on, when that is what it says.
    const r = own.actSet(got, { act: "step" }, "2027-01-07"), set: ActSet | null = "set" in r ? r.set : null;
    const is = JSON.stringify([own.whoOf(t), own.whoOf(got), got.who, got.next, left, odd, !!set, set?.steps?.[2]?.s]);
    const want = JSON.stringify([turn, turn, turn, says, [], names ? [`things[0]: ${names}`] : [], turn === "me" && !!says, turn === "me" && says === "Fill" && on !== null ? "done" : undefined]);
    n++;
    if (is !== want) wrong.push({ who, on, next, is, want });
  }
  return { n, wrong };
}
