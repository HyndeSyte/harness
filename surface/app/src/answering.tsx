// Answering from the site, held once for the whole app: this device's keys (loaded from IndexedDB before
// any tap, so a tap never waits on storage), the answers it sent (kept in localStorage), set-up, and the
// taps themselves. The screens read it with useAnswering; with no provider (native, or a browser without
// passkeys or IndexedDB) everything stays as before: each row opens its message in Discord. Talking to Cain on
// the site (src/talking.tsx) runs here too, with the same keys and board; the Talk sheet reads it with
// useTalking, and with no provider Send copies and opens Discord as before.
import { useQuery } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform } from "react-native";
import type { Envelope } from "../../shared/answer";
import { CALENDAR } from "../../shared/calendar";
import { clearAlert } from "./alerts";
import {
  ANSWERS_PATH,
  answerEnvelope,
  batchEnvelope,
  batchOf,
  buildAnswer,
  DEVICES_PATH,
  ENROLL_AGAIN_MS,
  enrollmentOf,
  FAST_FOR_MS,
  hurry,
  isAppleTouch,
  isComputer,
  isComputerLabel,
  postEnvelope,
  readPending,
  strongEnvelope,
  writePending,
  type Enrollment,
  type Failure,
  type Group,
  type Pending,
  type Posted,
} from "./answers";
import { CalendarContext, useCalendarLive } from "./calendar-live";
import { BOARD_KEY, fetchBoard, Unread, useNow } from "./data";
import { clearDevice, dropCalendar, getOptions, keepCalendar, loadDevice, saveDevice, setUp as setUpDevice, SetUpError, withBox, type StoredDevice } from "./device";
import { HouseContext, useHouseLive } from "./house-live";
import { ActsContext, useActsLive } from "./acts";
import { forgetActs, TOLD_KEY, webLocks } from "./act-keep";
import { LifeContext, useLifeLive } from "./life-live";
import { prove, type Holder } from "./lock";
import { forgetSeen, OwedContext, useOwedLive } from "./owed-live";
import { floorOf, forgetFloors } from "./sealed-live";
import type { Phase } from "./shapes";
import type { Board, Row } from "./snapshot";
import { postTimed, TalkingContext, useTalkingLive } from "./talking";

// off: this browser can't answer here (or it isn't the web). loading: reading this device's key. none: not
// set up (note says why it is offered again). busy: set-up running. waiting: set up here, waiting for his
// Add it tap in Discord (enrollment says whose enrollment the Pi holds). ready: this device is in the signed
// snapshot's devices.
export type { Phase };

export interface Answering {
  phase: Phase;
  note: "lost" | "removed" | null;
  // While waiting: where this device's set-up stands, from the signed snapshot (answers.ts enrollmentOf); null
  // otherwise. The code is this device's own, and only while the Pi holds this very device ("yours").
  enrollment: Enrollment | null;
  code: string | null;
  // This device's id (shared/answer.ts deviceIdOf), worked out here from its own signing key when it was made and in every
  // message it signs. Only while it is added: never the snapshot's word for it.
  id: string | null;
  homeTip: boolean;
  error: string | null;
  pending: Pending[];
  setUp: () => void;
  startOver: () => void;
  choose: (row: Row, index: number) => void;
  clear: (group: Group) => void;
  prove: (() => Promise<boolean>) | null; // asks for this device's passkey, to open the lock (lock.ts). null: it has none
  slow: (() => void) | null; // this device's keys didn't come in time: what is private stays shut, and this reads them again
  lock: Holder | null; // whose lock it is, and whether this device has one at all. null: no passkey here, or taken off his list
}

const noop = () => {};
export const ANSWERING_OFF: Answering = {
  phase: "off",
  note: null,
  enrollment: null,
  code: null,
  id: null,
  homeTip: false,
  error: null,
  pending: [],
  setUp: noop,
  startOver: noop,
  choose: noop,
  clear: noop,
  prove: null,
  slow: null,
  lock: null,
};
export const AnsweringContext = createContext<Answering>(ANSWERING_OFF);
export const useAnswering = () => useContext(AnsweringContext);

