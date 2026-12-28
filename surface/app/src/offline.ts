// The page's side of the service worker (public/sw.js; surface/README.md, Opening with no signal): puts it in
// place, looks for a new version whenever he comes back, and moves an open page onto it.

// Away this long, a page left on an older build reloads as he comes back.
export const AWAY_MS = 5 * 60_000;

export const MISSING = "Part of the site didn't load. Reload it now? Anything you've typed here will be cleared.";

// What he has typed is only on the page, so nothing reloads over it.
const typed = () => [...document.querySelectorAll<HTMLInputElement>("textarea, input")].some((el) => el.value.trim() !== "");

export function keepOffline(reload: () => void = () => window.location.reload()) {
  if (typeof navigator === "undefined" || typeof document === "undefined" || !navigator.serviceWorker) return;
  const sw = navigator.serviceWorker;
  let old = false;
  let left: number | null = null;
  sw.addEventListener("message", (e: MessageEvent) => {
    const shell = (e.data as { shell?: unknown } | null)?.shell;
    if (Array.isArray(shell)) old = !shell.every((s) => [...document.scripts].some((el) => el.getAttribute("src") === s));
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      left = Date.now();
      return;
    }
    if (old && left !== null && Date.now() - left >= AWAY_MS && !typed()) return reload();
    void sw.getRegistration().then((r) => r?.update()).catch(() => {});
  });
  // A page left open across two versions may ask for a screen's file that is gone: say so, never a dead screen.
  window.addEventListener("error", (e) => {
    if (e.target instanceof HTMLScriptElement && window.confirm(MISSING)) reload();
  }, true);
  // After the page has loaded, so it never competes with it. It asks for a new version itself on every opening,
  // rather than when the browser gets round to it.
  const start = () => void sw.register("/sw.js", { updateViaCache: "none" }).then((r) => r.update()).catch(() => {});
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}

// "Sign in again" opens this same address, marked so the service worker waits longer for the network. The mark comes off
// as the page starts (entry.ts): left on, every later reload would wait as long.
export function signInAddress(href: string) {
  const u = new URL(href);
  u.searchParams.set("signin", "1");
  return u.href;
}
export function dropSignInMark() {
  if (typeof window === "undefined" || !window.location?.search.includes("signin")) return;
  const u = new URL(window.location.href);
  u.searchParams.delete("signin");
  window.history.replaceState(window.history.state, "", u.href);
}
