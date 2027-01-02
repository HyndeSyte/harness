// Cain 0.27.2, the format (Dane: "getting blasted with notifs that I'm not sure they are relevant/meaningful.
// and even if they were... its a wall of text with no format/style/context."). What his bot says for each alarm:
// a bold title, then a line or two, without the stock sentences, no shell command, and quiet (no push) for what
// the App heals by itself.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CAIN = join(import.meta.dir, "..", "rootfs", "opt", "cain");
const NOTICE = join(CAIN, "notice.sh");
const src = readFileSync(NOTICE, "utf8");
const kinds = [...src.slice(src.indexOf("alarm() {"), src.indexOf("cleared_text() {")).matchAll(/^    ([a-z-]+)\) (?:T=|local )/gm)].map((m) => m[1]);
const dm = (k: string, cause = "a cause") => {
  const r = Bun.spawnSync(["bash", NOTICE, "dm", k, cause], { stdout: "pipe", stderr: "pipe", env: { ...process.env, NOTICE_DATA: "/nonexistent" } });
  expect([k, r.exitCode]).toEqual([k, 0]);
  const lines = r.stdout.toString().trimEnd().split("\n");
  return { title: lines[0], body: lines.slice(1, -1).join("\n"), mode: lines[lines.length - 1] };
};
const RESTARTS = ["restarts", "self-loop", "unseen-loop", "boots", "asked-loop", "start-loop", "update-exits", "update-unseen", "update-boots", "update-asked", "update-starts"];

