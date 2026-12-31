// Reading out, by a voice kept on this device. Some browsers also offer voices that send the words to a server to be
// spoken, and one of those can be the default, so the voice is always named here and is never one of them.
import { useCallback, useEffect, useState } from "react";

const speech = () => (typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance === "function" ? window.speechSynthesis : null);

type Voice = Pick<SpeechSynthesisVoice, "localService" | "lang" | "default">;
const english = (v: Voice) => /^en\b/i.test(v.lang);
const own = <V extends Voice>(all: readonly V[]): V | null => {
  const here = all.filter((v) => v.localService === true && english(v));
  return here.find((v) => v.default) ?? here.find((v) => /^en[-_]us$/i.test(v.lang)) ?? here[0] ?? null;
};

// null: this device has no voice of its own, so no button is drawn. A browser may name its voices late.
export function useAloud(): { on: boolean; toggle: (text: string) => void } | null {
  const [on, setOn] = useState(false);
  const [can, setCan] = useState(false);
  useEffect(() => {
    const s = speech();
    if (!s) return;
    const look = () => setCan(!!own(s.getVoices()));
    look();
    const later = setTimeout(look, 1000);
    s.addEventListener?.("voiceschanged", look);
    return () => {
      clearTimeout(later);
      s.removeEventListener?.("voiceschanged", look);
      s.cancel();
    };
  }, []);
  const toggle = useCallback(
    (text: string) => {
      const s = speech();
      if (!s) return;
      s.cancel();
      if (on) return setOn(false);
      const voice = own(s.getVoices());
      if (!voice) return setCan(false);
      const u = new SpeechSynthesisUtterance(text);
      u.voice = voice;
      u.lang = voice.lang;
      u.onend = u.onerror = () => setOn(false);
      setOn(true);
      s.speak(u);
    },
    [on],
  );
  return can ? { on, toggle } : null;
}
