// This device's copy of the mail he owes: the sealed page at /mail (src/sealed-live.ts). The screens read it with
// useOwed. The page itself is at /owed: on the site's own host the Worker answers /mail.
import { createContext, useContext } from "react";
import { MAIL, type MailOwed } from "../../shared/mail";
import { useSealedLive, type Live, type LiveArgs } from "./sealed-live";

export const OWED_KEY = ["owed"] as const;
export type Owed = Live<MailOwed>;
export const OWED_OFF: Owed = { state: "off", body: null, reason: null, offline: false, busy: false, refresh: async () => {} };
export const OwedContext = createContext<Owed>(OWED_OFF);
export const useOwed = (): Owed => useContext(OwedContext);
export const useOwedLive = (args: LiveArgs): Owed => useSealedLive(MAIL, OWED_KEY, args);
