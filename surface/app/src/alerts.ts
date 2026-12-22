// Alerts on this device (surface/README.md, Alerts): what the browser allows, what the Worker holds, and the one tap
// that turns them on or off. The words are in components/Alerts.tsx; the push itself is shown by public/sw.js.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";
import { systemOf, WRITE_HEADER } from "./answers";

const PATH = "/alerts";
// Set while he has alerts on here, so ones the browser or a push service ended are put back or said to have stopped.
export const WANTED = "cain-alerts-on";

// notsetup: the Worker has no sending key, or no such route yet. homescreen: an iPhone or iPad outside the Home
// Screen app. notready: no worker here can show an alert yet. blocked: refused in the device's settings. stopped:
// he had them on and they ended. failing: on, but the last one didn't get through to this device. unknown: the Worker couldn't be asked.
export type Alerts = "notsetup" | "homescreen" | "unsupported" | "notready" | "blocked" | "off" | "stopped" | "on" | "failing" | "unknown";
export interface Look {
  state: Alerts;
  // What turning them on needs, found beforehand: iOS wants the ask made straight from his tap.
  ready?: { key: string; reg: ServiceWorkerRegistration };
}
interface Answer {
  key: string | null;
  on: boolean;
  last: string[];
  failing: boolean;
}

// Null: no answer from the Worker. "none": something else answered there (a Worker from before alerts).
async function ask(body?: { url: string; on?: boolean }): Promise<Answer | "none" | null> {
  try {
    const post: RequestInit = body ? { method: "POST", headers: { "content-type": "application/json", [WRITE_HEADER]: "alerts" }, body: JSON.stringify(body) } : {};
    const res = await fetch(PATH, { ...post, cache: "no-store", credentials: "same-origin", redirect: "manual", signal: AbortSignal.timeout(15_000) });
    if (res.status === 404 || (res.ok && !/json/.test(res.headers.get("content-type") ?? ""))) return "none";
    const a = res.ok ? ((await res.json()) as { v?: unknown; key?: unknown; on?: unknown; last?: unknown; failed?: unknown }) : null;
    if (a?.v !== 1) return null;
    return { key: typeof a.key === "string" ? a.key : null, on: a.on === true, last: Array.isArray(a.last) ? a.last.map(String) : [], failing: !!a.failed };
  } catch {
    return null;
  }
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

export async function look(): Promise<Look> {
  const a = await ask();
  if (!a) return { state: "unknown" };
  if (a === "none" || !a.key) return { state: "notsetup" };
  if (isApple() && !onHomeScreen()) return { state: "homescreen" };
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return { state: "unsupported" };
  if (Notification.permission === "denied") return { state: "blocked" };
  const reg = await worker();
  if (!reg) return { state: "notready" };
  const ready = { key: a.key, reg };
  const sub = await reg.pushManager.getSubscription();
  if (sub && b64url(sub.options.applicationServerKey) === a.key) {
    const held = await ask({ url: sub.endpoint });
    if (!held || held === "none") return { state: "unknown" };
    if (held.on) return { state: held.failing ? "failing" : "on", ready };
  }
  if (!(await AsyncStorage.getItem(WANTED))) return { state: "off", ready };
  // He had them on here: put back without asking him when the browser allows it.
  const back = Notification.permission === "granted" ? await turnOn(ready) : "off";
  return { state: back === "on" ? "on" : "stopped", ready };
}

// Called straight from his tap. "failed": nothing changed.
export async function turnOn({ key, reg }: NonNullable<Look["ready"]>): Promise<"on" | "off" | "blocked" | "failed"> {
  try {
    const said = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
    if (said !== "granted") return said === "denied" ? "blocked" : "off";
    let sub = await reg.pushManager.getSubscription();
    if (sub && b64url(sub.options.applicationServerKey) !== key) {
      await ask({ url: sub.endpoint, on: false });
      await sub.unsubscribe();
      sub = null;
    }
    // Some browsers never answer this one.
    sub ??= await within(30_000, reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
    if (!sub) return "failed";
    const a = await ask({ url: sub.endpoint, on: true });
    if (!a || a === "none" || !a.on) return "failed";
    await AsyncStorage.setItem(WANTED, "1");
    return "on";
  } catch {
    return "failed";
  }
}

// Off when either side let go: the Worker forgets the address, or the browser ends it (and the Worker forgets it at
// the next alert).
export async function turnOff({ reg }: NonNullable<Look["ready"]>): Promise<"off" | "failed"> {
  try {
    const sub = await reg.pushManager.getSubscription();
    const a = sub && (await ask({ url: sub.endpoint, on: false }));
    const ended = !sub || (await sub.unsubscribe().catch(() => false));
    if (!ended && !(a && a !== "none")) return "failed";
    await AsyncStorage.removeItem(WANTED);
    return "off";
  } catch {
    return "failed";
  }
}

// The questions the last alert was about, or null when it can't be asked.
export async function alerted(): Promise<string[] | null> {
  const a = await ask();
  return a && a !== "none" ? a.last : null;
}

// Whether the alert he just tapped was about something no longer waiting: Home says so until he leaves the site.
let over = false;
const hearers = new Set<() => void>();
export function setOver(v: boolean) {
  over = v;
  for (const h of hearers) h();
}
export const useOver = () => useSyncExternalStore((h) => (hearers.add(h), () => void hearers.delete(h)), () => over);

// A tapped alert, with the site already open.
export function onAlertTap(go: () => void): () => void {
  const sw = typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
  if (!sw) return () => {};
  const hear = (e: MessageEvent) => {
    if ((e.data as { question?: unknown } | null)?.question === true) go();
  };
  sw.addEventListener("message", hear);
  return () => sw.removeEventListener?.("message", hear);
}
