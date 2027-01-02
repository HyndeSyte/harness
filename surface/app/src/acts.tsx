// His taps: the one place the app makes them, sends them and follows them (src/act-keep.ts keeps them, sealed). It runs once,
// beside the list, on this device's own keys. The buttons are there only when the list itself says the App that sent it
// takes taps (`acts`, under the seal): with an older App, a site without them, or a device not added, none are drawn. That rules
// the buttons and what is sent, not what is known: with the list or the inbox gone for a moment, a tap still stands as it did.
//
// A tap is taken only on a thing that may be drawn whole (src/sums.ts, rule 4). Every tap, and every taking back, goes
// through here and names its thing only by key, so that is asked of the thing as it came, at the moment of the tap: no
// button left over from before the lock shut, and no page that forgot to ask, gets past it.
import { useIsFocused } from "expo-router";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { HostInstance } from "react-native";
import type { ActOn } from "../../shared/act";
import type { Life, Thing } from "../../shared/life";
import { todayAt } from "./calendar";
import { ActKeep, type ActDeps, canUndo, type Kept, isOlder, isUnseen, overlaid, type Tapped, type Trouble, undone, webLocks } from "./act-keep";
import { useNow } from "./data";
import { isLocked, lockNow } from "./lock";
import type { Live } from "./sealed-live";
import { useSheet } from "./sheet";
import type { AnswerResult } from "./snapshot";
import type { Cut } from "./life";
import { hidden, isBlind } from "./sums";

const POLL_MS = 5_000; // the board while a tap waits on home's word
const LIST_MS = 15_000; // the list while it is older than what home just did
const HURRY_MS = 10 * 60_000;

/** A press that did nothing, and on which thing. tap: not written down here, so not sent. back: one that waits, and may still go. undo: of
 *  one home has, not written down. missed: any other, as the lock had shut or the thing had moved on. */
export interface Fail { kind: "tap" | "back" | "undo" | "missed"; thing: { k: string } }
export interface Acts {
  on: boolean; // taps are taken: whether a button may be drawn, and whether anything goes
  all: readonly Kept[]; // newest first
  now: number;
  today: string; // by home's clock, as the list is
  fail: readonly Fail[] | null; // one a thing, newest first
  trouble: Trouble; // what can't be read or saved here (src/components/TapTrouble.tsx says it)
  /** Whether a new tap on it has to wait: one is on its way, or the list here is older than the last. */
  held: (k: string) => boolean;
  /** Whether the thing of a tap is short on a page that isn't its own, open or not: no button for it there. */
  short: (r: Kept) => boolean;
  /** Whether nothing of a thing's tap may be said while the lock is shut: it is on health, or its words are held back. */
  shut: (was: Thing) => boolean;
  /** Whether a tap was made on a thing that is whole with the lock shut, and that thing is held back since. */
  went: (r: Kept) => boolean;
  /** A refusal stood where he could see it, by name (`useSeen`). */
  drew: (id: string) => void;
  tap: (on: ActOn, k: string) => Promise<Tapped | "locked">;
  /** Taking back one still here: true, or false when it may have gone, or "stays" when this device couldn't. Else a tap, or
   *  "unsaved" when this device couldn't write that down: nothing went, and what he had done stands. */
  undo: (r: Kept) => Promise<Exclude<Tapped, "full"> | boolean | "stays" | "unsaved" | "locked">;
}
const NONE: readonly Kept[] = [];
const FINE: Trouble = { unread: [], unsaved: [] };
const nothing = () => () => undefined;
const quiet = () => undefined; // a try that failed: what it was for is still kept, and the minute tries it again (a first read too: `look` below)
export const ACTS_OFF: Acts = { on: false, all: NONE, now: 0, today: "", fail: null, trouble: FINE, held: () => true, short: () => true, shut: () => true, went: () => false, drew: () => undefined, tap: async () => "waits", undo: async () => false };
export const ActsContext = createContext<Acts>(ACTS_OFF);
export const useActs = (): Acts => useContext(ActsContext);
const LOOK_MS = 250, STEP = 2;
/** Whether all of `el` stands clear in the window: all the way down, at its left, center and right, what he'd touch there is its own.
 *  So nothing lies over it, a page's top bar neither, and nothing cuts it off. One taller than the room it has never does, so it
 *  keeps being said. Zoomed in with two fingers he sees only a part of the window: the box has to lie inside it. */
