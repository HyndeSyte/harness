// Alerts on this device (surface/README.md, Alerts): what the browser allows, what the Worker holds, and the one tap
// that turns them on or off. The words are in components/Alerts.tsx; the push itself is shown by public/sw.js.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";
import { browserOf, systemOf, WRITE_HEADER } from "./answers";
import { count } from "./counts";

const PATH = "/alerts";
// Set while he has alerts on here, so ones the browser or a push service ended are put back or said to have stopped. It
// holds the address the Worker was last given: a browser can lose that by itself, and only the Worker still knows it.
export const WANTED = "cain-alerts-on";

// notsetup: the Worker has no sending key, or no such route yet. homescreen: an iPhone or iPad outside the Home
// Screen app. notready: no worker here can show an alert yet. blocked: refused in the device's settings. stopped:
// he had them on and they ended. ended: the same, and the Worker can't turn any on now. back: they had ended, and are on again as of now. failing: on, but the last one didn't
// get through to this device. unknown: the Worker couldn't be asked.
export type Alerts = "notsetup" | "homescreen" | "unsupported" | "notready" | "blocked" | "off" | "stopped" | "ended" | "back" | "on" | "failing" | "unknown";
export interface Look {
  state: Alerts;
  // His other devices whose alerts stopped, by name, and when.
  elsewhere?: Record<string, string>;
  // What turning them on needs, found beforehand: iOS wants the ask made straight from his tap.
  ready?: { key: string; reg: ServiceWorkerRegistration };
}
interface Answer {
  key: string | null;
  on: boolean;
  last: string[];
  failing: boolean;
  stopped: Record<string, string>;
}

// Whether the site's Worker has this route, once it has said. Nothing is posted to it before that.
let has: boolean | undefined;
export const hasRoute = async () => has ?? (await ask(), has);
// Null: no answer from the Worker. "none": something else answered there (a Worker from before alerts). "full": as many
// devices have alerts on as it keeps.
async function ask(body?: { url: string; on?: boolean; name?: string } | { opened: true | string[] }): Promise<Answer | "none" | "full" | null> {
  if (body && !has) {
    const a = await ask();
    if (!a || a === "none") return a;
  }
  try {
    const post: RequestInit = body ? { method: "POST", headers: { "content-type": "application/json", [WRITE_HEADER]: "alerts" }, body: JSON.stringify(body) } : {};
    const res = await fetch(PATH, { ...post, cache: "no-store", credentials: "same-origin", redirect: "manual", signal: AbortSignal.timeout(15_000) });
    if (res.status === 404 || (res.ok && !/json/.test(res.headers.get("content-type") ?? ""))) return (has = false), "none";
    if (res.status === 507) return "full";
    const a = res.ok ? ((await res.json()) as { v?: unknown; key?: unknown; on?: unknown; last?: unknown; failed?: unknown; stopped?: Record<string, string> }) : null;
    if (a?.v !== 1) return null;
    has = true;
    return { key: typeof a.key === "string" ? a.key : null, on: a.on === true, last: Array.isArray(a.last) ? a.last.map(String) : [], failing: !!a.failed, stopped: a.stopped ?? {} };
  } catch {
    return null;
  }
}

const real = (a: Answer | string | null) => (typeof a === "string" ? null : a);

// Addresses that ended here when he turned alerts off, but the Worker hasn't heard so: it is told at the next check, or
// it would count a device that is off.
const UNHEARD = "cain-alerts-unheard";
const unheard = async () => ((await AsyncStorage.getItem(UNHEARD)) ?? "").split("\n").filter(Boolean);
// Read again just before it is written, so another tab's stay.
const keep = async (heard: string[], more: string[] = []) => AsyncStorage.setItem(UNHEARD, [...new Set([...(await unheard()), ...more])].filter((u) => !heard.includes(u)).join("\n"));
// Tells the Worker they are off. The ones it heard of.
async function letGo(): Promise<string[]> {
  const heard: string[] = [];
  for (const url of await unheard()) if (real(await ask({ url, on: false, name: here() }))?.key) heard.push(url);
  return heard;
}

const within = <T>(ms: number, p: Promise<T>) => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);

// The worker in place, if it is one that shows alerts (public/sw.js answers; the off switch doesn't).
async function worker(): Promise<ServiceWorkerRegistration | null> {
  const reg = await within(10_000, navigator.serviceWorker.ready);
  if (!reg?.active) return null;
  const { port1, port2 } = new MessageChannel();
  const yes = new Promise<boolean>((r) => (port1.onmessage = () => r(true)));
  reg.active.postMessage("alerts?", [port2]);
  const ok = await within(3000, yes);
  port1.close();
  return ok ? reg : null;
}

const b64url = (b: ArrayBuffer | null | undefined) => (b ? btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : "");
const isApple = () => /^iP/.test(systemOf(navigator.userAgent, navigator.maxTouchPoints));
const onHomeScreen = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
// This device as the site names it, in the site's own fixed words: "Safari on iPhone".
const here = () => `${browserOf(navigator.userAgent, navigator.maxTouchPoints, onHomeScreen())} on ${systemOf(navigator.userAgent, navigator.maxTouchPoints)}`;

