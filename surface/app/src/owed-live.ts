// This device's copy of the mail he owes: the sealed page at /mail (src/sealed-live.ts). The screens read it with
// useOwed. The page itself is at /owed: on the site's own host the Worker answers /mail.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { MAIL, type MailOwed } from "../../shared/mail";
import { useSealedLive, type Live, type LiveArgs } from "./sealed-live";

export const OWED_KEY = ["owed"] as const;
// seen: what this device last showed him of the list (mark, src/owed.ts), or null. see: the page showed him this.
export interface Owed extends Live<MailOwed> {
  seen: string | null;
  see: (mark: string) => void;
}
export const OWED_OFF: Owed = { state: "off", body: null, reason: null, offline: false, busy: false, refresh: async () => {}, seen: null, see: () => {} };
export const OwedContext = createContext<Owed>(OWED_OFF);
export const useOwed = (): Owed => useContext(OwedContext);

// Kept under the device's id, and gone with its list: when it starts over or is removed.
const SEEN = "cain-owed-seen:";
export function useOwedLive(args: LiveArgs): Owed {
  const live = useSealedLive(MAIL, OWED_KEY, args);
  const { ls, phase } = args;
  const id = args.device?.id;
  const [, changed] = useState(0);
  let seen: string | null = null;
  try {
    seen = id ? (ls?.getItem(SEEN + id) ?? null) : null;
  } catch {}
  const see = useCallback(
    (mark: string) => {
      try {
        if (id) ls?.setItem(SEEN + id, mark);
      } catch {
        // A browser that keeps nothing: Home then says it each time.
      }
      changed((n) => n + 1);
    },
    [ls, id],
  );
  const unlisted = phase === "none" || phase === "waiting";
  useEffect(() => {
    if (!unlisted || !ls) return;
    try {
      for (const k of Array.from({ length: ls.length }, (_, i) => ls.key(i))) if (k?.startsWith(SEEN)) ls.removeItem(k);
    } catch {}
  }, [unlisted, ls]);
  return useMemo(() => ({ ...live, seen, see }), [live, seen, see]);
}
