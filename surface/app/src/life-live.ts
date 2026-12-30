// This device's copy of his open things: the sealed page at /life (src/sealed-live.ts holds the fetch, the sealed copy, how
// long it is kept and the opening). The screens read it with useLife. No page of the app may be at /life: on the site's own
// host the Worker answers there.
import { createContext, useContext } from "react";
import { LIFE, type Life } from "../../shared/life";
import { useSealedLive, type Live, type LiveArgs } from "./sealed-live";

export const LIFE_KEY = ["life"] as const;
export const LIFE_OFF: Live<Life> = { state: "off", body: null, reason: null, offline: false, busy: false, refresh: async () => {} };
export const LifeContext = createContext<Live<Life>>(LIFE_OFF);
export const useLife = (): Live<Life> => useContext(LifeContext);
export const useLifeLive = (args: LiveArgs): Live<Life> => useSealedLive(LIFE, LIFE_KEY, args);
