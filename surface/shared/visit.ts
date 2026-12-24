// A use count's two words (surface/README.md, Use counts), for the app and the Worker alike. Nothing is imported
// here: the Worker's tests run without the app's packages.
export const SCREENS = ["home", "needs-you", "question", "in-motion", "overdue", "roadmap", "everything-else", "area"] as const;
// Not a screen: the app opened with no signal and showed what it had kept.
export const NO_SIGNAL = "no-signal";
// Nor are these. Listen began to sound; a tap on an alert opened the site; and how a tap on Turn on for alerts ended:
// it worked, he said no, the device refused to ask, the push service failed, or the Worker did. Each word, with its
// name in GET /counts.
const apart = {
  [NO_SIGNAL]: "noSignal", listen: "listen", "from-alert": "fromAlert",
  "on-worked": "turnedOn", "on-no": "saidNo", "on-refused": "deviceRefused", "on-push": "pushFailed", "on-worker": "workerFailed",
} as const;
export type Apart = keyof typeof apart;
export const APART: Record<string, (typeof apart)[Apart]> = apart;
export const DEVICES = ["iPhone", "iPad", "Mac", "Windows", "Android", "Linux", "a device"] as const;

// The system, from the user agent. An iPad asking for the desktop site says "Macintosh", so a Mac with a
// touch screen is an iPad (Macs have none).
export function systemOf(ua: string, touchPoints = 0): (typeof DEVICES)[number] {
  if (/iPad/.test(ua)) return "iPad";
  if (/iPhone|iPod/.test(ua)) return "iPhone";
  if (/Macintosh|Mac OS X/.test(ua)) return touchPoints > 1 ? "iPad" : "Mac";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  if (/CrOS/.test(ua)) return "a device";
  if (/Linux/.test(ua)) return "Linux";
  return "a device";
}
