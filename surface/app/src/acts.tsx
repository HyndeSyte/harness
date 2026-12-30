// His taps: the one place the app makes them, sends them and follows them (src/act-keep.ts keeps them, sealed). It runs once,
// beside the list, on this device's own keys. The buttons are there only when the list itself says the App that sent it
// takes taps (`acts`, under the seal): with an older App, a site without them, or a device not added, none are drawn.
//
// A tap is taken only on a thing that may be drawn whole (src/sums.ts, rule 4). Every tap, and every taking back, goes
// through here and names its thing only by key, so that is asked of the thing as it came, at the moment of the tap: no
// button left over from before the lock shut, and no page that forgot to ask, gets past it.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ActOn } from "../../shared/act";
import type { Life, Thing } from "../../shared/life";
import { todayAt } from "./calendar";
import { ActKeep, type ActDeps, canUndo, type Kept, isOlder, overlaid, type Tapped, type Trouble } from "./act-keep";
import { useNow } from "./data";
import { isLocked, lockNow } from "./lock";
import type { Live } from "./sealed-live";
import type { AnswerResult } from "./snapshot";
import { hidden, isBlind } from "./sums";

const POLL_MS = 5_000; // the board while a tap waits on home's word
const LIST_MS = 15_000; // the list while it is older than what home just did
const HURRY_MS = 10 * 60_000;

export interface Acts {
  on: boolean;
  all: readonly Kept[]; // newest first
  now: number;
  today: string; // by home's clock, as the list is
  full: string | null; // the thing whose tap this device couldn't keep, so it wasn't sent
  stays: boolean; // of `full`: it was a take-back, so the tap it was for still waits and may go
  trouble: Trouble; // what can't be read or saved here (src/components/TapTrouble.tsx says it)
  /** Whether a new tap on it has to wait: one is on its way, or the list here is older than the last. */
  held: (k: string) => boolean;
  /** Whether the thing of a tap is short on a page that isn't its own, open or not: no button for it there. */
  short: (r: Kept) => boolean;
  tap: (on: ActOn, k: string) => Promise<Tapped | "locked">;
  /** Taking back one still here: true, or false when it may have gone, or "stays" when this device couldn't. Else a tap. */
  undo: (r: Kept) => Promise<Tapped | boolean | "stays" | "locked">;
}
const NONE: readonly Kept[] = [];
const FINE: Trouble = { unread: [], unsaved: false };
const nothing = () => () => undefined;
const quiet = () => undefined; // a try that failed: what it was for is still kept, and the minute tries it again (a first read too: `look` below)
export const ACTS_OFF: Acts = { on: false, all: NONE, now: 0, today: "", full: null, stays: false, trouble: FINE, held: () => true, short: () => true, tap: async () => "waits", undo: async () => false };
export const ActsContext = createContext<Acts>(ACTS_OFF);
export const useActs = (): Acts => useContext(ActsContext);

export interface ActArgs extends Pick<ActDeps, "ls" | "post"> {
  sender: ActDeps["sender"] | null; // null: this device can't send yet
  inbox: string | undefined;
  answers: readonly AnswerResult[] | undefined;
  refetch: () => unknown;
  life: Live<Life>; // as it came, with nothing taken out: home checks a digest of the whole thing
}
// Asked of the thing as he sees it: what home has done since the list was made can have taken its mark off.
const isShort = (t: Thing, all: readonly Kept[], body: Life | null | undefined) => isBlind(hidden(body ? overlaid([t], all, body.made, todayAt(body, new Date()))[0] : t));
const whole = (t: Thing, all: readonly Kept[], body: Life | null | undefined) => lockNow() === "open" || (!isLocked(t.a) && !isShort(t, all, body));
const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";

