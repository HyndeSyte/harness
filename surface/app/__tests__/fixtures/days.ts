import { momentOf, type CalendarName, type DayEvent, type DaysAhead } from "../../../shared/calendar";

// Made-up days ahead: a full day today, a short one tomorrow. Work isn't in it.
export function makeDays(now: Date): DaysAhead {
  const on = (day: number, h = 0, m = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, h, m);
  const name = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const events: DayEvent[] = [];
  const add = (day: number, from: number, to: number, t: string, c: CalendarName = "me", over: Partial<DayEvent> = {}) =>
    events.push({ k: `e${events.length}`, t, s: momentOf(on(day, Math.floor(from), (from % 1) * 60).getTime()), e: momentOf(on(day, Math.floor(to), (to % 1) * 60).getTime()), c, ...over });
  const drive = (day: number, from: number, to: number) => add(day, from, to, "Drive", "drive", { o: `e${events.length - 1}` });
  events.push({ k: "all", t: "Library books due", s: name(on(0)), e: name(on(1)), c: "family" });
  add(0, 7, 7.5, "Feed the hens", "me", { r: true });
  add(0, 8, 8.5, "School drop-off", "family", { p: "Maple School" });
  add(0, 10.5, 11.25, "Dentist", "me", { p: "Mill House Dental, 12 Mill Lane, Appleford", g: true });
  drive(0, 10 + 5 / 60, 10.5);
  add(0, 12, 13, "Lunch with Robin", "me", { p: "The Corner Table" });
  add(0, 13, 14, "Piano lesson", "family");
  add(0, 15.25, 15.75, "Pickup", "family", { p: "Maple School" });
  add(0, 17, 18, "Swimming", "family", { p: "Appleford Pool, 3 Weir Road, Appleford" });
  drive(0, 16.5, 17);
  add(0, 19.5, 21, "Choir rehearsal", "me", { r: true });
  add(1, 8, 9, "PT", "me", { p: "Room 4" });
  add(1, 18, 19, "Parents' evening", "family", { p: "Maple School" });
  const at = momentOf(now.getTime() - 4 * 60_000);
  return { v: 1, made: at, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, from: name(on(0)), to: name(on(41)), read: { me: at, family: at, work: null }, events: events.sort((a, b) => (`${a.s}\n${a.k}` < `${b.s}\n${b.k}` ? -1 : 1)), work: [] };
}
