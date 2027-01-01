// Answering from the site, held once for the whole app: this device's keys (loaded from IndexedDB before
// any tap, so a tap never waits on storage), the answers it sent (kept in localStorage), set-up, and the
// taps themselves. The screens read it with useAnswering; with no provider (native, or a browser without
// passkeys or IndexedDB) everything stays as before: each row opens its message in Discord. Talking to Cain on
// the site (src/talking.tsx) runs here too, with the same keys and board; the Talk sheet reads it with
// useTalking, and with no provider Send copies and opens Discord as before.
import { useQuery } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform } from "react-native";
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
  ENROLL_OPEN_MS,
  ENROLL_TAKE_MS,
  enrollmentOf,
  FAST_FOR_MS,
  hurry,
  isAppleTouch,
  isComputer,
  isComputerLabel,
  postEnvelope,
  readPending,
  strongEnvelope,
  systemOf,
  writePending,
  type Enrollment,
  type Failure,
  type Group,
  type Pending,
  type Posted,
} from "./answers";
import { CalendarContext, useCalendarLive } from "./calendar-live";
import { BOARD_KEY, fetchBoard, Unread, useNow } from "./data";
import { deviceStore, getOptions, setUp as setUpDevice, SetUpError, whereIs, type keepCalendar, type nextStore, type StoredDevice } from "./device";
import { HouseContext, useHouseLive } from "./house-live";
import { LifeContext, useLifeLive } from "./life-live";
import { prove, type Holder } from "./lock";
import { forgetSeen, OwedContext, useOwedLive } from "./owed-live";
import { floorOf, forgetFloors } from "./sealed-live";
import type { Board, Row } from "./snapshot";
import { TalkingContext, useTalkingLive } from "./talking";

// off: this browser can't answer here (or it isn't the web). loading: reading this device's key. none: not
// set up (note says why it is offered again). busy: set-up running. waiting: set up here, waiting for his
// Add it tap in Discord (enrollment says whose enrollment the Pi holds). ready: this device is in the signed
// snapshot's devices.
export type Phase = "off" | "loading" | "none" | "busy" | "waiting" | "ready";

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
  vague: boolean; // a set-up that waits on a computer whose browser didn't say where it saved the key
  move: Move | null; // a new set-up of this computer, whose key isn't on it. null: nothing to say
}
export interface Move {
  step: "offer" | "busy" | "waiting";
  code: string | null; // the code its card in Discord shows, while home holds this very one
  key?: string; // what answers on this computer. none: it has no name we know
  error: string | null;
  told: { line: string; again: boolean } | null; // how it ended, said until he leaves the page, with one Try again (again), or that his list has the old one too, until it has not or he keeps both
  go: () => void;
  no: () => void; // keep using the phone, or keep both
  left: () => void; // he has left the page that said it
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
  vague: false,
  move: null,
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
// Whether to offer a key made on this computer: "offer"; "sent", one waits for home; "no", never again: he said no here, or
// it wasn't added, since home's word can't tell his No from another refusal. Other open tabs hear of each change and
// take the new key up by their own boards. One that hears nothing goes on with the old key, which home still takes.
const MOVE = "cain-answers-move";
const OLD = "cain-answers-old"; // the device a new one here took the place of, to name it while his list has both. "kept <id>": he keeps both
const OLD_FLOOR = "cain-calendar-floor";
// An earlier version kept one number for the whole browser. Parcels are numbered by home's clock, the same for every device
// and only rising, so it holds for whichever device is here. Moved once, before the calendar is asked for.
function moveFloor(ls: Storage | null, id: string) {
  const old = Number(get(ls, OLD_FLOOR)) || 0;
  const floor = floorOf(ls, CALENDAR, id);
  floor.raise(old);
  if (floor.get() >= old) put(ls, OLD_FLOOR, null);
}

const KEYS: Partial<Record<string, string>> = { Windows: "Windows Hello", Mac: "Touch ID" };
const keyHere = (env: WebEnv) => KEYS[systemOf(env.ua, env.touchPoints)];
const ELSEWHERE = (key: string | undefined, can: boolean) =>
  `That key wasn't made on this computer, so it isn't used here. ${
    can
      ? `Try again and ${key ? `choose ${key}, not your phone` : "save it on this computer, not on your phone"}.`
      : `${key ? `${key} isn't set up here` : "This computer can't check that it's you"}, so answer in Discord instead. You can delete the unused key from your phone.`
  }`;
const canHere = async (env: WebEnv) => (await env.builtIn?.().catch(() => true)) ?? true;
const NOT_ADDED = (why?: string | null) => `The new key wasn't added, so nothing changed.${why ? ` Home says: ${why.replace(/\.$/, "")}.` : ""}`;
// The start of a device's id, or all of it when another's starts the same: what the card that removes one names it by
// (home's link/core.ts deviceTag).
const tagOf = (id: string, all: { id: string }[]) => (all.some((d) => d.id !== id && d.id.slice(0, 8) === id.slice(0, 8)) ? id : id.slice(0, 8));
const SETUP_FAILED: Record<Exclude<SetUpError["failure"], "elsewhere">, string> = {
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
    // Both leave another tab's device as it is (device.ts saveDevice, clearDevice). save says which one is kept (none said: d).
    save: (d: StoredDevice, from: string | null) => Promise<StoredDevice | null | void>;
    clear: (id: string | null, back?: StoredDevice | null) => Promise<void>;
    addBox?: (d: StoredDevice) => Promise<StoredDevice | null>;
    posted?: (id: string) => Promise<unknown>; // the site has its enrollment (device.ts dropEnroll)
    // The calendar's sealed parcel where a service worker can read it (device.ts keepCalendar, dropCalendar).
    keep?: (c: Parameters<typeof keepCalendar>[1]) => Promise<unknown>;
    drop?: (but?: string) => Promise<unknown>;
    next?: ReturnType<typeof nextStore>; // none: no new key is offered
  };
  builtIn?: () => Promise<boolean>; // whether this computer can check him itself. none: it can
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
    const builtIn = async () => (await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.()) === true;
    return { credentials: navigator.credentials, store: deviceStore(indexedDB), builtIn, ua: nav.userAgent, touchPoints: nav.maxTouchPoints ?? 0, standalone, ls };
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
  const [next, setNext] = useState<StoredDevice | null>(null);
  const [offer, setOffer] = useState(() => get(env.ls, MOVE));
  const mark = useCallback((v: string | null) => (put(env.ls, MOVE, v), setOffer(v)), [env]);
  const [oldId, setOldId] = useState(() => get(env.ls, OLD));
  const setOld = useCallback((v: string | null) => (put(env.ls, OLD, v), setOldId(v)), [env]);
  useEffect(() => {
    const told = (e: StorageEvent) => {
      if (e.key === OLD) setOldId(e.newValue);
      if (e.key !== MOVE) return;
      setOffer(e.newValue);
      void env.store.next?.load().then((d) => (d || e.newValue === "no" || e.newValue === "offer") && setNext(d), noop);
    };
    window.addEventListener("storage", told);
    return () => window.removeEventListener("storage", told);
  }, [env]);