export function useActsLive(args: ActArgs): Acts {
  const last = useRef(args);
  last.current = args;
  const may = useRef(false); // whether anything may go
  const { sender, ls, inbox, answers, refetch, life } = args;
  const keep = useMemo(() => {
    if (!sender) return null;
    const locks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
    return new ActKeep({
      ls, sender, inbox: () => (may.current ? last.current.inbox ?? null : null), post: (e) => last.current.post(e), list: () => last.current.life.body, now: () => Date.now(),
      ...(locks ? { locks: { request: (name, run) => locks.request(name, run) as ReturnType<typeof run> } } : null),
    });
  }, [sender, ls]);
  // Read from the keep of this very render: another device's taps are never drawn, not even once.
  const all = useSyncExternalStore(keep?.hear ?? nothing, () => keep?.list() ?? NONE, () => NONE);
  const trouble = useSyncExternalStore(keep?.hear ?? nothing, () => keep?.trouble() ?? FINE, () => FINE);
  const [now, setNow] = useState(() => Date.now());
  const clock = useNow(); // each minute, and when the page is looked at again
  const [unkept, setUnkept] = useState<{ of: ActKeep; k: string; back?: string } | null>(null);
  // A take-back that failed is said only while its tap still waits.
  const lost = unkept && unkept.of === keep && (!unkept.back || all.some((r) => r.id === unkept.back && r.state === "waiting")) ? unkept : null;
  const full = lost && lost.k, stays = !!lost?.back;
  const on = !!keep && !!inbox && life.body?.acts === true;
  may.current = on;

  // Read when it opens and when another tab writes. One that fails is tried again each minute until it doesn't: with nothing
  // read there is nothing due, so nothing else would.
  const read = useRef<ActKeep | null>(null);
  const look = useCallback(() => void keep?.look().then(() => void (read.current = keep), () => void (read.current = null)), [keep]);
  useEffect(() => {
    if (read.current !== keep) look();
  }, [keep, look, clock]);
  useEffect(() => setNow(Date.now()), [all, clock]);

  // What is due goes, now or at its time. A page opened again picks up what the last one left. With taps off nothing goes,
  // but one that waited too long still ends.
  useEffect(() => {
    if (!keep) return;
    const due = keep.due();
    if (due === null) return;
    const t = setTimeout(() => void keep.work().catch(quiet), Math.max(0, due - Date.now()));
    return () => clearTimeout(t);
  }, [keep, on, all, clock]);
  useEffect(() => {
    if (!keep || typeof window === "undefined" || !window.addEventListener) return;
    const online = () => void keep.work(true).catch(quiet);
    window.addEventListener("online", online);
    window.addEventListener("storage", look); // another tab's tap
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("storage", look);
    };
  }, [keep, look]);

  // Home's word, then the list as it is after it. Each minute too: one that couldn't be written, or that waits on another,
  // gets no newer board to start it.
  useEffect(() => {
    if (!keep || !answers) return;
    void keep.heard(answers).then((ended) => (ended ? last.current.life.refresh() : undefined)).catch(quiet);
  }, [keep, answers, all, clock]);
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

  const tap = useCallback(async (act: ActOn, k: string): Promise<Tapped | "locked"> => {
    const thing = last.current.life.body?.things.find((t) => t.k === k);
    if (!keep || !thing) return "waits";
    if (!whole(thing, keep.list(), last.current.life.body)) return "locked";
    const got = await keep.tap(act, thing).catch((): Tapped => "full"); // a store that can't even be read
    setUnkept(got === "full" ? { of: keep, k } : null);
    return got;
  }, [keep]);
  const undo = useCallback(async (r: Kept): Promise<Tapped | boolean | "stays" | "locked"> => {
    if (!keep) return false;
    const how = canUndo(r, keep.list(), Date.now());
    if (!how) return false;
    const { k } = r.thing, thing = last.current.life.body?.things.find((t) => t.k === k);
    if (!whole(thing ?? r.thing, keep.list(), last.current.life.body)) return "locked";
    const got = how === "back" ? await keep.back(r.id).catch(() => "stays" as const) : await keep.undo(r.id, thing).catch((): Tapped => "full");
    setUnkept(got === "full" ? { of: keep, k } : got === "stays" ? { of: keep, k, back: r.id } : null);
    return got;
  }, [keep]);
  const body = life.body;
  const today = body ? todayAt(body, clock) : "";
  const held = useCallback((k: string) => {
    if (all.some((r) => r.thing.k === k && r.state === "waiting")) return true;
    const thing = body?.things.find((t) => t.k === k);
    return !body || !thing || isOlder(thing, all, body, clock.getTime());
  }, [all, body, clock]);
  const short = useCallback((r: Kept) => isShort(body?.things.find((t) => t.k === r.thing.k) ?? r.thing, all, body), [all, body]);
  return useMemo(() => ({ on, all: on ? all : NONE, now, today, full, stays, trouble, held, short, tap, undo }), [on, all, now, today, full, stays, trouble, held, short, tap, undo]);
}
