// Talking to Cain on the site (the talk-on-site spec, Cain 0.29.0), held once for the whole app beside answering
// (src/answering.tsx runs it with this device's keys and the board): the messages this device sent (one outbox
// record each, src/outbox.ts), the thread opened with this device's box key, the box note, and reading the
// snapshot every few seconds while the Talk sheet is open or a message waits on an answer. The Talk sheet reads
// it with useTalking.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { openEntry, rawOf, saidProblem, type Offer, type Talk } from "../../shared/talk";
import { signTap, type SignedTap } from "../../shared/tap";
import type { AnswerResult } from "../../shared/v6";
import { ANSWERS_PATH, newNonce, postEnvelope, type Failure, type Posted } from "./answers";
import type { Phase } from "./answering";
import {
  aboutOf, againNonce, arrivedNonces, BOX_EVERY_MS, BOX_NOTE_KEY, hurryTalk, linesOf, TALK_READ_MS, tapOut,
  type Line, type Sent,
} from "./conversation";
import type { StoredDevice } from "./device";
import { dropOut, OUT_PREFIX, putOut, readOut } from "./outbox";
import { boxConfirmed, type BoxNote, type Opening } from "./send-rule";
import { boxEnvelope, messageEnvelope, type Sender } from "./talk";

// What Send does here. Only a snapshot with no talk (a Pi not updated yet), or a browser that can't hold the keys
// at all (no provider), copies and opens Discord as before (copy). Everywhere else Send never falls back on its
// own: his words stay in the box, the sheet says why sealed sending isn't available yet, and Open Discord
// instead is a separate tap.
// - loading: this device's keys are still being read;
// - setup: the conversation is here but this device isn't added yet (Send offers set-up);
// - nobox: this device couldn't make or keep its box key;
// - registering: there is a conversation and home hasn't confirmed this device's current box key yet (the box note,
//   box says where it is);
// - ready: Send seals and sends from here.
export type TalkMode = "copy" | "loading" | "setup" | "nobox" | "registering" | "ready";

// Where the box note stands while home hasn't confirmed this device's box key: on its way; its post failed (tried
// again by itself after retryMs); in home's queue; or refused by home (tried again within the hour).
export type BoxState = { kind: "sending" } | { kind: "failed"; failure: Failure | "unconfirmed"; retryMs: number } | { kind: "queued" } | { kind: "refused"; why: string };

// What a tap on Send or Send again did. ok: its outbox record was written and it is on its way. Not ok: nothing
// was sent (busy: a send or a Send again is still in flight; unsaved: its outbox record couldn't be written, told
// says so, and a message is never posted without a saved copy).
export type SendOutcome = { ok: true } | { ok: false; why: "busy" | "unavailable" | "invalid" | "gone" } | { ok: false; why: "unsaved"; told: string };

export interface Talking {
  mode: TalkMode;
  box: BoxState | null;
  // A send or a Send again is in flight: Send waits.
  busy: boolean;
  lines: Line[];
  send: (about: string | null, text: string) => SendOutcome;
  // His answer to a thing his talk offers: this device signs the offer's id, the answer and the very strings shown, and
  // it goes as a message saying the answer's label.
  tap: (offer: Offer, answer: string) => Promise<SendOutcome>;
  // Sends a kept message again: under the same id unless home refused it (conversation.ts againNonce).
  again: (nonce: string) => SendOutcome;
  // The Talk sheet is open while the returned function hasn't been called: the snapshot is read every few seconds.
  watch: () => () => void;
}

const noop = () => {};
const off = (): SendOutcome => ({ ok: false, why: "unavailable" });
export const TALKING_OFF: Talking = { mode: "copy", box: null, busy: false, lines: [], send: off, tap: async () => off(), again: off, watch: () => noop };
export const TalkingContext = createContext<Talking>(TALKING_OFF);
export const useTalking = () => useContext(TalkingContext);

