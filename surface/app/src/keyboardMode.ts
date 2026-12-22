// Web only: whether he is moving around with the keyboard (a Tab or arrow key since the last touch or
// click), so focus rings show for the keyboard and never flash under a finger, as :focus-visible does.
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";

let keyboard = false;
const listeners = new Set<() => void>();
let wired = false;

function wire() {
  if (wired || Platform.OS !== "web" || typeof document === "undefined") return;
  wired = true;
  const set = (v: boolean) => {
    if (keyboard === v) return;
    keyboard = v;
    listeners.forEach((l) => l());
  };
  document.addEventListener("keydown", (e) => {
    if (e.key === "Tab" || e.key.startsWith("Arrow") || e.key === "Enter" || e.key === " ") set(true);
  }, true);
  document.addEventListener("pointerdown", () => set(false), true);
}

export function useKeyboardMode(): boolean {
  wire();
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => keyboard,
    () => false,
  );
}