export async function look(): Promise<Look> {
  const still = sinceNow();
  const a = await ask();
  if (!a) return { state: "unknown" };
  if (typeof a === "string" || !a.key) return (await AsyncStorage.getItem(WANTED)) ? { state: "ended", elsewhere: {} } : { state: "notsetup" };
  if ((await unheard()).length) await keep(await letGo());
  return { ...(await lookHere(a.key, still)), elsewhere: Object.fromEntries(Object.entries(a.stopped).filter(([n]) => n !== here())) };
}

// What this device has already told him at the top of Home, so each stop is news once, though the Alerts line at the
// end of Home goes on saying it.
const SAID = "cain-alerts-said";
export async function news({ state, elsewhere }: Look): Promise<{ here: boolean; elsewhere: string[] }> {
  if (!elsewhere) return { here: false, elsewhere: [] };
  const mine = state === "back" ? state : state === "stopped" || state === "ended" ? "here" : "";
  const all = [...(mine ? [mine] : []), ...Object.entries(elsewhere).map(([n, at]) => `${n}, ${at}`)];
  const said = ((await AsyncStorage.getItem(SAID)) ?? "").split("\n");
  await AsyncStorage.setItem(SAID, all.join("\n"));
  const fresh = all.filter((n) => !said.includes(n));
  return { here: fresh.includes(mine), elsewhere: Object.keys(elsewhere).filter((n) => fresh.includes(`${n}, ${elsewhere[n]}`)) };
}

// Each tap of his that turns alerts on or off. What a check finds counts only while `still` holds: no tap since it
// began, and none under way.
let taps = 0;
let tapping = false;
export function sinceNow(): () => boolean {
  const at = tapping ? -1 : taps;
  return () => !tapping && at === taps;
}
// Checks turning them back on by themselves: all at once share one try, and his tap waits for it to end, so that his
// is the last word.
let backOn: Promise<Turned> | null = null;
async function his<T>(change: () => Promise<T>): Promise<T> {
  taps++;
  tapping = true;
  return change().finally(() => (tapping = false));
}

async function lookHere(key: string, still: () => boolean): Promise<Look> {
  if (isApple() && !onHomeScreen()) return { state: "homescreen" };
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return { state: "unsupported" };
  if (Notification.permission === "denied") {
    // Refused since he turned them on: the Worker lets go of the address, so it doesn't count a device that can show
    // nothing. WANTED stays, so allowing it again puts them back.
    const url = await AsyncStorage.getItem(WANTED);
    if (url && still()) await ask({ url, on: false });
    return { state: "blocked" };
  }
  const reg = await worker();
  if (!reg) return { state: "notready" };
  const ready = { key, reg };
  const sub = await reg.pushManager.getSubscription();
  if (sub && b64url(sub.options.applicationServerKey) === key) {
    const held = real(await ask({ url: sub.endpoint }));
    if (!held) return { state: "unknown" };
    if (held.on) return { state: held.failing ? "failing" : "on", ready };
  }
  if (!(await AsyncStorage.getItem(WANTED))) return { state: "off", ready };
  // He had them on here: put back without asking him when the browser allows it, and said, since a question may have
  // come without one.
  const back = Notification.permission === "granted" && still() ? await (backOn ??= putOn(ready, still).finally(() => (backOn = null))) : "off";
  return { state: back === "on" ? "back" : "stopped", ready };
}