// A post with no answer this long is not confirmed yet (it may have reached home).
export const TALK_POST_MS = 30_000;
// The box note's post is tried again after 15 s, 30 s, 1, 2, 4 and 8 minutes, then every 10 minutes.
export const boxRetryMs = (tries: number) => Math.min(15_000 * 2 ** tries, 10 * 60_000);
// The waits as the hook reads them (tests shorten them).
export const TALK_TIMING = { postMs: TALK_POST_MS, retryMs: boxRetryMs };

// A post's outcome: home's queue took it, it was refused (a definite answer that it didn't go), or no answer came
// (the network failed after the request may have gone, or none within TALK_POST_MS): unconfirmed.
type Outcome = Posted;
export function postTimed(post: typeof postEnvelope, e: Parameters<typeof postEnvelope>[1], ms = TALK_TIMING.postMs): Promise<Outcome> {
  const lost: Outcome = { ok: false, failure: "unconfirmed" };
  return new Promise((resolve) => {
    let t: ReturnType<typeof setTimeout>;
    const start = () => (clearTimeout(t), (t = setTimeout(() => resolve(lost), ms))); // again as the post itself goes
    start();
    post(ANSWERS_PATH, e, undefined, start).then(
      (p) => {
        clearTimeout(t);
        resolve(p);
      },
      () => {
        clearTimeout(t);
        resolve(lost);
      },
    );
  });
}

export interface TalkingDeps {
  ls: Storage | null;
  device: StoredDevice | null;
  phase: Phase;
  talk: Talk | undefined;
  results: readonly AnswerResult[] | undefined;
  refetch: () => unknown;
  now: Date;
  post?: typeof postEnvelope;
}

const getItem = (ls: Storage | null, k: string) => {
  try {
    return ls?.getItem(k) ?? null;
  } catch {
    return null;
  }
};
const setItem = (ls: Storage | null, k: string, v: string) => {
  try {
    ls?.setItem(k, v);
  } catch {}
};

// The kept box note (send-rule.ts BoxNote). Anything else under BOX_NOTE_KEY is no note (no site that talks was
// deployed before this record).
export function readNote(ls: Storage | null): BoxNote | null {
  const raw = getItem(ls, BOX_NOTE_KEY);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as BoxNote;
    return v && typeof v.at === "string" && !Number.isNaN(Date.parse(v.at)) && typeof v.nonce === "string" && typeof v.key === "string" ? { at: v.at, nonce: v.nonce, key: v.key } : null;
  } catch {
    return null;
  }
}

// The note that counts for this box key: of the one kept in localStorage and the one this page holds in memory
// (kept even when localStorage couldn't save it), the newest that carried this key. A note for another key is
// stale; none means no queue took a note for this key yet.
export function noteFor(key: string, ...notes: (BoxNote | null)[]): BoxNote | null {
  let best: BoxNote | null = null;
  for (const n of notes) if (n && n.key === key && (!best || Date.parse(n.at) > Date.parse(best.at))) best = n;
  return best;
}

