import type { DayEvent, DaysAhead } from "../../shared/calendar";
import { entries, plusDays } from "../src/calendar";
import type { Life } from "../../shared/life";
import type { One } from "../src/life";
import { type Doubt, few, busyOf, comesBack, doubtOf, guesses, isFirm, jobsOn, lastDays, looseJobs, misfits, noDayBack, placeLines, placesHead, planned, span, taken, weekLine, weekPlaces, weeksAhead, weeksSaid } from "../src/plan";
import { hidden } from "../src/sums";

// Plan's words over a made-up calendar and list. Home is in New York, the device in UTC, and it is Friday January 8, 7 AM there.
const now = new Date("2027-01-08T12:00:00Z");
const at = (day: number, h: number) => new Date(Date.UTC(2027, 0, day, h + 5)).toISOString().replace(".000Z", "Z");
const read = "2027-01-08T11:56:00Z";
let n = 0;
const event = (day: number, a: number, z: number, t: string, over: Partial<DayEvent> = {}): DayEvent => ({ k: `e${n++}`, t, s: at(day, a), e: at(day, z), c: "me", ...over });
const cal = (events: DayEvent[] = [], over: Partial<DaysAhead> = {}): DaysAhead => ({ v: 1, made: read, tz: "America/New_York", from: "2027-01-08", to: "2027-02-18", read: { me: read, family: read, work: read }, events, work: [], ...over });
const places = (d: DaysAhead, need = 3, live: Date | null = now) => weekPlaces(d, entries(d), busyOf(d, entries(d)), need, live, now);
const on = (d: DaysAhead, day: string, need = 3, live: Date | null = now) => places(d, need, live).find((x) => x.day.day === day)!.slots.map((s) => [(s.from - Date.parse(`${day}T05:00:00Z`)) / 3_600_000, (s.to - Date.parse(`${day}T05:00:00Z`)) / 3_600_000, s.why]);
const [SAT, MON] = ["2027-01-09", "2027-01-11"];
const known: Doubt = { loose: 0, old: false, more: 0, late: false, zone: false };
const head = (week: Parameters<typeof placesHead>[0], need: number, doubt: Partial<Doubt> = {}) => placesHead(week, need, { ...known, ...doubt });
const thing = (t: string, over: Partial<One> = {}): One => ({ k: t, t, a: "farm", who: "me", when: "week", ...over });

