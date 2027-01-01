// His home's readings have stopped coming (link/house-quiet.ts), through the way in itself (house-in.ts). Made-up values only.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alarmAt } from "../rootfs/opt/cain/capfiles";
import { houseTick, readHouse, type SiteHouse } from "../rootfs/opt/cain/link/house";
import { CORE, HOUSE_HEADER, HouseIn } from "../rootfs/opt/cain/link/house-in";
import { HouseQuiet, LISTEN_MS, QUIET_ALARM_MS, quietLine, STEP_MS } from "../rootfs/opt/cain/link/house-quiet";

const NOW = Date.parse("2027-01-05T19:05:00Z"), MIN = 60_000, KEY = "k".repeat(43), SINCE = "since Jan 5, 2:05\u202fPM".replace(/\s/g, " ");
interface Send { key?: string; path?: string; ip?: string; method?: string }
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
const OFF = "Home Assistant is off; its automation is off", REFUSED = "what your home sends is refused", bad = { key: "x".repeat(43) };

// One App after another over the same note on disk. `up` moves time while it runs, `down` while it doesn't.
function home(note?: string) {
  const file = join(mkdtempSync(join(tmpdir(), "house-quiet-")), "heard"), s = { wall: NOW, t: 5e6, full: false, open: true, blind: false, up: null as number | null, said: [] as string[], logs: [] as string[] };
  if (note !== undefined) writeFileSync(file, note);
  const start = () => {
    const log = (l: string) => void s.logs.push(l), clock = { now: () => s.wall, steady: () => s.t, log };
    const quiet = new HouseQuiet({ ...clock, tz: "America/New_York", read: () => { if (s.blind) throw new Error("zebra"); return readHouse(file); }, keep: (text) => { if (s.full) throw new Error("zebra"); writeFileSync(file, text); }, raised: () => s.up,
      alarm: (c) => { s.up ??= s.wall; s.said.push(c); }, clearAlarm: () => { s.up = null; s.said.push("back"); } });
    const door = new HouseIn({ ...clock, key: () => KEY, take: () => quiet.heard() });
    return { door, quiet, tick: houseTick({ look: () => {} } as unknown as SiteHouse, () => door, () => { if (!s.open) throw new Error("zebra"); }, log, quiet) };
  };
  let app = start();
  const post = (o: Send = {}) => app.door.handle(new Request(`http://app.example:8101${o.path ?? "/house"}`, { method: o.method ?? "POST", headers: { [HOUSE_HEADER]: o.key ?? KEY }, ...(o.method ? {} : { body: JSON.stringify({ v: 2, at: iso(s.wall), read: [] }) }) }), o.ip ?? CORE);
  const up = async (min: number, send?: Send) => { for (let i = 0; i < min; i++) { if (send && i % 5 === 0) await post(send); app.tick(); s.wall += MIN; s.t += MIN; } app.tick(); };
  return { s, file, post, up, stop: () => app.quiet.stop(), down: (min: number) => { s.wall += min * MIN; s.t = 1000; app = start(); }, news: () => s.said.splice(0) };
}

test("an hour with no post taken is told once, with since when, and only the next one taken ends it, once", async () => {
  const x = home(); await x.post(); await x.up(59); expect(x.news()).toEqual(["back"]);   // one from before a start would end here
  await x.up(1); expect(x.news()).toEqual([`${SINCE}. Possible causes: ${OFF}`]);
  await x.up(3 * 24 * 60); expect(x.news()).toEqual([]);
  await x.up(60, bad); await x.up(60, { path: "/" }); expect(x.news()).toEqual([`${SINCE}. The cause as of Jan 8, 3:25 PM: ${REFUSED}`]);   // once it is established
  await x.post(); await x.up(1); expect(x.news()).toEqual(["back"]);
  await x.up(60, {}); expect(x.news()).toEqual([]);
});

test("a house never set up is quiet, over restarts, wrong posts and a way in that is shut", async () => {
  const x = home(); await x.up(300); x.down(600); await x.up(300, { key: "x".repeat(43) }); x.s.open = false; x.down(1); await x.up(300);
  expect([x.news(), readHouse(x.file)]).toEqual([[], "there is none"]);
});

test("a restart of Home Assistant or its backup is no outage, with the App restarted in it or not", async () => {
  const x = home(); await x.up(60, {}); x.news();
  await x.up(25); await x.up(30, {}); await x.up(10); x.down(2); await x.up(25); await x.up(30, {});
  expect(x.news()).toEqual(["back"]);   // the first taken after a start, which says nothing when none stands
});

