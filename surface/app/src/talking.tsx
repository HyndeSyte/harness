// Talking to Cain on the site (the talk-on-site spec, Cain 0.29.0), held once for the whole app beside answering
// (src/answering.tsx runs it with this device's keys and the board): the messages this device sent (one outbox
// record each, src/outbox.ts), the thread opened with this device's box key, the box note, and reading the
// snapshot every few seconds while the Talk sheet is open or a message waits on an answer. The Talk sheet reads
// it with useTalking.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { openEntry, rawOf, saidProblem, type Opened, type Talk } from "../../shared/talk";
import type { AnswerResult } from "../../shared/v6";
import { ANSWERS_PATH, newNonce, postEnvelope, type Failure, type Posted } from "./answers";
import type { Phase } from "./answering";
import { aboutOf, againNonce, arrivedNonces, BOX_EVERY_MS, BOX_NOTE_KEY, hurryTalk, linesOf, TALK_READ_MS, type Kept, type Line, type Sent } from "./conversation";
import type { StoredDevice } from "./device";
import { dropOut, OUT_PREFIX, putOut, readOut } from "./outbox";
import { boxEnvelope, messageEnvelope, type Sender } from "./talk";

// What Send does here. Only a snapshot with no talk (a Pi not updated yet), or a browser that can't hold the keys
// at all (no provider), copies and opens Discord as before (copy). Everywhere else Send never falls back on its
// own: his words stay in the box, the sheet says why sealed sending isn't available yet, and Open Discord
// instead is a separate tap.
// - loading: this device's keys are still being read;
// - setup: the conversation is here but this device isn't added yet (Send offers set-up);
// - nobox: this device couldn't make or keep its box key;
// - registering: home hasn't confirmed this device's current box key yet (the box note, box says where it is);
// - ready: Send seals and sends from here.
export type TalkMode = "copy" | "loading" | "setup" | "nobox" | "registering" | "ready";

// Where the box note stands while home hasn't confirmed this device's box key: on its way; its post failed (tried
// again by itself after retryMs); in home's queue; or refused by home (tried again within the hour).
export type BoxState = { kind: "sending" } | { kind: "failed"; failure: Failure; retryMs: number } | { kind: "queued" } | { kind: "refused"; why: string };

// What a tap on Send did. ok: it is on its way, and kept says whether its outbox record was written (his words
// leave the box only when it was). Not ok: nothing was sent (busy: a send or a Send again is still in flight).
export type SendOutcome = { ok: true; kept: Kept } | { ok: false; why: "busy" | "unavailable" | "invalid" };

export interface Talking {
  mode: TalkMode;
  box: BoxState | null;
  // A send or a Send again is in flight: Send waits.
  busy: boolean;
  lines: Line[];
  send: (about: string | null, text: string) => SendOutcome;
  // Sends a kept message again: under the same id unless home refused it (conversation.ts againNonce).
  again: (nonce: string) => void;
  // The Talk sheet is open while the returned function hasn't been called: the snapshot is read every few seconds.
  watch: () => () => void;
}

const noop = () => {};
export const TALKING_OFF: Talking = { mode: "copy", box: null, busy: false, lines: [], send: () => ({ ok: false, why: "unavailable" }), again: noop, watch: () => noop };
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
type Outcome = Posted | { ok: false; failure: "unconfirmed" };
export function postTimed(post: typeof postEnvelope, e: Parameters<typeof postEnvelope>[1], ms = TALK_TIMING.postMs): Promise<Outcome> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve({ ok: false, failure: "unconfirmed" }), ms);
    post(ANSWERS_PATH, e).then(
      (p) => {
        clearTimeout(t);
        resolve(!p.ok && p.failure === "offline" ? { ok: false, failure: "unconfirmed" } : p);
      },
      () => {
        clearTimeout(t);
        resolve({ ok: false, failure: "unconfirmed" });
      },
    );
  });
}

type Opening = { id: string; at: string; open: Opened | null };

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