describe("where hours could go", () => {
  test("a clear weekend day is sure in the day, and its evening is not", () => {
    expect(on(cal(), SAT)).toEqual([[8, 18, null], [18, 22, expect.stringMatching(/but it is the evening\.$/)]]);
  });
  test("a workday is never sure: work shares only its busy times", () => {
    const d = cal([], { work: [[at(11, 9), at(11, 12)]] });
    expect(on(d, MON)[0]).toEqual([12, 18, expect.stringMatching(/workday/)]);
  });
  test("a drive counts both ways, and what is marked free takes nothing", () => {
    const show = event(9, 11, 12, "Show", { p: "Town hall" });
    const d = cal([show, event(9, 10, 11, "Drive", { c: "drive", o: show.k }), event(9, 12, 13, "Drive", { c: "drive", o: show.k }), event(9, 14, 15, "Sale", { f: true }), event(9, 16, 17, "Game", { c: "family" })]);
    expect(on(d, SAT)[0]).toEqual([13, 16, null]);
  });
  test("a Family thing without him is never inside a sure place, and a place over one says so", () => {
    const d = cal([event(9, 12, 13, "Game", { c: "family" }), event(9, 19, 20, "Play", { c: "family" })]);
    expect(on(d, SAT)).toEqual([[8, 12, null], [13, 18, null], [18, 22, "“Play” is on Family then, and isn't marked yours."]]);
    expect(on(d, SAT, 5).map((s) => s[2])).toEqual([null]);
    expect(on(cal([event(9, 12, 14, "Game", { c: "family" })]), SAT, 5)).toEqual([[8, 18, "“Game” is on Family then, and isn't marked yours."]]);
  });
  test("a day with something of Family's on all day is never sure, marked free or not, and nothing says it is clear of Family", () => {
    for (const f of [undefined, true] as const) {
      const d = cal([...[8, 9, 10].map((day) => event(day, 0, 0, "Trip", { c: "family", s: `2027-01-${String(day).padStart(2, "0")}`, e: `2027-01-${String(day + 1).padStart(2, "0")}`, ...(f ? { f } : {}) }))]);
      expect([...new Set(on(d, SAT).map((s) => s[2]))]).toEqual(["“Trip” is on Family all day, and isn't marked yours."]);
      const said = head(places(d), 3);
      expect(said.finding).toBe("No sure place for three hours this week");
      expect(said.sub).not.toContain("clear of");
    }
  });
  test("two things that end or start together are both looked at for a drive", () => {
    const show = (t: string, over: Partial<DayEvent> = {}) => event(9, 12, 13, t, over);
    for (const d of [cal([show("Show", { p: "Town hall" }), show("Call")]), cal([show("Call"), show("Show", { p: "Town hall" })])])
      expect(on(d, SAT).slice(0, 2).map((s) => s[2])).toEqual(["There is no drive time for “Show”.", "There is no drive time for “Show”."]);
  });
  test("every day is said to be taken only when all seven were read", () => {
    const full = Array.from({ length: 7 }, (_, i) => event(8 + i, 6, 23, `Fair ${i}`));
    const sub = (d: DaysAhead, live: Date | null = now) => head(places(d, 3, live), 3).sub;
    expect(sub(cal(full))).toBe("Every day is taken.");
    for (const s of [sub(cal(full, { to: "2027-01-10" })), sub(cal(full), null), sub(cal(full, { read: { me: read, family: null, work: read } })), head([], 3).sub]) expect(s).toMatch(/some may be missing/);
    // With clear places and none that only might, there is no line under them at all.
    const week = places(cal([]), 3, now).map((d) => ({ ...d, slots: d.slots.map((s) => ({ ...s, why: null })) }));
    expect(head(week, 3)).toEqual({ finding: expect.stringMatching(/places for three hours are clear/), sub: "" });
  });
  test("beside a place with no drive on the calendar it isn't sure", () => {
    expect(on(cal([event(9, 12, 13, "Show", { p: "Town hall" })]), SAT).slice(0, 2).map((s) => s[2])).toEqual(["There is no drive time for “Show”.", "There is no drive time for “Show”."]);
  });
  test("a calendar that wasn't read, an old copy and an all-day thing keep the whole day from being sure", () => {
    const why = (d: DaysAhead, live: Date | null = now) => [...new Set(on(d, SAT, 3, live).map((s) => s[2]))];
    expect(why(cal([], { read: { me: read, family: read, work: null } }))).toEqual(["Work times weren't read lately."]);
    expect(why(cal([], { read: { me: read, family: null, work: read } }))).toEqual(["Family wasn't fully read lately."]);
    expect(why(cal(), null)).toEqual(["This copy of your calendar is old."]);
    expect(why(cal([event(9, 0, 0, "Fair", { s: SAT, e: "2027-01-10" })]))).toEqual(["“Fair” is on all day."]);
    expect(why(cal([event(9, 0, 0, "Something here couldn't be shown", { c: "family", s: SAT, e: "2027-01-10" })]))).toEqual(["Something that day couldn't be shown."]);
  });
  test("a day that is all day on the work calendar is no hours of work, joined to some or not, and is never sure", () => {
    // Sunday's last hour, all of Monday and Tuesday, and Wednesday until 10, sent as one stretch.
    const joined = cal([], { work: [[at(10, 23), at(13, 10)], [at(14, 9), at(14, 17)]] });
    for (const [d, sum] of [[cal([], { work: [[at(11, 0), at(12, 0)]] }), 0], [joined, 19]] as const) {
      const busy = busyOf(d, entries(d));
      expect(taken(busy, Date.parse(at(11, 0)), Date.parse(at(12, 0)))).toBe(0);
      expect(weeksAhead(d, entries(d), busy, [], now)[0].work).toBe(sum);
      expect([...new Set(on(d, MON).map((s) => s[2]))]).toEqual([expect.stringMatching(/^Something is on your work calendar all day/)]);
    }
    expect(busyOf(joined, entries(joined)).map((b) => (b.to - b.from) / 3_600_000)).toEqual([1, 10, 8]);
    // A long night over one midnight stays one, and the day the clocks change is a whole day too.
    const night = cal([], { work: [[at(11, 14), at(12, 9)]] });
    expect(busyOf(night, entries(night))).toHaveLength(1);
    const spring = cal([], { from: "2027-03-12", to: "2027-04-22", work: [["2027-03-14T05:00:00Z", "2027-03-15T04:00:00Z"]] });
    expect(busyOf(spring, entries(spring))).toEqual([]);
  });
  test("every day left out of the hours of work is unsure, and says why", () => {
    const iso = (s: string) => new Date(s).toISOString().replace(".000Z", "Z");
    // [from, work, the days it fills]: a day, two in one stretch, a day away by another place's midnights, both clock changes, a long shift.
    for (const [from, a, z, full] of [
      ["2027-01-08", at(11, 0), at(12, 0), ["2027-01-11"]],
      ["2027-01-08", at(10, 20), at(13, 3), ["2027-01-11", "2027-01-12"]],
      ["2027-01-08", at(11, 3), at(12, 3), []],
      ["2027-03-12", "2027-03-14T05:00:00Z", "2027-03-15T04:00:00Z", ["2027-03-14"]],
      ["2027-11-05", "2027-11-07T04:00:00Z", "2027-11-08T05:00:00Z", ["2027-11-07"]],
      ["2027-11-05", "2027-11-07T04:00:00Z", "2027-11-08T04:00:00Z", []],
      ["2027-01-08", at(11, 23), at(13, 1), ["2027-01-12"]],
    ] as const) {
      const live = new Date(`${from}T12:00:00Z`);
      const made = iso(`${from}T11:56:00Z`);
      const d = cal([], { made, from, to: plusDays(from, 41), read: { me: made, family: made, work: made }, work: [[a, z]] });
      const busy = busyOf(d, entries(d));
      const left = weekPlaces(d, entries(d), busy, 3, live, live).filter(({ day }) => Date.parse(a) < day.to && Date.parse(z) > day.from && !busy.some((b) => b.from < day.to && b.to > day.from));
      expect([a, left.map((x) => x.day.day)]).toEqual([a, full]);
      for (const x of left) expect(x.slots.map((s) => s.why)).toEqual(x.slots.map(() => "Something is on your work calendar all day."));
      expect(left.every((x) => x.slots.length)).toBe(true);
      expect(weeksAhead(d, entries(d), busy, [], live)[0].blocked).toBe(full.length);
    }
  });
  test("days left out are said beside the total, a real shift of 26 hours with them", () => {
    const line = (work: [string, string][], events: DayEvent[] = []) => {
      const d = cal(events, { work });
      const week = weeksAhead(d, entries(d), busyOf(d, entries(d)), [], now);
      return [weekLine(week[0]), weeksSaid(week)[0].line];
    };
    expect(line([[at(10, 23), at(13, 10)], [at(14, 9), at(14, 17)]])[0]).toBe("No hours of yours, 19 hours busy on your work calendar, plus two days blocked all day");
    expect(line([[at(11, 23), at(13, 1)]])[0]).toBe("No hours of yours, 2 hours busy on your work calendar, plus one day blocked all day");
    expect(line([[at(11, 0), at(12, 0)]])[0]).toBe("Nothing with a time on your calendar, one day blocked all day");
    expect(line([[at(11, 0), at(12, 0)]], [event(12, 9, 11, "Vet")])).toEqual(["2 hours yours, one day blocked all day", "2 hours yours, one day blocked all day"]);
    // Weeks that share a line say it too.
    expect(line([[at(11, 0), at(12, 0)], [at(18, 0), at(19, 0)]])[1]).toBe("Two days blocked all day, nothing of yours yet");
    expect(line([[at(11, 23), at(13, 1)]])[1]).toBe("Up to 2 hours a week busy on your work calendar, plus one day blocked all day, nothing of yours yet");
  });
  test("only the length asked for, and nothing already gone", () => {
    const d = cal([event(9, 10, 16, "Fair")]);
    expect(on(d, SAT, 3).map((s) => s.slice(0, 2))).toEqual([[18, 22]]);
    expect(on(d, SAT, 5)).toEqual([[16, 22, expect.any(String)]]);
    expect(weekPlaces(d, entries(d), busyOf(d, entries(d)), 3, now, new Date("2027-01-09T19:10:00Z"))[0].slots.map((s) => new Date(s.from).toISOString())).toEqual(["2027-01-09T23:00:00.000Z"]);
  });
  test("the day the clocks change keeps its hours", () => {
    const later = new Date("2027-03-13T13:00:00Z");
    const made = "2027-03-13T12:58:00Z";
    const d = cal([], { made, from: "2027-03-13", to: "2027-03-20", read: { me: made, family: made, work: made } });
    const sunday = weekPlaces(d, entries(d), [], 3, later, later)[1];
    expect(new Date(sunday.slots[0].from).toISOString()).toBe("2027-03-14T12:00:00.000Z"); // 8 AM, one hour earlier by UTC than the day before
  });
  test("a regular job takes the hours the list gives it, on its days, and only the week's places ask", () => {
    const jobs = [{ a: "farm", t: "Chores", how: "twice a day", hours: [{ from: "06:30", to: "09:30" }, { on: "0", from: "13:00", to: "14:00" }] }] as const;
    const week = weekPlaces(cal(), [], [], 3, now, now, jobs.map((j) => ({ ...j, hours: [...j.hours] })));
    // The device is in UTC here, so its clock is five hours on.
    expect(placeLines(week).sure).toEqual(["Saturday, 2:30 PM to 11 PM", "Sunday, 2:30 PM to 6 PM", "Sunday, 7 PM to 11 PM"]);
    expect(week[2].busy.map((b) => [b.job, span(b)])).toEqual([["Chores", "11:30 AM to 2:30 PM"], ["Chores", "6 PM to 7 PM"]]);
  });
  test("while a regular job has no hours no place is called good or sure, and the headline says what isn't counted", () => {
    const week = places(cal());
    expect(head(week, 3, { loose: 21 })).toEqual({ finding: "Two places for three hours look clear of everything outside Health, but 21 regular jobs have no hours yet", sub: expect.stringMatching(/^\w+ more might work\.$/) });
    expect(head(places(cal(), 3, null), 3, { loose: 1 })).toEqual({ finding: "No sure place for three hours this week", sub: expect.stringMatching(/^One regular job has no hours yet\. \w+ places? might work\.$/) });
    // Without his list it is never more than that either.
    expect(head(week, 3, { loose: null }).finding).toBe("Two places for three hours look clear of everything outside Health, but your regular jobs aren't known yet");
    expect(head(places(cal(), 3, null), 3, { late: true })).toEqual({ finding: "No sure place for three hours this week", sub: expect.stringMatching(/^This copy of your calendar is old\. \w+ places? might work\.$/) });
  });
  test("a day with regular jobs that have no hours is no free day: every place on it says so, and the number is one shut and open", () => {
    const feed = { a: "farm" as const, t: "Feed", how: "daily" };
    const week = (jobs: Parameters<typeof weekPlaces>[6], loose: number) => weekPlaces(cal(), [], [], 3, now, now, jobs, undefined, { touches: () => false, loose } as never);
    const whys = (w: ReturnType<typeof week>) => w.filter((d) => [SAT, "2027-01-10"].includes(d.day.day)).map((d) => d.slots[0].why);
    const TWO = "Nothing is on the calendar then, but two regular jobs have no hours here.";
    // Both told of, and one of them locked.
    for (const w of [week([feed, { ...feed, t: "Eggs" }], 2), week([feed, { ...feed, cut: "shut" }], 2)]) {
      expect(whys(w)).toEqual([TWO, TWO]);
      expect(head(w, 3, { loose: 2 })).toEqual({ finding: "No sure place for three hours this week", sub: expect.stringMatching(/^Two regular jobs have no hours yet\. \w+ places? might work\.$/) });
    }
    expect(whys(week([{ ...feed, hours: [{ from: "06:00", to: "07:00" }] }], 0))).toEqual([null, null]);
  });
  test("a place is only called good or sure when everything is known, whichever source it is that isn't", () => {
    const job = { a: "farm", t: "Chores", how: "daily" } as const;
    const list = (over: Partial<Life> = {}) => ({ made: read, tz: "America/New_York", duties: [{ ...job, hours: [{ from: "00:00", to: "00:30" }] }], more: 0, ...over });
    const old = "2027-01-06T12:00:00Z";
    const week = places(cal());
    for (const [body, over, firm, says] of [
      [list(), {}, true, "Two places for three hours are clear of everything outside Health"],
      [null, {}, false, "Two places for three hours look clear of everything outside Health, but your regular jobs aren't known yet"],
      [list({ made: old }), {}, false, "Two places for three hours look clear of everything outside Health, but your list here is an old copy"],
      [list({ duties: [job] }), {}, false, "Two places for three hours look clear of everything outside Health, but one regular job has no hours yet"],
      [list({ more: 1 }), {}, false, "Two places for three hours look clear of everything outside Health, but part of your list isn't here"],
      [list(), { made: old }, false, "Two places for three hours look clear of everything outside Health, but this copy of your calendar is old"],
      // Health's jobs are never counted among those with no hours, locked or open; Work's are on its own calendar. One with a
      // day is only that day's doubt.
      [list({ duties: [{ ...job, a: "health" }, { ...job, a: "work" }] }), {}, true, "Two places for three hours are clear of everything outside Health"],
      [list({ duties: [{ ...job, a: "health" }] }), {}, true, "Two places for three hours are clear of everything outside Health"],
      [list({ duties: [{ ...job, day: "01-11" }] }), {}, true, "Two places for three hours are clear of everything outside Health"],
      [list({ duties: [{ ...job, a: "work" }] }), {}, true, "Two places for three hours are clear of everything outside Health"],
    ] as [ReturnType<typeof list> | null, Partial<DaysAhead>, boolean, string][]) {
      const doubt = doubtOf(body, cal([], over), now);
      expect([isFirm(doubt), placesHead(week, 3, doubt).finding]).toEqual([firm, says]);
    }
  });
  test("a job done once a year takes its hours on that day alone, and with none is only that day's doubt", () => {
    const job = (day: string, hours?: { from: string; to: string }[]) => ({ a: "farm" as const, t: "Shearing", how: "once a year", day, hours });
    const week = (j: ReturnType<typeof job>, d = cal(), at = now) => weekPlaces(d, [], [], 3, at, at, [j]);
    expect(week(job("01-10", [{ from: "09:00", to: "12:00" }])).map((d) => d.busy.length)).toEqual([0, 0, 1, 0, 0, 0, 0]);
    expect([looseJobs([job("01-10")]), looseJobs([job("01-10"), { a: "farm", t: "Feed", how: "daily" }])]).toEqual([0, 1]);
    // That day says why it isn't sure, and no other day does.
    const why = (j: ReturnType<typeof job>) => week(j).map((d) => d.slots.length > 0 && d.slots.every((s) => s.why === "“Shearing” is due by that day, and has no hours yet."));
    expect(why(job("01-10"))).toEqual([false, false, true, false, false, false, false]);
    expect([job("11-15"), job("01-10", [{ from: "05:00", to: "06:00" }])].flatMap(why)).not.toContain(true);
    const late = new Date("2027-02-25T13:00:00Z");
    expect(week(job("02-29", [{ from: "09:00", to: "12:00" }]), cal([], { from: "2027-02-25", to: "2027-04-07" }), late).filter((d) => d.busy.length).map((d) => d.day.day)).toEqual(["2027-02-28"]);
  });
  test("a job's hours are on its own list's clock, and with two clocks no place is sure", () => {
    const jobs = [{ a: "farm" as const, t: "Late feed", how: "nightly", hours: [{ from: "22:00", to: "23:00" }] }];
    const on = (tz?: string) => weekPlaces(cal(), [], [], 3, now, now, jobs, tz).map((d) => d.busy.map((b) => new Date(b.from).toISOString().slice(0, 16)));
    const [home, west] = [on("America/New_York"), on("America/Los_Angeles")];
    expect([home, home[2], west[2]]).toEqual([on(), ["2027-01-11T03:00"], ["2027-01-10T06:00"]]);
    const doubt = doubtOf({ made: read, duties: [], more: 0, tz: "America/Los_Angeles" }, cal(), now);
    expect([isFirm(doubt), head(places(cal()), 3, doubt).finding]).toEqual([false, "Two places for three hours look clear of everything outside Health, but your list and your calendar are in two time zones"]);
  });
  test("on a day the clocks change, a job before the change is at its own hour too", () => {
    const jobs = [{ a: "farm" as const, t: "Lambs", how: "nightly", hours: [{ from: "01:00", to: "01:30" }, { from: "06:00", to: "07:00" }] }];
    for (const [day, want] of [["2027-03-14", ["06:00", "10:00"]], ["2027-11-07", ["05:00", "11:00"]], ["2027-07-04", ["05:00", "10:00"]]] as const)
      expect(jobsOn(jobs, day, "America/New_York").map((b) => new Date(b.from).toISOString().slice(11, 16))).toEqual(want);
  });
  test("only sure places are in the headline", () => {
    const week = places(cal());
    expect(head(week, 3).finding).toBe("Two places for three hours are clear of everything outside Health");
    expect(head(places(cal(), 3, null), 3)).toEqual({ finding: "No sure place for three hours this week", sub: expect.stringMatching(/might work\.$/) });
    const { sure, may } = placeLines(week);
    expect(sure).toHaveLength(2);
    expect(may.map((m) => m.on)).toEqual([["Friday", "Monday", "Tuesday", "Wednesday", "Thursday"], ["Friday", "Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday"]]);
    expect(span(week[1].slots[0]).replace(/\s/g, " ")).toBe("1 PM to 11 PM"); // this device's clock, as every time here
  });
});

