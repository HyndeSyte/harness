// Use counts (surface/README.md, Use counts): one line to the site's own Worker for each screen opened, with the
// kind of device and the screen's name, never which area or anything on it. The Worker adds the day. Sent a moment
// after the screen, waited for by nothing, and dropped when it fails. An opening with no signal is noted here instead,
// and counted once there is one.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { type Apart, NO_SIGNAL, SCREENS, systemOf } from "../../shared/visit";
import { hasRoute } from "./alerts";
import { WRITE_HEADER } from "./answers";

export type ScreenName = (typeof SCREENS)[number];

export function screenOf(path: string): ScreenName | null {
  const name = path.split("/")[1] || "home";
  return SCREENS.find((s) => s === name) ?? null;
}

// Counted too, by device alone (shared/visit.ts): Listen began to sound, and how a tap on Turn on ended. A tap on an
// alert is counted by the service worker (public/sw.js).
export function count(screen: ScreenName | Apart | null) {
  if (!screen || __DEV__ || typeof navigator === "undefined") return;
  setTimeout(async () => {
    try {
      if (!(await hasRoute())) return; // /alerts and /counts come with the same Worker
      if (await post(screen)) await (navigator.locks?.request(NOTE, tell) ?? tell()); // one open tab at a time
    } catch {
      // Not counted, and nothing else.
    }
  }, 1500);
}

async function post(screen: string): Promise<boolean> {
  const body = JSON.stringify({ device: systemOf(navigator.userAgent, navigator.maxTouchPoints), screen });
  return (await fetch("/counts", { method: "POST", headers: { "content-type": "application/json", [WRITE_HEADER]: "counts" }, body, credentials: "same-origin", redirect: "manual", keepalive: true })).ok;
}

// How many days' openings with no signal are still to be counted, and the last such day, so a day has one at most.
const NOTE = "cain-no-signal";
async function noted() {
  const [owed, day] = ((await AsyncStorage.getItem(NOTE)) ?? "").split(" ");
  return { owed: Number(owed) || 0, day };
}
let cold = typeof navigator !== "undefined" && navigator.onLine === false;
// A screen has his things on it. The first on a page that loaded with no signal, and still has none, can only be the
// kept ones: that is what is noted, never a page that was open when the signal went.
export async function drawn() {
  const kept = cold && navigator.onLine === false;
  cold = false;
  if (!kept || __DEV__) return;
  try {
    const { owed, day } = await noted();
    const today = new Date().toLocaleDateString("en-CA");
    if (day !== today) await AsyncStorage.setItem(NOTE, `${owed + 1} ${today}`);
  } catch {
    // Nothing can be kept here (a private window, say).
  }
}

// Each is let go of only once the Worker has taken it.
let telling = false;
async function tell() {
  if (telling) return;
  telling = true;
  try {
    for (let { owed, day } = await noted(); owed > 0 && (await post(NO_SIGNAL)); owed--) await AsyncStorage.setItem(NOTE, `${owed - 1} ${day}`);
  } finally {
    telling = false;
  }
}
