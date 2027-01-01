// A tap on his list (act.ts), against the examples in tests/fixtures/site-acts.json.
import { describe, expect, test } from "bun:test";
import EXAMPLES from "../../tests/fixtures/site-acts.json";
import { ACT_BYTES, ACT_SAID, ACT_TEXT, ACT_WHY, type Act, ACTS, actProblem, type ActSet, actSet, actShown, signAct, STEP_NEXT, unwritten } from "./act";
import { deviceIdOf, verifyDeviceSig } from "./answer";
import { canonical, fromBase64 } from "./canonical";
import { asideOn, lifeProblem, saysSame, type Thing, whoOf } from "./life";
import { openMessage, rawOf, type Said, saidProblem, sealMessage } from "./talk";
import { tapProblem } from "./tap";

const bytes = (t: unknown) => new TextEncoder().encode(canonical(t));
const KEY = fromBase64(EXAMPLES.key), SIG = EXAMPLES.acts[0].sig, ON = EXAMPLES.acts[0].act;
const ecdh = () => crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);

test("the shared examples: every act once at least, its digest of the thing, and a signature over the canonical bytes", async () => {
  expect(new Set<string>(EXAMPLES.acts.map((x) => x.act.act))).toEqual(new Set<string>(ACTS));
  for (const x of EXAMPLES.acts) {
    const key = "by" in x ? fromBase64(String(x.by)) : KEY; // the step came later, signed by another made-up device
    expect(actProblem({ t: x.act, sig: x.sig })).toBeNull();
    expect(await actShown(x.thing as Thing)).toBe(x.act.shown);
    expect(x.act.k).toBe(x.thing.k);
    expect(await deviceIdOf(key)).toBe(x.act.device);
    expect(await verifyDeviceSig(key, bytes(x.act), x.sig)).toBe(true);
    expect(await verifyDeviceSig(key, bytes({ ...x.act, act: "none" }), x.sig)).toBe(false);
  }
});

test("any field of the thing that changed changes the digest, a choice's options too", async () => {
  const x = EXAMPLES.acts.find((a) => a.act.act === "pick")!.thing as Thing, was = await actShown(x), c = x.choice!;
  for (const now of [{ ...x, by: "2026-12-21" }, { ...x, next: undefined }, { ...x, about: "A word" }, { ...x, choice: { ...c, q: "Which one?" } }, { ...x, choice: { ...c, opts: [c.opts[1], c.opts[0]] } }])
    expect(await actShown(now)).not.toBe(was);
});

test("what an act does to a thing, or why it can't", () => {
  for (const r of EXAMPLES.rules) expect(actSet(r.thing as Thing, r.act as Act, EXAMPLES.today), JSON.stringify(r)).toEqual(r.gives as ReturnType<typeof actSet>);
  expect(new Set<string>(EXAMPLES.rules.flatMap((r) => ("no" in r.gives ? [String(r.gives.no)] : [])))).toEqual(new Set(Object.keys(ACT_WHY)));
});

test("two lines say the same only word for word: case, punctuation and spaces aside, and never two with no word", () => {
  for (const [a, b] of [["Call the maker", "call the maker."], ["Call  the maker", "\u201CCall the maker!\u201D"], ["The maker's price", "The maker\u2019s price"], ["Pick-up day", "Pick up day"], ["Pay 4", "Pay 4."], ["Pay (10%)", "pay 10%!"], ["- Pay 4,000", "Pay 4,000"], ["Cut .5 m", "cut (.5) m."], ["Meet at No.5", "Meet at no 5"], ["Wait... 5 days", "Wait 5 days"], ["Wait ...5 days", "Wait 5 days"]]) expect(saysSame(a, b)).toBe(true);
  for (const [a, b] of [["Choose a day", "Choose a day and book it"], ["Call the maker", "Call a maker"], ["Pay 4", "Pay 40"], ["Pay $4", "Pay 4"], ["Pay 10%", "Pay 10"], ["Pay 1.5", "Pay 15"], ["Pay 1.5", "Pay 1 5"], ["Pay 4,000", "Pay 4 000"], ["Cut it at 5'10", "Cut it at 510"], ["Set it to -5", "Set it to 5"], ["Meet at 10:30", "Meet at 10 30"], ["Measure .5 m", "Measure 5 m"], ["Pay $.5", "Pay $5"], ["Set it to -.5", "Set it to .5"], ["", ""], ["?", "!"], [undefined, undefined], ["Call", undefined]]) expect(saysSame(a, b)).toBe(false);
});

