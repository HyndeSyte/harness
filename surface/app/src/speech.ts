// Listen (surface/README.md, Listen): reads the parts of a screen aloud with the browser's own speech, one at a
// time. Only a voice that is on the device is used: a browser may also offer voices made by a service, which would be
// sent every word, so with none on the device there is no Listen. It starts only from his tap, stops at each decision until he taps
// Next, and stops for good when he leaves (stopListening, called by components/Visits.tsx).
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { sentences } from "./components/Parts";
import { askId, liveAsks, moreAsks, moreLine, needsYou, stateLine } from "./model";
import type { Board } from "./snapshot";

// What is read, in Home's own order: the state line, then each thing that needs him, one decision each,
// with the id of the card it is on ("" for the ones past those sent, which have none).
export function script(b: Board, now: Date): { state: string; decisions: string[]; cards: string[] } {
  const more = moreAsks(b);
  return {
    state: stateLine(b, now),
    decisions: [
      ...liveAsks(b).map((w) => w.text),
      ...(more ? [moreLine(more)] : []),
      ...needsYou(b).map((i) => sentences(b.asks?.[i.id]?.question ?? i.title, i.waits?.trim() || null)),
    ],
    cards: [...liveAsks(b).map(askId), ...(more ? [""] : []), ...needsYou(b).map((i) => i.id)],
  };
}

const speech = () => (typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window ? window.speechSynthesis : null);

// Apple also lists its novelty and robot voices ("Bells", "Rocko") among the rest: only when there is no other.
const ODD = /eloquence|speech\.synthesis\.voice/i;
// The voice to read with, or null: one made on this device, in his language, then in any English.
export function pickVoice(voices: readonly SpeechSynthesisVoice[], his: string): SpeechSynthesisVoice | null {
  const tag = (v: string) => v.replace("_", "-").toLowerCase();
  const rank = (v: SpeechSynthesisVoice) => (ODD.test(v.voiceURI) ? 2 : 0) + (v.default ? 0 : 1);
  const local = voices.filter((v) => v.localService === true).sort((a, b) => rank(a) - rank(b));
  const language = tag(his).split("-")[0];
  return local.find((v) => tag(v.lang) === tag(his)) ?? local.find((v) => tag(v.lang).split("-")[0] === language) ?? local.find((v) => tag(v.lang).split("-")[0] === "en") ?? null;
}
const voiceNow = () => pickVoice(speech()?.getVoices() ?? [], (typeof navigator === "undefined" ? "" : navigator.language) || "en-US");

// Whether this device can read aloud by itself. Browsers fill in their voices a moment after the page opens, and
// not every one says when.
export function useCanListen(): boolean {
  const [can, setCan] = useState(() => !!voiceNow());
  useEffect(() => {
    const look = () => setCan(!!voiceNow());
    look();
    const s = speech();
    s?.addEventListener?.("voiceschanged", look);
    const again = [300, 1000, 3000].map((ms) => setTimeout(look, ms));
    return () => {
      s?.removeEventListener?.("voiceschanged", look);
      again.forEach(clearTimeout);
    };
  }, []);
  return can;
}

// paused: a decision was read and waits for him. at: which decision, from 1 (0 is the state line).
export type Listening = { phase: "idle" | "failed" } | { phase: "speaking" | "paused"; at: number; of: number };
let stopNow: (() => void) | null = null;
export const stopListening = () => stopNow?.();

// The card being read, or just read and waiting for him, so Home can bring it into view and mark it.
let reading: string | null = null;
const readers = new Set<() => void>();
const setReading = (card: string | null) => {
  if (card === reading) return;
  reading = card;
  for (const r of readers) r();
};
export const useReading = () => useSyncExternalStore((r) => (readers.add(r), () => void readers.delete(r)), () => reading, () => null);

export function useListen() {
  const [state, setState] = useState<Listening>({ phase: "idle" });
  // The words as they were when he tapped, so an update to the page never changes them midway.
  const words = useRef<string[]>([]);
  const cards = useRef<string[]>([]);
  // Held while it is spoken: a browser may drop one nothing points to, and then never says it ended.
  const said = useRef<SpeechSynthesisUtterance | null>(null);

  const stop = useCallback(() => {
    said.current = null;
    speech()?.cancel();
    setState({ phase: "idle" });
  }, []);
  const say = useCallback((at: number) => {
    const of = words.current.length - 1;
    said.current = null;
    speech()?.cancel();
    const voice = voiceNow();
    // Gone since the button showed: never the browser's own choice, which may be a service's.
    if (!voice) return setState({ phase: "failed" });
    const u = new SpeechSynthesisUtterance(words.current[at]);
    u.voice = voice;
    u.lang = voice.lang;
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
    said.current = u;
    setState({ phase: "speaking", at, of });
    speech()!.speak(u);
  }, []);
  const start = useCallback(
    (b: Board, now: Date) => {
      const { state: line, decisions: d, cards: c } = script(b, now);
      cards.current = c;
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
  const card = "at" in state ? (cards.current[state.at - 1] ?? null) : null;
  useEffect(() => setReading(card), [card]);
  useEffect(() => () => setReading(null), []);
  const next = () => "at" in state && state.at < state.of && say(state.at + 1);
  return { state, card, start, next, stop };
}