// Called straight from his tap. "failed" and "full": nothing changed.
type Turned = "on" | "off" | "blocked" | "failed" | "full";
export const turnOn = (ready: NonNullable<Look["ready"]>): Promise<Turned> => {
  // Who had not answered when this try stopped: the device asked for its leave, its push service, or the Worker.
  // Nobody while the device's own storage is read or written: a fault there is not counted.
  const stop: Stop = { at: "refused" };
  return his(async () => {
    const said = Notification.permission === "granted" ? "granted" : await Notification.requestPermission().catch(() => null);
    if (said !== "granted") return said === "denied" ? "blocked" : said ? "off" : "failed";
    await backOn;
    return putOn(ready, undefined, stop);
  }).then((how) => {
    // Counted by how it ended, never why, so a try that failed can be told from no try (src/counts.ts).
    if (how === "on") count("on-worked");
    else if (how === "blocked" || how === "off") count("on-no");
    else if (stop.at) count(`on-${stop.at}`);
    return how;
  });
};
type Stop = { at: "refused" | "push" | "worker" | "" };
// With `anew`, by a check: the address the browser holds has ended, so it is given up for a new one, or the next alert
// would end the same way; and it goes no further once he has tapped.
async function putOn({ key, reg }: NonNullable<Look["ready"]>, anew?: () => boolean, stop: Stop = { at: "" }): Promise<Turned> {
  try {
    stop.at = "push";
    let sub = await reg.pushManager.getSubscription();
    // One the Worker no longer holds may be one its push service ended.
    const old = sub && (anew || b64url(sub.options.applicationServerKey) !== key || !real(await ask({ url: sub.endpoint }))?.on) ? sub : null;
    if (old) sub = null;
    stop.at = "";
    const wanted = await AsyncStorage.getItem(WANTED);
    stop.at = "worker";
    // The Worker lets go of every address before this one first. A push service may go on taking pushes for one the
    // browser lost, so it would stay on the Worker's list for good, and enough of them leave no room for a device.
    for (const url of new Set([old?.endpoint, wanted])) if (url && url !== sub?.endpoint && !(await ask({ url, on: false }))) return "failed";
    if (anew && !anew()) return "failed";
    stop.at = "push";
    // Some browsers never answer these two. With the old address not given up, a new one could be the same one again.
    if (old && (await within(30_000, old.unsubscribe())) === null) return "failed";
    sub ??= await within(30_000, reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
    if (!sub) return "failed";
    stop.at = "";
    await keep([sub.endpoint]); // the same address again: no check may still say it is off
    stop.at = "worker";
    const a = await ask({ url: sub.endpoint, on: true, name: here() });
    if (a === "full") return a;
    if (!real(a)?.on) return "failed";
    stop.at = "";
    await AsyncStorage.setItem(WANTED, sub.endpoint);
    return "on";
  } catch {
    return "failed";
  }
}

// Off when either side let go: the Worker forgets the address, or the browser ends it (and the Worker forgets it at
// the next check, told then). One the browser lost before, which only WANTED names, goes too.
export const turnOff = (ready: NonNullable<Look["ready"]>): Promise<"off" | "failed"> => his(async () => (await backOn, putOff(ready)));
async function putOff({ reg }: NonNullable<Look["ready"]>): Promise<"off" | "failed"> {
  const wanted = await AsyncStorage.getItem(WANTED).catch(() => null);
  let urls: string[] = [];
  // Back as it was when nothing changed.
  const failed = async () => (await keep(urls).catch(() => {}), wanted && (await AsyncStorage.setItem(WANTED, wanted).catch(() => {})), "failed" as const);
  try {
    // First, so a check in another tab doesn't turn them on again meanwhile.
    await AsyncStorage.removeItem(WANTED);
    const sub = await reg.pushManager.getSubscription();
    urls = [sub?.endpoint, wanted].filter((u) => !!u) as string[];
    await keep([], urls); // before the ask: a phone may sleep during it
    const heard = await letGo();
    const ended = !sub || (await within(30_000, sub.unsubscribe().catch(() => false)));
    if (!ended && !heard.includes(sub!.endpoint)) return failed();
    await keep(heard).catch(() => {}); // off by now, whatever becomes of this
    return "off";
  } catch {
    return failed();
  }
}

// He saw or answered these here. An alert still showing on this device goes once he has seen all it was about.
const seen = new Set<string>();
export async function clearAlert(ids: string[], about?: string[]): Promise<void> {
  for (const id of ids) seen.add(id);
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const showing = (await reg?.getNotifications({ tag: "question" })) ?? [];
    if (!showing.length) return;
    const last = about ?? real(await ask())?.last;
    if (last?.every((id) => seen.has(id))) for (const n of showing) n.close();
  } catch {}
}
// He has these questions on screen: none is told again in the morning. False: the Worker couldn't be told.
export async function sawQuestions(ids: string[]): Promise<boolean> {
  const a = await ask({ opened: ids });
  const got = real(a);
  if (got) await clearAlert(ids, got.last);
  return !!a;
}

// The questions the last alert was about, or null when it can't be asked. Only asked: he has opened them once they are
// on screen (sawQuestions), and until then the Worker tells them again in the morning.
export async function alerted(): Promise<string[] | null> {
  has = true; // an alert came, so it has
  const a = real(await ask());
  return a && a.last;
}

// What the top of Home says until he leaves the site: that the alert he just tapped was about something no longer
// waiting, or that alerts stopped somewhere.
export interface Notes {
  over: boolean;
  stopped: string | null;
}
const NONE: Notes = { over: false, stopped: null };
let notes = NONE;
const hearers = new Set<() => void>();
export function setNotes(v: Partial<Notes> | null) {
  notes = v ? { ...notes, ...v } : NONE;
  for (const h of hearers) h();
}
export const useNotes = () => useSyncExternalStore((h) => (hearers.add(h), () => void hearers.delete(h)), () => notes, () => NONE);

// A tapped alert, with the site already open.
export function onAlertTap(go: () => void): () => void {
  const sw = typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
  if (!sw) return () => {};
  const hear = (e: MessageEvent) => {
    if ((e.data as { question?: unknown } | null)?.question !== true) return;
    e.ports?.[0]?.postMessage(true); // taken: the worker needn't open the question itself
    go();
  };
  sw.addEventListener("message", hear);
  return () => sw.removeEventListener?.("message", hear);
}