test("every example's thing is one home can send as it is, so the keeper reads the same thing the page does", () => {
  for (const r of EXAMPLES.rules) expect(lifeProblem({ v: 1, made: "2026-11-11T15:00:00Z", tz: "UTC", things: [r.thing], duties: [], more: 0 }), JSON.stringify(r)).toBeNull();
});

test("a thing after any of them, a step or a pick among them, is one the page takes", () => {
  for (const r of EXAMPLES.rules) {
    if (!("set" in r.gives)) continue;
    const now = Object.fromEntries(Object.entries({ ...r.thing, ...r.gives.set, ...("end" in r.gives.set && r.gives.set.end ? { ended: EXAMPLES.today } : {}) }).filter(([, v]) => v !== null));
    expect(lifeProblem({ v: 1, made: "2026-11-11T15:00:00Z", tz: "UTC", things: [now], duties: [], more: 0 }), JSON.stringify(r)).toBeNull();
  }
});

test("a pick ends nobody's wait, be it on the thing or on its step that is on; none of these may still be said", () => {
  const choice = { q: "Which?", opts: [{ t: "One" }, { t: "Two", who: "me" as const }, { t: "Three", day: true as const }] }, base: Thing = { k: ON.k, t: "Fix the gate", a: "home", who: "wait", whom: "The maker", when: "week", choice };
  const on: Thing = { ...base, who: "me", whom: undefined, steps: [{ t: "He says what it costs", s: "now", who: "wait" }, { t: "Hang it", s: "later" }] };
  for (const t of [base, on]) {
    for (const [pick, day] of [["0"], ["1"], ["2", EXAMPLES.today]]) expect(actSet(t, { act: "pick", pick, day }, EXAMPLES.today)).toEqual({ no: "waits" });
    expect(actSet(t, { act: "pick", pick: "none" }, EXAMPLES.today)).toEqual({ set: {} });
  }
});
test("a day he names with a pick replaces a last day that has gone, and brings back what has no day to come back", () => {
  const t: Thing = { k: ON.k, t: "Fix the gate", a: "home", who: "me", when: "week", choice: { q: "Which?", opts: [{ t: "One", day: true }, { t: "Two" }] } }, day = "2026-11-21";
  const set = (over: Partial<Thing>) => { const a = actSet({ ...t, ...over }, { act: "pick", pick: "0", day }, EXAMPLES.today); return "no" in a ? a.no : [a.set.by, a.set.when, a.set.back]; };
  expect([{ by: "2026-11-10" }, { by: EXAMPLES.today }, { by: "2026-11-20" }, { by: "2026-11-20", guess: true as const }].map(set)).toEqual([[day, undefined, undefined], "late", "late", [day, undefined, undefined]]);
  expect([{ when: "later" as const }, { when: "later" as const, back: "2026-11-15" }, { when: "later" as const, back: "2026-12-01" }, { when: "parked" as const }].map(set)).toEqual([[day, "now", null], [day, undefined, undefined], [day, "now", null], [day, "now", null]]);
});

test("the words a step leaves are told from a next step somebody wrote, those that fit and those that don't", () => {
  const steps = EXAMPLES.rules.filter((r) => r.act.act === "step" && "set" in r.gives).map((r) => (r.gives as { set: ActSet }).set.next);
  expect(new Set(steps.map((n) => n === STEP_NEXT))).toEqual(new Set([true, false]));
  for (const next of steps) expect(unwritten(next), String(next)).toBe(true);
  for (const next of ["Call a maker", "The big one", "Cain works out what comes after", "", undefined, null]) expect(unwritten(next), String(next)).toBe(false);
});

