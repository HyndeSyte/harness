// Talking to Cain on the site (the talk-on-site spec, Cain 0.29.0), held once for the whole app beside answering
// (src/answering.tsx runs it with this device's keys and the board): the messages this device sent (kept in
// localStorage), the thread opened with this device's box key, the box note, and reading the snapshot every few
// seconds while the Talk sheet is open or a message waits on an answer. The Talk sheet reads it with useTalking.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { openEntry, saidProblem, type Opened, type Talk } from "../../shared/talk";
import type { AnswerResult } from "../../shared/v6";
import { ANSWERS_PATH, newNonce, postEnvelope, type Posted } from "./answers";
import type { Phase } from "./answering";
import {
  aboutOf,
  arrivedNonces,
  BOX_NOTE_KEY,
  boxDue,
  hurryTalk,
  linesOf,
  readSent,
  TALK_READ_MS,
  writeSent,
  type Line,
  type Sent,
} from "./conversation";
import type { StoredDevice } from "./device";
import { boxEnvelope, messageEnvelope, type Sender } from "./talk";

// copy: Send copies and opens Discord, as before (this browser can't hold the keys, or the snapshot has no
// talk yet: a Pi not updated). setup: the conversation is here but this device isn't added yet, so Send offers
// set-up, with Open Discord instead. ready: Send seals and sends from here.
export type TalkMode = "copy" | "setup" | "ready";

export interface Talking {
  mode: TalkMode;
  lines: Line[];
  // Seals, signs and posts what he typed; false when it can't go from here (the sheet then keeps his words).
  send: (about: string | null, text: string) => boolean;
  // Sends a kept message again, as a new message, and drops the old line. said (fix round 2): the words of a failed
  // entry in the thread, for one this browser keeps no record of.
  again: (nonce: string, said?: { about: string | null; text: string }) => void;
  // The Talk sheet is open while the returned function hasn't been called: the snapshot is read every few seconds.
  watch: () => () => void;
}

const noop = () => {};
export const TALKING_OFF: Talking = { mode: "copy", lines: [], send: () => false, again: noop, watch: () => noop };
export const TalkingContext = createContext<Talking>(TALKING_OFF);
export const useTalking = () => useContext(TalkingContext);

type Opening = { id: string; at: string; keyed: boolean; open: Opened | null };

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

export function useTalkingLive({ ls, device, phase, talk, results, refetch, now, post = postEnvelope }: TalkingDeps): Talking {
  const [sends, setSends] = useState<Sent[]>(() => readSent(ls, new Date()));
  const [opened, setOpened] = useState<Opening[]>([]);
  const [watching, setWatching] = useState(0);
  useEffect(() => writeSent(ls, sends), [ls, sends]);

  const sender: Sender | null = device?.box ? { id: device.id, pair: device.pair, box: device.box } : null;
  const mode: TalkMode = !talk || phase === "off" || phase === "loading" ? "copy" : phase === "ready" ? (sender ? "ready" : "copy") : "setup";
  // A tap reads these from here: already in memory, nothing awaited before the seal starts.
  const senderRef = useRef(sender);
  senderRef.current = sender;
  const talkRef = useRef(talk);
  talkRef.current = talk;

  // Each entry opened with this device's box key, again whenever the thread or the key changes.
  const box = device?.box?.privateKey;
  const id = device?.id;
  useEffect(() => {
    if (!talk || !box || !id) {
      setOpened([]);
      return;
    }
    let live = true;
    void Promise.all(talk.thread.map(async (e) => ({ id: e.id, at: e.at, keyed: Object.hasOwn(e.keys, id), open: await openEntry(box, talk.inbox, id, e) }))).then((list) => {
      if (live) setOpened(list);
    });
    return () => {
      live = false;
    };
  }, [talk, box, id]);

  // A message whose entry is in the thread is delivered, and stays so once the thread has moved past it.
  useEffect(() => {
    const arrived = arrivedNonces(opened);
    if (!sends.some((s) => s.state !== "delivered" && arrived.has(s.nonce))) return;
    setSends((list) => list.map((s) => (arrived.has(s.nonce) ? { ...s, state: "delivered", failure: undefined } : s)));
  }, [opened, sends]);

  const settle = useCallback(
    (nonce: string, p: Posted) => {
      setSends((list) => list.map((s) => (s.nonce !== nonce || s.state === "delivered" ? s : p.ok ? { ...s, state: "sent", failure: undefined } : { ...s, state: "failed", failure: p.failure })));
      if (p.ok) void refetch();
    },
    [refetch],
  );

  const send = useCallback(
    (about: string | null, text: string) => {
      const d = senderRef.current;
      const t = talkRef.current;
      if (!d || !t) return false;
      const said = { about: aboutOf(about), text: text.trim() };
      if (saidProblem(said) !== null) return false;
      const at = new Date();
      const nonce = newNonce();
      setSends((list) => [{ nonce, about: said.about, text: said.text, sent: at.toISOString(), state: "sending" }, ...list]);
      void messageEnvelope(d, t.inbox, said, at, nonce)
        .then((e) => post(ANSWERS_PATH, e))
        .catch(() => ({ ok: false, failure: "other" }) as Posted)
        .then((p) => settle(nonce, p));
      return true;
    },
    [post, settle],
  );

  const sendsRef = useRef(sends);
  sendsRef.current = sends;
  const again = useCallback(
    (nonce: string, said?: { about: string | null; text: string }) => {
      const old = sendsRef.current.find((s) => s.nonce === nonce) ?? said;
      if (!old || !send(old.about, old.text)) return;
      setSends((list) => list.filter((s) => s.nonce !== nonce));
    },
    [send],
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

  // The box note: once the newest entry has no key for this device (added after it, or its key replaced), its
  // box key goes home signed by the device key, at most once an hour.
  const thread = talk?.thread;
  const boxSent = useRef<string | null>(null);
  useEffect(() => {
    // The last note's time from localStorage, else this page's own (a browser that keeps no localStorage still
    // sends at most one an hour).
    if (mode !== "ready" || !sender || !thread || !boxDue(thread, sender.id, getItem(ls, BOX_NOTE_KEY) ?? boxSent.current, now)) return;
    const at = new Date();
    boxSent.current = at.toISOString();
    setItem(ls, BOX_NOTE_KEY, at.toISOString());
    void boxEnvelope(sender, at, newNonce())
      .then((e) => post(ANSWERS_PATH, e))
      .catch(() => undefined);
  }, [mode, sender?.id, thread, ls, now, post]);

  // Read fast while the sheet is open, or while a message of this device waits on an answer (up to 10 minutes).
  const fast = mode !== "copy" && (watching > 0 || hurryTalk(sends, opened, results, now));
  useEffect(() => {
    if (!fast) return;
    const t = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState !== "hidden") void refetch();
    }, TALK_READ_MS);
    return () => clearInterval(t);
  }, [fast, refetch]);

  const lines = useMemo(() => (mode === "ready" ? linesOf(opened, sends, results, now) : []), [mode, opened, sends, results, now]);
  return useMemo(() => ({ mode, lines, send, again, watch }), [mode, lines, send, again, watch]);
}