describe("the weeks ahead", () => {
  test("an hour under two things counts once, and work held for his own thing isn't work on top", () => {
    const d = cal([event(11, 9, 11, "Vet"), event(11, 10, 12, "Call")], { work: [[at(11, 9), at(11, 13)]] });
    const busy = busyOf(d, entries(d));
    expect(taken(busy.filter((b) => !b.work), Date.parse(at(11, 0)), Date.parse(at(12, 0)))).toBe(3);
    const weeks = weeksAhead(d, entries(d), busy, [], now);
    expect(weeks).toHaveLength(6);
    expect(weekLine(weeks[0])).toBe("3 hours yours, 1 hour busy on your work calendar");
    expect(weeks[0].why).toEqual(["Monday is the fullest, 3 hours: Vet."]);
    expect(weekLine(weeks[1])).toBe("Nothing with a time on your calendar");
    // With any calendar unread, or an old copy, no week is said to be all there is.
    for (const over of [{ read: { ...d.read, family: null } }, { read: { ...d.read, work: null } }, { made: "2027-01-08T09:00:00Z" }]) {
      const part = { ...d, ...over };
      expect(weeksAhead(part, entries(part), busy, [], now).slice(0, 2).map(weekLine)).toEqual(["3 hours yours, 1 hour busy on your work calendar, but some may be missing", "Nothing with a time on your calendar, but some may be missing"]);
    }
  });
  test("what has no hours is named as not known", () => {
    const d = cal([event(12, 0, 0, "Fair", { s: "2027-01-12", e: "2027-01-14" })]);
    const [w] = weeksAhead(d, entries(d), [], [thing("Fence", { by: "2027-01-10" }), thing("Hay", { by: "2027-01-10", time: "an hour" }), thing("Guess", { by: "2027-01-10", guess: true })], now);
    expect(w.why).toEqual(["All day, hours not known: Fair.", "A last day on Sunday.", "One thing of yours due, with no hours given."]);
    expect(w.each.map((x) => x.last)).toEqual([false, false, true, false, false, false, false]);
  });
  test("a week with something in it is said by itself, and those with nothing next to each other share a line", () => {
    const work = (day: number, to: number): [string, string] => [at(day, 9), at(day, to)];
    const said = (d: DaysAhead) => weeksSaid(weeksAhead(d, entries(d), busyOf(d, entries(d)), [thing("Fence", { by: "2027-02-02", time: "an hour" })], now)).map((w) => [w.name, w.line, w.why.length]);
    const d = cal([event(11, 9, 11, "Vet")], { work: [work(18, 12), work(26, 12)] });
    expect(said(d)).toEqual([
      ["January 8 to 14", "2 hours yours", 1],
      ["January 15 to 28", "About 3 hours a week busy on your work calendar, nothing of yours yet", 0],
      ["January 29 to February 4", "Nothing with a time on your calendar", 1],
      ["February 5 to 18", "Nothing of yours yet", 0],
    ]);
    expect(said({ ...d, work: [work(18, 12), work(26, 14)] })[1][1]).toBe("About 3 to 5 hours a week busy on your work calendar, nothing of yours yet");
    expect(said({ ...d, read: { ...d.read, family: null } })[1][1]).toBe("About 3 hours a week busy on your work calendar, nothing of yours seen, but some may be missing");
  });
});