// The snapshot is read this often while an answer or a set-up waits on home (else the app's own pace).
export const FAST_READ_MS = 10_000;
const KEYS_MS = 5000; // the board waits no longer than this for the device's keys

// What localStorage remembers beside the pending answers: the device id this browser last kept (so a key
// Safari evicted is told apart from never set up), the id once seen in the snapshot (so a removed device is
// told apart from one still waiting), and that the Home Screen tip was shown.
const HAD = "cain-answers-device";
const SEEN = "cain-answers-enrolled";
const COMPUTER = "cain-answers-computer"; // the device id, and whether its row there says a computer
const TIP = "cain-answers-home-tip";
const SENT = "cain-answers-enroll-sent"; // the device whose kept enrollment has gone
const OLD_FLOOR = "cain-calendar-floor";
// An earlier version kept one number for the whole browser. Parcels are numbered by home's clock, the same for every device
// and only rising, so it holds for whichever device is here. Moved once, before the calendar is asked for.
function moveFloor(ls: Storage | null, id: string) {
  const old = Number(get(ls, OLD_FLOOR)) || 0;
  const floor = floorOf(ls, CALENDAR, id);
  floor.raise(old);
  if (floor.get() >= old) put(ls, OLD_FLOOR, null);
}

const SETUP_FAILED: Record<Failure | "nopasskey", string> = {
  cancelled: "Set-up was cancelled. Tap Set up this device to try again.",
  nopasskey: "This browser can't make a passkey here. Answer in Discord instead.",
  full: "The queue is full right now, so set-up didn't send. Try again in a while.",
  busy: "Too many at once. Wait a minute, then try again.",
  waiting: "An earlier set-up is still waiting for home, or for your OK in Discord. Try again in a few minutes.",
  fault: "Set-up didn't send. Try again.",
  signin: "Your sign-in ran out. Reload the page, then try again.",
  offline: "You're offline. Try again when you're back online.",
  other: "Set-up didn't go through. Try again.",
};

export interface WebEnv {
  credentials: CredentialsContainer;
  // addBox: device.ts withBox (none: no box key, as when it can't be made), the box key added in one transaction (null when it couldn't be made or kept).
  store: {
    load: () => Promise<StoredDevice | null>;
    save: (d: StoredDevice) => Promise<void>;
    clear: () => Promise<void>;
    addBox?: (d: StoredDevice) => Promise<StoredDevice | null>;
    // The calendar's sealed parcel where a service worker can read it (device.ts keepCalendar, dropCalendar).
    keep?: (c: Parameters<typeof keepCalendar>[1]) => Promise<unknown>;
    drop?: (but?: string) => Promise<unknown>;
  };
  ua: string;
  touchPoints: number;
  standalone: boolean;
  ls: Storage | null;
}

function webEnv(): WebEnv | null {
  try {
    if (Platform.OS !== "web" || typeof window === "undefined" || typeof navigator === "undefined") return null;
    const w = window as Window & { PublicKeyCredential?: unknown };
    if (!w.isSecureContext || !w.PublicKeyCredential || !navigator.credentials || typeof indexedDB === "undefined" || !globalThis.crypto?.subtle) return null;
    const nav = navigator as Navigator & { standalone?: boolean };
    const standalone = nav.standalone === true || w.matchMedia?.("(display-mode: standalone)").matches === true;
    let ls: Storage | null = null;
    try {
      ls = w.localStorage;
    } catch {}
    const idb = indexedDB;
    const store = { load: () => loadDevice(idb), save: (d: StoredDevice) => saveDevice(idb, d), clear: () => clearDevice(idb), addBox: (d: StoredDevice) => withBox(idb, d), keep: (c: Parameters<typeof keepCalendar>[1]) => keepCalendar(idb, c), drop: (but?: string) => dropCalendar(idb, but) };
    return { credentials: navigator.credentials, store, ua: nav.userAgent, touchPoints: nav.maxTouchPoints ?? 0, standalone, ls };
  } catch {
    return null;
  }
}

