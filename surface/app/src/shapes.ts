// Types that both the words of a page and its live code use, and nothing else: what is only words (calendar.ts, life.ts,
// act-say.ts) takes them from here, so Cain's tests can read it with none of the page's runtime. Each is told of where it
// was: snapshot.ts, answering.tsx, sealed-live.ts, calendar-live.ts, model.ts and look.ts hand it on.
import type { DaysAhead } from "../../shared/calendar";
import type { AREAS } from "../../shared/life";

export type AreaId = (typeof AREAS)[number];
export type Reason = "unreadable" | "unverified" | "unsupported" | "signin" | "notallowed" | "offline" | "slow";
export type Trouble = Reason | "fault";
export type Phase = "off" | "loading" | "none" | "busy" | "waiting" | "ready";
export type NoticeAction = "retry" | "signin" | null;
export interface Live<B> {
  state: "off" | "add" | "removed" | "nokey" | "nohome" | "noboard" | "opening" | "none" | "waiting" | "old" | "clock" | "joining" | "stopped" | "open";
  body: B | null;
  reason: Trouble | null;
  failing?: boolean; // a try failed and no load has come since
  offline: boolean;
  busy: boolean;
  refresh: () => Promise<void>;
}
export interface Calendar extends Omit<Live<DaysAhead>, "body"> {
  days: DaysAhead | null;
}
