// While a field holds words he hasn't sent, the page holds a lock that says so, which the browser lets go of by
// itself when the page is gone. The service worker (public/sw.js) then never sends that page elsewhere.
import { useEffect } from "react";

export function useUnsent(text: string) {
  const some = !!text.trim();
  useEffect(() => {
    if (!some || typeof navigator === "undefined" || !navigator.locks) return;
    let done = () => {};
    const held = new Promise<void>((r) => (done = r));
    navigator.locks.request("unsent", { mode: "shared" }, () => held).catch(() => {});
    return done;
  }, [some]);
}
