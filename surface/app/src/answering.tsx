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
import { deviceStore, getOptions, setUp as setUpDevice, SetUpError, whereIs, type keepCalendar, type StoredDevice } from "./device";
import { carry, found, planOf, readSlots, unsent, type Slots } from "./slots";
import { HouseContext, useHouseLive } from "./house-live";
import { ActsContext, passOn, useActsLive } from "./acts";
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
  vague?: boolean; // the browser didn't say where it saved the key that waits
  move?: Move | null; // a key to make on this computer, or that waits
}
export interface Move {
  step: "offer" | "busy" | "waiting";
  code: string | null; // while home holds it
  key?: string; // what answers here, if it has a name we know
  error: string | null;
  unsent: boolean;
  told: { line: string; again: boolean; had?: string | null } | null; // how it ended, or that the old one is listed too
  go: () => void;
  no: () => void; // keep using the phone, or keep both
  left: () => void; // he left the page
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
// Whether to offer a key made on this computer: "offer"; "sent", one waits for home; "no", he said no.
const MOVE = "cain-answers-move";
const OLD = "cain-answers-old"; // the device the new one took the place of. "kept <id>": he keeps both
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
const NO_ROOM = "Your new key is ready, but this browser has no room to bring your waiting taps along. The old key stays in use until they are sent.";
const ELSEWHERE = (key: string | undefined, can: boolean) =>
  `That key wasn't made on this computer, so it isn't used here. ${
    can
      ? `Try again and ${key ? `choose ${key}, not your phone` : "save it on this computer, not on your phone"}.`
      : `${key ? `${key} isn't set up here` : "This computer can't check that it's you"}, so answer in Discord instead. You can delete the unused key from your phone.`
  }`;
const builtIn = async () => (await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.()) === true;
const canHere = (env: WebEnv) => (env.builtIn ?? builtIn)().catch(() => true);
// What the card that removes a device names it by (home's link/core.ts deviceTag).
const tagOf = (id: string, all: { id: string }[]) => (all.filter((d) => d.id.startsWith(id.slice(0, 8))).length > 1 ? id : id.slice(0, 8));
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
const MOVE_FAILED: Partial<typeof SETUP_FAILED> = { cancelled: "Cancelled. Nothing changed.", nopasskey: "This browser can't make a key here. Nothing changed." };

export interface WebEnv {
  credentials: CredentialsContainer;
  // addBox: device.ts withBox (none: no box key, as when it can't be made), the box key added in one transaction (null when it couldn't be made or kept).
  store: {
    load: () => Promise<StoredDevice | null>;
    // Both leave another tab's device as it is (device.ts saveDevice, clearDevice). save says which one is kept (none said: d).
    save: (d: StoredDevice, from: string | null) => Promise<StoredDevice | null | void>;
    clear: (id: string | null, back?: StoredDevice | null) => Promise<void>;
    addBox?: (d: StoredDevice) => Promise<StoredDevice | null>;
    stay?: (id: string) => Promise<unknown>; // his no, kept with the device
    // The calendar's sealed parcel where a service worker can read it (device.ts keepCalendar, dropCalendar).
    keep?: (c: Parameters<typeof keepCalendar>[1]) => Promise<unknown>;
    drop?: (but?: string) => Promise<unknown>;
    next?: ReturnType<typeof deviceStore>["next"]; // none: no offer
  };
  builtIn?: () => Promise<boolean>; // it can check him itself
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
    return { credentials: navigator.credentials, store: deviceStore(indexedDB), ua: nav.userAgent, touchPoints: nav.maxTouchPoints ?? 0, standalone, ls };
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

// A mark that can't be written is taken away: the one before it is no longer true.
const swap = (ls: Storage | null, k: string, v: string | null) => {
  put(ls, k, v);
  if (v !== null && get(ls, k) !== v) put(ls, k, null);
};
// Why home turned a key away when it wasn't him. Anything else, or no word of one that was sent, may have been his No.
const NOT_HIM = /^(another device is waiting|\d+ devices are already|its code matches)/;

const postAct = (e: Envelope) => postTimed(postEnvelope, e);

// env: only tests hand one in (a stand-in browser); the app reads the real one.
export function AnsweringProvider({ children, env: given }: { children: ReactNode; env?: WebEnv | null }) {
  const env = useMemo(() => (given === undefined ? webEnv() : given), [given]);
  return env ? <Live env={env}>{children}</Live> : <>{children}</>;
}

function Live({ env, children }: { env: WebEnv; children: ReactNode }) {
  const now = useNow();
  const [slots, setSlots] = useState<Slots>({ device: undefined, next: undefined });
  const held = useRef(slots);
  const hold = useCallback((s: Slots) => setSlots((held.current = s)), []);
  const reads = useRef(0);
  const [slow, setSlow] = useState(false);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState<"here" | "beside" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending[]>(() => readPending(env.ls, new Date()));
  const [flags, setFlags] = useState(() => ({ had: get(env.ls, HAD), seen: get(env.ls, SEEN), computer: get(env.ls, COMPUTER), tip: get(env.ls, TIP) }));
  // The device id whose own enrollment the signed snapshot has shown as waiting, so its going (his No, or its
  // time running out) reads as ended, not as not sent yet.
  const [ownSeen, setOwnSeen] = useState<string | null>(null);
  // The tap reads the device from here: already in memory, never an IndexedDB read in between.
  const deviceRef = useRef<StoredDevice | null>(null);
  const boardRef = useRef<Board | undefined>(undefined);
  const [offer, setOffer] = useState(() => get(env.ls, MOVE));
  const said = useRef(offer); // for a browser that won't keep it
  // In doubt there is no offer: none where the browser wouldn't keep his answer to it, and a no outlasts an offer still stored.
  const mark = useCallback((v: string | null) => (swap(env.ls, MOVE, v), setOffer((said.current = v === "offer" && get(env.ls, MOVE) !== v ? null : v))), [env]);
  const marked = useCallback(() => {
    const v = get(env.ls, MOVE) ?? said.current;
    return v === "offer" && said.current === "no" ? "no" : v;
  }, [env]);
  const never = useCallback((id?: string) => {
    mark("no");
    if (id) void env.store.stay?.(id).catch(noop);
  }, [env, mark]);
  const [oldId, setOldId] = useState(() => get(env.ls, OLD));
  const setOld = useCallback((v: string | null) => (swap(env.ls, OLD, v), setOldId(v)), [env]);

  // As stored now. What this tab did meanwhile is newer.
  const read = useCallback(async () => {
    const was = held.current;
    const nth = ++reads.current;
    const sent = marked() === "sent";
    const now = found(was, await readSlots(env.store), boardRef.current);
    if (now.device === undefined || now.next === undefined) setSlow(true);
    // One set up before talking on the site gets its box key now (device.ts withBox).
    const d = now.device;
    if (d && !d.box) now.device = (await (env.store.addBox?.(d) ?? Promise.resolve(null)).catch(() => null)) ?? d;
    if (now.device) moveFloor(env.ls, now.device.id);
    if (held.current !== was || nth !== reads.current) return; // a later read has the word
    if (now.device?.stay && !now.next) mark("no");
    hold(now);
    // "sent" with none there: its end was broken off, and may have been his No.
    if (sent && now.next === null && now.device !== undefined && marked() === "sent") mark(now.device?.id === get(env.ls, HAD) && isComputer(env.ua, env.touchPoints) ? "no" : null);
  }, [env, hold, mark, marked]);
  useEffect(() => {
    const limit = setTimeout(() => setSlow(true), KEYS_MS);
    void read();
    return () => clearTimeout(limit);
  }, [read, tries]);
  // Another tab did something.
  useEffect(() => {
    const told = (e: StorageEvent) => {
      if (![MOVE, OLD, HAD, SENT].includes(e.key!)) return;
      setSent(get(env.ls, SENT));
      setOffer((said.current = get(env.ls, MOVE) && marked()));
      setOldId(get(env.ls, OLD));
      setFlags((f) => ({ ...f, had: get(env.ls, HAD) }));
      void read();
    };
    window.addEventListener("storage", told);
    return () => window.removeEventListener("storage", told);
  }, [env, marked, read]);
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
  const [sent, setSent] = useState(() => get(env.ls, SENT));
  const { next } = slots;
  const plan = planOf(slots, board, flags.seen);
  const { use: device, removed, alone, word, todo } = plan;
  deviceRef.current = device;
  boardRef.current = board;
  const row = device && devices?.find((d) => d.id === device.id);
  const enrolled = !!row;
  // Whether his list calls this device a computer, as it says now or, before the board is here, as it last said.
  const called = row ? `${row.id} ${isComputerLabel(row.label)}` : flags.computer;
  useEffect(() => {
    if (enrolled && device && flags.seen !== device.id) flag(SEEN, device.id);
    if (enrolled && flags.computer !== called) flag(COMPUTER, called);
  }, [enrolled, device, flags.seen, flags.computer, called, flag]);

  const loaded = plan.phase !== "loading";
  const phase: Phase = loaded && busy === "here" ? "busy" : plan.phase;
  const note = phase !== "none" ? null : removed ? "removed" : flags.had ? "lost" : null;
  // The set-up that waits on home.
  const asked = phase === "waiting" && !alone ? device : next;
  const stands = asked ? enrollmentOf(asked, board?.enrolling, ownSeen === asked.id, now, unsent(asked, sent)) : null;
  const enrollment = phase === "waiting" ? stands : null;
  useEffect(() => {
    if (stands === "yours" && asked) (setOwnSeen(asked.id), setSent(asked.id));
  }, [stands, asked]);
  useEffect(() => put(env.ls, SENT, sent), [env, sent]);
  // The same signed enrollment again until the site has it or home names it: home takes one id once.
  const resend = stands === "unsure" || (asked && asked === next && unsent(asked, sent)) ? asked : null;
  useEffect(() => {
    if (!resend?.enroll) return;
    let live = true;
    const again = async () => {
      const s = await readSlots(env.store);
      if (![s.device?.id, s.next?.id].includes(resend.id)) return void read();
      const p = await postEnvelope(DEVICES_PATH, resend.enroll!);
      if (live && p.ok) setSent(resend.id);
    };
    const t = setInterval(again, ENROLL_AGAIN_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [env, resend, read]);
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

  const [moveError, setMoveError] = useState<string | null>(null);
  const begin = useCallback((as: "here" | "beside") => {
    if (busy) return;
    const fail = as === "here" ? setError : setMoveError;
    fail(null);
    setBusy(as);
    // Set-up asks for the passkey first thing, inside this tap (device.ts setUp).
    const { store } = env;
    const before = held.current.device ?? null;
    // With a key here, even one off his list, the new one waits beside it.
    const beside = before ? store.next : undefined;
    setUpDevice({ credentials: env.credentials, ua: env.ua, touchPoints: env.touchPoints, standalone: env.standalone, keep: async (d) => (await (beside?.add ?? store.save)({ ...d, home: boardRef.current?.madeAt }, before?.id ?? null)) ?? d })
      .then((d) => {
        setSent(d.enroll ? get(env.ls, SENT) : d.id); // another tab's may have gone already
        if (!beside) (flag(HAD, d.id), flag(SEEN, null));
        if (isAppleTouch(env.ua, env.touchPoints) && !env.standalone) flag(TIP, "shown");
        hold(beside ? { ...held.current, next: d } : { device: d, next: null });
        mark(beside ? "sent" : null);
        void (navigator as Navigator & { storage?: { persist?: () => Promise<boolean> } }).storage?.persist?.().catch(() => false);
      })
      .catch(async (e) => {
        const f = e instanceof SetUpError ? e.failure : "other";
        fail(f === "elsewhere" ? ELSEWHERE(keyHere(env), await canHere(env)) : ((as === "beside" && MOVE_FAILED[f]) || SETUP_FAILED[f]));
      })
      .finally(() => (setBusy(null), void read()));
  }, [busy, env, flag, hold, mark, read]);
  const setUp = () => begin("here");

  const [told, setTold] = useState<Move["told"]>(null);
  const [noRoom, setNoRoom] = useState(false);
  const left = useCallback(() => (setTold(null), setMoveError(null)), []);
  // Offered only when the browser says the key stored now answered from elsewhere.
  const answeredBy = (cred: Credential | null, by: string) => {
    const where = whereIs(cred);
    if (where === "unknown" || !env.store.next || !isComputer(env.ua, env.touchPoints)) return;
    void Promise.all([canHere(env), env.store.load()]).then(([can, d]) => {
      if (d?.credential !== by) return;
      if (where === "here" && marked() === "offer") mark(null);
      if (where === "elsewhere" && !marked() && can) mark("offer");
    }, noop);
  };
  // What the board asks for (slots.ts). What fails is tried again.
  useEffect(() => {
    if (!board || !todo) return;
    if (todo === "read") return void (slow && read());
    const was = held.current;
    // His taps are kept under each device's own keys, so they go over before the new one takes the old one's place: nothing
    // opens them after. With no room for one that waits, the old one goes on, and each new board tries again. Off his list
    // it can send nothing more.
    const as = (d: Slots["device"]) => d?.box && { id: d.id, key: d.pair.privateKey, box: d.box };
    const [from, to] = [as(was.device), as(was.next)], own = !!devices?.some((d) => d.id === was.device?.id);
    const given = todo === "take" && from && to && from.id !== to.id ? passOn(env.ls, from, to, own).catch(() => (own ? null : noop)) : Promise.resolve(noop);
    void given.then(async (drop) => {
      setNoRoom(!drop);
      if (!drop) return;
      const s = await carry(env.store, was, todo).catch(() => null);
      if (!s) return; // not saved: both keep their taps, and the next board tries again
      if (s.device?.id === was.next?.id) drop();
      // How it ended is written down for these keys also when a later read has the slots already; not once he did something else.
      const at = held.current, [mine, its] = [was.device?.id, was.next?.id];
      if (at === was) hold(s);
      else if (todo === "take" ? ![at.device?.id, at.next?.id].includes(its) : at.device?.id !== mine || (at.next && at.next.id !== its)) return;
      if (todo === "drop") {
        // Offered again only when it surely wasn't his No. Once its card was up here, home refuses for nothing else.
        const line = `The new key wasn't added, so nothing changed.${word?.why ? ` Home says: ${word.why.replace(/\.$/, "")}.` : word ? "" : " No word of it came from home."}`;
        const his = word ? word.state === "refused" && (ownSeen === its || !NOT_HIM.test(word.why ?? "")) : !(was.next && unsent(was.next, sent));
        if (marked() === "no" || (his && !alone)) never(mine);
        else mark(alone ? null : "offer");
        if (alone) return setError(line);
        setTold({ line, again: true, had: flags.had });
      }
      if (todo !== "take" || s.device?.id !== was.next?.id || !s.device) return;
      const old = was.device?.id;
      if (old && old !== s.device.id && get(env.ls, OLD) !== `kept ${old}`) setOld(old);
      mark(null); // before HAD, or another tab takes this for one broken off
      flag(SEEN, s.device.id);
      flag(HAD, s.device.id);
    });
  }, [env, board, todo]); // eslint-disable-line react-hooks/exhaustive-deps
  const old = row && devices?.find((d) => d.id === oldId && d.id !== row.id && d.label === row.label);
  const twice = old ? { line: `The key on this computer is in use now. Your list has ${old.label} more than once: this computer's old one is device ${tagOf(old.id, devices!)}. Ask Cain to remove it.`, again: false } : null;
  // Old news once another is in use.
  const tell = next ? (noRoom ? { line: NO_ROOM, again: false } : null) : told?.had === flags.had ? told : offer === "offer" ? null : twice;
  const move: Move | null =
    phase !== "ready" || next === undefined || !(next || (isComputer(env.ua, env.touchPoints) && (tell || offer === "offer")))
      ? null
      : { step: next ? "waiting" : busy ? "busy" : "offer", code: next && !noRoom && stands === "yours" ? next.code : null, key: keyHere(env), error: next || tell?.again === false ? null : moveError, unsent: !!next && unsent(next, sent), told: tell, go: () => begin("beside"), no: () => (old && tell === twice ? setOld(`kept ${old.id}`) : never(slots.device?.id)), left };

  const startOver = useCallback(() => void (async () => {
    // Only the new one, if the one before may still be good.
    const part = alone && held.current.device ? alone.id : null;
    const id = held.current.device?.id ?? null;
    try {
      await (part ? env.store.next!.drop(part) : env.store.clear(id));
    } catch {
      return setError("That couldn't be cleared. Try again.");
    }
    hold({ device: part ? held.current.device : null, next: null });
    mark(null);
    // Adding that one would add a key this browser no longer has.
    setError(asked && stands !== "ended" ? "If Discord still shows a card for the set-up before, tap No on it." : null);
    void read(); // another tab's stays
    if (part) return;
    if (id) {
      forgetFloors(env.ls, id);
      void forgetActs(env.ls, id, webLocks()).catch(() => undefined); // marked already, so none is written or sent
    }
    put(env.ls, OLD_FLOOR, null);
    put(env.ls, TOLD_KEY, null);
    forgetSeen(env.ls);
    setOld(null);
    left();
    setOwnSeen(null);
    flag(HAD, null);
    flag(SEEN, null);
  })(), [env, alone, asked, stands, flag, hold, mark, left, setOld, read]);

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
  // No lock only where the browser looks like a computer now and his list calls it one. Taken off the list, it is removed.
  const looks = isComputer(env.ua, env.touchPoints);
  const vague = !!asked && !asked.here && looks;
  const lock = device && !removed ? { device: device.id, passkey: device.credential, free: looks && called === `${device.id} true` } : null;
  // A computer the list hasn't been read for yet: only the board says whether it is one of his. Until then it is as unread.
  const unknown = phase === "waiting" && !board && looks && !called?.startsWith(`${device?.id} `);
  const value: Answering = { phase: unknown ? "loading" : phase, note, enrollment, code, id: phase === "ready" && device ? device.id : null, homeTip, error, pending, setUp, startOver, choose, clear, prove: device && !removed && !unknown ? () => prove(env.credentials, device.credential) : null, slow: slow && !loaded ? () => setTries((n) => n + 1) : null, lock: unknown ? null : lock };
  const talking = useTalkingLive({ ls: env.ls, device, phase, talk: board?.talk, results: board?.answers, refetch: q.refetch, now });
  const sealed = { device, phase, removed: removed && next === null, ls: env.ls, board: !!board, inbox: board?.talk?.inbox, now };
  const calendar = useCalendarLive({ ...sealed, copy: env.store });
  const owed = useOwedLive(sealed);
  const life = useLifeLive(sealed);
  const house = useHouseLive(sealed);
  const sender = useMemo(() => (phase === "ready" && device?.box ? { id: device.id, key: device.pair.privateKey, box: device.box } : null), [phase, device]);
  const acts = useActsLive({ sender, ls: env.ls, inbox: board?.talk?.inbox, answers: board?.answers, board: board?.madeAt, post: postAct, refetch: q.refetch, life });
  return (
    <AnsweringContext.Provider value={{ ...value, vague, move }}>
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
