// This device's copy of the mail he owes: the sealed page at /mail (src/sealed-live.ts). The screens read it with
// useOwed. The page itself is at /owed: on the site's own host the Worker answers /mail.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { MAIL, type MailOwed } from "../../shared/mail";
import { floorOf, neverOpened, useSealedLive, type Live, type LiveArgs } from "./sealed-live";

export const OWED_KEY = ["owed"] as const;
// lost: a list opened on this device once, and none can be shown now. never: none ever did, and nothing went wrong, so the list
// just isn't turned on. In any doubt it is false. seen: what this device has shown him of the list
// (mark, src/owed.ts), or null. see: the page showed him this.
export interface Owed extends Live<MailOwed> {
  lost: boolean;
  never: boolean;
  seen: string | null;
  see: (mark: string) => void;
}
export const OWED_OFF: Owed = { state: "off", body: null, reason: null, offline: false, busy: false, refresh: async () => {}, lost: false, never: false, seen: null, see: () => {} };
export const OwedContext = createContext<Owed>(OWED_OFF);
export const useOwed = (): Owed => useContext(OwedContext);

// Kept under the device's id. It goes only when that is certain: the device starts over, home's signed list no longer
// names it, or it names another here now. Never while the site is only loading.
const SEEN = "cain-owed-seen:";
export function forgetSeen(ls: Storage | null, but?: string): void {
  try {
    if (ls) for (const k of Array.from({ length: ls.length }, (_, i) => ls.key(i))) if (k?.startsWith(SEEN) && k !== SEEN + but) ls.removeItem(k);
  } catch {}
}
// Still on its way, or nothing sent for it: what an answer without a list looks like. A list that failed is "none", or has a reason.
const QUIET: Live<MailOwed>["state"][] = ["waiting", "opening", "joining"];
// Where a list that was here is missed. Not on a device being added or taken off, nor in the moment it opens.
const MISSED: Live<MailOwed>["state"][] = ["none", "stopped", "nokey", "nohome", "noboard", "waiting", "old", "clock"];
export function useOwedLive(args: LiveArgs): Owed {
  const live = useSealedLive(MAIL, OWED_KEY, args);
  const { ls, phase, removed } = args;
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
  useEffect(() => {
    if (removed) forgetSeen(ls);
    else if (phase === "ready") forgetSeen(ls, id);
  }, [removed, phase, ls, id]);
  // The lowest number this device takes is there once a list opened here, and outlives the copy.
  const lost = !!id && MISSED.includes(live.state) && floorOf(ls, MAIL, id).get() > 0;
  const never = !!id && neverOpened(ls, MAIL, id) && QUIET.includes(live.state) && !live.reason && !live.failing && !live.offline;
  return useMemo(() => ({ ...live, lost, never, seen, see }), [live, lost, never, seen, see]);
}
