// Dev only: a made-up App that takes his taps on the sample list. It opens the same sealed message a real one gets, waits a
// moment, does what the shared rules say, and answers. Nothing is sent or written anywhere. Never in the production build
// (metro.config.js).
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Envelope } from "../../../shared/answer";
import { ACT_SAID, actSet, type SignedAct } from "../../../shared/act";
import type { Life, Thing } from "../../../shared/life";
import { makeBoxPair, openMessage, rawOf } from "../../../shared/talk";
import { type ActDeps, changed } from "../act-keep";
import { ActsContext, useActsLive } from "../acts";
import { useSample } from "../life-now";
import type { AnswerResult } from "../snapshot";

const KEPT = "surface-dev-fixture-v4-acts"; // carries the sample's mark, so a build that held this file would be caught
let made = "";
const now = new Map<string, Thing>(), was = new Map<string, Thing>();
const hearing = new Set<() => void>();
const hear = (f: () => void) => (hearing.add(f), () => void hearing.delete(f));
type Done = (life: Life) => Life;
const over: Done = (life) => ({ ...life, acts: true, made: made > life.made ? made : life.made, things: life.things.map((t) => now.get(t.k) ?? t) });
let done: Done = over;
export const useSampleDone = (): Done => useSyncExternalStore(hear, () => done, () => done);

function take(life: Life, { t }: SignedAct): AnswerResult["why"] {
  const thing = life.things.find((x) => x.k === t.k), day = new Date().toISOString().slice(0, 10);
  if (!thing) return ACT_SAID.gone;
  if (t.act === "undo") {
    const old = was.get(t.undoes ?? "");
    if (!old) return ACT_SAID.not;
    now.set(t.k, old);
  } else {
    if ("no" in actSet(thing, t, day)) return ACT_SAID.not;
    was.set(t.nonce, thing);
    if (t.act === "pick") now.set(t.k, changed(thing, { act: "pick", pick: t.pick ?? "none", day: t.day }, day));
    else if (t.act === "later") now.set(t.k, changed(thing, { act: "later", day: t.day ?? "" }, day));
    else now.set(t.k, changed(thing, { act: t.act }, day));
  }
  made = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  done = (l) => over(l);
  hearing.forEach((f) => f());
  return null;
}

function memory(): Storage {
  const m = new Map<string, string>([[KEPT, ""]]);
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), key: (i) => [...m.keys()][i] ?? null, clear: () => m.clear(), get length() { return m.size; } };
}

export function SampleActs({ children }: { children: ReactNode }) {
  const life = useSample();
  const [ls] = useState(memory);
  const [keys, setKeys] = useState<{ sender: ActDeps["sender"]; home: CryptoKey; inbox: string } | null>(null);
  const [answers, setAnswers] = useState<readonly AnswerResult[]>([]);
  useEffect(() => {
    void (async () => {
      const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
      const home = await makeBoxPair();
      setKeys({ sender: { id: "d".repeat(16), key: privateKey, box: await makeBoxPair() }, home: home.privateKey, inbox: await rawOf(home.publicKey) });
    })();
    // What was done goes with the page it was done on.
    return () => (now.clear(), was.clear());
  }, []);
  const post = useMemo(() => async (e: Envelope) => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return { ok: false as const, failure: "offline" };
    if (e.kind === "message" && keys) {
      const { message } = e;
      setTimeout(async () => {
        const said = await openMessage(keys.home, message);
        const why = said?.act ? take(over(life.body!), said.act) : ACT_SAID.not;
        setAnswers((a) => [...a, { nonce: message.nonce, state: why === null ? "applied" : "refused", why }]);
      }, 1500);
    }
    return { ok: true as const };
  }, [keys, life.body]);
  const board = useMemo(() => new Date().toISOString(), [answers]);
  const acts = useActsLive({ sender: keys?.sender ?? null, ls, inbox: keys?.inbox, answers, board, post, refetch: () => undefined, life });
  return <ActsContext.Provider value={acts}>{children}</ActsContext.Provider>;
}