describe("the mark a step he did keeps", () => {
  const open: Thing = { k: ON.k, t: "Fix the gate", a: "home", who: "me", when: "week", next: "Call a maker", mine: "The call" };
  const mark = (t: Thing, act: Act["act"] = "step") => { const a = actSet(t, { act, day: act === "pick" ? undefined : EXAMPLES.today, pick: "0" }, EXAMPLES.today); return "no" in a ? a.no : a.set.shows; };
  test("the one it had, for words that fit and for words that don't", () => {
    for (const next of ["Call a maker", "Call a maker ".repeat(6).trim()]) for (const shows of ["all", "name"] as const) expect(mark({ ...open, next, shows })).toBe(shows);
    expect(mark({ ...open, shows: "name", cost: "40 zebras" })).toBe("name");
  });
  test("over a track that moved with a step he did or gave Cain, who has the thing then", () => {
    const steps: Thing["steps"] = [{ t: "Measure it", s: "done" }, { t: "Call a maker", s: "now", who: "me" }, { t: "Hang it", s: "later" }], all: Thing = { ...open, steps, can: "Call them", shows: "all" };
    delete all.mine;   // one with a part of his is never given whole: the next test
    const after = (t: Thing, act: Act["act"]) => Object.fromEntries(Object.entries({ ...t, ...(actSet(t, { act }, EXAMPLES.today) as { set: object }).set }).filter(([, v]) => v !== null)) as object as Thing;
    expect("mine" in after({ ...all, mine: "The call" }, "step")).toBe(false);
    expect(whoOf(after({ ...all, mine: "The call" }, "step"))).toBe("cain");
    for (const act of ["step", "take"] as const) {
      expect([mark(all, act), mark({ ...all, shows: "name" }, act), mark({ ...all, shows: undefined }, act)]).toEqual(["all", "name", undefined]);
      expect(mark({ ...all, cost: "40 zebras" }, act)).toBeUndefined();
      expect(whoOf(after(all, act))).toBe("cain");
    }
  });
  test("a track that is no list is none: nothing throws, and nothing of it moves", () => {
    for (const steps of ["zebra", {}, 7, null, [null, 3]]) {
      const t = { ...open, steps } as object as Thing;
      expect(actSet(t, { act: "step" }, EXAMPLES.today)).toEqual({ set: { who: "cain", whom: null, next: "Cain works out what comes after: Call a maker", mine: null, can: null } });
    }
  });
  test("none where there was none, or none that could be true", () => {
    expect(mark(open)).toBeUndefined();
    for (const bad of [{ shows: "yes" as "all" }, { shows: "all", cost: "40 zebras" }, { shows: "all", about: "It is \u20ac40" }, { shows: "name", t: "The \u20ac40 gate" }] as Partial<Thing>[]) expect(mark({ ...open, ...bad }), JSON.stringify(bad)).toBeUndefined();
  });
  test("by a step alone", () => {
    const all: Thing = { ...open, shows: "all", can: "Call them" };
    for (const act of ["done", "gone", "later", "take", "back"] as const) expect(mark(all, act)).not.toBe("all");
    expect(mark({ ...all, choice: { q: "Which?", opts: [{ t: "One" }, { t: "Two" }] } }, "pick")).toBeUndefined();
  });
});

test("a field changed, missing, added or gone with the wrong act is refused, and neither tap passes for the other", () => {
  const p = (t: object, sig = SIG) => actProblem({ t, sig });
  for (const f of Object.keys(ON)) expect(p(Object.fromEntries(Object.entries(ON).filter(([k]) => k !== f))), f).not.toBeNull();
  for (const bad of [{ v: 2 }, { purpose: "heycain-tap" }, { act: "buy" }, { k: "short" }, { nonce: "0" }, { day: "2026-12-01" }, { extra: 1 }]) expect(p({ ...ON, ...bad })).not.toBeNull();
  for (const [act, good, bad] of [["later", { day: "2026-12-01" }, { day: "2026-02-30" }], ["pick", { pick: "none" }, { pick: "4" }], ["undo", { undoes: ON.nonce }, { undoes: "x" }]] as const) {
    expect(p({ ...ON, act, ...good })).toBeNull();
    expect(p({ ...ON, act, ...bad })).not.toBeNull();
    expect(p({ ...ON, act })).not.toBeNull();
    expect(p({ ...ON, act: "done", ...good })).not.toBeNull();
  }
  // A pick may bring the day he named with it, and "none of these" none.
  for (const [pick, day, ok] of [["0", "2026-12-01", true], ["0", "2026-02-30", false], ["none", "2026-12-01", false]] as const) expect(p({ ...ON, act: "pick", pick, day }) === null).toBe(ok);
  expect(p({ ...ON, act: "pick", pick: "0", day: "2026-12-01", extra: 1 })).not.toBeNull();
  expect(p(ON, "x")).not.toBeNull();
  expect(tapProblem({ t: ON, sig: SIG })).not.toBeNull();
});