  useEffect(() => {
    let live = true;
    const late = () => live && setSlow(true);
    const limit = setTimeout(late, KEYS_MS);
    void Promise.all([env.store.load(), env.store.next?.load().catch(() => null) ?? null]).then(async ([d, waits]) => {
      // A device set up before talking on the site gets its box key now, once, kept beside its device key: no new
      // enrollment (device.ts withBox, one transaction). If it can't be made or kept, the device answers as before
      // and the Talk sheet says sealed sending isn't available on it (talking.tsx, nobox).
      const full = d && !d.box ? ((await (env.store.addBox?.(d) ?? Promise.resolve(null)).catch(() => null)) ?? d) : d;
      if (!live) return;
      if (full) moveFloor(env.ls, full.id);
      setDevice(full);
      setNext(waits);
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
  // His list is without this device and a new set-up waits: that one is shown, and both are kept. The list may only be short this once.
  const alone = !device || removed ? next : null;
  const phase: Phase = !loaded ? "loading" : busy ? "busy" : alone ? "waiting" : !device || removed ? "none" : enrolled ? "ready" : "waiting";
  const note = phase !== "none" ? null : removed ? "removed" : flags.had ? "lost" : null;
  const [sent, setSent] = useState(() => get(env.ls, SENT));
  const went = useCallback((id: string) => (setSent(id), void env.store.posted?.(id)), [env]);
  // The set-up that waits on home: this device's own, or a new one beside it (next).
  const asked = phase === "waiting" && !alone ? device : next;
  const stands = asked ? enrollmentOf(asked, board?.enrolling, ownSeen === asked.id, now, !!asked.enroll && sent !== asked.id) : null;
  const enrollment = phase === "waiting" ? stands : null;
  useEffect(() => {
    if (stands === "yours" && asked) (setOwnSeen(asked.id), went(asked.id));
  }, [stands, asked, went]);
  useEffect(() => put(env.ls, SENT, sent), [env, sent]);
  // The same signed enrollment again until the site has it or home names it: home takes one id once.
  const resend = stands === "unsure" ? asked : null;
  useEffect(() => {
    if (!resend?.enroll) return;
    let live = true;
    const again = () => void postEnvelope(DEVICES_PATH, resend.enroll!).then((p) => live && p.ok && went(resend.id));
    const t = setInterval(again, ENROLL_AGAIN_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [resend, went]);
  const fast = hurry(pending, board?.answers, now) || (!!asked && now.getTime() - Date.parse(asked.made) < FAST_FOR_MS);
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
    const { store } = env;
    const before = deviceRef.current;
    // One his list is without now is kept: the new key waits beside it, as one made from the offer does.
    const beside = before ? store.next : undefined;
    setUpDevice({ credentials: env.credentials, ua: env.ua, touchPoints: env.touchPoints, standalone: env.standalone, keep: async (d) => (await (beside?.add ?? store.save)(d, before?.id ?? null)) ?? d, drop: beside?.drop ?? ((id) => store.clear(id, before)) })
      .then((d) => {
        if (d.enroll) setSent(get(env.ls, SENT)); // another tab's may have gone already
        else went(d.id);
        if (isAppleTouch(env.ua, env.touchPoints) && !env.standalone) flag(TIP, "shown");
        if (beside) (setNext(d), mark("sent"));
        else {
          flag(HAD, d.id);
          flag(SEEN, null);
          mark(null);
          setDevice(d);
        }
        void (navigator as Navigator & { storage?: { persist?: () => Promise<boolean> } }).storage?.persist?.().catch(() => false);
      })
      .catch(async (e) => {
        const f = e instanceof SetUpError ? e.failure : "other";
        setError(f === "elsewhere" ? ELSEWHERE(keyHere(env), await canHere(env)) : SETUP_FAILED[f]);
      })
      .finally(() => setBusy(false));
  }, [busy, env, flag, mark, went]);

  // --- a new set-up beside this one: a new key and a new device, taken up once his list has it. Until then this one is used.
  const key = keyHere(env);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [told, setTold] = useState<Move["told"]>(null);
  const left = useCallback(() => (setTold(null), setMoveError(null)), []);
  // Offered only when the browser says an approval was answered from somewhere else: a failed one says nothing of where.
  // Nor does one by a key this browser no longer uses: the stored one is asked, since another tab may have changed it.
  const answeredBy = (cred: Credential | null, by: string) => {
    const where = whereIs(cred);
    if (where === "unknown" || !env.store.next || !isComputer(env.ua, env.touchPoints)) return;
    void Promise.all([canHere(env), env.store.load()]).then(([can, d]) => {
      const was = get(env.ls, MOVE);
      if (d?.credential !== by) return;
      if (where === "here" && was === "offer") mark(null);
      if (where === "elsewhere" && !was && can) mark("offer");
    }, noop);
  };
  const goMove = () => {
    if (moving || next) return;
    setMoveError(null);
    setMoving(true);
    const { add, drop } = env.store.next!;
    setUpDevice({ credentials: env.credentials, ua: env.ua, touchPoints: env.touchPoints, standalone: env.standalone, keep: (d) => add(d, deviceRef.current?.id ?? null), drop })
      .then((d) => {
        if (d.enroll) setSent(get(env.ls, SENT));
        else went(d.id);
        setNext(d);
        mark("sent");
      })
      .catch(async (e) => {
        const f = e instanceof SetUpError ? e.failure : "other";
        setMoveError(f === "elsewhere" ? ELSEWHERE(key, await canHere(env)) : f === "cancelled" ? "Cancelled. Nothing changed." : f === "nopasskey" ? "This browser can't make a key here. Nothing changed." : SETUP_FAILED[f]);
      })
      .finally(() => setMoving(false));
  };
  // Over only by home's word, its result: a board may name none waiting before home has said how it ended. If that word
  // was missed, over once no card could be up any more: by home's clock, from the first board made since the key was. The
  // new one is taken up only once it is on the list, whatever else the list is without. What can't be saved is tried
  // again on the next board, and the card stays as it is till then.
  useEffect(() => {
    if (!next || next.from || !board || (next.after && !(Date.parse(board.madeAt) > Date.parse(next.after)))) return;
    void env.store.next?.saw(next.id, board.madeAt).then((d) => d && setNext(d), noop);
  }, [env, next, board]);
  const listed = !!next && !!devices?.some((d) => d.id === next.id);
  const word = next ? board?.answers?.find((r) => r.nonce === next.nonce && r.state !== "applied") : undefined;
  const said = word?.state;
  const why = word?.why;
  const late = !!next?.from && enrolled && board?.enrolling?.id !== next.id && Date.parse(board!.madeAt) - Date.parse(next.from) >= ENROLL_TAKE_MS + ENROLL_OPEN_MS;
  const lone = !!alone;
  const fate = !next ? null : listed ? "listed" : said || late ? "over" : null;
  useEffect(() => {
    if (!next || !fate) return;
    if (fate === "over") {
      void env.store.next?.drop(next.id).then(() => {
        // Only its time running out may be offered again, and not over a no from another tab.
        const again = said === "expired" && get(env.ls, MOVE) !== "no";
        setNext(null);
        mark(!again ? "no" : lone ? null : "offer");
        if (lone) return setError(NOT_ADDED(why));
        setMoveError(again ? `${NOT_ADDED(why)} You can try again.` : null);
        setTold(again ? null : { line: NOT_ADDED(why), again: true });
      }, noop);
      return;
    }
    void env.store.next?.take(next.id).then(async (d) => {
      if (!d) return setNext(await env.store.next!.load()); // another tab ended it
      const was = deviceRef.current?.id;
      if (was && was !== d.id && get(env.ls, OLD) !== `kept ${was}`) setOld(was); // he may have said so in another tab
      setNext(null);
      setDevice(d);
      flag(HAD, d.id);
      flag(SEEN, d.id);
      mark(null);
    }).catch(noop);
  }, [env, next, fate, said, why, board, lone, flag, mark, setOld]);
  const old = row && devices?.find((d) => d.id === oldId && d.id !== row.id && d.label === row.label);
  const twice = old ? { line: `The key on this computer is in use now. Your list has ${old.label} more than once: this computer's old one is device ${tagOf(old.id, devices!)}. Ask Cain to remove it.`, again: false } : null;
  const tell = next || offer === "offer" ? null : (told ?? twice);
  const move: Move | null =
    phase !== "ready" || !(next || tell || offer === "offer")
      ? null
      : { step: next ? "waiting" : moving ? "busy" : "offer", code: next && stands === "yours" ? next.code : null, key, error: moveError, told: tell, go: goMove, no: () => (old && tell === twice ? setOld(`kept ${old.id}`) : mark("no")), left };

  const startOver = useCallback(() => {
    // Only the new one: the key before it may still be good.
    if (alone && deviceRef.current) return void env.store.next?.drop(alone.id).then(() => (setNext(null), mark(null)), noop);
    const id = deviceRef.current?.id ?? null;
    if (id) forgetFloors(env.ls, id);
    put(env.ls, OLD_FLOOR, null);
    setOld(null);
    forgetSeen(env.ls);
    setDevice(null);
    setNext(null);
    left();
    mark(null);
    setError(null);
    setOwnSeen(null);
    flag(HAD, null);
    flag(SEEN, null);
    void env.store.clear(id);
  }, [env, alone, flag, mark, left, setOld]);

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
              answeredBy(cred, d.credential);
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
  const code = asked && enrollment === "yours" ? asked.code : null;
  const vague = !!asked && !asked.here && isComputer(env.ua, env.touchPoints);
  // No lock only where the browser looks like a computer now and his list calls it one. Taken off the list, it is removed.
  const looks = isComputer(env.ua, env.touchPoints);
  const lock = device && !removed ? { device: device.id, passkey: device.credential, free: looks && called === `${device.id} true` } : null;
  // A computer the list hasn't been read for yet: only the board says whether it is one of his. Until then it is as unread.
  const unknown = phase === "waiting" && !board && looks && !called?.startsWith(`${device?.id} `);
  const value: Answering = { phase: unknown ? "loading" : phase, note, enrollment, code, id: phase === "ready" && device ? device.id : null, homeTip, error, pending, setUp, startOver, choose, clear, prove: device && !removed && !unknown ? () => prove(env.credentials, device.credential) : null, slow: slow && !loaded ? () => setTries((n) => n + 1) : null, lock: unknown ? null : lock, vague, move };
  const talking = useTalkingLive({ ls: env.ls, device, phase, talk: board?.talk, results: board?.answers, refetch: q.refetch, now });
  const sealed = { device, phase, removed: removed && !next, ls: env.ls, board: !!board, inbox: board?.talk?.inbox, now };
  const calendar = useCalendarLive({ ...sealed, copy: env.store });
  const owed = useOwedLive(sealed);
  const life = useLifeLive(sealed);
  const house = useHouseLive(sealed);
  return (
    <AnsweringContext.Provider value={value}>
      <TalkingContext.Provider value={talking}>
        <CalendarContext.Provider value={calendar}>
          <OwedContext.Provider value={owed}>
            <LifeContext.Provider value={life}>
              <HouseContext.Provider value={house}>
                <Unread.Provider value={value.phase === "loading" && !value.slow}>{children}</Unread.Provider>
              </HouseContext.Provider>
            </LifeContext.Provider>
          </OwedContext.Provider>
        </CalendarContext.Provider>
      </TalkingContext.Provider>
    </AnsweringContext.Provider>
  );
}