export function useTalkingLive({ ls, device, phase, talk, results, refetch, now, post = postEnvelope }: TalkingDeps): Talking {
  const [sends, setSends] = useState<Sent[]>(() => readOut(ls, new Date()));
  const sendsRef = useRef(sends);
  const apply = useCallback((next: Sent[]) => {
    sendsRef.current = next;
    setSends(next);
  }, []);
  const [opened, setOpened] = useState<Opening[]>([]);
  const openedRef = useRef(opened);
  openedRef.current = opened;
  const signing = useRef(new Set<string>());   // the offers a tap is being signed for, taken before the first await
  const [watching, setWatching] = useState(0);
  // The nonces whose post is in flight: a second tap waits for them.
  const flying = useRef(new Set<string>());
  const [busy, setBusy] = useState(false);
  const resultsRef = useRef(results);
  resultsRef.current = results;

  // Another tab's messages: its outbox records show here as they are written.
  useEffect(() => {
    if (typeof window === "undefined" || !ls) return;
    const on = (e: StorageEvent) => {
      if (e.key !== null && !e.key.startsWith(OUT_PREFIX)) return;
      const mine = new Map(sendsRef.current.filter((s) => flying.current.has(s.nonce)).map((s) => [s.nonce, s]));
      const read = readOut(ls, new Date()).map((s) => mine.get(s.nonce) ?? s);
      apply([...read, ...[...mine.values()].filter((s) => !read.some((r) => r.nonce === s.nonce))]);
    };
    window.addEventListener("storage", on);
    return () => window.removeEventListener("storage", on);
  }, [ls, apply]);

  const sender: Sender | null = device?.box ? { id: device.id, pair: device.pair, box: device.box } : null;

  // This device's box key, as home would have it.
  const [boxRaw, setBoxRaw] = useState<string | null>(null);
  const boxPub = device?.box?.publicKey;
  useEffect(() => {
    setBoxRaw(null);
    if (!boxPub) return;
    let live = true;
    rawOf(boxPub).then(
      (r) => live && setBoxRaw(r),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [boxPub]);

  // Each entry opened with this device's box key, again whenever the thread or the key changes.
  const box = device?.box?.privateKey;
  const id = device?.id;
  useEffect(() => {
    if (!talk || !box || !id) {
      setOpened([]);
      return;
    }
    let live = true;
    void Promise.all(talk.thread.map(async (e) => ({ id: e.id, at: e.at, open: await openEntry(box, talk.inbox, id, e) }))).then((list) => {
      if (live) setOpened(list);
    });
    return () => {
      live = false;
    };
  }, [talk, box, id]);

  // The box note home's queue last took for this device's current box key: the kept one, read again on every
  // render (another tab may have sent one), or this page's own when that is newer or localStorage kept nothing.
  const pageNote = useRef<BoxNote | null>(null);
  const note = boxRaw ? noteFor(boxRaw, readNote(ls), pageNote.current) : null;
  const newestEntry = talk?.thread[talk.thread.length - 1];
  const newest = newestEntry ? opened.find((o) => o.id === newestEntry.id) : null;
  // While a new newest entry is still being opened, what was known stands (no flash of loading).
  const known = useRef<{ key: string; confirmed: boolean } | null>(null);
  const read = boxRaw ? boxConfirmed(newest, newestEntry?.at ?? null, note, boxRaw, results) : false;
  const confirmed = read ?? (boxRaw && known.current?.key === boxRaw ? known.current.confirmed : null);
  if (boxRaw && read !== null) known.current = { key: boxRaw, confirmed: read };

  const mode: TalkMode = !talk
    ? "copy"
    : phase === "off"
      ? "copy"
      : phase === "loading"
        ? "loading"
        : phase !== "ready"
          ? "setup"
          : !sender
            ? "nobox"
            : !boxRaw || confirmed === null
              ? "loading"
              : confirmed
                ? "ready"
                : "registering";
  // A tap reads these from here: already in memory, nothing awaited before the seal starts.
  const senderRef = useRef(sender);
  senderRef.current = sender;
  const talkRef = useRef(talk);
  talkRef.current = talk;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  // A message home accepted (its entry is in the thread, or a signed "applied" result) is delivered, and stays so
  // once the thread has moved past it.
  useEffect(() => {
    const arrived = arrivedNonces(opened);
    for (const r of results ?? []) if (r.state === "applied") arrived.add(r.nonce);
    const hit = new Set(sendsRef.current.filter((s) => s.state !== "delivered" && arrived.has(s.nonce)).map((s) => s.nonce));
    if (!hit.size) return;
    apply(
      sendsRef.current.map((s) => {
        if (!hit.has(s.nonce)) return s;
        const next: Sent = { ...s, state: "delivered", failure: undefined, unconfirmed: undefined };
        putOut(ls, next);
        return next;
      }),
    );
  }, [opened, results, sends, ls, apply]);

  const settle = useCallback(
    (nonce: string, p: Outcome) => {
      apply(
        sendsRef.current.map((s) => {
          if (s.nonce !== nonce || s.state === "delivered") return s;
          const next: Sent = p.ok
            ? { ...s, state: "sent", failure: undefined, unconfirmed: undefined }
            : p.failure === "unconfirmed"
              ? { ...s, state: "sent", failure: undefined, unconfirmed: true }
              : { ...s, state: "failed", failure: p.failure, unconfirmed: undefined };
          putOut(ls, next);
          return next;
        }),
      );
      if (p.ok || p.failure === "unconfirmed") void refetch();
    },
    [ls, apply, refetch],
  );

  const fly = useCallback(
    (d: Sender, inbox: string, s: Sent, at: Date) => {
      flying.current.add(s.nonce);
      setBusy(true);
      void messageEnvelope(d, inbox, { about: s.about, text: s.text, ...(s.tap ? { tap: s.tap } : {}) }, at, s.nonce)
        .then((e) => postTimed(post, e))
        .catch((): Outcome => ({ ok: false, failure: "other" }))
        .then((p) => {
          flying.current.delete(s.nonce);
          setBusy(flying.current.size > 0);
          settle(s.nonce, p);
        });
    },
    [post, settle],
  );

  const send = useCallback(
    (about: string | null, text: string, tap?: SignedTap): SendOutcome => {
      const d = senderRef.current;
      const t = talkRef.current;
      if (modeRef.current !== "ready" || !d || !t) return { ok: false, why: "unavailable" };
      if (flying.current.size) return { ok: false, why: "busy" };
      const said = { about: aboutOf(about), text: text.trim() };
      if (saidProblem(said) !== null) return { ok: false, why: "invalid" };
      const at = new Date();
      const s: Sent = { nonce: newNonce(), about: said.about, text: said.text, sent: at.toISOString(), state: "sending", ...(tap ? { tap } : {}) };
      // No post without a saved copy: when the record can't be written, nothing goes and his words stay.
      const kept = putOut(ls, s);
      if (!kept.kept) return { ok: false, why: "unsaved", told: kept.told };
      apply([s, ...sendsRef.current]);
      fly(d, t.inbox, s, at);
      return { ok: true };
    },
    [ls, apply, fly],
  );

  const tap = useCallback(
    async (offer: Offer, answer: string): Promise<SendOutcome> => {
      const d = senderRef.current;
      const label = offer.answers[answer];
      if (modeRef.current !== "ready" || !d || !label) return { ok: false, why: "unavailable" };
      // One tap on a card at a time, whatever the buttons show: none while one is being signed, or is out (tapOut).
      const lock = `${offer.kind}:${offer.id}`;
      if (flying.current.size || signing.current.has(lock) || tapOut(offer, sendsRef.current, openedRef.current)) return { ok: false, why: "busy" };
      signing.current.add(lock);
      try {
        return send(null, label, await signTap(d.pair.privateKey, d.id, { kind: offer.kind, id: offer.id, answer }, offer.strings));
      } catch {
        return { ok: false, why: "unavailable" };
      } finally {
        signing.current.delete(lock);
      }
    },
    [send],
  );

  const again = useCallback(
    (nonce: string): SendOutcome => {
      const old = sendsRef.current.find((s) => s.nonce === nonce);
      const d = senderRef.current;
      const t = talkRef.current;
      if (!old) return { ok: false, why: "gone" };
      if (modeRef.current !== "ready" || !d || !t) return { ok: false, why: "unavailable" };
      if (flying.current.size) return { ok: false, why: "busy" };
      const at = new Date();
      const s: Sent = { nonce: againNonce(old, resultsRef.current, newNonce), about: old.about, text: old.text, sent: at.toISOString(), state: "sending", ...(old.tap ? { tap: old.tap } : {}) };
      const kept = putOut(ls, s);
      if (s.nonce !== old.nonce) {
        // A fresh id (home refused the old one): its record is written and kept before anything is posted or the
        // old record removed. Not kept: the old entry stays, with Send again, and nothing goes.
        if (!kept.kept) return { ok: false, why: "unsaved", told: kept.told };
        dropOut(ls, old.nonce);
      }
      // Under the same id the old record already is the saved copy, so it goes even if this update wasn't kept.
      apply([s, ...sendsRef.current.filter((x) => x.nonce !== old.nonce)]);
      fly(d, t.inbox, s, at);
      return { ok: true };
    },
    [ls, apply, fly],
  );

  const watch = useCallback(() => {
    setWatching((n) => n + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      setWatching((n) => n - 1);
    };
  }, []);

  // The box note: until home confirms this device's current box key, it goes home signed by the device key. It
  // counts as sent only once home's queue took it (a 202), and then not again within the hour; a failed post is
  // said, and tried again after a growing wait (boxRetryMs).
  const [boxState, setBoxState] = useState<BoxState | null>(null);
  const boxPosting = useRef(false);
  const boxTries = useRef(0);
  const retryAt = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  useEffect(
    () => () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );
  // With nothing said yet Send is on already; the note still goes once, so home has the key when another device speaks
  // first.
  const needsNote = mode === "registering" || (mode === "ready" && !newestEntry && !note);
  useEffect(() => {
    if (!needsNote || !sender || !boxRaw || boxPosting.current || Date.now() < retryAt.current) return;
    // Not again within the hour of a note home's queue took for this key (kept, or this page's own when
    // localStorage keeps nothing); with none, it goes at once.
    const last = noteFor(boxRaw, readNote(ls), pageNote.current);
    if (last) {
      const t = Date.parse(last.at);
      if (Date.now() - t < BOX_EVERY_MS && t <= Date.now()) return;
    }
    boxPosting.current = true;
    setBoxState({ kind: "sending" });
    const at = new Date();
    const nonce = newNonce();
    const key = boxRaw;
    void boxEnvelope(sender, at, nonce)
      .then((e) => postTimed(post, e))
      .catch((): Outcome => ({ ok: false, failure: "other" }))
      .then((p) => {
        boxPosting.current = false;
        if (p.ok) {
          boxTries.current = 0;
          const rec: BoxNote = { at: at.toISOString(), nonce, key };
          pageNote.current = rec;
          setItem(ls, BOX_NOTE_KEY, JSON.stringify(rec));
          setBoxState(null);
          void refetch();
          return;
        }
        const wait = TALK_TIMING.retryMs(boxTries.current++);
        retryAt.current = Date.now() + wait;
        setBoxState({ kind: "failed", failure: p.failure, retryMs: wait });
        if (retryTimer.current) clearTimeout(retryTimer.current);
        retryTimer.current = setTimeout(() => setRetryTick((n) => n + 1), wait);
      });
  }, [needsNote, sender?.id, boxRaw, ls, now, post, refetch, retryTick]);

  // Where the box note stands, for the sheet: its own post's state, else what home made of the last one taken.
  const boxView: BoxState | null =
    mode !== "registering"
      ? null
      : (boxState ??
        (() => {
          if (!note) return { kind: "sending" } as const;
          const r = results?.find((x) => x.nonce === note.nonce && x.state !== "applied");
          return r ? ({ kind: "refused", why: r.why ?? "Home couldn't take it." } as const) : ({ kind: "queued" } as const);
        })());

  // Read fast while the sheet is open, or while a message of this device waits on an answer (up to 10 minutes).
  const fast = mode !== "copy" && (watching > 0 || hurryTalk(sends, results, now));
  useEffect(() => {
    if (!fast) return;
    const t = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState !== "hidden") void refetch();
    }, TALK_READ_MS);
    return () => clearInterval(t);
  }, [fast, refetch]);

  const showLines = mode === "ready" || mode === "registering";
  const lines = useMemo(() => (showLines ? linesOf(opened, sends, results, now) : []), [showLines, opened, sends, results, now]);
  const boxKey = boxView ? JSON.stringify(boxView) : null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const boxMemo = useMemo(() => boxView, [boxKey]);
  return useMemo(() => ({ mode, box: boxMemo, busy, lines, send, tap, again, watch }), [mode, boxMemo, busy, lines, send, tap, again, watch]);
}
