// How long this device keeps a sealed page's copy with nothing newer, whatever the reason: a lost phone must not
// show it for good. By this device's clock against when home made it (`at`, sealed in with it), so neither
// opening the app nor its cache being saved again adds a day. src/sealed-live.ts holds a copy to it on the screen and as
// one comes in; src/data.ts as the app's cache is read back, before anything is drawn and whichever screen he is on.
import { CALENDAR, type Parcel } from "../../shared/calendar";
import { HOUSE } from "../../shared/house";
import { LIFE } from "../../shared/life";
import { MAIL } from "../../shared/mail";
import type { Sealed } from "../../shared/sealed";

// What the service worker needs to word a reminder with nobody at the site (public/sw.js): the sealed parcel this
// device last opened and home's public box key, kept beside the device's own record, which holds its id and its box
// key. The app's own copy is in localStorage (src/data.ts), which a service worker can't read. Sealed here as
// there: only the box key, which never leaves this browser, opens it.
export interface KeptCalendar {
  device: string;
  inbox: string;
  parcel: Parcel | null; // null once it was past its time (spent, below): home's key stays, so a newer one can be read
}

// Every sealed page's name in the app's cache, by its road. useSealedLive takes no road that isn't here, nor one under
// another name, and a test holds this to the Worker's own list: a page can't be fetched and then kept past its time.
export const PAGES = { [CALENDAR.purpose]: "calendar", [MAIL.purpose]: "owed", [LIFE.purpose]: "life", [HOUSE.purpose]: "house" } as const;
export type SealedKey<P extends keyof typeof PAGES> = readonly [(typeof PAGES)[P]];
const NAMES: readonly unknown[] = Object.values(PAGES);
export const isSealed = (key: readonly unknown[]) => NAMES.includes(key[0]);
// What is kept, sealed: the newest parcel, or null when home hasn't sent one. stopped: the Worker said this isn't one
// of the devices, so nothing it holds is shown, with or without a signal, until a parcel comes for it again.
export interface Kept<P extends string = string> {
  parcel: Sealed<P> | null;
  stopped: boolean;
  gone?: Gone; // the last one here was past its time by this device's clock, and none it can show has come since
}
// at: when home made that one. clock: the site's own clock was over an hour from this device's, so this one is wrong.
export interface Gone {
  at: string;
  clock: boolean;
}

const HOUR = 3_600_000;
const KEEP_MS = 72 * HOUR;
// The device's clock read right then, never the app's minute clock: that one can be hours behind for a moment after a sleep.
const ageOf = (at: string) => Date.now() - Date.parse(at);
// One from more than an hour ahead of this clock is no fresher than an old one.
export const spent = (at: string) => !(ageOf(at) <= KEEP_MS && ageOf(at) >= -HOUR);
export const clockWrong = (site: number) => Math.abs(Date.now() - site) > HOUR; // false when the site gave no time
export const dropSpent = <P extends string>(k: Kept<P>): Kept<P> => (k.parcel && spent(k.parcel.at) ? { parcel: null, stopped: k.stopped, gone: { at: k.parcel.at, clock: false } } : k);
// Why it is gone, or null once this device's clock no longer says so. Home never makes one ahead of time (the Worker takes
// none sealed over five minutes from its own clock), so one from the future is a slow clock here.
export const goneWhy = ({ gone }: Kept): "old" | "clock" | null => (!gone || !spent(gone.at) ? null : gone.clock || ageOf(gone.at) < 0 ? "clock" : "old");

// The app's cache as it was saved, with every copy past its time taken out; the same object when there is none.
export function cacheWithoutSpent<C extends { clientState: { queries: { queryKey: readonly unknown[]; state: { data?: unknown } }[] } }>(cache: C): C {
  let cut = false;
  const queries = cache.clientState.queries.map((q) => {
    const had = isSealed(q.queryKey) ? (q.state.data as Kept | undefined) : undefined;
    const left = had && dropSpent(had);
    if (left === had) return q;
    cut = true;
    return { ...q, state: { ...q.state, data: left } };
  });
  return cut ? { ...cache, clientState: { ...cache.clientState, queries } } : cache;
}