describe("the days that matter", () => {
  const today = "2027-01-08";
  test("real last days in order, the day to choose by its own name, never a guess or a thing that ended", () => {
    const choice = { q: "Which?", opts: [{ t: "A" }, { t: "B" }], safe: "2027-01-09" };
    const list = [thing("Late", { by: "2027-01-02" }), thing("Hay", { by: "2027-01-12", choice }), thing("Guess", { by: "2027-01-10", guess: true }), thing("Over", { by: "2027-01-10", end: "done" })];
    expect(lastDays(list, today).map((l) => [l.t.t, l.day, l.choose])).toEqual([["Hay", "2027-01-09", true]]);
    expect(lastDays(list, today)[0].end).toBe("2027-01-12"); // one thing, one row, both its days
    // One that is locked has one day, the next it has, and nothing says that it is a choice's.
    expect(lastDays(list.map((t) => hidden(t, "shut", today)), today).map((l) => [l.t.t, l.day, l.choose])).toEqual([["Something for the farm", "2027-01-09", false]]);
    // The weeks still mark every day there is.
    expect(weeksAhead(cal(), [], [], list, now)[0].each.filter((d) => d.last).map((d) => d.day)).toEqual(["2027-01-09", "2027-01-12"]);
    expect(guesses(list, today).map((t) => t.t)).toEqual(["Guess"]);
    // One with a firm day to choose by is among the firm ones, and not here again.
    expect([lastDays, guesses].map((f) => f([thing("Roof", { by: "2027-01-20", guess: true, choice })], today).length)).toEqual([1, 0]);
  });
  test("what doesn't fit is only what the two sources prove", () => {
    const d = cal([event(9, 10, 12, "Fair"), event(9, 11, 13, "Vet"), event(9, 11, 13, "Vet", { c: "family", h: true })], { work: [[at(9, 10), at(9, 14)]] });
    const list = [thing("Late", { by: "2027-01-02" }), thing("Back", { by: "2027-01-20", back: "2027-01-25" }), thing("Open", { by: "2027-01-10" })];
    const odd = misfits(list, busyOf(d, entries(d)), today, now, (ms) => new Date(ms).toISOString().slice(0, 10));
    expect(odd.list.map((m) => m.name)).toEqual(["Late", "Back", "Vet and Fair"]);
    expect(odd.unknown).toBe(1);
    expect(comesBack(list, today).map((t) => t.t)).toEqual(["Back"]);
  });
});
test("put off past its real last day is not put off, and is said once", () => {
  const list = [thing("Late", { by: "2027-01-02", back: "2027-01-25" }), thing("Parked", { by: "2027-01-08", when: "parked" }), thing("Rest", { when: "parked" })];
  expect(comesBack(list, "2027-01-08")).toEqual([]);
  expect(noDayBack(list, "2027-01-08")).toBe(1);
  expect(misfits(list, [], "2027-01-08", now, () => "").list.map((m) => [m.name, m.line])).toEqual([["Late", expect.stringMatching(/^Was due .*Still open\.$/)]]);
  expect(planned([...list, thing("Check-up", { a: "health" })])).toHaveLength(3);
});
test("a choice due the day its thing is due is one last day, and a long list names three", () => {
  const choice = { q: "Which?", opts: [{ t: "One" }, { t: "Two" }], safe: "2027-01-10" };
  expect(lastDays([thing("Gate", { by: "2027-01-10", choice }), thing("Roof", { by: "2027-01-12", choice })], "2027-01-08").map((l) => [l.t.t, l.choose])).toEqual([["Gate", false], ["Roof", true]]);
  expect([few(["a", "b"], ", "), few(["a", "b", "c", "d", "e"], ", ")]).toEqual(["a, b", "a, b, c, and 2 more"]);
});
test("a choice's last safe day counts as the last day here too, gone by or before the day it comes back", () => {
  const today = "2027-01-08";
  const of = (safe: string) => ({ q: "Which?", opts: [{ t: "One" }, { t: "Two" }], safe });
  const list = [thing("Gone", { choice: of("2027-01-05"), by: "2027-01-20" }), thing("Bare", { choice: of("2027-01-06") }), thing("Off", { choice: of("2027-01-10"), back: "2027-01-15" }), thing("After", { choice: of("2027-01-14"), by: "2027-01-12" })];
  const lines = (l: Parameters<typeof misfits>[0]) => misfits(l, [], today, now, () => "").list.map((m) => m.line);
  expect(lines(list)).toEqual(["Your answer was due Tuesday. Due January 20.", "Your answer was due Wednesday.", "Decide by Sunday, but it only comes back January 15."]);
  // Locked, the first has only its day still to come.
  expect(lines(list.map((t) => hidden(t, "shut", today)))).toEqual(["Was due Wednesday.", "By Sunday, but it only comes back January 15."]);
  // A day to choose by that is after the thing's own last day binds nothing, until that one has gone by.
  const ahead = thing("Ahead", { choice: of("2027-01-14"), by: "2027-01-05" });
  expect(lastDays([...list, ahead], today).map((l) => [l.t.t, l.day, l.choose])).toEqual([["Off", "2027-01-10", true], ["After", "2027-01-12", false], ["Ahead", "2027-01-14", true], ["Gone", "2027-01-20", false]]);
});
