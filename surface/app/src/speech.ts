// Listen (surface/README.md, Listen): reads the parts of a screen aloud with the browser's own speech, one at a
// time. Nothing is sent anywhere by this code. It starts only from his tap, stops at each decision until he taps
// Next, and stops for good when he leaves (stopListening, called by components/Visits.tsx).
import { useCallback, useEffect, useRef, useState } from "react";
import { sentences } from "./components/Parts";
import { liveAsks, moreAsks, moreLine, needsYou, stateLine } from "./model";
import type { Board } from "./snapshot";

// What is read, in Home's own order: the state line, then each thing that needs him, one decision each.
export function script(b: Board, now: Date): { state: string; decisions: string[] } {
  const more = moreAsks(b);
  return {
    state: stateLine(b, now),
    decisions: [
      ...liveAsks(b).map((w) => w.text),
      ...(more ? [moreLine(more)] : []),
      ...needsYou(b).map((i) => sentences(b.asks?.[i.id]?.question ?? i.title, i.waits?.trim() || null)),
    ],
  };
}

const speech = () => (typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window ? window.speechSynthesis : null);
export const canListen = () => !!speech();

// paused: a decision was read and waits for him. at: which decision, from 1 (0 is the state line).
export type Listening = { phase: "idle" | "failed" } | { phase: "speaking" | "paused"; at: number; of: number };
let stopNow: (() => void) | null = null;
export const stopListening = () => stopNow?.();

export function useListen() {
  const [state, setState] = useState<Listening>({ phase: "idle" });
  // The words as they were when he tapped, so an update to the page never changes them midway.
  const words = useRef<string[]>([]);
  // Held while it is spoken: a browser may drop one nothing points to, and then never says it ended.
  const said = useRef<SpeechSynthesisUtterance | null>(null);

  const stop = useCallback(() => {
    said.current = null;
    speech()?.cancel();
    setState({ phase: "idle" });
  }, []);
  const say = useCallback((at: number) => {
    const of = words.current.length - 1;
    const u = new SpeechSynthesisUtterance(words.current[at]);
    u.lang = "en-US";
    u.onend = () => {
      if (said.current !== u) return; // stopped, or moved on
      if (at === 0 && of) return say(1);
      said.current = null;
      setState(at < of ? { phase: "paused", at, of } : { phase: "idle" });
    };
    u.onerror = () => {
      if (said.current !== u) return;
      said.current = null;
      setState({ phase: "failed" });
    };
    said.current = null;
    speech()!.cancel();
    said.current = u;
    setState({ phase: "speaking", at, of });
    speech()!.speak(u);
  }, []);
  const start = useCallback(
    (b: Board, now: Date) => {
      const { state: line, decisions: d } = script(b, now);
      words.current = [line, ...d.map((t, i) => `${d.length > 1 ? `${i + 1} of ${d.length}. ` : ""}${t}`)];
      stopNow = stop;
      say(0);
    },
    [say, stop],
  );
  useEffect(
    () => () => {
      if (stopNow === stop) stopNow = null;
      if (said.current) speech()?.cancel();
      said.current = null;
    },
    [stop],
  );
  const next = () => "at" in state && state.at < state.of && say(state.at + 1);
  return { state, start, next, stop };
}