// The last box note home's queue took: when, its id, and the box key it carried (null in a note kept by an
// earlier version, which kept only its time).
export type BoxNote = { at: string; nonce: string | null; key: string | null };
export function readNote(ls: Storage | null): BoxNote | null {
  const raw = getItem(ls, BOX_NOTE_KEY);
  if (!raw) return null;
  if (!Number.isNaN(Date.parse(raw)) && !raw.startsWith("{")) return { at: raw, nonce: null, key: null };
  try {
    const v = JSON.parse(raw) as BoxNote;
    return v && typeof v.at === "string" && !Number.isNaN(Date.parse(v.at)) ? { at: v.at, nonce: typeof v.nonce === "string" ? v.nonce : null, key: typeof v.key === "string" ? v.key : null } : null;
  } catch {
    return null;
  }
}

// Whether home has confirmed this device's current box key: the thread's newest entry opens with it, or a signed
// "applied" result for the box note that carried it (one sent after that entry, when the thread has one). Null
// while the newest entry is still being opened.
export function boxConfirmed(newest: Opening | null | undefined, newestAt: string | null, note: BoxNote | null, key: string, results: readonly AnswerResult[] | undefined): boolean | null {
  const applied = !!note && note.key === key && !!note.nonce && !!results?.some((r) => r.nonce === note.nonce && r.state === "applied") && (!newestAt || Date.parse(note.at) >= Date.parse(newestAt));
  if (applied) return true;
  if (newestAt === null) return false;
  if (!newest) return null;
  return newest.open !== null;
}

export function useTalkingLive({ ls, device, phase, talk, results, refetch, now, post = postEnvelope }: TalkingDeps): Talking {
  const [sends, setSends] = useState<Sent[]>(() => readOut(ls, new Date()));
  const sendsRef = useRef(sends);
  const apply = useCallback((next: Sent[]) => {
    sendsRef.current = next;
    setSends(next);
  }, []);
  const [opened, setOpened] = useState<Opening[]>([]);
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

  // The box note home's queue last took, read again on every render (another tab may have sent one).
  const note = readNote(ls);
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
      void messageEnvelope(d, inbox, { about: s.about, text: s.text }, at, s.nonce)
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
    (about: string | null, text: string): SendOutcome => {
      const d = senderRef.current;
      const t = talkRef.current;
      if (modeRef.current !== "ready" || !d || !t) return { ok: false, why: "unavailable" };
      if (flying.current.size) return { ok: false, why: "busy" };
      const said = { about: aboutOf(about), text: text.trim() };
      if (saidProblem(said) !== null) return { ok: false, why: "invalid" };
      const at = new Date();
      const s: Sent = { nonce: newNonce(), about: said.about, text: said.text, sent: at.toISOString(), state: "sending" };
      const kept = putOut(ls, s);
      apply([s, ...sendsRef.current]);
      fly(d, t.inbox, s, at);
      return { ok: true, kept };
    },
    [ls, apply, fly],
  );

  const again = useCallback(
    (nonce: string) => {
      const old = sendsRef.current.find((s) => s.nonce === nonce);
      const d = senderRef.current;
      const t = talkRef.current;
      if (!old || flying.current.size || modeRef.current !== "ready" || !d || !t) return;
      const at = new Date();
      const s: Sent = { nonce: againNonce(old, resultsRef.current, newNonce), about: old.about, text: old.text, sent: at.toISOString(), state: "sending" };
      putOut(ls, s);
      if (s.nonce !== old.nonce) dropOut(ls, old.nonce);
      apply([s, ...sendsRef.current.filter((x) => x.nonce !== old.nonce)]);
      fly(d, t.inbox, s, at);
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
  // A page whose localStorage keeps nothing still sends at most one an hour.
  const pageNote = useRef<BoxNote | null>(null);
  useEffect(
    () => () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );
  const needsNote = mode === "registering";
  useEffect(() => {
    if (!needsNote || !sender || !boxRaw || boxPosting.current || Date.now() < retryAt.current) return;
    const last = readNote(ls) ?? pageNote.current;
    if (last && (last.key === null || last.key === boxRaw)) {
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
        setBoxState({ kind: "failed", failure: p.failure === "unconfirmed" ? "offline" : p.failure, retryMs: wait });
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
          const last = note ?? pageNote.current;
          if (!last || last.key !== boxRaw) return { kind: "sending" } as const;
          const r = last.nonce ? results?.find((x) => x.nonce === last.nonce && x.state !== "applied") : undefined;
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
  return useMemo(() => ({ mode, box: boxMemo, busy, lines, send, again, watch }), [mode, boxMemo, busy, lines, send, again, watch]);
}
