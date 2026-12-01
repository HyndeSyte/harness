import { useCallback, useEffect, useState } from "react";
import { config } from "./config";
import { loadSnapshot, type Loaded } from "./snapshot";

// The signed snapshot and the clock, for a screen: loads once, ticks each minute. retry fetches again
// showing nothing meanwhile (the offline line); refresh fetches again without clearing the screen.
export function useSnapshot() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [now, setNow] = useState(() => new Date());
  const refresh = useCallback(() => {
    loadSnapshot(config.snapshotUrl, config.publicKey).then(setLoaded);
  }, []);
  const retry = useCallback(() => {
    setLoaded(null);
    refresh();
  }, [refresh]);
  useEffect(() => {
    refresh();
    const tick = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(tick);
  }, [refresh]);
  return { loaded, now, retry, refresh };
}