test("a restart forgets no silence: it goes on from the last post, 5 minutes after a start at the earliest", async () => {
  const x = home(); await x.post(); await x.up(40); x.news(); x.down(1); await x.up(18); expect(x.news()).toEqual([]);
  await x.up(1); expect(x.news()).toEqual([`${SINCE}. Possible causes: ${OFF}`]);
  // Told before a restart: it isn't over by one, nor by a look. It is raised again, which notice.sh says no second time.
  x.down(1); await x.up(4); expect(x.news()).toEqual([]); await x.up(1); expect(x.news()).toEqual([`${SINCE}. Possible causes: ${OFF}`]);
  x.down(1); await x.up(4); await x.post(); await x.up(1); expect(x.news()).toEqual(["back"]);
  // The App itself down for a day took nothing: a home that sends again within 30 minutes was never silent.
  x.down(24 * 60); await x.up(29); await x.post(); await x.up(1); expect(x.news()).toEqual(["back"]);
});

test("restarts every 20 minutes, every 6, or every 4 or 2, still raise it, and with a note that can't be read too", async () => {
  for (const each of [20, 6, 4, 2]) for (const note of [undefined, "zebra"]) {
    const x = home(note); if (!note) await x.post();
    let n = 0; for (; n < 40 && !x.s.said.some((l) => l !== "back"); n++) { await x.up(each); x.down(2); }
    expect(x.news().at(-1)).toBe(`${note ? "for over an hour" : SINCE}. Possible causes: ${OFF}`);
    expect(n * (each + 2)).toBeLessThanOrEqual(each < 5 ? 140 : 120);
  }
  // Each post refused, in runs too short to tell.
  const x = home(); await x.post(); for (let n = 0; n < 40 && !x.s.said.some((l) => l !== "back"); n++) { await x.up(4, bad); x.down(2); }
  expect(x.news().at(-1)).toBe(`${SINCE}. Possible causes: ${REFUSED}; ${OFF}`);
});

test("a note that can't be read at the start is no missing one: it is read again, never written over, and its silence goes on", async () => {
  const x = home(); await x.post(); await x.up(40); x.news(); const was = readFileSync(x.file, "utf8");
  x.s.blind = true; x.down(1); await x.up(7); x.stop(); expect([readFileSync(x.file, "utf8"), x.news()]).toEqual([was, []]);
  x.s.blind = false; await x.up(12); expect(x.news()).toEqual([`${SINCE}. Possible causes: ${OFF}`]);
  // A post taken is newer than whatever it says.
  x.s.blind = true; x.down(1); await x.post(); expect(readFileSync(x.file, "utf8")).toBe(`${iso(x.s.wall)} 0\n`);
});

test("a post whose note failed is written as the App stops, before the next look", async () => {
  const x = home(); await x.post(); await x.up(50); x.news();
  x.s.full = true; await x.post(); const last = iso(x.s.wall); x.s.full = false; x.stop();
  expect(readFileSync(x.file, "utf8")).toBe(`${last} 0\n`);
  x.down(1); await x.up(20); expect(x.news()).toEqual([]);
});

test("a nightly backup of 25 minutes raises nothing, night after night, with the App restarted in it at any minute", async () => {
  for (let at = 0; at <= 25; at++) {
    const x = home(); await x.up(30, {}); x.news();
    for (let night = 0; night < 3; night++) { await x.up(at); x.down(2); await x.up(25 - at); await x.up(60, {}); }
    expect(x.news().filter((l) => l !== "back")).toEqual([]);
  }
});

test("the note is written with each post and at most twelve times more in a silence; one that fails is tried again each minute", async () => {
  const x = home(), heard = () => readFileSync(x.file, "utf8"); await x.post(); expect(heard()).toBe("2027-01-05T19:05:00Z 0\n");
  const seen = new Set<string>(); for (let i = 0; i < 300; i++) { await x.up(1); seen.add(heard()); }
  expect([seen.size, heard()]).toEqual([13, "2027-01-05T19:05:00Z 60\n"]);
  x.s.full = true; await x.post(); await x.up(3); expect(heard()).toContain("19:05:00Z 60"); x.s.full = false; await x.up(1);
  expect(heard()).toBe(`${iso(NOW + 300 * MIN)} 3\n`);
});