const get = (ls: Storage | null, k: string) => {
  try {
    return ls?.getItem(k) ?? null;
  } catch {
    return null;
  }
};
const put = (ls: Storage | null, k: string, v: string | null) => {
  try {
    if (v === null) ls?.removeItem(k);
    else ls?.setItem(k, v);
  } catch {}
};

// env: only tests hand one in (a stand-in browser); the app reads the real one.
const postAct = (e: Envelope) => postTimed(postEnvelope, e);

export function AnsweringProvider({ children, env: given }: { children: ReactNode; env?: WebEnv | null }) {
  const env = useMemo(() => (given === undefined ? webEnv() : given), [given]);
  return env ? <Live env={env}>{children}</Live> : <>{children}</>;
}

function Live({ env, children }: { env: WebEnv; children: ReactNode }) {
  const now = useNow();
  const [device, setDevice] = useState<StoredDevice | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [slow, setSlow] = useState(false);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending[]>(() => readPending(env.ls, new Date()));
  const [flags, setFlags] = useState(() => ({ had: get(env.ls, HAD), seen: get(env.ls, SEEN), computer: get(env.ls, COMPUTER), tip: get(env.ls, TIP) }));
  // The device id whose own enrollment the signed snapshot has shown as waiting, so its going (his No, or its
  // time running out) reads as ended, not as not sent yet.
  const [ownSeen, setOwnSeen] = useState<string | null>(null);
  // The tap reads the device from here: already in memory, never an IndexedDB read in between.
  const deviceRef = useRef<StoredDevice | null>(null);
  deviceRef.current = device;

  useEffect(() => {
    let live = true;
    const late = () => live && setSlow(true);
    const limit = setTimeout(late, KEYS_MS);
    void env.store.load().then(async (d) => {
      // A device set up before talking on the site gets its box key now, once, kept beside its device key: no new
      // enrollment (device.ts withBox, one transaction). If it can't be made or kept, the device answers as before
      // and the Talk sheet says sealed sending isn't available on it (talking.tsx, nobox).
      const full = d && !d.box ? ((await (env.store.addBox?.(d) ?? Promise.resolve(null)).catch(() => null)) ?? d) : d;
      if (!live) return;
      if (full) moveFloor(env.ls, full.id);
      setDevice(full);
      setLoaded(true);
    }).catch(late);
    return () => {
      live = false;
      clearTimeout(limit);
    };
  }, [env, tries]);
  useEffect(() => writePending(env.ls, pending), [env, pending]);

  const flag = useCallback(
    (k: typeof HAD | typeof SEEN | typeof COMPUTER | typeof TIP, v: string | null) => {
      put(env.ls, k, v);
      setFlags((f) => ({ ...f, [k === HAD ? "had" : k === SEEN ? "seen" : k === COMPUTER ? "computer" : "tip"]: v }));
    },
    [env],
  );

  // The same board the screens read; this one only reads it faster while something waits on home.
  const q = useQuery<Board>({ queryKey: BOARD_KEY, queryFn: fetchBoard, enabled: false });
  const board = q.data;
  const devices = board?.devices;
  const row = device && devices?.find((d) => d.id === device.id);
  const enrolled = !!row;
  // Whether his list calls this device a computer, as it says now or, before the board is here, as it last said.
  const called = row ? `${row.id} ${isComputerLabel(row.label)}` : flags.computer;
  useEffect(() => {
    if (enrolled && device && flags.seen !== device.id) flag(SEEN, device.id);
    if (enrolled && flags.computer !== called) flag(COMPUTER, called);
  }, [enrolled, device, flags.seen, flags.computer, called, flag]);

  const removed = !!device && !enrolled && !!devices && flags.seen === device.id;
  const phase: Phase = !loaded ? "loading" : busy ? "busy" : !device || removed ? "none" : enrolled ? "ready" : "waiting";
  const note = phase !== "none" ? null : removed ? "removed" : flags.had ? "lost" : null;
  const [sent, setSent] = useState(() => get(env.ls, SENT));
  const unsure = !!device?.enroll && sent !== device.id;
  const enrollment = phase === "waiting" && device ? enrollmentOf(device, board?.enrolling, ownSeen === device.id, now, unsure) : null;
  useEffect(() => {
    if (enrollment === "yours" && device) (setOwnSeen(device.id), setSent(device.id));
  }, [enrollment, device]);
  useEffect(() => put(env.ls, SENT, sent), [env, sent]);
  // The same signed enrollment again until the site has it or home names it: home takes one id once.
  const resend = enrollment === "unsure" ? device : null;
  useEffect(() => {
    if (!resend?.enroll) return;
    let live = true;
    const again = () => void postEnvelope(DEVICES_PATH, resend.enroll!).then((p) => live && p.ok && setSent(resend.id));
    const t = setInterval(again, ENROLL_AGAIN_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [resend]);
  const fast = hurry(pending, board?.answers, now) || (phase === "waiting" && !!device && now.getTime() - Date.parse(device.made) < FAST_FOR_MS);
  useEffect(() => {
    if (!fast) return;
    // Not while the page is hidden; coming back reads it at once anyway (refetchOnWindowFocus).
    const t = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState !== "hidden") void q.refetch();
    }, FAST_READ_MS);
    return () => clearInterval(t);
  }, [fast, q.refetch]);

  const add = useCallback((entries: Pending[]) => setPending((list) => [...entries, ...list]), []);
  const settle = useCallback((nonces: string[], cards: string[], posted: Posted) => {
    setPending((list) =>
      list.map((p) => (nonces.includes(p.nonce) ? (posted.ok || posted.failure === "unconfirmed" ? { ...p, state: "sent", failure: undefined, unconfirmed: !posted.ok } : { ...p, state: "failed", failure: posted.failure }) : p)),
    );
    if (posted.ok) void clearAlert(cards);
    if (posted.ok || posted.failure === "unconfirmed") void q.refetch();
  }, [q.refetch]);

  const setUp = useCallback(() => {
    if (busy) return;
    setError(null);
    setBusy(true);
    // Set-up asks for the passkey first thing, inside this tap (device.ts setUp).
    setUpDevice({ credentials: env.credentials, ua: env.ua, touchPoints: env.touchPoints, standalone: env.standalone })
      .then(async (d) => {
        await env.store.save(d);
        flag(HAD, d.id);
        flag(SEEN, null);
        if (isAppleTouch(env.ua, env.touchPoints) && !env.standalone) flag(TIP, "shown");
        setDevice(d);
        void (navigator as Navigator & { storage?: { persist?: () => Promise<boolean> } }).storage?.persist?.().catch(() => false);
      })
      .catch((e) => setError(SETUP_FAILED[e instanceof SetUpError ? e.failure : "other"]))
      .finally(() => setBusy(false));
  }, [busy, env, flag]);

  const startOver = useCallback(() => {
    if (deviceRef.current) {
      forgetFloors(env.ls, deviceRef.current.id);
      void forgetActs(env.ls, deviceRef.current.id, webLocks()).catch(() => undefined); // marked already, so none is written or sent
    }
    put(env.ls, OLD_FLOOR, null);
    put(env.ls, TOLD_KEY, null);
    forgetSeen(env.ls);
    setDevice(null);
    setError(null);
    setOwnSeen(null);
    flag(HAD, null);
    flag(SEEN, null);
    void env.store.clear();
  }, [env, flag]);

  const choose = useCallback(
    (row: Row, index: number) => {
      const d = deviceRef.current;
      const c = row.offer?.choices[index];
      if (!d || !row.offer || !c) return;
      const a = buildAnswer(row.offer, index, d.id);
      const entry: Pending = { nonce: a.nonce, card: a.card, label: a.label, text: row.text, sent: a.at, state: "sending" };
      if (c.strong) {
        // Safari: the passkey is asked for inside the tap itself, so the answer is built and hashed with no
        // await before this call.
        let asked: Promise<Credential | null>;
        try {
          asked = env.credentials.get(getOptions(a, d.credential));
        } catch (e) {
          asked = Promise.reject(e);
        }
        // Nothing says Sent while Face ID or Windows Hello is still asking: the line starts once it answers.
        void asked
          .then(
            (cred) => {
              const envelope = strongEnvelope(a, cred);
              if (!envelope) throw new Error("no passkey");
              add([entry]);
              return postEnvelope(ANSWERS_PATH, envelope);
            },
            () => {
              throw new Error("cancelled");
            },
          )
          .then(
            (p) => settle([a.nonce], [a.card], p),
            () => add([{ ...entry, state: "failed", failure: "cancelled" }]),
          );
        return;
      }
      add([entry]);
      void answerEnvelope(a, d.pair.privateKey)
        .then((e) => postEnvelope(ANSWERS_PATH, e))
        .catch(() => ({ ok: false, failure: "other" }) as Posted)
        .then((p) => settle([a.nonce], [a.card], p));
    },
    [env, add, settle],
  );

  const clear = useCallback(
    (group: Group) => {
      const d = deviceRef.current;
      if (!d || group.members.length < 2) return;
      const at = new Date();
      const answers = group.members.map((m) => buildAnswer(m.row.offer, m.choice, d.id, at));
      add(answers.map((a, i) => ({ nonce: a.nonce, card: a.card, label: a.label, text: group.members[i].row.text, sent: a.at, state: "sending" })));
      const nonces = answers.map((a) => a.nonce);
      void batchEnvelope(batchOf(d.id, answers), d.pair.privateKey)
        .then((e) => postEnvelope(ANSWERS_PATH, e))
        .catch(() => ({ ok: false, failure: "other" }) as Posted)
        .then((p) => settle(nonces, answers.map((a) => a.card), p));
    },
    [add, settle],
  );

  const homeTip = phase !== "ready" && isAppleTouch(env.ua, env.touchPoints) && !env.standalone && flags.tip !== "shown";
  const code = device && enrollment === "yours" ? device.code : null;
  // No lock only where the browser looks like a computer now and his list calls it one. Taken off the list, it is removed.
  const looks = isComputer(env.ua, env.touchPoints);
  const lock = device && !removed ? { device: device.id, passkey: device.credential, free: looks && called === `${device.id} true` } : null;
  // A computer the list hasn't been read for yet: only the board says whether it is one of his. Until then it is as unread.
  const unknown = phase === "waiting" && !board && looks && !called?.startsWith(`${device?.id} `);
  const value: Answering = { phase: unknown ? "loading" : phase, note, enrollment, code, id: phase === "ready" && device ? device.id : null, homeTip, error, pending, setUp, startOver, choose, clear, prove: device && !removed && !unknown ? () => prove(env.credentials, device.credential) : null, slow: slow && !loaded ? () => setTries((n) => n + 1) : null, lock: unknown ? null : lock };
  const talking = useTalkingLive({ ls: env.ls, device, phase, talk: board?.talk, results: board?.answers, refetch: q.refetch, now });
  const sealed = { device, phase, removed, ls: env.ls, board: !!board, inbox: board?.talk?.inbox, now };
  const calendar = useCalendarLive({ ...sealed, copy: env.store });
  const owed = useOwedLive(sealed);
  const life = useLifeLive(sealed);
  const house = useHouseLive(sealed);
  const sender = useMemo(() => (phase === "ready" && device?.box ? { id: device.id, key: device.pair.privateKey, box: device.box } : null), [phase, device]);
  const acts = useActsLive({ sender, ls: env.ls, inbox: board?.talk?.inbox, answers: board?.answers, board: board?.madeAt, post: postAct, refetch: q.refetch, life });
  return (
    <AnsweringContext.Provider value={value}>
      <TalkingContext.Provider value={talking}>
        <CalendarContext.Provider value={calendar}>
          <OwedContext.Provider value={owed}>
            <LifeContext.Provider value={life}>
              <HouseContext.Provider value={house}>
                <ActsContext.Provider value={acts}>
                  <Unread.Provider value={value.phase === "loading" && !value.slow}>{children}</Unread.Provider>
                </ActsContext.Provider>
              </HouseContext.Provider>
            </LifeContext.Provider>
          </OwedContext.Provider>
        </CalendarContext.Provider>
      </TalkingContext.Provider>
    </AnsweringContext.Provider>
  );
}