function isClear(el: Element): boolean {
  const { left, right, top, bottom } = el.getBoundingClientRect(), mid = (left + right) / 2;
  for (let y = top + 1; ; y = Math.min(y + STEP, bottom - 1)) {
    if (![left + 1, mid, right - 1].every((x) => el.contains(document.elementFromPoint(x, y)))) return false;
    if (y >= bottom - 1) break;
  }
  const part = window.visualViewport;
  return !part || (Math.min(left - part.offsetLeft, top - part.offsetTop) >= -1 && Math.max(right - part.offsetLeft - part.width, bottom - part.offsetTop - part.height) <= 1);
}
/** For what says how `r` stands: give what is returned to the one box that holds its name and the words, as its ref. A refusal counts
 *  as seen only when the whole of that, the name and the words together, stood clear before him at two looks in a row: on the page in
 *  front, with no sheet, no lock's cover and nothing else over it, in a tab he looks at. Decided only here. */
export function useSeen(r: Kept | null | undefined): (el: HostInstance | null) => void {
  const { drew, now } = useActs();
  const { open } = useSheet(), front = useIsFocused() && !open;
  const [el, ref] = useState<HostInstance | null>(null);
  const id = r && front && isUnseen(r, now) ? r.id : "";
  useEffect(() => {
    if (!id || typeof document === "undefined" || !(el instanceof Element)) return;
    const line = el;
    let stood = false;
    const t = setInterval(() => {
      // No touch lands on a toast, so it is asked for by name.
      const clear = visible() && !document.querySelector("#cover, #toast") && isClear(line);
      if (clear && stood) clearInterval(t), drew(id);
      stood = clear;
    }, LOOK_MS);
    return () => clearInterval(t);
  }, [id, el, drew]);
  return ref;
}

export interface ActArgs extends Pick<ActDeps, "ls" | "post"> {
  sender: ActDeps["sender"] | null; // null: this device can't send yet
  inbox: string | undefined;
  answers: readonly AnswerResult[] | undefined;
  board: string | undefined; // when home made the board they are on
  refetch: () => unknown;
  life: Live<Life>; // as it came, with nothing taken out: home checks a digest of the whole thing
}
// Asked of the thing as he sees it: what home has done since the list was made can have taken its mark off.
const isShort = (t: Thing, all: readonly Kept[], body: Life | null | undefined, cut?: Cut) => isBlind(hidden(body ? overlaid([t], all, body)[0] : t, cut));
const whole = (t: Thing, all: readonly Kept[], body: Life | null | undefined) => lockNow() === "open" || (!isLocked(t.a) && !isShort(t, all, body));
const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";

/** One device's taps kept on under another's keys (ActKeep.give). Neither keeper here can send: each only reads and writes. */
export const passOn = (ls: ActDeps["ls"], from: ActDeps["sender"], to: ActDeps["sender"], must: boolean): Promise<(() => void) | null> => {
  const keep = (sender: ActDeps["sender"]) => new ActKeep({ ls, sender, inbox: () => null, post: async () => ({ ok: false, failure: "other" }), list: () => null, now: () => Date.now(), locks: webLocks() });
  return keep(from).give(keep(to), must);
};

