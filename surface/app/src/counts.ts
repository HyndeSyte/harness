// Use counts (surface/README.md, Use counts): one line to the site's own Worker for each screen opened, with the
// kind of device and the screen's name, never which area or anything on it. The Worker adds the day. Sent a moment
// after the screen, waited for by nothing, and dropped when it fails.
import { systemOf, WRITE_HEADER } from "./answers";

export const SCREENS = ["home", "needs-you", "question", "in-motion", "overdue", "roadmap", "everything-else", "area"] as const;
export type ScreenName = (typeof SCREENS)[number];

export function screenOf(path: string): ScreenName | null {
  const name = path.split("/")[1] || "home";
  return SCREENS.find((s) => s === name) ?? null;
}

export function count(screen: ScreenName | null) {
  if (!screen || __DEV__ || typeof navigator === "undefined") return;
  setTimeout(() => {
    try {
      const body = JSON.stringify({ device: systemOf(navigator.userAgent, navigator.maxTouchPoints), screen });
      const sent = fetch("/counts", { method: "POST", headers: { "content-type": "application/json", [WRITE_HEADER]: "counts" }, body, credentials: "same-origin", redirect: "manual", keepalive: true });
      void sent.catch(() => {});
    } catch {
      // Not counted, and nothing else.
    }
  }, 1500);
}
