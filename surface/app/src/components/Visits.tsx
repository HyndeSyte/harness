// In the root, on every screen: what happens as he comes and goes. Reading aloud stops when he leaves the screen
// or the site, and each screen he opens is counted (src/counts.ts).
import { usePathname } from "expo-router";
import { useEffect, useRef } from "react";
import { AWAY_MS } from "../offline";
import { count, screenOf } from "../counts";
import { stopListening } from "../speech";

export function Visits() {
  const path = usePathname();
  const here = useRef(path);
  useEffect(() => {
    here.current = path;
    count(screenOf(path));
    return stopListening;
  }, [path]);
  useEffect(() => {
    if (typeof document === "undefined") return;
    let left: number | null = null;
    const turn = () => {
      if (document.visibilityState === "hidden") {
        left = Date.now();
        stopListening();
      } else if (left !== null && Date.now() - left >= AWAY_MS) count(screenOf(here.current));
    };
    document.addEventListener("visibilitychange", turn);
    window.addEventListener("pagehide", stopListening);
    return () => {
      document.removeEventListener("visibilitychange", turn);
      window.removeEventListener("pagehide", stopListening);
    };
  }, []);
  return null;
}