export function useActsLive(args: ActArgs): Acts {
  const last = useRef(args);
  last.current = args;
  const may = useRef(false); // whether anything may go
  const { sender, ls, inbox, answers, board, refetch, life } = args;
  const keep = useMemo(() => {
    if (!sender) return null;
    return new ActKeep({
      ls, sender, inbox: () => (may.current ? last.current.inbox ?? null : null), post: (e) => last.current.post(e), list: () => last.current.life.body, now: () => Date.now(),
      locks: webLocks(),
    });
  }, [sender, ls]);
  // Read from the keep of this very render: another device's taps are never drawn, not even once.
  const all = useSyncExternalStore(keep?.hear ?? nothing, () => keep?.list() ?? NONE, () => NONE);
  const trouble = useSyncExternalStore(keep?.hear ?? nothing, () => keep?.trouble() ?? FINE, () => FINE);
  const [now, setNow] = useState(() => Date.now());
  const clock = useNow(); // each minute, and when the page is looked at again
  // How the last press on each thing ended. By its number, an older one changes nothing a newer one said,
  // but what wasn't saved is said in place of a newer one that was only not taken, unless one between them went well (`ok`). No kind: it went well.
  const [ends, setEnds] = useState<Record<string, { n: number; of: ActKeep | null; id?: string; at: number; kind: Fail["kind"] | null; ok: number }>>({});
  const press = useRef(0);
  const note = useCallback((n: number, k: string, kind: Fail["kind"] | null, id?: string) => setEnds((was) => {
    const had = was[k], ok = Math.max(had?.ok ?? 0, kind ? 0 : n), end = { n, of: keep, id, at: Date.now(), kind, ok };
    if (!had || had.n <= n) return { ...was, [k]: end };
    return had.kind !== "missed" ? was : { ...was, [k]: kind && kind !== "missed" && n > ok ? end : { ...had, ok } };
  }), [keep]);
  // One of taking a tap back is said only while that tap still waits, or still stands. What wasn't kept: as long as a refusal.
  // One that wasn't taken: a minute.
  const fail = useMemo(() => {
    const said = Object.entries(ends).sort(([, a], [, b]) => b.n - a.n).flatMap(([k, { of, id, at, kind }]) => {
      const stands = (r: Kept) => r.id === id && r.state === (kind === "back" ? "waiting" : "applied") && !undone(r, all);
      return kind && of === keep && (!id || all.some(stands)) && (kind === "back" || now - at < (kind === "missed" ? 60_000 : HURRY_MS)) ? { kind, thing: { k } } : [];
    });
    return said.length ? said : null;
  }, [ends, keep, all, now]);
  const on = !!keep && !!inbox && life.body?.acts === true;
  may.current = on;

  // Read when it opens and when another tab writes. One that fails is tried again each minute until it doesn't: with nothing
  // read there is nothing due, so nothing else would.
  const read = useRef<ActKeep | null>(null);
  const look = useCallback(() => void keep?.look().then(() => void (read.current = keep), () => void (read.current = null)), [keep]);
  useEffect(() => {
    if (read.current !== keep) look();
  }, [keep, look, clock]);
  useEffect(() => setNow(Date.now()), [all, clock, ends]);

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
    // He may have come back online while the page was frozen, with nothing to hear it.
    const seen = () => visible() && online();
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("storage", look); // another tab's tap
    return () => {
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", seen);
      window.removeEventListener("storage", look);
    };
  }, [keep, look]);

  // Home's word, then the list as it is after it. Each minute too: one that couldn't be written, or that waits on another,
  // gets no newer board to start it.
  useEffect(() => {
    if (!keep || !answers) return;
    void keep.heard(answers, board).then((ended) => (ended ? last.current.life.refresh() : undefined)).catch(quiet);
  }, [keep, answers, board, all, clock]);
  const body = life.body;
  const waits = all.some((r) => r.state === "waiting" && r.sends.length > 0 && now - r.at < HURRY_MS);
  // Until a list has it: one may be newer than the one he tapped on, and still from before home did it.
  const late = (k: string) => !!body?.things.some((t) => t.k === k && isOlder(t, all, body));
  const behind = all.some((r) => r.state === "applied" && now - (r.heard ?? 0) < HURRY_MS && late(r.thing.k));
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
  const ticks = all.some((r) => r.state === "waiting" || now - (r.state === "refused" ? r.shown ?? 0 : r.heard ?? r.at) < HURRY_MS);
  useEffect(() => {
    if (!ticks) return;
    const t = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(t);
  }, [ticks]);

  // The thing as it was drawn with the button he pressed, not as a list that came in that moment has it: an option is known by its
  // place alone. Home says so if it has changed. What may be seen is asked of the newest too.
  const undoing = useRef(new Set<string>());
  const drew = useCallback((id: string) => void keep?.drew(id).catch(quiet), [keep]);
  const tap = useCallback(async (act: ActOn, k: string): Promise<Tapped | "locked"> => {
    const n = ++press.current, of = (b: typeof body) => b?.things.find((t) => t.k === k);
    const thing = of(body), newest = last.current.life.body;
    if (!keep) return "waits";
    const seen = thing && whole(thing, keep.list(), body) && whole(of(newest) ?? thing, keep.list(), newest);
    const got = !thing || !may.current ? "waits" : !seen ? "locked" : await keep.tap(act, thing).catch((): Tapped => "full"); // a store that can't even be read
    if (got === "waits" && keep.taking(act, k)) return got;
    note(n, k, got === "kept" ? null : got === "full" ? "tap" : "missed");
    return got;
  }, [keep, note, body]);
  const undo = useCallback(async (r: Kept): Promise<Exclude<Tapped, "full"> | boolean | "stays" | "unsaved" | "locked"> => {
    if (!keep) return false;
    if (undoing.current.has(r.id)) return "waits";
    undoing.current.add(r.id);
    const n = ++press.current, { k } = r.thing, thing = last.current.life.body?.things.find((t) => t.k === k);
    // Asked now: it may have gone, or ended, since the button was drawn.
    const missed = () => {
      const is = keep.list().find((x) => x.id === r.id);
      if (is?.state === "waiting") note(n, k, "back", r.id);
      else if (!is?.done || !keep.taking({ act: "undo", undoes: is.done }, k)) note(n, k, "missed");
    };
    try {
      const how = may.current && canUndo(r, keep.list(), Date.now());
      if (!how) return missed(), false;
      if (!whole(thing ?? r.thing, keep.list(), last.current.life.body)) return missed(), "locked";
      const got = how === "back" ? await keep.back(r.id).catch(() => "stays" as const) : await keep.undo(r.id, thing).catch((): Tapped => "full");
      if (got === "full") return note(n, k, "undo", r.id), "unsaved";
      if (got === true || got === "kept") note(n, k, null);
      else missed();
      return got;
    } finally {
      undoing.current.delete(r.id);
    }
  }, [keep, note]);
  const today = body ? todayAt(body, clock) : "";
  const held = useCallback((k: string) => {
    if (all.some((r) => r.thing.k === k && r.state === "waiting")) return true;
    const thing = body?.things.find((t) => t.k === k);
    return !body || !thing || isOlder(thing, all, body);
  }, [all, body]);
  // `undo` would refuse it, by this same rule, or it is here, and its own page has the Undo.
  const short = useCallback((r: Kept) => {
    const t = body?.things.find((x) => x.k === r.thing.k);
    return !whole(t ?? r.thing, all, body) || (!!t && isShort(t, all, body, lockNow() === "open" ? "open" : "shut"));
  }, [all, body]);
  const shut = useCallback((was: Thing) => {
    const t = body?.things.find((x) => x.k === was.k) ?? was;
    return isLocked(was.a) || isLocked(t.a) || isBlind(hidden(was)) || isShort(t, all, body);
  }, [all, body]);
  const went = useCallback((r: Kept) => {
    const t = body?.things.find((x) => x.k === r.thing.k) ?? r.thing;
    return !isBlind(hidden(r.thing)) && !isLocked(r.thing.a) && !isLocked(t.a) && isShort(t, all, body);
  }, [all, body]);
  return useMemo(() => ({ on, all, now, today, fail, trouble, held, short, shut, went, drew, tap, undo }), [on, all, now, today, fail, trouble, held, short, shut, went, drew, tap, undo]);
}