describe("what his bot says for an alarm (Cain 0.27.2)", () => {
  test("every alarm: a bold title, then a short body without the stock sentences or a shell command", () => {
    expect(kinds.length).toBeGreaterThan(35);
    for (const k of kinds) {
      const { title, body } = dm(k);
      expect([k, /^\*\*[^*\n]+\*\*$/.test(title)]).toEqual([k, true]);
      expect([k, body.length > 0, body.length <= 600]).toEqual([k, true, true]);
      for (const stock of ["The Cain App's log has the details.", "The stops were requested:", "the way back is in the App's documentation", "Nothing rolls back by itself."])
        expect([k, body.includes(stock)]).toEqual([k, false]);
      expect([k, /\bsudo\b|docker|\becho\b.*\|/.test(body)]).toEqual([k, false]);
      // The title isn't said again as the body's opening words.
      expect([k, body.startsWith(`${title.slice(2, -2)}:`)]).toEqual([k, false]);
    }
  }, 60_000);
  test("the restart counts say only their count; only the stops the Supervisor asked for are quiet; Home Assistant's text keeps the whole rule", () => {
    // (round 1, 1) Only asked-loop and update-asked are quiet: the counts that can mean Cain keeps crashing push.
    const mode = (k: string) => (k === "asked-loop" || k === "update-asked" ? "quiet" : "push");
    for (const k of RESTARTS.filter((x) => !x.startsWith("update-"))) {
      const d = dm(k, "13 in 24 hours");
      expect([k, d.mode, d.body]).toEqual([k, mode(k), "13 in 24 hours."]);
    }
    // The update lines keep their sentence: their cause is a version, not a count.
    for (const k of RESTARTS.filter((x) => x.startsWith("update-"))) {
      const d = dm(k, "Cain 0.27.1, installed 3 hours ago");
      expect([k, d.mode, d.body.includes("Cain 0.27.1, installed 3 hours ago"), d.body.length > 40]).toEqual([k, mode(k), true, true]);
    }
    // A cause's markdown marks are shown as they are, and no full stop follows a closing bracket.
    expect(dm("unseen-loop", "4 in 30 minutes (see log_x)").body).toBe("4 in 30 minutes (see log\\_x)");
    const ha = Bun.spawnSync(["bash", NOTICE, "text", "asked-loop", "13 in 24 hours"], { stdout: "pipe" }).stdout.toString();
    expect(ha).toContain("The Supervisor's log says who asked.");
  });
  test("what needs him, or means he can't answer, still pushes", () => {
    for (const k of ["restarts", "unseen-loop", "start-loop", "boots", "update-starts", "self-loop", "update-exits", "update-unseen", "update-boots",
      "needs-signin", "signin", "signin-ends", "usage-most", "surface-stopped", "self-off", "frozen", "usage-limit", "breach", "exited", "session", "surface-off", "surface-dryrun", "surface-rotation", "tampered", "review-files", "review-decisions", "surface-stale", "heals-unsaid", "surface-ready"])
      expect([k, dm(k).mode]).toEqual([k, "push"]);
  });
  test("the site's dry run: counts in plain words and the filter's id, no command", () => {
    const d = dm("surface-dryrun", "8de57a24930ed48a 189 8 12 169 0 0");
    expect(d.title).toBe("**Your site is paused for a new filter**");
    expect(d.body).toBe("Of 189 rows, 169 would go up and 20 stay home (8 for a private term, 12 for an unknown or name-like word). It stays paused until this filter (8de57a24930ed48a) is turned on.");
    expect(dm("surface-dryrun", "8de57a24930ed48a 189 08 12 169 0 0").body).toContain("20 stay home");   // a leading zero is still a number
    expect(dm("surface-dryrun", "8de57a24930ed48a 189 8 12 169 3 1").body).toContain("3 pass only because of the large word list and 1 only through your allow list");
    expect(readFileSync(join(import.meta.dir, "..", "DOCS.md"), "utf8")).toContain("cat > /data/surface-feed/enabled");
  });
  test("raised for real: a quiet alarm reaches his bot silently and Home Assistant not at all; a pushing one reaches both", () => {
    const d = mkdtempSync(join(tmpdir(), "alarm-format-"));
    mkdirSync(join(d, "opt")); mkdirSync(join(d, "bin"));
    writeFileSync(join(d, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s|%s\\n' "\${2:-push}" "\${1//$'\\n'/ }" >> "${d}/bot"\n`, { mode: 0o755 });
    writeFileSync(join(d, "bin", "curl"), `#!/bin/bash\ncat > /dev/null\necho post >> "${d}/ha"\n`, { mode: 0o755 });
    if (!Bun.which("flock")) writeFileSync(join(d, "bin", "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(d, "options.json"), JSON.stringify({ notice_hook: "h".repeat(40) }));
    const env = { ...process.env, PATH: [join(d, "bin"), process.env.PATH ?? ""].join(process.platform === "win32" ? ";" : ":"), NOTICE_OPT: join(d, "opt"), NOTICE_DATA: d,
      NOTICE_OPTIONS: join(d, "options.json"), NOTICE_PROBED: join(d, "probed"), NOTICE_BOOT: String(Math.floor(Date.now() / 1000)) };
    const run = (...a: string[]) => Bun.spawnSync(["bash", NOTICE, ...a], { env });
    const lines = (f: string) => (existsSync(join(d, f)) ? readFileSync(join(d, f), "utf8").split("\n").filter(Boolean) : []);
    expect(run("tell", "asked-loop", "13 in 24 hours").exitCode).toBe(0);
    expect(lines("bot")).toEqual(["quiet|**Cain's App keeps being restarted** 13 in 24 hours."]);
    expect(lines("ha")).toEqual([]);
    expect(run("tell", "needs-signin", "").exitCode).toBe(0);
    expect(lines("bot").at(-1)).toStartWith("push|**Cain needs sign-in** ");
    expect(lines("ha")).toEqual(["post"]);
    expect(run("clear", "asked").exitCode).toBe(0);
    expect(lines("bot").at(-1)).toBe("quiet|Cain's App is no longer being restarted again and again.");
  }, 30_000);
  test("clears go quiet; a quiet alarm skips Home Assistant only once his bot took it or holds it", () => {
    expect(src).toContain('if [ -n "$q" ] && { [ "$discord" = 1 ] || [ -n "$held" ]; }; then :');
    expect(src).toContain('discord_send "$CM" quiet');
  });
  test("the run script no longer sends its own sign-in DM: the probe's sign-in alarm is the one", () => {
    const run = readFileSync(join(import.meta.dir, "..", "rootfs", "etc", "services.d", "cain", "run"), "utf8");
    expect(run).not.toContain("his Claude sign-in has expired. Only you can sign him in");
    // (round 1, 3) It reads no probe state: notice.sh sets the mark, the run script only takes it down.
    expect(run).not.toContain("notice.d/probe");
    expect(run).not.toContain("touch /data/alerted-login");
    expect(readFileSync(join(CAIN, "watch.sh"), "utf8")).toContain('[ -f "$ALERTED" ] || odd=signin');
    expect(src).toContain("needs-signin) T=");
  });
});

// Round 1 of review: each fix raised for real, through notice.sh with stand-ins for his bot (alert.sh, which notes
// each message's mode and text) and Home Assistant (curl).
function world(o: { bot?: "ok" | "none" | "joined"; ha?: boolean; notice?: string } = {}) {
  const d = mkdtempSync(join(tmpdir(), "alarm-round1-"));
  mkdirSync(join(d, "opt")); mkdirSync(join(d, "bin"));
  const bot = o.bot ?? "ok";
  writeFileSync(join(d, "opt", "alert.sh"), bot === "none" ? "#!/bin/bash\nexit 1\n"
    : `#!/bin/bash\n${bot === "joined" ? "case \"$1\" in *$'\\n\\n'*) exit 1 ;; esac\n" : ""}printf '%s|%s\\n' "\${2:-push}" "\${1//$'\\n'/ }" >> "${d}/bot"\n`, { mode: 0o755 });
  // Home Assistant's stand-in notes each alarm it was posted ("<state> <alarm>"); the daily probe's post is left out.
  writeFileSync(join(d, "bin", "curl"), `#!/bin/bash\ncat > /dev/null\np=""; for a in "$@"; do [ "$p" = --data-binary ] && printf '%s' "$a" | jq -r '.state + " " + .alarm' | grep -v '^test ' >> "${d}/ha"; p="$a"; done\nexit 0\n`, { mode: 0o755 });
  if (!Bun.which("flock")) writeFileSync(join(d, "bin", "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  // Home Assistant unavailable: no notice_hook set.
  writeFileSync(join(d, "options.json"), JSON.stringify(o.ha === false ? {} : { notice_hook: "h".repeat(40) }));
  const env = { ...process.env, PATH: [join(d, "bin"), process.env.PATH ?? ""].join(process.platform === "win32" ? ";" : ":"), NOTICE_OPT: join(d, "opt"), NOTICE_DATA: d,
    NOTICE_OPTIONS: join(d, "options.json"), NOTICE_PROBED: join(d, "probed"), NOTICE_BOOT: String(Math.floor(Date.now() / 1000)), NOTICE_HOUR: "12" };
  const run = (...a: string[]) => Bun.spawnSync(["bash", o.notice ?? NOTICE, ...a], { env, stdout: "pipe", stderr: "pipe" });
  const lines = (f: string) => (existsSync(join(d, f)) ? readFileSync(join(d, f), "utf8").split("\n").filter(Boolean) : []);
  return { d, env, run, lines };
}
// tells takes the restart alarms only: a copy of notice.sh whose tells also takes exited stands in for a moment that
// holds an alarm of another kind that needs him.
function mixedNotice(): string {
  const d = mkdtempSync(join(tmpdir(), "alarm-mixed-"));
  const guard = 'case "$RESTART_KINDS" in *" $a "*) ;;';
  expect(src.split(guard).length).toBe(2);
  const f = join(d, "notice.sh");
  writeFileSync(f, src.replace(guard, 'case "$RESTART_KINDS exited " in *" $a "*) ;;'), { mode: 0o755 });
  return f;
}

describe("round 1: a moment keeps each alarm's mode", () => {
  test("asked-loop with exited in one moment: the joined DM pushes (no 4096), with Home Assistant unavailable", () => {
    const w = world({ ha: false, notice: mixedNotice() });
    const r = w.run("tells", "asked-loop", "13 in 24 hours", "exited", "it ended with code 1");
    expect(r.exitCode).toBe(0);
    expect(w.lines("bot").length).toBe(1);
    const [mode, text] = w.lines("bot")[0].split(/\|(.*)/s);
    expect(mode).toBe("push");
    expect(text).toContain("**Cain's App keeps being restarted** 13 in 24 hours.");
    expect(text).toContain("**Cain is stopped**");
    expect(w.lines("ha")).toEqual([]);
    // The bot stand-in is alert.sh itself in production: push means no silent flag there.
    const alert = readFileSync(join(CAIN, "alert.sh"), "utf8");
    expect(alert).toContain('flags=4; [ "${2:-}" = quiet ] && flags=4100');
  });
  test("a moment of quiet alarms only still goes silent", () => {
    const w = world({ ha: false });
    expect(w.run("tells", "asked-loop", "13 in 24 hours", "update-asked", "Cain 0.24.3, installed 3 minutes ago").exitCode).toBe(0);
    expect(w.lines("bot").map((l) => l.split("|")[0])).toEqual(["quiet"]);
  });
  test("a joined send that failed: each alarm goes alone with its own mode", () => {
    const w = world({ bot: "joined", ha: false, notice: mixedNotice() });
    expect(w.run("tells", "asked-loop", "13 in 24 hours", "exited", "it ended with code 1").exitCode).toBe(0);
    expect(w.lines("bot").map((l) => l.split("|")[0])).toEqual(["quiet", "push"]);
  });
});

describe("round 1: a quiet alarm falls back to Home Assistant when his bot misses it", () => {
  test("bot down, asked-loop posts once to Home Assistant; once the bot is back it says it silently, and no second post", () => {
    const w = world({ bot: "none" });
    expect(w.run("tell", "asked-loop", "13 in 24 hours").exitCode).toBe(0);
    expect(w.lines("bot")).toEqual([]);
    expect(w.lines("ha")).toEqual(["on asked-loop"]);
    w.run("tick");
    expect(w.lines("ha")).toEqual(["on asked-loop"]);                             // Home Assistant's own daily rule: once
    writeFileSync(join(w.d, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s|%s\\n' "\${2:-push}" "\${1//$'\\n'/ }" >> "${w.d}/bot"\n`, { mode: 0o755 });
    w.run("tick");
    expect(w.lines("bot").map((l) => l.split("|")[0])).toEqual(["quiet"]);
    expect(w.lines("ha")).toEqual(["on asked-loop"]);
  });
  test("bot up: a quiet alarm still never reaches Home Assistant", () => {
    const w = world();
    expect(w.run("tell", "asked-loop", "13 in 24 hours").exitCode).toBe(0);
    w.run("tick");
    expect(w.lines("ha")).toEqual([]);
  });
});

// Cain 0.35.20 (link/calendar.ts raises it).
test("his site's calendar: said once with its cause and nothing asked of him, tried again when missed, and its end said once", () => {
  const w = world({ bot: "none" });
  const cause = "an update hasn't gone through for 10 minutes";
  expect(w.run("tell", "site-calendar", cause).exitCode).toBe(0);
  writeFileSync(join(w.d, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s|%s\\n' "\${2:-push}" "\${1//$'\\n'/ }" >> "${w.d}/bot"\n`, { mode: 0o755 });
  w.run("tick"); w.run("tick"); w.run("tell", "site-calendar", cause);
  expect(w.lines("bot")).toEqual([`push|**Your site's calendar isn't updating** It still shows the days as of its last update (${cause}). The App keeps trying, and you hear once it works again.`]);
  expect(w.run("clear", "sitecalendar").exitCode).toBe(0); w.run("clear", "sitecalendar");
  expect(w.lines("bot").slice(1)).toEqual(["quiet|Cain's App can update the calendar on your site again."]);
  expect(w.lines("ha")).toEqual(["on site-calendar", "clear site-calendar"]);
}, 30_000);

// Cain 0.35.21, from the review of the alarm's words.
const { LATE, REMOVED, UNREAD } = await import("../rootfs/opt/cain/link/calendar");
test("his site's calendar: other causes in one stall are one push and one notification, not told again after a day", () => {
  const w = world();
  for (const cause of [LATE, UNREAD, LATE]) expect(w.run("tell", "site-calendar", cause).exitCode).toBe(0);
  const state = join(w.d, "c1", "notice.d", "sitecalendar"), old = Math.floor(Date.now() / 1000) - 2 * 86_400;
  const s = readFileSync(state, "utf8");
  expect(s).toMatch(/^sent [1-9]\d+$/m);
  writeFileSync(state, s.replace(/^(sent|told) \d+$/gm, `$1 ${old}`));
  w.run("tick"); w.run("tell", "site-calendar", UNREAD);
  expect(w.lines("bot")).toEqual([expect.stringContaining(LATE)]);
  expect(w.lines("ha")).toEqual(["on site-calendar"]);
}, 60_000);
test("his site's calendar waits for 9 AM, but not when a device he removed is still let in; over before then, nothing is said", () => {
  const w = world({ ha: false });
  const at = (h: string, ...a: string[]) => { w.env.NOTICE_HOUR = h; expect(w.run(...a).exitCode).toBe(0); return w.lines("bot").length; };
  expect([at("21", "tell", "site-calendar", LATE), at("3", "tick"), at("8", "tell", "site-calendar", UNREAD), at("8", "clear", "sitecalendar")]).toEqual([0, 0, 0, 0]);
  expect([at("23", "tell", "site-calendar", LATE), at("8", "tick"), at("9", "tick"), at("9", "tick")]).toEqual([0, 0, 1, 1]);
  // Removed at night, while the other cause stands: said at once, and the other says nothing over it.
  expect([at("23", "tell", "site-calendar", REMOVED), at("23", "tell", "site-calendar", LATE), at("9", "tick")]).toEqual([2, 2, 2]);
  expect(w.lines("bot")).toEqual([expect.stringContaining(LATE), expect.stringContaining(REMOVED)]);
}, 60_000);

// His open things (link/life.ts) are told by the same rules, as an alarm of their own.
const life = await import("../rootfs/opt/cain/link/life");
test("his site's open things: by day but for a removal, once each, beside the calendar's, and their end said once", () => {
  const w = world({ ha: false });
  const at = (h: string, ...a: string[]) => { w.env.NOTICE_HOUR = h; expect(w.run(...a).exitCode).toBe(0); return w.lines("bot").length; };
  expect([at("22", "tell", "site-list", life.LIFE_LATE), at("9", "tick"), at("9", "tell", "site-list", UNREAD)]).toEqual([0, 1, 1]);
  expect([at("23", "tell", "site-list", life.LIFE_REMOVED), at("23", "tell", "site-list", life.LIFE_UNSURE), at("23", "tell", "site-calendar", REMOVED)]).toEqual([2, 2, 3]);
  // With the device shut out, a list that can't be used is what stands: no new message, and its end is told like any.
  expect([at("23", "tell", "site-list", life.LIFE_BROKEN), at("23", "tell", "site-list", life.LIFE_REMOVED)]).toEqual([3, 4]);
  expect([at("10", "clear", "sitelist"), at("10", "clear", "sitelist")]).toEqual([5, 5]);
  expect(w.lines("bot").at(-1)).toBe("quiet|Cain's App can update the open things on your site again.");
}, 60_000);

// His home's readings (link/house.ts): his site's page of them, by the same rules.
const house = await import("../rootfs/opt/cain/link/house");
test("his home's readings: the page's alarm waits for day, a removal doesn't, and its end is said once", () => {
  const w = world({ ha: false });
  const at = (h: string, ...a: string[]) => { w.env.NOTICE_HOUR = h; expect(w.run(...a).exitCode).toBe(0); return w.lines("bot").length; };
  expect([at("22", "tell", "site-house", house.HOUSE_LATE), at("9", "tick"), at("23", "tell", "site-house", house.HOUSE_REMOVED), at("23", "tell", "site-house", house.HOUSE_UNSURE)]).toEqual([0, 1, 2, 2]);
  expect([at("10", "clear", "sitehouse"), at("10", "clear", "sitehouse")]).toEqual([3, 3]);
  expect(w.lines("bot").at(-1)).toBe("quiet|Cain's App can update your home's readings on your site again.");
}, 60_000);
test("his home's readings: not being sure who can open them is said at once at night, as the first alarm of all", () => {
  const w = world({ ha: false });
  w.env.NOTICE_HOUR = "23"; expect(w.run("tell", "site-house", house.HOUSE_UNSURE).exitCode).toBe(0);
  expect(w.lines("bot")).toEqual([expect.stringContaining(house.HOUSE_UNSURE)]);
}, 60_000);
test("his home's readings: a removal gives way to a list that can't be read with no new message, and the next removal is told again", () => {
  const w = world({ ha: false }), state = join(w.d, "c1", "notice.d", "sitehouse");
  const at = (h: string, ...a: string[]) => { w.env.NOTICE_HOUR = h; expect(w.run(...a).exitCode).toBe(0); return [w.lines("bot").length, readFileSync(state, "utf8").includes(house.HOUSE_REMOVED)]; };
  expect([at("10", "tell", "site-house", house.HOUSE_REMOVED), at("10", "tell", "site-house", UNREAD), at("10", "tick"), at("23", "tell", "site-house", house.HOUSE_REMOVED), at("23", "tick")])
    .toEqual([[1, true], [1, false], [1, false], [2, true], [2, true]]);
}, 60_000);
test("his home's readings: 20 minutes of wrong secrets, at the App's own door, is one message to him, and one post taken ends it", async () => {
  const { HOUSE_HEADER, HouseIn } = await import("../rootfs/opt/cain/link/house-in"), CORE = "172.30.32.1", KEY = "k".repeat(43), MIN = 60_000;
  const w = world({ ha: false }); w.env.NOTICE_HOUR = "10";
  const clock = { at: Date.parse("2027-01-05T14:00:00Z") }, now = () => clock.at, iso = () => new Date(clock.at).toISOString().replace(".000Z", "Z");
  const read = [{ k: "den_t", name: "Zebra den", kind: "temp" }], list = Buffer.from(JSON.stringify({ v: 1, tz: "America/New_York", deg: "F", read }));
  // No device is let in, so nothing is sent: what is left of the page is its alarm, said as main.ts says it.
  const page = new house.SiteHouse({ host: "ingest.example.com", now, steady: now, fetch, tokens: () => null, key: async () => null, signer: () => null, log: () => {},
    store: { calendarFor: () => null, saveCalendarFor: () => {} }, read: () => list, copy: () => list, keep: () => {}, tell: () => {},
    alarm: (cause) => void w.run("tell", "site-house", cause), clearAlarm: () => void w.run("clear", "sitehouse") });
  const door = new HouseIn({ key: () => KEY, now, steady: now, log: () => {}, take: (p) => page.take(p) }), tick = house.houseTick(page, () => door, () => 0, () => {});
  const body = () => JSON.stringify({ v: 2, at: iso(), read: [{ k: "den_t", kind: "temp", dom: "sensor", cls: "temperature", unit: "\u00b0F", at: iso(), val: 70 }],
    past: { from: new Date(Math.floor(clock.at / (15 * MIN)) * 15 * MIN - 15 * MIN).toISOString().replace(".000Z", "Z"), of: { den_t: { m5: [70], day: [] } } } });
  const run = async (n: number, key: string) => { for (let i = 0; i < n; i++, clock.at += MIN) {
    if (i % 5 === 0) await door.handle(new Request("http://app.example:8101/house", { method: "POST", headers: { [HOUSE_HEADER]: key }, body: body() }), CORE);
    tick();
  } };
  await run(20, "x".repeat(43)); expect(w.lines("bot")).toEqual([]);
  await run(15, "x".repeat(43)); expect(w.lines("bot")).toEqual([expect.stringContaining(house.HOUSE_BROKEN)]);
  await run(6, KEY); expect(w.lines("bot").slice(1)).toEqual(["quiet|Cain's App can update your home's readings on your site again."]);
}, 120_000);
test("his home's readings stop: from nothing set up, through the App's own door and restarts, one message by day and one when they are back, whatever the page's alarm does", async () => {
  const { HOUSE_HEADER, HouseIn } = await import("../rootfs/opt/cain/link/house-in"), { HouseQuiet } = await import("../rootfs/opt/cain/link/house-quiet"), KEY = "k".repeat(43), MIN = 60_000;
  const w = world({ ha: false }), note = join(w.d, "heard"), clock = { at: Date.parse("2027-01-05T14:00:00Z") }, now = () => clock.at;
  const page = { look: () => {} } as unknown as InstanceType<typeof house.SiteHouse>;
  const start = () => {
    const quiet = new HouseQuiet({ now, steady: now, tz: "America/New_York", log: () => {}, read: () => house.readHouse(note), keep: (t) => writeFileSync(note, t), raised: () => null,
      alarm: (cause) => void w.run("tell", "site-quiet", cause), clearAlarm: () => void w.run("clear", "sitequiet") });
    const door = new HouseIn({ key: () => KEY, now, steady: now, log: () => {}, take: () => quiet.heard() });
    return { door, tick: house.houseTick(page, () => door, () => 0, () => {}, quiet) };
  };
  let app = start();
  const run = (n: number) => { for (let i = 0; i < n; i++, clock.at += MIN) app.tick(); };
  const post = (key = KEY) => app.door.handle(new Request("http://app.example:8101/house", { method: "POST", headers: { [HOUSE_HEADER]: key },
    body: JSON.stringify({ v: 2, at: new Date(clock.at).toISOString().replace(".000Z", "Z"), read: [] }) }), "172.30.32.1");
  run(200); await post(); run(5); expect(w.lines("bot")).toEqual([]);
  // The page's own alarm comes and goes beside it, and it waits for the morning.
  w.run("tell", "site-house", house.HOUSE_BROKEN); w.env.NOTICE_HOUR = "23"; run(60); expect(w.lines("bot").length).toBe(1);
  w.env.NOTICE_HOUR = "10"; w.run("tick"); w.run("clear", "sitehouse"); expect(w.lines("bot").length).toBe(3);
  expect(w.lines("bot")[1]).toContain("Your site has had none since Jan 5, 12:20 PM. Possible causes: Home Assistant is off; its automation is off. Only the readings stop");
  app = start(); run(90); await post("x".repeat(43)); run(5); w.run("tick"); expect(w.lines("bot").length).toBe(3);
  app = start(); run(2); await post(); run(2); expect(w.lines("bot").slice(3)).toEqual(["quiet|Your home's readings are coming to your site again."]);
}, 120_000);
test("his home's readings, raised with a guess: an established cause follows once, to his bot alone and with no push", () => {
  const SEEN = "since Jan 5, 12:20 PM. ", GUESS = `${SEEN}Possible causes: Home Assistant is off; its automation is off`, CAUSE = `${SEEN}The cause as of Jan 5, 3:05 PM: what your home sends is refused`, tell = (w: ReturnType<typeof world>, c: string) => w.run("tell", "site-quiet", c);
  const w = world(); w.env.NOTICE_HOUR = "12";
  tell(w, GUESS); tell(w, `${GUESS}; they go to a wrong path`);
  const phone = w.lines("ha").length; expect([w.lines("bot").length, w.lines("bot")[0].startsWith("push|"), phone > 0]).toEqual([1, true, true]);
  tell(w, CAUSE); tell(w, GUESS); tell(w, `${SEEN}The cause as of Jan 5, 3:05 PM: they go to a wrong path`); w.run("tick");
  expect([w.lines("bot").length, w.lines("bot")[1].startsWith("quiet|"), w.lines("bot")[1].includes(CAUSE), w.lines("ha").length]).toEqual([2, true, true, phone]);
  // Held overnight, the one message in the morning has the cause.
  const n = world(); n.env.NOTICE_HOUR = "23"; tell(n, GUESS); tell(n, CAUSE); expect(n.lines("bot")).toEqual([]);
  n.env.NOTICE_HOUR = "10"; n.run("tick"); expect([n.lines("bot").length, n.lines("bot")[0].startsWith("push|"), n.lines("bot")[0].includes(CAUSE)]).toEqual([1, true, true]);
  // Told by day, its cause known at night, and over before morning: its end is said, and the cause no more.
  const e = world(); e.env.NOTICE_HOUR = "20"; tell(e, GUESS); e.env.NOTICE_HOUR = "23"; tell(e, CAUSE); e.run("clear", "sitequiet"); e.env.NOTICE_HOUR = "10"; e.run("tick");
  expect(e.lines("bot").slice(1)).toEqual(["quiet|Your home's readings are coming to your site again."]);
}, 120_000);
test("his home's readings, every order of silence, steady refusals, a way in that is shut and a restart of the App: two messages at most, and the last names the true cause", async () => {
  const { HouseQuiet } = await import("../rootfs/opt/cain/link/house-quiet"), MIN = 60_000, what = ["silence", "refused", "restart", "shut"] as const;
  for (const a of what) for (const b of what) for (const c of what) for (const hour of ["silence", "odd"] as const) {
    if (hour === "odd" && [a, b, c].includes("shut")) continue;   // house-quiet.test.ts has more orders
    const w = world({ ha: false }), note = join(w.d, "heard"), s = { at: Date.parse("2027-01-05T14:00:00Z") }; w.env.NOTICE_HOUR = "12";
    const start = () => new HouseQuiet({ now: () => s.at, steady: () => s.at, tz: "America/New_York", log: () => {}, read: () => house.readHouse(note), keep: (t) => writeFileSync(note, t), raised: () => null,
      alarm: (cause) => void w.run("tell", "site-quiet", cause), clearAlarm: () => {} });
    // `held`: refused posts that came steadily, as house-in.ts says it; null for some that didn't.
    let app = start(), held: number | null | undefined; app.heard();
    const run = (n: number, steady = false, open = true) => { for (let i = 0; i < n; i++, s.at += MIN) { if (steady && i >= 20) held = s.at; else if (steady) held ??= null; app.look(open, held === undefined ? [] : [{ what: "refused", steady: held }]); } };
    if (hour === "odd") held = null;
    run(62);
    for (const e of [a, b, c]) { if (e === "restart") { app = start(); held = undefined; run(7); } else run(25, e === "refused", e !== "shut"); }
    const said = w.lines("bot"), sure = [a, b, c].includes("refused"), name = [hour, a, b, c].join();
    expect([name, said.length, said.at(-1)!.replace(/ as of Jan 5, \d+:\d\d [AP]M:/, ":").includes(sure ? "The cause: what your home sends is refused." : hour === "odd" ? "Possible causes: what your home sends is refused; Home Assistant is off" : "Possible causes: Home Assistant is off")]).toEqual([name, sure ? 2 : 1, true]);
  }
}, 600_000);
test("each page's alarm knows a removal by its own words alone", () => {
  const sh = readFileSync(NOTICE, "utf8"), fn = (name: string) => sh.slice(sh.indexOf(`\n${name}() {`), sh.indexOf("\n}\n", sh.indexOf(`\n${name}() {`)) + 3);
  const kinds = ["site-calendar", "site-list", "site-house", "site-answers"], what = ["calendar", "list", "readings"];
  const p = Bun.spawnSync(["bash", "-c", `${fn("let_in")}\nfor k in ${kinds.join(" ")}; do for w in ${what.join(" ")}; do let_in "$k" "it may still open the last $w sent there" && echo "$k $w"; done; done; true`]);
  expect(p.stdout.toString().trim().split("\n")).toEqual(["site-calendar calendar", "site-list list", "site-house readings"]);
});

// Cain 0.35.22, from the second review of the link's half.
test("his site's calendar: held at night and over before morning, neither its start nor its end is said anywhere", () => {
  const w = world();
  w.env.NOTICE_HOUR = "22"; expect(w.run("tell", "site-calendar", LATE).exitCode).toBe(0);
  w.env.NOTICE_HOUR = "23"; expect(w.run("clear", "sitecalendar").exitCode).toBe(0);
  w.env.NOTICE_HOUR = "9"; w.run("tick");
  expect([w.lines("bot"), w.lines("ha")]).toEqual([[], []]);
}, 60_000);
test("his site's calendar: a removal that is over goes back to the other cause with no new message, and the next removal is told again", () => {
  const w = world({ ha: false });
  for (const cause of [UNREAD, REMOVED, UNREAD]) expect(w.run("tell", "site-calendar", cause).exitCode).toBe(0);
  w.run("tick");
  expect(w.lines("bot")).toEqual([expect.stringContaining(UNREAD), expect.stringContaining(REMOVED)]);
  w.env.NOTICE_HOUR = "23"; w.run("tell", "site-calendar", REMOVED);
  expect(w.lines("bot").slice(2)).toEqual([expect.stringContaining(REMOVED)]);
}, 60_000);
// From the third review of the link's half.
test("his site's calendar: a removal stays the cause over a late update, and gives way only to a list that can't be read", () => {
  const w = world({ ha: false }), state = join(w.d, "c1", "notice.d", "sitecalendar");
  for (const cause of [LATE, REMOVED, LATE]) expect(w.run("tell", "site-calendar", cause).exitCode).toBe(0);
  expect(readFileSync(state, "utf8")).toContain(REMOVED);
  // Still the removal, so the same one again is no new message, and at night it isn't held for the morning.
  w.env.NOTICE_HOUR = "23"; expect(w.run("tell", "site-calendar", REMOVED).exitCode).toBe(0); w.run("tick");
  expect(w.lines("bot")).toEqual([expect.stringContaining(LATE), expect.stringContaining(REMOVED)]);
  expect(w.run("tell", "site-calendar", UNREAD).exitCode).toBe(0);
  expect(readFileSync(state, "utf8")).not.toContain(REMOVED);
  // The words that say nobody is known to be off the list are let in like the removal's.
  const { UNSURE } = require("../rootfs/opt/cain/link/calendar");
  expect(w.run("tell", "site-calendar", UNSURE).exitCode).toBe(0);
  expect(w.lines("bot").slice(2)).toEqual([expect.stringContaining(UNSURE)]);
}, 60_000);
test("the answers alarm goes to Home Assistant once: tried again when missed, not after a day", () => {
  const w = world({ bot: "none" }), curl = join(w.d, "bin", "curl"), works = readFileSync(curl, "utf8");
  writeFileSync(curl, "#!/bin/bash\nexit 1\n", { mode: 0o755 });
  expect(w.run("tell", "site-answers", "no answer for 10 minutes").exitCode).toBe(0);
  writeFileSync(curl, works, { mode: 0o755 });
  w.run("tick");
  expect(w.lines("ha")).toEqual(["on site-answers"]);
  const state = join(w.d, "c1", "notice.d", "siteanswers"), s = readFileSync(state, "utf8");
  writeFileSync(state, s.replace(/^sent \d+$/m, `sent ${Math.floor(Date.now() / 1000) - 2 * 86_400}`));
  w.run("tick");
  expect(w.lines("ha")).toEqual(["on site-answers"]);
}, 60_000);

// Cain 0.35.21: the tick retries what is in GROUPS_ALL only, and "siteanswers" had been left out.
test("every group an alarm can be in is one the tick tries again, and an answers alarm his bot missed is", () => {
  const sh = readFileSync(NOTICE, "utf8");
  const all = [...sh.matchAll(/^GROUPS_ALL\+?="([^"]*)"/gm)].flatMap((m) => m[1].trim().split(/ +/));
  const body = sh.slice(sh.indexOf("\ngroup_of() {"), sh.indexOf("\n}\n", sh.indexOf("\ngroup_of() {")));
  const used = [...body.matchAll(/\) echo ([a-z]+) ;;/g)].map((m) => m[1]);
  expect(used.length).toBe(body.split("\n").filter((l) => l.includes(";;")).length - 1);   // each line but "*) return 1"
  expect(used.filter((g) => !all.includes(g))).toEqual(["remindermissed"]);                // keeps no state: link/shown.ts asks again
  expect(all.length).toBe(new Set(all).size);
  const w = world({ bot: "none", ha: false });
  expect(w.run("tell", "site-answers", "no answer for 10 minutes").exitCode).toBe(0);
  writeFileSync(join(w.d, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s|%s\\n' "\${2:-push}" "\${1//$'\\n'/ }" >> "${w.d}/bot"\n`, { mode: 0o755 });
  w.run("tick"); w.run("tick");
  expect(w.lines("bot")).toEqual([expect.stringContaining("Answers from your site are waiting")]);
}, 30_000);

describe("round 1: one sign-in alarm, told once", () => {
  const RUN = readFileSync(join(import.meta.dir, "..", "rootfs", "etc", "services.d", "cain", "run"), "utf8");
  // The run script's own handling of the mark, as it stands, with /data moved to the test's folder.
  const runBlock = (d: string, state: string) => {
    const i = RUN.indexOf('    if [ "$state" = ready ]; then\n      rm -f /data/alerted-login');
    expect(i).toBeGreaterThan(0);
    const block = RUN.slice(i, RUN.indexOf("    fi\n", i) + 7).replaceAll("/data/", `${d}/`);
    return Bun.spawnSync(["bash", "-c", `state=${state}\n${block}`]).exitCode;
  };
  // watch.sh once, with his screen at a login menu: the real screen readers, a stand-in tmux and notice.sh.
  const watch = (d: string) => {
    const opt = join(d, "wopt"), bin = join(d, "wbin");
    if (!existsSync(opt)) {
      mkdirSync(opt); mkdirSync(bin);
      writeFileSync(join(bin, "tmux"), '#!/bin/bash\nif [ "$2" = display ]; then case "$*" in *pane_pid*) echo 4242 ;; *) echo 120 ;; esac; exit 0; fi\nif [ "$2" = capture-pane ]; then printf "%s\\n" "$STUB_SCREEN"; exit 0; fi\nexit 0\n', { mode: 0o755 });
      writeFileSync(join(opt, "notice.sh"), `#!/bin/bash\necho "$*" >> "${d}/watch-notice"\n`, { mode: 0o755 });
    }
    const env = { ...process.env, PATH: [bin, process.env.PATH ?? ""].join(process.platform === "win32" ? ";" : ":"), WATCH_OPT: opt, TYPING_SH: join(CAIN, "typing.sh"),
      PROMPT_STATE: join(CAIN, "prompt-state.sh"), WATCH_DIR: join(d, "watch"), RELAY_QUEUE: join(d, "queue"), CHECKIN_DIR: join(d, "done"),
      CHECKIN_DELIVERED: join(d, "delivered"), CHECKIN_TRY: join(d, "try"), WATCH_NOW: "9000000", WATCH_HM: "0300", WATCH_DAY: "2026-12-06",
      WATCH_ODD_S: "0", WATCH_ALERTED: join(d, "alerted-login"), STUB_SCREEN: "Welcome to Claude Code\n Select login method:" };
    delete (env as Record<string, string | undefined>).CAIN_AS;
    expect(Bun.spawnSync(["bash", join(CAIN, "watch.sh")], { env }).exitCode).toBe(0);
    return existsSync(join(d, "watch-notice")) ? readFileSync(join(d, "watch-notice"), "utf8").split("\n").filter(Boolean) : [];
  };
  test("the probe's sign-in alarm reaches his bot: the mark is set, the run script keeps it, watch.sh raises nothing", () => {
    const w = world({ ha: false });
    expect(w.run("tell", "needs-signin", "").exitCode).toBe(0);
    expect(readFileSync(join(w.d, "c1", "notice.d", "login"), "utf8")).toMatch(/^kind needs-signin$/m);   // a real state file
    expect(existsSync(join(w.d, "alerted-login"))).toBe(true);
    expect(runBlock(w.d, "login_needed")).toBe(0);
    expect(existsSync(join(w.d, "alerted-login"))).toBe(true);
    expect(watch(w.d)).toEqual([]);
    expect(w.lines("bot").filter((l) => l.includes("sign-in") || l.includes("sign in")).length).toBe(1);
    // Signed in again: the run script takes the mark down.
    expect(runBlock(w.d, "ready")).toBe(0);
    expect(existsSync(join(w.d, "alerted-login"))).toBe(false);
  });
  test("bot down, Home Assistant took it: the mark is set too", () => {
    const w = world({ bot: "none" });
    expect(w.run("tell", "needs-signin", "").exitCode).toBe(0);
    expect(w.lines("ha")).toEqual(["on needs-signin"]);
    expect(existsSync(join(w.d, "alerted-login"))).toBe(true);
    expect(watch(w.d)).toEqual([]);
  });
  test("neither took it: no mark, and watch.sh's own sign-in alarm is the fallback", () => {
    const w = world({ bot: "none", ha: false });
    w.run("tell", "needs-signin", "");
    expect(existsSync(join(w.d, "alerted-login"))).toBe(false);
    expect(watch(w.d)).toEqual(["tell signin for 0 minutes"]);
  });
});

describe("round 1: notice.sh say pushes unless its caller says quiet", () => {
  test("a keeper line pushes; the heals count passes quiet", () => {
    const w = world();
    expect(w.run("say", "Cain was rolled back to 0.27.1").exitCode).toBe(0);
    expect(w.run("say", "Cain froze and was restarted 4 times today.", "quiet").exitCode).toBe(0);
    expect(w.lines("bot").map((l) => l.split("|")[0])).toEqual(["push", "quiet"]);
    const main = readFileSync(join(CAIN, "probe", "main.ts"), "utf8");
    expect(main).toContain('d.notice("say", healsLine(first, now, tz)!, "quiet")');
    const keeper = readFileSync(join(CAIN, "probe", "keeper.ts"), "utf8");
    expect(keeper).toContain('p.notice, "say", line]');
  });
  test("a line that ran out of time ends 28, may have gone; any other failure ends 1", () => {
    const w = world();
    for (const [bot, said] of [[28, 28], [1, 1], [7, 1]]) {
      writeFileSync(join(w.d, "opt", "alert.sh"), `#!/bin/bash\nexit ${bot}\n`, { mode: 0o755 });
      expect(w.run("say", "A line.").exitCode).toBe(said);
    }
  });
});

// Review round 1 fixes, raised for real through notice.sh and the real alert.sh: a stand-in curl plays Discord
// (it notes each message's text and flags) and Home Assistant (it notes each alarm posted).
function realBot(o: { discord?: "ok" | "down" | "timeout-joined"; ha?: boolean } = {}) {
  const d = mkdtempSync(join(tmpdir(), "alarm-fixes-"));
  for (const x of ["opt", "bin", "link", "discord"]) mkdirSync(join(d, x));
  writeFileSync(join(d, "opt", "alert.sh"), readFileSync(join(CAIN, "alert.sh")), { mode: 0o755 });
  writeFileSync(join(d, "link", "discord.env"), "DISCORD_BOT_TOKEN=stand-in\n");
  writeFileSync(join(d, "discord", "access.json"), JSON.stringify({ allowFrom: ["1"] }));
  writeFileSync(join(d, "mode"), o.discord ?? "ok");
  // Discord: opening the DM answers its id; a message is noted, then answered by the mode: ok, down (refused,
  // nothing posted), or timeout-joined (a message of two alarms or more is posted, then curl runs out of time).
  writeFileSync(join(d, "bin", "curl"), `#!/bin/bash
p=""; data=""; bin=""; url=""
for a in "$@"; do [ "$p" = -d ] && data="$a"; [ "$p" = --data-binary ] && bin="$a"; case "$a" in http*) url="$a" ;; esac; p="$a"; done
if [ -n "$bin" ]; then cat > /dev/null; printf '%s' "$bin" | jq -r '.state + " " + .alarm' | grep -v '^test ' >> "${d}/ha"; printf '%s\\n' "$bin" >> "${d}/ha.jsonl"; exit 0; fi
case "$url" in
  */users/@me/channels) echo '{"id":"42"}'; exit 0 ;;
  */channels/42/messages)
    m="$(cat "${d}/mode")"
    [ "$m" = down ] && exit 22
    printf '%s\\n' "$data" >> "${d}/bot.jsonl"
    if [ "$m" = timeout-joined ] && printf '%s' "$data" | jq -e '.content | contains("\\n\\n")' > /dev/null; then exit 28; fi
    exit 0 ;;
esac
exit 7
`, { mode: 0o755 });
  if (!Bun.which("flock")) writeFileSync(join(d, "bin", "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(d, "options.json"), JSON.stringify(o.ha === false ? {} : { notice_hook: "h".repeat(40) }));
  const env = { ...process.env, PATH: [join(d, "bin"), process.env.PATH ?? ""].join(":"), NOTICE_OPT: join(d, "opt"), NOTICE_DATA: d,
    NOTICE_OPTIONS: join(d, "options.json"), NOTICE_PROBED: join(d, "probed"), NOTICE_BOOT: String(Math.floor(Date.now() / 1000)) };
  const run = (...a: string[]) => Bun.spawnSync(["bash", NOTICE, ...a], { env, stdout: "pipe", stderr: "pipe" });
  const sent = (): { content: string; flags: number }[] => (existsSync(join(d, "bot.jsonl")) ? readFileSync(join(d, "bot.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const ha = () => (existsSync(join(d, "ha")) ? readFileSync(join(d, "ha"), "utf8").split("\n").filter(Boolean) : []);
  const haPosts = (): { state: string; alarm: string; title: string; message: string }[] => (existsSync(join(d, "ha.jsonl")) ? readFileSync(join(d, "ha.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((p) => p.state !== "test") : []);
  const state = (g: string) => readFileSync(join(d, "c1", "notice.d", g), "utf8");
  const mode = (m: string) => writeFileSync(join(d, "mode"), m);
  return { d, run, sent, ha, haPosts, state, mode };
}
const MOMENT4 = ["asked-loop", "13 in 24 hours", "update-asked", "Cain 0.24.3, installed 3 minutes ago",
  "start-loop", "13 starts in 24 hours: 13 asked", "update-starts", "Cain 0.24.3, installed 3 minutes ago"];

describe("review round 1, fix 1: the restart counts that can mean Cain keeps crashing push", () => {
  test("only asked-loop and update-asked stay quiet among the restart counts", () => {
    const quiet = src.match(/^QUIET_KINDS=" (.*) "$/m)![1].split(" ");
    for (const k of ["restarts", "unseen-loop", "start-loop", "boots", "update-starts"]) expect([k, quiet.includes(k)]).toEqual([k, false]);
    expect(quiet.filter((k) => RESTARTS.includes(k)).sort()).toEqual(["asked-loop", "update-asked"]);
    for (const k of ["restart", "switch-restart", "self-restart", "fresh-lock", "turn-long", "review-holds", "surface-dropped", "surface-empty", "surface-lock"])
      expect([k, quiet.includes(k)]).toEqual([k, true]);
  });
  test("a moment of asked-loop, update-asked, start-loop and update-starts goes as one message without the silent flag", () => {
    const w = realBot({ ha: false });
    expect(w.run("tells", ...MOMENT4).exitCode).toBe(0);
    expect(w.sent().length).toBe(1);
    expect(w.sent()[0].flags).toBe(4);                                         // 4 only: no 4096
    expect(w.sent()[0].content).toContain("**Cain's App keeps starting**");
    expect(w.sent()[0].content).toContain("**Cain's App keeps being restarted**");
  });
  test("a moment of asked-loop and update-asked alone is silent", () => {
    const w = realBot({ ha: false });
    expect(w.run("tells", ...MOMENT4.slice(0, 4)).exitCode).toBe(0);
    expect(w.sent().map((m) => m.flags)).toEqual([4100]);                      // 4 with 4096, Discord's silent message
  });
  test("start-loop raised alone pushes on his bot and reaches Home Assistant too", () => {
    const w = realBot();
    expect(w.run("tell", "start-loop", "13 starts in 24 hours: 13 asked").exitCode).toBe(0);
    expect(w.sent().map((m) => m.flags)).toEqual([4]);
    expect(w.ha()).toEqual(["on start-loop"]);
  });
});

describe("review round 1, fix 2: a quiet alarm his bot doesn't take in a moment goes to Home Assistant at once", () => {
  test("bot down, an all-quiet moment: one Home Assistant post per alarm, in the same call", () => {
    const w = realBot({ discord: "down" });
    const r = w.run("tells", ...MOMENT4.slice(0, 4));
    expect(r.exitCode).toBe(0);
    expect(w.sent()).toEqual([]);
    expect(w.ha().sort()).toEqual(["on asked-loop", "on update-asked"]);
    // (round 2) Each post carries its own alarm's title and text, not the last one built in the moment.
    const own = (k: string, c: string) => Bun.spawnSync(["bash", NOTICE, "text", k, c], { stdout: "pipe", env: { ...process.env, NOTICE_DATA: "/nonexistent" } }).stdout.toString();
    const posts = w.haPosts();
    expect(posts.length).toBe(2);
    const asked = posts.find((p) => p.alarm === "asked-loop")!, update = posts.find((p) => p.alarm === "update-asked")!;
    expect(asked.message).not.toBe(update.message);
    expect(asked.title).not.toBe(update.title);
    expect(asked.message).toContain("13 in 24 hours");
    expect(asked.message).not.toContain("Cain 0.24.3");
    expect(update.message).toContain("Cain 0.24.3, installed 3 minutes ago");
    expect(update.message).not.toContain("13 in 24 hours");
    expect(own("asked-loop", "13 in 24 hours")).toContain(asked.title);
    expect(own("asked-loop", "13 in 24 hours")).toContain(asked.message);
    expect(own("update-asked", "Cain 0.24.3, installed 3 minutes ago")).toContain(update.title);
    expect(own("update-asked", "Cain 0.24.3, installed 3 minutes ago")).toContain(update.message);
    for (const g of ["asked", "update"]) expect(w.state(g)).toMatch(/^discord 0$/m);
    // Home Assistant's own daily rule: the next tick posts nothing more.
    w.run("tick");
    expect(w.ha().length).toBe(2);
  });
  test("bot up: an all-quiet moment still reaches Home Assistant not at all", () => {
    const w = realBot();
    expect(w.run("tells", ...MOMENT4.slice(0, 4)).exitCode).toBe(0);
    expect(w.sent().length).toBe(1);
    expect(w.ha()).toEqual([]);
  });
});

describe("review round 1, fix 3: a joined send that ran out of time isn't sent again alarm by alarm", () => {
  test("posted, then timed out: no second copy in the same call; the next tick sends each alone", () => {
    const w = realBot({ discord: "timeout-joined", ha: false });
    const r = w.run("tells", ...MOMENT4.slice(0, 4));
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString().split("\n").filter((l) => l.startsWith("took ")).length).toBe(2);
    expect(w.sent().length).toBe(1);                                           // the joined one, posted once
    expect(w.sent()[0].content).toContain("\n\n");
    expect(r.stderr.toString()).toContain("ran out of time and may have gone");
    for (const g of ["asked", "update"]) expect(w.state(g)).toMatch(/^discord 0$/m);
    w.mode("ok");
    w.run("tick");
    expect(w.sent().length).toBe(3);
    expect(w.sent().slice(1).every((m) => !m.content.includes("\n\n"))).toBe(true);
  });
  test("a timed-out send's quiet alarms aren't posted to Home Assistant at once either: his bot may have them", () => {
    const w = realBot({ discord: "timeout-joined" });
    expect(w.run("tells", ...MOMENT4.slice(0, 4)).exitCode).toBe(0);
    expect(w.ha()).toEqual([]);
  });
  test("alert.sh exits 28 for a send that ran out of time, 1 for any other failure", () => {
    const a = readFileSync(join(CAIN, "alert.sh"), "utf8");
    expect(a).toContain('if [ "$rc" = 28 ]; then echo "alert: send timed out, it may have gone" >&2; exit 28; fi');
    const w = realBot({ discord: "down" });
    const env = { ...process.env, PATH: [join(w.d, "bin"), process.env.PATH ?? ""].join(":"), TOKEN_FILE: join(w.d, "link", "discord.env"), ACCESS_FILE: join(w.d, "discord", "access.json") };
    expect(Bun.spawnSync(["bash", join(w.d, "opt", "alert.sh"), "one"], { env }).exitCode).toBe(1);
    w.mode("timeout-joined");
    expect(Bun.spawnSync(["bash", join(w.d, "opt", "alert.sh"), "one\n\ntwo"], { env }).exitCode).toBe(28);
    w.mode("ok");
    expect(Bun.spawnSync(["bash", join(w.d, "opt", "alert.sh"), "one"], { env }).exitCode).toBe(0);
  });
});

describe("review round 1, fix 5: Discord's markdown in the bot's text, and one alarm always fits", () => {
  test("| anywhere and a > that starts a line are shown as they are", () => {
    expect(dm("restarts", "4 | 5 in 30 minutes").body).toBe("4 \\| 5 in 30 minutes.");
    expect(dm("restarts", "> 4 in 30 minutes").body).toBe("\\> 4 in 30 minutes.");
    expect(dm("restarts", "4 > 3 in 30 minutes").body).toBe("4 > 3 in 30 minutes.");   // not at a line's start: no quote
    expect(dm("restarts", "a_b *c* ~d~ `e` ||f||").body).toBe("A\\_b \\*c\\* \\~d\\~ \\`e\\` \\|\\|f\\|\\|.");
  });
  test("a cause or log line of any length, even all markdown marks, still makes one alarm of at most 2000 characters", () => {
    for (const fill of ["y", "|", "_"]) {
      const w = realBot({ ha: false });
      mkdirSync(join(w.d, "c1", "notice.d"), { recursive: true });
      // A cause kept from before (a state file is read as it is, past what tell would keep), sent by the tick.
      writeFileSync(join(w.d, "c1", "notice.d", "restarts"), `kind restarts\ncause ${fill.repeat(3000)}\nsent 0\nfp \ndiscord 0\nclear 0\nshown 0\ntold 0\nref \n`);
      w.run("tick");
      expect(w.sent().length).toBe(1);
      const c = w.sent()[0].content;
      expect([fill, c.length <= 2000]).toEqual([fill, true]);
      expect(c).toStartWith("**Cain's session keeps exiting early**\n");
      expect(c).toEndWith("...");
    }
    expect(src).toMatch(/^DM_CAUSE_MAX=400$/m);
  }, 30_000);
});

describe("review round 1, fix 4: the sign-in alarm's whole path, from the run script's state", () => {
  const RUN = readFileSync(join(import.meta.dir, "..", "rootfs", "etc", "services.d", "cain", "run"), "utf8");
  // The run script's own reading of his screen, as it stands: last, at and the state it names.
  const runState = (screen: string) => {
    const a = RUN.indexOf("    last=$(printf '%s\\n' \"$screen\" | tail -n 30)");
    const b = RUN.indexOf("    printf '{\"signed_in\"", a);
    expect(a).toBeGreaterThan(0); expect(b).toBeGreaterThan(a);
    const r = Bun.spawnSync(["bash", "-c", `set -e\nOPT=${JSON.stringify(CAIN)}\nscreen="$STUB_SCREEN"\n${RUN.slice(a, b)}\nprintf '%s' "$state"`],
      { env: { ...process.env, STUB_SCREEN: screen } });
    expect(r.exitCode).toBe(0);
    return r.stdout.toString();
  };
  // The probe's passes, with nothing kept before them (no probe folder, no notice state, no mark): his screen as
  // the run script just read it, Claude Code's own error entry in his transcript, standing 10 minutes, and notice.sh
  // for real with stand-ins for his bot and Home Assistant.
  async function probeOnce(screen: string, o: { bot?: "ok" | "none"; ha?: boolean } = {}) {
    const { paths, runPass } = await import("../rootfs/opt/cain/probe/main.ts");
    const { screenOf } = await import("../rootfs/opt/cain/probe/core.ts");
    const w = world(o);
    const now = Math.floor(Date.now() / 1000);
    writeFileSync(join(w.d, "delivered"), `${now - 600}\n`);
    writeFileSync(join(w.d, "gw"), `connected ${now - 20}\n`);
    const p = paths({ PROBE_DIR: join(w.d, "probe"), PROBE_RUN: join(w.d, "run"), CHECKIN_DELIVERED: join(w.d, "delivered"), PROBE_GATEWAY: join(w.d, "gw") });
    const notices: string[][] = [];
    const view = { capture: screen, prompt: "other" };
    for (const f of ["probe", "run", "c1", "alerted-login"]) expect([f, existsSync(join(w.d, f))]).toEqual([f, false]);   // no precondition kept
    const tail = JSON.stringify({ type: "assistant", timestamp: new Date((now - 1100) * 1000).toISOString(), isApiErrorMessage: true, error: "authentication_failed", message: { model: "<synthetic>", content: [] } });
    const pass = (at: number) => runPass({ p, now: at, tz: "America/New_York", mode: "own", plugin: () => true, tmux: () => true, screen: () => screenOf(view.capture, view.prompt),
      transcript: () => ({ sig: "1", tail }), session: () => ({ id: "s1", tail }), view: () => view, ping: async () => true, notice: (...a: string[]) => { notices.push(a); return w.run(...a).exitCode ?? 1; } });
    await pass(now - 1200);                                                 // his session first seen: its baseline
    await pass(now - 600);
    const r = await pass(now);
    return { w, r, notices };
  }
  const SCREENS = ["Invalid API key · Please run /login", "OAuth token has expired. Please obtain a new token or run /login",
    "API Error: 401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\"}}", "Not logged in · Please run /login"];
  test("refused, under every screen the run script calls login_needed: the probe raises needs-signin, his bot has it, and the told mark is set", async () => {
    for (const s of SCREENS) {
      expect([s, runState(`some earlier output\n${s}\n`)]).toEqual([s, "login_needed"]);
      const { w, r, notices } = await probeOnce(`some earlier output\n${s}\n`, { ha: false });
      expect([s, r.status]).toEqual([s, "signin"]);
      expect(notices.filter((n) => n[0] === "tell" && n[1] !== "fresh-lock")).toEqual([["tell", "needs-signin", ""]]);
      expect(readFileSync(join(w.d, "c1", "notice.d", "login"), "utf8")).toMatch(/^kind needs-signin$/m);
      expect(w.lines("bot").filter((l) => l.includes("**Cain needs sign-in**")).length).toBe(1);
      expect([s, existsSync(join(w.d, "alerted-login"))]).toEqual([s, true]);
    }
  }, 60_000);
  test("bot down, Home Assistant takes it: the mark is set from the same path", async () => {
    const { w } = await probeOnce(`${SCREENS[0]}\n`, { bot: "none" });
    expect(w.lines("ha")).toEqual(["on needs-signin"]);
    expect(existsSync(join(w.d, "alerted-login"))).toBe(true);
  });
  test("the probe not running: no mark, so watch.sh raises its own sign-in alarm", () => {
    const d = mkdtempSync(join(tmpdir(), "alarm-noprobe-"));
    const opt = join(d, "wopt"), bin = join(d, "wbin");
    mkdirSync(opt); mkdirSync(bin);
    writeFileSync(join(bin, "tmux"), '#!/bin/bash\nif [ "$2" = display ]; then case "$*" in *pane_pid*) echo 4242 ;; *) echo 120 ;; esac; exit 0; fi\nif [ "$2" = capture-pane ]; then printf "%s\\n" "$STUB_SCREEN"; exit 0; fi\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(opt, "notice.sh"), `#!/bin/bash\necho "$*" >> "${d}/watch-notice"\n`, { mode: 0o755 });
    const screen = `some earlier output\n${SCREENS[1]}\n`;
    expect(runState(screen)).toBe("login_needed");
    const env = { ...process.env, PATH: [bin, process.env.PATH ?? ""].join(":"), WATCH_OPT: opt, TYPING_SH: join(CAIN, "typing.sh"),
      PROMPT_STATE: join(CAIN, "prompt-state.sh"), WATCH_DIR: join(d, "watch"), RELAY_QUEUE: join(d, "queue"), CHECKIN_DIR: join(d, "done"),
      CHECKIN_DELIVERED: join(d, "delivered"), CHECKIN_TRY: join(d, "try"), WATCH_NOW: "9000000", WATCH_HM: "0300", WATCH_DAY: "2026-12-06",
      WATCH_ODD_S: "0", WATCH_ALERTED: join(d, "alerted-login"), STUB_SCREEN: screen };
    delete (env as Record<string, string | undefined>).CAIN_AS;
    expect(existsSync(join(d, "c1"))).toBe(false);                            // nothing of the probe's anywhere
    expect(Bun.spawnSync(["bash", join(CAIN, "watch.sh")], { env }).exitCode).toBe(0);
    expect(readFileSync(join(d, "watch-notice"), "utf8").split("\n").filter(Boolean)).toEqual(["tell signin for 0 minutes"]);
  });
});

const stuck = (where = "") => `push|**Some of your calendar reminders may not come** Look at your calendar${where}. Until you hear that they are set again, others may not come either.`, STUCK = stuck();
const WORKS = "quiet|Your site answers again and your calendar is read, so your calendar reminders are set there again.", CHANGED = "quiet|The last alert about your calendar reminders no longer applies.";
const missed = (where = "") => `push|**A calendar reminder may not have reached you** Look at your calendar${where}. An alert that named no event may have been this one. If none came, open your site on your phone and see that alerts are on. Until they are, others may not come either.`;
const KEY = "0123456789abcdef", other = (n: number) => `${n}`.padStart(16, "0"), two = (s: string) => s.split(" ") as [string, string];
const code = (w: ReturnType<typeof world>, what: string, state: string, where = "", key = KEY) => w.run("tell", "reminders", what, state, where, key).exitCode;
// link/reminders.ts says these again and again while they stand.
test("reminders that may not come: said once, at night too, tried again when missed, and its end said once", () => {
  const w = world({ bot: "none" }); w.env.NOTICE_HOUR = "23";
  expect(w.run("tell", "reminders", "stuck", "on", "for 4:20 PM", KEY).exitCode).toBe(0);
  writeFileSync(join(w.d, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s|%s\\n' "\${2:-push}" "\${1//$'\\n'/ }" >> "${w.d}/bot"\n`, { mode: 0o755 });
  w.run("tick"); w.run("tick"); for (const where of ["for 4:20 PM", "for 4:20 PM"]) { w.run("tell", "reminders", "stuck", "on", where, KEY); w.run("tick"); }
  expect(w.lines("bot")).toEqual([stuck(" for 4:20 PM")]);
  expect(w.run("clear", "remindersoff").exitCode).toBe(0); w.run("clear", "remindersoff");
  expect(w.lines("bot").slice(1)).toEqual([WORKS]);
  expect(w.lines("ha")).toEqual(["on reminders-stuck", "clear reminders-stuck"]);
  w.run("tell", "reminders-stuck", ""); w.run("tick"); w.run("tell", "reminders-stuck", ""); w.run("clear", "remindersoff");
  expect(w.lines("bot").slice(2)).toEqual([STUCK, WORKS]);
  expect(w.lines("ha").slice(2)).toEqual(["on reminders-stuck", "clear reminders-stuck"]);
}, 120_000);

test("reminders: an alert that isn't of the switch as it is now ends saying only that he changed it; one that is stays", () => {
  for (const [steps, said] of [
    [["tell reminders-stuck", "clear reminderssetoff", "clear remindersoff"], [STUCK, CHANGED]],
    [["tell reminders-stuck", "clear remindersseton", "clear remindersoff"], [STUCK, WORKS]],
    [["tell reminders-stuck", "clear reminderssetdry", "clear remindersoff"], [STUCK, CHANGED]],
  ]) {
    const w = world(); w.env.NOTICE_HOUR = "14"; for (const s of steps) { const [what, kind] = s.split(" "); expect([s, w.run(what, kind, ...(what === "tell" ? [""] : [])).exitCode]).toEqual([s, 0]); }
    expect([steps, w.lines("bot")]).toEqual([steps, said]);
  }
}, 120_000);

test("reminders, by one call: what isn't of the switch ends first; while the switch isn't known, what stands stays", () => {
  for (const [steps, said] of [
    [["stuck on", "keep on", "keep unknown", "keep off", "none off", "stuck on", "none on"], [STUCK, CHANGED, STUCK, WORKS]],
    [["stuck unknown", "stuck on", "none dry"], [STUCK, CHANGED]],
  ]) {
    const w = world(); w.env.NOTICE_HOUR = "14"; for (const s of steps) expect([s, code(w, ...two(s))]).toEqual([s, 0]);
    expect([steps, w.lines("bot")]).toEqual([steps, said]);
  }
}, 120_000);

const bot = (w: ReturnType<typeof world>, then: string) => writeFileSync(join(w.d, "opt", "alert.sh"), `#!/bin/bash\n${then}\nprintf '%s|%s\\n' "\${2:-push}" "\${1//$'\\n'/ }" >> "${w.d}/bot"\n`, { mode: 0o755 });
test("reminders: the same troubles are said once, by their key, others at once, though in the same words; what nothing took counts as not said", () => {
  const w = world(), now = () => Math.floor(Date.now() / 1000); w.env.NOTICE_HOUR = "14"; bot(w, "");
  // The next day's at the same clock time has the same words, and is another.
  const all: [string, number][] = [["for 4:20 PM", 1], ["for 4:20 PM", 1], ["for 4:20 PM on Tuesday, January 5", 1], ["for 4:20 PM", 2], ["for anything added or moved since 1:00 PM", 3], ["", 4]];
  expect(all.map(([where, n]) => code(w, "stuck", "on", where, other(n)))).toEqual([0, 0, 0, 0, 0, 0]);
  expect(w.lines("bot")).toEqual([" for 4:20 PM", " for 4:20 PM", " for anything added or moved since 1:00 PM", ""].map(stuck));
  // With no key it can't be told from another: refused.
  for (const key of ["", "0123", "0123456789ABCDEF", "0123456789abcdef0"]) expect([key, code(w, "stuck", "on", "", key), w.lines("bot").length]).toEqual([key, 2, 4]);
  // The next reaches nothing: no yes, and the end is said all the same, for he had the first.
  const n = world({ ha: false }); n.env.NOTICE_HOUR = "14"; bot(n, ""); code(n, "stuck", "on", "for 4:20 PM"); bot(n, "exit 1"); expect([code(n, "stuck", "on", "for 5:20 PM", other(5)), code(n, "stuck", "on", "for 5:20 PM", other(5))]).toEqual([5, 5]); bot(n, ""); expect([code(n, "none", "on"), n.lines("bot")]).toEqual([0, [stuck(" for 4:20 PM"), WORKS]]);
  // None reached anything: no yes and no end. Tried again it says what is so then, and never from another day by the tick.
  const o = world({ ha: false }), kept = join(o.d, "c1", "notice.d", "remindersoff"); o.env.NOTICE_HOUR = "14"; bot(o, "exit 1"); expect(code(o, "stuck", "on", "for 4:20 PM")).toBe(5); bot(o, "");
  writeFileSync(kept, readFileSync(kept, "utf8").replace(/^overat .*$/m, `overat ${now() - 86400}`)); o.run("tick"); expect(o.lines("bot")).toEqual([]);
  expect([code(o, "stuck", "on", "for 4:20 PM on Tuesday, January 5"), o.lines("bot")]).toEqual([0, [stuck(" for 4:20 PM on Tuesday, January 5")]]);
  const e = world({ ha: false }); bot(e, "exit 1"); code(e, "stuck", "on", "for 4:20 PM"); bot(e, ""); expect([code(e, "none", "on"), e.lines("bot")]).toEqual([0, []]);
}, 180_000);

test("reminders: an end said later than it was so says nothing of the switch, which may have moved since, once or back again", () => {
  for (const [start, end, moved, alert] of [["stuck on", "none on", ["none off"], STUCK], ["stuck on", "none on", ["none dry", "none on"], STUCK], ["stuck on", "keep off", ["none on"], STUCK]] as const) {
    const w = world(); bot(w, ""); code(w, ...two(start)); bot(w, "exit 1"); expect(code(w, ...two(end))).toBe(1);
    for (const m of moved.slice(0, -1)) expect(code(w, ...two(m))).toBe(1);
    bot(w, ""); expect([start, end, moved, code(w, ...two(moved.at(-1)!)), w.lines("bot")]).toEqual([start, end, moved, 0, [alert, CHANGED]]);
  }
  // The same when it was kept as over and then couldn't be kept as under way.
  const s = world(), mv = join(s.d, "bin", "mv"); bot(s, ""); code(s, "stuck", "on");
  writeFileSync(mv, `#!/bin/bash\ngrep -qx 'over sending' "$2" && exit 1\nexec /usr/bin/env -i PATH=/usr/bin:/bin mv "$@"\n`, { mode: 0o755 });
  expect([code(s, "none", "on"), s.lines("bot")]).toEqual([1, [STUCK]]);
  rmSync(mv); expect([code(s, "none", "off"), s.lines("bot")]).toEqual([0, [STUCK, CHANGED]]);
}, 120_000);

test("reminders: an end his bot didn't take is owed: the tick says it, once, and no alert goes before it", () => {
  for (const [end, said] of [["none on", [STUCK, CHANGED]], ["keep off", [STUCK, CHANGED]]] as const) {
    const w = world(); w.env.NOTICE_HOUR = "23"; bot(w, ""); code(w, "stuck", "on"); bot(w, "exit 1"); expect([code(w, ...two(end)), code(w, "stuck", "unknown")]).toEqual([1, 1]); expect(w.lines("ha")).toEqual(["on reminders-stuck"]);
    bot(w, ""); if (end === "none on") { w.run("tick"); w.run("tick"); } else expect(code(w, "keep", "unknown")).toBe(0); expect([w.lines("bot"), w.lines("ha")]).toEqual([[...said], ["on reminders-stuck", "clear reminders-stuck"]]); expect(code(w, "stuck", "on")).toBe(0); expect(w.lines("bot").at(-1)).toBe(STUCK);
  }
  // What his bot never said has no end there.
  const q = world(); bot(q, "exit 1"); code(q, "stuck", "on"); bot(q, ""); expect([code(q, "none", "on"), q.lines("bot")]).toEqual([0, []]);
  // Killed on the way: his bot isn't told twice, Home Assistant still is.
  const k = world(), held = () => readFileSync(join(k.d, "c1", "notice.d", "remindersoff"), "utf8"); k.env.NOTICE_HOUR = "14"; const kill = `printf 'cut\\n' >> "${k.d}/bot"; kill -9 $PPID; exit 0`;
  bot(k, kill); code(k, "stuck", "on"); expect(held()).toMatch(/^discord 1$/m); bot(k, ""); k.run("tick"); expect([k.lines("bot"), k.lines("ha")]).toEqual([["cut"], ["on reminders-stuck"]]);
  bot(k, kill); code(k, "none", "on"); expect(held()).toMatch(/^over sending$/m); bot(k, ""); k.run("tick"); expect([k.lines("bot"), k.lines("ha")]).toEqual([["cut", "cut"], ["on reminders-stuck", "clear reminders-stuck"]]);
  for (const a of [["off", "off"], ["stuck", "off"], ["none", ""], ["keep", "zebra"]]) expect([a, code(k, a[0], a[1])]).toEqual([a, 2]);
  expect([k.run("clear", "remindersset").exitCode, k.run("clear", "reminderssetx").exitCode]).toEqual([2, 2]);
}, 120_000);

test("reminders: a kill at Home Assistant's half, or while the tick tries his bot again, says neither twice; one Home Assistant refused is tried again", () => {
  const bot = (w: ReturnType<typeof world>, then: string) => writeFileSync(join(w.d, "opt", "alert.sh"), `#!/bin/bash\n${then}\nprintf 'said\\n' >> "${w.d}/bot"\n`, { mode: 0o755 });
  for (const kind of ["reminders-stuck"]) {
    // Home Assistant took it, and notice.sh was killed before it could write that down.
    const w = world(), curl = join(w.d, "bin", "curl"), was = readFileSync(curl, "utf8"), ha = (then: string) => writeFileSync(curl, was.replace(/exit 0\n$/, then), { mode: 0o755 });
    ha("kill -9 $PPID; exit 0\n"); w.run("tell", kind, ""); ha("exit 0\n"); w.run("tick"); w.run("tell", kind, ""); expect([kind, w.lines("bot").length, w.lines("ha")]).toEqual([kind, 1, [`on ${kind}`]]);
    const r = world(), c = join(r.d, "bin", "curl"); writeFileSync(c, "#!/bin/bash\nexit 22\n", { mode: 0o755 }); r.run("tell", kind, ""); expect(r.lines("ha")).toEqual([]);
    writeFileSync(c, was.replaceAll(w.d, r.d), { mode: 0o755 }); r.run("tick"); r.run("tick"); expect([kind, r.lines("bot").length, r.lines("ha")]).toEqual([kind, 1, [`on ${kind}`]]);
    // His bot refuses it, and the kill came before Home Assistant took it: nobody has it, so it goes to Home Assistant again.
    const n = world(), at = join(n.d, "bin", "curl"), good = readFileSync(at, "utf8"); bot(n, "exit 1"); writeFileSync(at, "#!/bin/bash\nkill -9 $PPID\nexit 1\n", { mode: 0o755 }); n.run("tell", kind, "");
    writeFileSync(at, good, { mode: 0o755 }); n.run("tick"); expect([kind, n.lines("bot"), n.lines("ha")]).toEqual([kind, [], [`on ${kind}`]]);
    // His bot refused it at first, then took it from the tick, which was killed there.
    const b = world(); bot(b, "exit 1"); b.run("tell", kind, ""); bot(b, `printf 'cut\\n' >> "${b.d}/bot"; kill -9 $PPID; exit 0`); b.run("tick"); bot(b, ""); b.run("tick"); b.run("tell", kind, ""); expect([kind, b.lines("bot"), b.lines("ha")]).toEqual([kind, ["cut"], [`on ${kind}`]]);
  }
}, 180_000);

test("reminders: his bot cut off before it had the alert, and Home Assistant down: told again until one has it", () => {
  const w = world(), curl = join(w.d, "bin", "curl"), was = readFileSync(curl, "utf8"), ha = (on: boolean) => writeFileSync(curl, on ? was : "#!/bin/bash\nexit 22\n", { mode: 0o755 }); w.env.NOTICE_HOUR = "14";
  ha(false); bot(w, "kill -9 $PPID; exit 0"); code(w, "stuck", "on"); expect([w.lines("bot"), w.lines("ha")]).toEqual([[], []]);
  bot(w, "exit 1"); w.run("tick"); expect(w.lines("bot")).toEqual([]); bot(w, ""); w.run("tick"); w.run("tick"); expect([w.lines("bot"), w.lines("ha")]).toEqual([[STUCK], []]);
  ha(true); w.run("tick"); w.run("tick"); expect([w.lines("bot"), w.lines("ha")]).toEqual([[STUCK], ["on reminders-stuck"]]);
  const h = world(); h.env.NOTICE_HOUR = "14"; bot(h, "kill -9 $PPID; exit 0"); code(h, "stuck", "on"); bot(h, ""); h.run("tick"); h.run("tick"); expect([h.lines("bot"), h.lines("ha")]).toEqual([[], ["on reminders-stuck"]]);
  // Neither ever had it: its end isn't said.
  const e = world({ ha: false }); e.env.NOTICE_HOUR = "14"; bot(e, "kill -9 $PPID; exit 0"); code(e, "stuck", "on"); bot(e, "exit 1"); e.run("tick"); bot(e, `echo end >> "${e.d}/bot"`); code(e, "none", "on"); e.run("tick"); expect(e.lines("bot")).toEqual([]);
  // Refused, and then killed at Home Assistant's half.
  const n = world(), at = join(n.d, "bin", "curl"); n.env.NOTICE_HOUR = "14"; bot(n, "exit 1"); writeFileSync(at, "#!/bin/bash\nkill -9 $PPID\nexit 1\n", { mode: 0o755 }); code(n, "stuck", "on");
  writeFileSync(at, "#!/bin/bash\nexit 22\n", { mode: 0o755 }); bot(n, ""); n.run("tick"); n.run("tick"); expect(n.lines("bot")).toEqual([STUCK]);
}, 120_000);

test("reminders: a send that ran out of time (28) was taken by nobody: one unconfirmed is told again unless Home Assistant took it, and an end stays owed", () => {
  const m = world({ bot: "ok", ha: false }), told = () => m.run("tell", "reminder-missed", "for 4:20 PM").exitCode, good = readFileSync(join(m.d, "opt", "alert.sh"), "utf8"); bot(m, "exit 28"); expect(told()).toBe(5);
  writeFileSync(join(m.d, "opt", "alert.sh"), good, { mode: 0o755 }); expect([told(), m.lines("bot").length]).toEqual([0, 1]); const h = world(); bot(h, "exit 28"); expect([h.run("tell", "reminder-missed", "").exitCode, h.lines("ha")]).toEqual([0, ["on reminder-missed"]]);
  for (const ha of [true, false]) {
    const s = world({ ha }); s.env.NOTICE_HOUR = "14"; bot(s, ""); code(s, "stuck", "on"); bot(s, "exit 28"); expect([ha, code(s, "none", "on")]).toEqual([ha, 1]);
    bot(s, `echo end >> "${s.d}/bot"; exit 0`); s.run("tick"); s.run("tick"); expect([ha, s.lines("bot")]).toEqual([ha, [STUCK, "end"]]);
  }
}, 120_000);

test("reminders: one his phone hasn't confirmed goes to both, at night too, each time it is asked; taken if either took it, and nothing of it is kept or logged", () => {
  for (const [bot, ha, code] of [["ok", true, 0], ["none", true, 0], ["ok", false, 0], ["none", false, 5]] as const) {
    const w = world({ bot, ha }); w.env.NOTICE_HOUR = "23"; const r = w.run("tell", "reminder-missed", "for 4:20 PM"); w.run("tick");
    expect([bot, ha, r.exitCode, w.lines("bot"), w.lines("ha")]).toEqual([bot, ha, code, bot === "ok" ? [missed(" for 4:20 PM")] : [], ha ? ["on reminder-missed"] : []]);
    expect([existsSync(join(w.d, "c1", "notice.d", "remindermissed")), /4:20/.test(`${r.stdout}${r.stderr}`)]).toEqual([false, false]);
  }
  const w = world(); w.run("tell", "reminder-missed", ""); w.run("tell", "reminder-missed", ""); expect(w.lines("bot")).toEqual(Array(2).fill(missed()));
}, 120_000);