test("sealed with fixed words and at one length, whatever he tapped", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const device = await deviceIdOf(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const inbox = await ecdh(), box = await ecdh(), thing = EXAMPLES.acts[2].thing as Thing, lengths = new Set<number>();
  for (const on of [{ act: "done" }, { act: "later", day: "2026-12-01" }, { act: "undo", undoes: ON.nonce }] as const) {
    const act = await signAct(pair.privateKey, device, on, thing), said: Said = { about: null, text: ACT_TEXT, act };
    const m = await sealMessage(box, device, await rawOf(inbox.publicKey), said, new Date().toISOString(), act.t.nonce);
    expect(await openMessage(inbox.privateKey, m)).toEqual(said);
    lengths.add(fromBase64(m.ct).length);
  }
  expect([...lengths]).toEqual([ACT_BYTES + 16]);
  const act = { t: ON as Act, sig: SIG };
  expect(saidProblem({ about: null, text: ACT_TEXT, act })).toBeNull();
  for (const bad of [{ about: "Fix the gate" }, { text: "Done: fix the gate" }, { act: { t: ON } }, { tap: act }]) expect(saidProblem({ about: null, text: ACT_TEXT, act, ...bad })).not.toBeNull();
});

test("his words are plain, and the host's say nothing of the thing or the tap", () => {
  for (const w of [...Object.values(ACT_WHY), ...Object.values(ACT_SAID)]) expect(w).toMatch(/^[A-Z][A-Za-z' ,.]+$/);
  for (const w of Object.values(ACT_SAID)) expect(w).not.toMatch(/\b(day|choice|Cain|list|ended|undo)\b/i);
});

test("put off only to a day it will really stay away until: its last day or its choice's, whichever is first, and never a guess", () => {
  const t: Thing = { k: ON.k, t: "Fix the gate", a: "home", who: "me", when: "week" }, [today, soon, far] = ["2026-11-12", "2026-11-16", "2026-11-20"];
  const choice = (safe: string): Thing["choice"] => ({ q: "Which one?", opts: [{ t: "One" }, { t: "Two" }], safe });
  const on = (more: Partial<Thing>, day = soon) => { const a = actSet({ ...t, ...more }, { act: "later", day }, today); return "no" in a ? a.no : asideOn({ ...t, ...more, ...a.set } as Thing, today); };
  for (const [more, want] of [
    [{}, true], [{ by: soon }, true], [{ by: far, choice: choice(soon) }, true], [{ by: "2026-11-15" }, "late"], [{ choice: choice("2026-11-15") }, "decide"], [{ by: far, choice: choice("2026-11-15") }, "decide"],
    [{ by: today }, "due"], [{ by: "2026-11-01" }, "due"], [{ choice: choice(today) }, "due"], [{ by: far, choice: choice("2026-11-01") }, "due"],
    [{ by: "2026-11-01", guess: true }, true], [{ by: "2026-11-15", guess: true }, true], [{ by: "2026-11-15", guess: true, choice: choice("2026-11-15") }, "decide"],
  ] as const) expect([more, on(more)]).toEqual([more, want]);
  const back = (more: Partial<Thing>) => "no" in actSet({ ...t, ...more }, { act: "back" }, today);
  expect([{}, { when: "later", back: today }, { when: "later", back: far, by: today }, { when: "later", back: far }, { when: "parked" }, { end: "done" }].map((m) => back(m as Partial<Thing>))).toEqual([true, true, true, false, false, false]);
  expect([on({}, "2026-11-11"), on({}, "2029-11-12"), on({ by: "2026-11-01" }, "2026-11-11")]).toEqual(["past", "far", "past"]);
});

test("a day named with a pick is neither gone nor too far off", () => {
  const t = { k: "AAAAAAAAAAAAAAAAAAAAAA", t: "Fix the gate", a: "home", who: "me", when: "week", choice: { q: "Which?", opts: [{ t: "Hang it", day: true }, { t: "Buy one" }] } } as Thing;
  const at = (day: string) => actSet(t, { act: "pick", pick: "0", day } as Act, EXAMPLES.today);
  expect([at("2026-11-10"), at("2029-01-01"), at("2026-11-31")]).toEqual([{ no: "past" }, { no: "far" }, { no: "past" }]);
  expect("set" in at(EXAMPLES.today)).toBe(true);
});