test("the causes: refused, or a wrong path, while that is all that comes, a wrong address or a path that came once beside the others, or the App's own way in", async () => {
  const x = home(), causes = () => x.news().at(-1)?.split(". ")[1].replace(/ as of Jan \d+, \d+:\d\d [AP]M:/, ":");
  await x.post({ path: "/" }); await x.post(); await x.up(60); expect(causes()).toBe(`Possible causes: ${OFF}`);
  await x.post(); await x.up(60, { path: "/other" }); expect(causes()).toBe("The cause: they go to a wrong path");
  await x.post(); await x.up(60, { ip: "192.0.2.7" }); expect(causes()).toBe(`Possible causes: ${OFF}; they come from a wrong address`)   /* Home Assistant itself is silent */;
  await x.post(); await x.up(30, { path: "/other" }); await x.up(30); expect(causes()).toBe(`Possible causes: ${OFF}; they go to a wrong path`);
  await x.post(); await x.up(60, { path: "/other", method: "GET" }); expect(causes()).toBe(`Possible causes: ${OFF}`);   // no post at all
  await x.post(); await x.up(5); await x.up(55, { key: "x".repeat(43) }); expect(causes()).toBe(`The cause: ${REFUSED}`);
  // Refused, then a silence, then one stray refused post: that is silence, not a stream of refused ones.
  await x.post(); await x.up(5); await x.up(25, { key: "x".repeat(43) }); await x.up(29); await x.post(bad); await x.up(1); expect(causes()).toBe(`Possible causes: ${REFUSED}; ${OFF}`);
  await x.post(); await x.up(1); x.s.open = false; x.down(60); await x.up(30); expect(causes()).toBe(`Possible causes: Cain's App can't take any; ${OFF}`);   // what was so before the restart isn't known
  x.s.open = true; x.down(1); await x.post(); await x.up(1); x.news(); await x.up(58); x.s.open = false; x.down(1); await x.up(6); expect(causes()).toBe(`Possible causes: Cain's App can't take any; ${OFF}`);
});

test("a guess is told with what was seen, and an established cause once after it, never the other way, over restarts too", async () => {
  const guess = (seen = "") => `${SINCE}. Possible causes: ${seen}${OFF}`, cause = `${SINCE}. The cause: ${REFUSED}`, told = (h: ReturnType<typeof home>) => h.news().map((l) => l.replace(/ as of Jan \d+, \d+:\d\d [AP]M:/, ":"));
  // Refusals that start 5 minutes or half an hour after the last one taken, 20 minutes before the alarm, or not long enough before it.
  for (const [quiet, first] of [[5, cause], [30, cause], [50, guess(`${REFUSED}; `)], [61, guess()]] as const) {
    const x = home(); await x.post(); await x.up(1); x.news(); await x.up(quiet - 1); await x.up(300, bad);
    expect([quiet, told(x)]).toEqual([quiet, first === cause ? [cause] : [first, cause]]);
  }
  // One each 15 minutes is no stream: refused stays one of those that can be, first, and is never said for sure.
  const x = home(); await x.post(); await x.up(1); x.news();
  for (let i = 0; i < 12; i++) { await x.up(15); await x.post(bad); } expect(told(x)).toEqual([guess(`${REFUSED}; `)]);
  await x.up(60, bad); expect(told(x)).toEqual([cause]); await x.up(60); await x.up(60, { path: "/" }); expect(told(x)).toEqual([]);
  // A restart between: the guess is raised again, which notice.sh says no second time, and then the cause.
  const y = home(); await y.post(); await y.up(1); y.news(); await y.up(60); y.down(2); await y.up(6); expect(told(y)).toEqual([guess(), guess()]); await y.up(30, bad); expect(told(y)).toEqual([cause]);
  await y.post(); await y.up(60); expect(told(y)).toEqual(["back", expect.stringContaining("Possible causes: ")]);
  // Over before its cause was known: only its end is left.
  const c = home(); await c.post(); await c.up(61); c.news(); await c.post(); await c.up(30); expect(told(c)).toEqual(["back"]);
});

// Each order of four of these after a post: no post at all, each refused, the way in shut, a restart of the App. Beside it is what
// notice.sh does: the first is said, then an established cause once.
test("every order of silence, refusals, a way in that shuts and a restart: two messages at most, each true when it says so, and steady refusals are told", async () => {
  const what = ["silence", "refused", "shut", "restart"] as const, wrong: string[] = [];
  for (let n = 0; n < 4 ** 4; n++) {
    const order = [0, 1, 2, 3].map((i) => what[Math.floor(n / 4 ** i) % 4]), x = home(); await x.post(); await x.up(1); x.news();
    const said: string[] = []; let steady = 0, due = false;
    for (const e of order) {
      if (e === "restart") { x.down(1); steady = 0; }
      x.s.open = e !== "shut";
      for (let m = 0; m < 35; m += 5) {
        await x.up(5, e === "refused" ? bad : undefined); steady = e === "refused" ? steady + 5 : 0;
        for (const l of x.news()) {
          if (said.length && (said.at(-1)!.includes(". The cause") || !l.includes(". The cause"))) continue;
          said.push(l);
          const [, as, cause] = l.match(/\. The cause( as of Jan \d+, \d+:\d\d [AP]M)?: (.*)$/) ?? [];
          if (cause && (!as || cause !== REFUSED || steady < 20)) wrong.push(`${order}: ${l}`);
        }
        due ||= steady >= 30 && x.s.wall - NOW > 66 * MIN;
      }
    }
    if (said.length > 2 || (due && !said.at(-1)?.includes(REFUSED)) || (due && !said.at(-1)?.includes(". The cause"))) wrong.push(`${order}: ${said.join(" | ")}`);
  }
  expect(wrong).toEqual([]);
}, 120_000);

