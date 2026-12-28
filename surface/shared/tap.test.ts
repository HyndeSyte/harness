// A signed tap (tap.ts), against the examples the calendar App is tested with too (tests/test_site_taps.py).
import { expect, test } from "bun:test";
import EXAMPLES from "../../tests/fixtures/site-taps.json";
import WORDS from "../../tests/fixtures/site-tap-words.json";
import { deviceIdOf, verifyDeviceSig } from "./answer";
import { canonical, fromBase64 } from "./canonical";
import { shownOf, signTap, TAP_WORDS, tapProblem, tapSettled } from "./tap";

const bytes = (t: unknown) => new TextEncoder().encode(canonical(t));

test("the shared examples: the digest of the strings shown, and a signature over the canonical bytes", async () => {
  for (const x of EXAMPLES.taps) {
    // Written as code units, since a file can't hold half of a broken character as text.
    const strings = x.strings.map((s) => String.fromCharCode(...s));
    expect(await shownOf(strings)).toBe(x.tap.shown);
    expect(tapProblem({ t: x.tap, sig: x.sig })).toBeNull();
    expect(await deviceIdOf(fromBase64(EXAMPLES.key))).toBe(x.tap.device);
    expect(await verifyDeviceSig(fromBase64(EXAMPLES.key), bytes(x.tap), x.sig)).toBe(true);
    expect(await verifyDeviceSig(fromBase64(EXAMPLES.key), bytes({ ...x.tap, answer: "no" }), x.sig)).toBe(false);
  }
});

test("a tap signed here is whole, and one with a field changed, missing or added is refused", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const on = { kind: "invitation", id: "abc", answer: "yes" };
  const s = await signTap(pair.privateKey, await deviceIdOf(raw), on, ["Team dinner", "one"], new Date("2026-11-11T15:00:00Z"));
  expect(tapProblem(s)).toBeNull();
  expect(s.t).toMatchObject({ ...on, at: "2026-11-11T15:00:00.000Z", shown: await shownOf(["Team dinner", "one"]) });
  expect(await verifyDeviceSig(raw, bytes(s.t), s.sig)).toBe(true);
  expect((await signTap(pair.privateKey, s.t.device, on, [])).t.nonce).not.toBe(s.t.nonce);
  for (const [k, v] of Object.entries({ v: 2, purpose: "heycain-message", device: "x", at: "2026-11-11", nonce: "1", kind: "Kind", id: "a b", answer: "", shown: "00" })) {
    expect(tapProblem({ ...s, t: { ...s.t, [k]: v } })).not.toBeNull();
    const { [k as "id"]: _, ...without } = s.t;
    expect(tapProblem({ ...s, t: without })).not.toBeNull();
  }
  for (const bad of [null, s.t, { t: s.t }, { ...s, extra: 1 }, { ...s, sig: "no" }, { ...s, t: { ...s.t, extra: 1 } }]) expect(tapProblem(bad)).not.toBeNull();
});

test("the words a tap ends with are the shared list, and a refusal ends it only with words for him", () => {
  expect(TAP_WORDS as unknown).toEqual(WORDS);
  for (const w of WORDS.took) expect(tapSettled(w, undefined)).toBe(true);
  for (const w of WORDS.not) expect([tapSettled(w, "Why."), tapSettled(w, ""), tapSettled(w, undefined)]).toEqual([true, false, false]);
  for (const w of ["unread", "stale", "claimed", undefined]) expect(tapSettled(w, "Why.")).toBe(false);
});
