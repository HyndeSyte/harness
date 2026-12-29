// Reading out, by the device's own voice. Nothing leaves the device for it.
import { useCallback, useEffect, useState } from "react";

const voice = () => (typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance === "function" ? window.speechSynthesis : null);

// null: this device has no voice, so no button is drawn.
export function useAloud(): { on: boolean; toggle: (text: string) => void } | null {
  const [on, setOn] = useState(false);
  useEffect(() => () => voice()?.cancel(), []);
  const toggle = useCallback(
    (text: string) => {
      const v = voice();
      if (!v) return;
      v.cancel();
      if (on) return setOn(false);
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "en-US";
      u.onend = u.onerror = () => setOn(false);
      setOn(true);
      v.speak(u);
    },
    [on],
  );
  return voice() ? { on, toggle } : null;
}