test("the App restarted right after a post was taken, before its next look: the alarm from before still ends, and the next silence is told anew", async () => {
  const x = home(); await x.post(); await x.up(70); x.news(); await x.post(); const last = x.s.wall; x.down(1); await x.up(1); expect(x.news()).toEqual(["back"]);
  await x.up(70); expect(x.news()).toEqual([`since Jan 5, ${new Date(last - 5 * 3600_000).getUTCHours() - 12}:${String(new Date(last).getUTCMinutes()).padStart(2, "0")} PM. Possible causes: ${OFF}`]);
});

test("a note that is behind, as its writes failed, ends no alarm at a restart while nothing comes", async () => {
  const x = home(); await x.post(); await x.up(1); x.news(); x.s.full = true; await x.up(70); expect(x.news()).toEqual([`${SINCE}. Possible causes: ${OFF}`]);
  x.down(1); await x.up(300); expect(x.news()).not.toContain("back");
  x.s.full = false; await x.post(); await x.up(1); expect(x.news()).toEqual(["back"]);
});

test("a note that can't be read counts from this start; a clock set back neither hides a silence nor makes one", async () => {
  const x = home("zebra"); await x.up(59); expect(x.news()).toEqual([]); await x.up(1); expect(x.news()).toEqual([`for over an hour. Possible causes: ${OFF}`]);
  const y = home(iso(NOW + 9 * 3600_000)); await y.up(59); expect(y.news()).toEqual([]); await y.up(1); expect(y.news()).toEqual([`for over an hour. Possible causes: ${OFF}`]);
  const z = home(); await z.post(); await z.up(5); z.news(); z.s.wall += 24 * 3600_000; await z.up(50); expect(z.news()).toEqual([]);
});

test("a note that can't be kept costs no post and is said once; nothing said holds an error's own words", async () => {
  const x = home(); x.s.full = true; await x.post(); await x.up(5); await x.post(); await x.up(60);
  expect([x.news().length, x.s.logs.length, x.s.logs.join().includes("zebra")]).toEqual([2, 1, false]);
});

test("the App: wired once, looked at even when the page couldn't be set up, and no word of it is cut", () => {
  const main = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/main.ts"), "utf8");
  for (const line of ["read: () => readHouse(`${DIR}/house-heard`)", "writeSecret(`${DIR}/house-heard`, text)", 'raiseAlarm(cause, capLog, "site-quiet")', 'clearAlarm(capLog, "sitequiet")', "houseQuiet.stop();", 'raised: () => alarmAt("sitequiet")'])
    expect([line, main.split(line).length]).toEqual([line, 2]);
  const kept = mkdtempSync(join(tmpdir(), "house-quiet-")), env = { NOTICE_DIR: kept }; expect(alarmAt("sitequiet", env)).toBe(null);
  writeFileSync(join(kept, "sitequiet"), "kind site-quiet\n"); utimesSync(join(kept, "sitequiet"), NOW / 1000, NOW / 1000); expect(alarmAt("sitequiet", env)).toBe(NOW);
  const did: unknown[] = []; houseTick(undefined, () => { throw new Error("zebra"); }, () => 0, () => {}, { look: (...a) => void did.push(a) })(); expect(did).toEqual([[false, []]]);
  expect([QUIET_ALARM_MS, LISTEN_MS, STEP_MS]).toEqual([60 * MIN, 30 * MIN, 5 * MIN]);
  // notice.sh keeps 160 letters of a cause.
  const longest = `since Dec 25, 12:05 PM. Possible causes: Cain's App can't take any; ${OFF}; they come from a wrong address`; const sure = `since Dec 25, 12:05 PM. The cause as of Dec 25, 12:05 PM: ${REFUSED}; they go to a wrong path`; expect([longest.length < 160, sure.length < 160]).toEqual([true, true]);
  const text = Bun.spawnSync(["bash", join(import.meta.dir, "../rootfs/opt/cain/notice.sh"), "text", "site-quiet", longest]).stdout.toString();
  expect(text).toBe(`Your home's readings have stopped coming\nYour site has had none ${longest}. Only the readings stop: the rest of your site goes on, and the earlier ones stay on it. You hear when they are back.\n`);
  expect(quietLine("since then")).toStartWith("The App has taken no readings of his home since then.");
});
