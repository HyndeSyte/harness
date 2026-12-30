// His taps: the one place the app makes them, sends them and follows them (src/act-keep.ts keeps them, sealed). It runs once,
// beside the list, on this device's own keys. The buttons are there only when the list itself says the App that sent it
// takes taps (`acts`, under the seal): with an older App, a site without them, or a device not added, none are drawn.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ActOn } from "../../shared/act";
import type { Life } from "../../shared/life";
import { todayAt } from "./calendar";
import { ActKeep, type ActDeps, canUndo, type Kept, isOlder, type Tapped } from "./act-keep";
import type { Live } from "./sealed-live";
import type { AnswerResult } from "./snapshot";

const POLL_MS = 5_000; // the board while a tap waits on home's word
const LIST_MS = 15_000; // the list while it is older than what home just did
const HURRY_MS = 10 * 60_000;

export interface Acts {
  on: boolean;
  all: readonly Kept[]; // newest first
  now: number;
  today: string; // by home's clock, as the list is
  full: string | null; // the thing whose tap this device couldn't keep, so it wasn't sent
  /** Whether a new tap on it has to wait: one is on its way, or the list here is older than the last. */
  held: (k: string) => boolean;
  tap: (on: ActOn, k: string) => Promise<Tapped>;
  undo: (r: Kept) => Promise<Tapped | boolean>;
}
const NONE: readonly Kept[] = [];
export const ACTS_OFF: Acts = { on: false, all: NONE, now: 0, today: "", full: null, held: () => true, tap: async () => "waits", undo: async () => false };
export const ActsContext = createContext<Acts>(ACTS_OFF);
export const useActs = (): Acts => useContext(ActsContext);

export interface ActArgs extends Pick<ActDeps, "ls" | "post"> {
  sender: ActDeps["sender"] | null; // null: this device can't send yet
  inbox: string | undefined;
  answers: readonly AnswerResult[] | undefined;
  refetch: () => unknown;
  life: Live<Life>; // as it came, with nothing taken out: home checks a digest of the whole thing
}
const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";

export function useActsLive(args: ActArgs): Acts {
  const last = useRef(args);
  last.current = args;
  const { sender, ls, inbox, answers, refetch, life } = args;
  const keep = useMemo(() => {
    if (!sender) return null;
    const locks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
    return new ActKeep({
      ls, sender, inbox: () => last.current.inbox ?? null, post: (e) => last.current.post(e), list: () => last.current.life.body, now: () => Date.now(),
      ...(locks ? { locks: { request: (name, run) => locks.request(name, run) as ReturnType<typeof run> } } : null),
    });
  }, [sender, ls]);
  const [all, setAll] = useState<readonly Kept[]>(NONE);
  const [now, setNow] = useState(() => Date.now());
  const [full, setFull] = useState<string | null>(null);
  const on = !!keep && !!inbox && life.body?.acts === true;

  useEffect(() => {
    if (!keep) return setAll(NONE);
    const stop = keep.hear(() => {
      setNow(Date.now());
      setAll(keep.list());
    });
    void keep.look();
    return stop;
  }, [keep]);

  // What is due goes, now or at its time. A page opened again picks up what the last one left.
  useEffect(() => {
    if (!keep || !on) return;
    const due = keep.due();
    if (due === null) return;
    const t = setTimeout(() => void keep.work(), Math.max(0, due - Date.now()));
    return () => clearTimeout(t);
  }, [keep, on, all]);
  useEffect(() => {
    if (!keep || !on || typeof window === "undefined" || !window.addEventListener) return;
    const online = () => void keep.work(true), other = () => void keep.look();
    window.addEventListener("online", online);
    window.addEventListener("storage", other); // another tab's tap
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("storage", other);
    };
  }, [keep, on]);

  // Home's word, then the list as it is after it.
  useEffect(() => {
    if (!keep || !answers) return;
    void keep.heard(answers).then((ended) => {
      if (ended) void last.current.life.refresh();
    });
  }, [keep, answers, all]);
  const made = life.body?.made;
  const waits = on && all.some((r) => r.state === "waiting" && r.sends.length > 0 && now - r.at < HURRY_MS);
  const behind = on && !!made && all.some((r) => r.state === "applied" && !!r.made && made <= r.made && now - (r.heard ?? 0) < HURRY_MS);
  useEffect(() => {
    if (!waits) return;
    const t = setInterval(() => void (visible() && refetch()), POLL_MS);
    return () => clearInterval(t);
  }, [waits, refetch]);
  useEffect(() => {
    if (!behind) return;
    const t = setInterval(() => void (visible() && last.current.life.refresh()), LIST_MS);
    return () => clearInterval(t);
  }, [behind]);
  // The lines turn by themselves: "Sending" to "still trying", and a line that has been up long enough goes.
  const ticks = all.some((r) => now - (r.heard ?? r.at) < HURRY_MS || r.state === "waiting");
  useEffect(() => {
    if (!ticks) return;
    const t = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(t);
  }, [ticks]);

  const tap = useCallback(async (act: ActOn, k: string): Promise<Tapped> => {
    const thing = last.current.life.body?.things.find((t) => t.k === k);
    if (!keep || !thing) return "waits";
    const got = await keep.tap(act, thing);
    setFull(got === "full" ? k : null);
    return got;
  }, [keep]);
  const undo = useCallback(async (r: Kept) => {
    if (!keep) return false;
    const how = canUndo(r, keep.list(), Date.now());
    if (how === "back") return keep.back(r.id);
    return how === "undo" ? keep.undo(r.id, last.current.life.body?.things.find((t) => t.k === r.thing.k)) : false;
  }, [keep]);
  const body = life.body;
  const today = body ? todayAt(body, new Date(now)) : "";
  const held = useCallback((k: string) => {
    if (all.some((r) => r.thing.k === k && r.state === "waiting")) return true;
    const thing = body?.things.find((t) => t.k === k);
    return !body || !thing || isOlder(thing, all, body, now);
  }, [all, body, now]);
  return useMemo(() => ({ on, all: on ? all : NONE, now, today, full, held, tap, undo }), [on, all, now, today, full, held, tap, undo]);
}
