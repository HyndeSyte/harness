// This device's copy of the house's readings: the sealed page at /readings (src/sealed-live.ts holds the fetch, the sealed
// copy, how long it is kept and the opening). No page of the app may be at /readings: on the site's own host the Worker
// answers there.
import { createContext, useContext, useMemo } from "react";
import { HOUSE, type House } from "../../shared/house";
import { config } from "./config";
import { useNow } from "./data";
import { useSealedLive, type Live, type LiveArgs } from "./sealed-live";

export const HOUSE_KEY = ["house"] as const;
export const HOUSE_OFF: Live<House> = { state: "off", body: null, reason: null, offline: false, busy: false, refresh: async () => {} };
export const HouseContext = createContext<Live<House>>(HOUSE_OFF);
export const useHouseLive = (args: LiveArgs): Live<House> => useSealedLive(HOUSE, HOUSE_KEY, args);

const useReal = (): Live<House> => useContext(HouseContext);
// Dev only: a made-up house, by the minute clock.
function useSample(): Live<House> {
  const now = useNow();
  return useMemo(() => {
    const { sampleHouse } = require("./dev/fixture") as typeof import("./dev/fixture");
    return { ...HOUSE_OFF, state: "open", body: sampleHouse(now) };
  }, [now]);
}
export const useHouse: () => Live<House> = config.fixture ? useSample : useReal;
