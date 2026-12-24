// What he is told ahead of time (probe/ahead.ts): most of the week's Claude allowance used, and his sign-in about to end.
// Each once, by day, and once when it is over. Every figure here is made up.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
setDefaultTimeout(60_000);
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signinEnd } from "../rootfs/opt/cain/c1/signin-facts";
import { readWeekUsed, weekUsed } from "../rootfs/opt/cain/plan-usage";
import { signinAhead, type SigninKept, usageAhead, type UsageKept } from "../rootfs/opt/cain/probe/ahead";
import { localTime } from "../rootfs/opt/cain/probe/core";
import { keep } from "../rootfs/opt/cain/statusline";

const TZ = "America/New_York", H = 3600, D = 24 * H;
const T = localTime(2026, 11, 20, 10, 0, TZ);          // a Friday, 10:00 in New York
const hour = (t: number) => Number(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(t * 1000));
// notice.sh's own rule (waits): what can wait isn't taken at night.
const night = (t: number) => hour(t) < 9 || hour(t) >= 21;

describe("the week's Claude allowance", () => {
  const END = T + 2 * D, WHEN = "Sunday, November 22 at 10:00 AM";
  // Real reading shapes: what Claude Code hands his status line goes through statusline.ts into plan-usage.json and is read
  // back at a pass every 5 minutes. A write: hours after Friday 10 AM, the percentage, the reset.
  type Write = readonly [number, number, number?];
  function said(writes: readonly Write[], to: number, o: { fail?: (h: number) => boolean } = {}) {
    const file = join(mkdtempSync(join(tmpdir(), "ahead-")), "plan-usage.json"), out: string[] = [], left = [...writes];
    let kept: UsageKept | null = null;
    for (let now = T; now <= T + to * H; now += 300) {
      while (left.length && T + left[0][0] * H <= now) {
        const [h, used, resets = END] = left.shift()!, at = new Date((T + h * H) * 1000);
        keep({ model: { id: "x" }, rate_limits: { five_hour: { used_percentage: 3, resets_at: T + h * H + 9000 }, seven_day: { used_percentage: used, resets_at: resets } } }, at, file);
        utimesSync(file, at, at);
      }
      const h = Math.round((now - T) / 36) / 100;
      kept = usageAhead(JSON.parse(JSON.stringify(kept)), readWeekUsed({ file, uid: process.getuid?.() ?? 0, now: new Date(now * 1000) }), now, TZ, (...a) => {
        if (a[0] === "tell" && night(now)) return 4;
        if (o.fail?.(h)) return 75;
        out.push(`${h} ${a[0] === "tell" ? `${a[1]} ${a[2]}` : a.join(" ")}`);
        return 0;
      });
    }
    return out;
  }
  test("told once at 80 percent, whatever comes after in the week, and one line at its reset", () => {
    expect(said([[0, 79.9], [1, 80], [2, 95], [3, 100], [4, 100]], 8)).toEqual([`1 usage-most ${WHEN}`]);
    expect(said([[0, 97]], 50)).toEqual([`0 usage-most ${WHEN}`, "48 clear usage"]);
    expect(said([[0, 79], [1, 79.9]], 50)).toEqual([]);                            // never told: nothing is over
    // All of it used is the usage limit's to tell; a reset after it is still counted.
    expect(said([[0, 100], [1, 100], [3, 0], [3.5, 1], [10, 85]], 12)).toEqual([`10 usage-most ${WHEN}`]);
  });
  test("a free reset in mid-week, from 97 to 0 with the week's end unchanged: good news, no fault and no new week", () => {
    const spent = [[0, 81], [2, 97]] as const, reset = [[3, 0], [3.25, 0], [3.5, 1]] as const;
    // One quiet line half an hour after the first look at it, no push; then the same week's end stays silent.
    expect(said([...spent, ...reset, [6, 12], [30, 40]], 60)).toEqual([`0 usage-most ${WHEN}`, "3.5 clear usage"]);
    // Used up to 80 again within that same week: told once more, with the same end, and over at it.
    expect(said([...spent, ...reset, [8, 60], [10, 80], [10.5, 90]], 60)).toEqual([`0 usage-most ${WHEN}`, "3.5 clear usage", `10 usage-most ${WHEN}`, "48 clear usage"]);
    // Pressed before he was told anything: nothing at all to say.
    expect(said([[0, 70], ...reset, [6, 12]], 60)).toEqual([]);
  });
  test("a free reset that starts a new week, or is first read already high, counts the same way", () => {
    const end = T + 7 * D + 3 * H;
    expect(said([[0, 97], [3, 0, end], [3.5, 1, end], [10, 85, end]], 12)).toEqual([`0 usage-most ${WHEN}`, "3.5 clear usage", "10 usage-most Friday, November 27 at 1:00 PM"]);
    expect(said([[0, 97], [8, 82], [8.6, 84]], 10)).toEqual([`0 usage-most ${WHEN}`, "8.67 clear usage", `8.67 usage-most ${WHEN}`]);
  });
  test("one odd low reading, however long it stays, one of another week, or a wobble says nothing", () => {
    const told = [`0 usage-most ${WHEN}`];
    for (const w of [[[1, 2]], [[1, 2], [1.4, 86], [2, 3], [2.4, 86]], [[1, 2], [1.25, 2], [1.4, 87]], [[1, 2], [5, 2], [5.25, 86]], [[1, 9, END + 3 * D], [1.4, 86]], [[1, 83], [2, 83]]] as Write[][])
      expect(said([[0, 85], ...w], 6)).toEqual(told);
  });
  test("reached at night it waits for 9 AM; a reset in between leaves nothing to say", () => {
    expect(said([[13, 82], [22.9, 83]], 30)).toEqual([`23 usage-most ${WHEN}`]);
    expect(said([[13, 82], [15, 0], [16, 1], [22.9, 4]], 30)).toEqual([]);
  });
  test("a notice.sh that didn't take it is tried again, the end too; an unreadable or old reading says nothing", () => {
    expect(said([[0, 85], [1.9, 85]], 3, { fail: (h) => h < 1 })).toEqual([`1 usage-most ${WHEN}`]);
    expect(said([[0, 85]], 50, { fail: (h) => h > 47 && h < 49 })).toEqual([`0 usage-most ${WHEN}`, "49 clear usage"]);
    expect(said([[0, 5]], 1)).toEqual([]);
    const file = join(mkdtempSync(join(tmpdir(), "ahead-")), "plan-usage.json"), now = new Date(), resets_at = Math.floor(now.getTime() / 1000) + 60;
    const read = (later: number) => readWeekUsed({ file, uid: process.getuid?.() ?? 0, now: new Date(now.getTime() + later) });
    expect(read(0)).toBeNull();
    writeFileSync(file, JSON.stringify({ used_percentage: 80, resets_at, at: now.toISOString() }));
    expect(read(0)).toEqual({ used: 80, resets: resets_at, at: Math.floor(now.getTime() / 1000) });
    expect(read(61_000)).toBeNull();                                              // past its reset
    writeFileSync(file, JSON.stringify({ used_percentage: 80, resets_at: resets_at + D, at: now.toISOString() }));
    expect(read(121 * 60_000)).toBeNull();                                        // over 2 hours old
    // Only finite numbers: a missing or odd field is no reading, never a low one.
    expect(weekUsed({ used_percentage: 2, resets_at: 9 }, 5)).toEqual({ used: 2, resets: 9, at: 5 });
    for (const [r, at] of [[{ used_percentage: 2, resets_at: 9 }, NaN], [{ resets_at: 9 }, 5], [{ used_percentage: 2 }, 5], [{ used_percentage: NaN, resets_at: 9 }, 5],
      [{ used_percentage: 2, resets_at: "2026-11-22T15:00:00Z" }, 5], [null, 5]] as const) expect(weekUsed(r, at)).toBeNull();
  });
});

describe("his sign-in about to end", () => {
  // A look every half hour. end: the file's; lost: as the pass has it.
  function hears(end: (t: number) => number, days: number, o: { from?: number; lost?: (t: number) => boolean | undefined; k?: SigninKept } = {}) {
    const said: string[] = [];
    let k = o.k ?? {};
    for (let t = o.from ?? T; t < T + days * D; t += H / 2)
      k = signinAhead(JSON.parse(JSON.stringify(k)), end(t), o.lost?.(t), t, TZ, (...a) => { if (a[0] === "tell" && night(t)) return 4; said.push(`${((t - T) / D).toFixed(1)} ${a.join(" ")}`); return 0; });
    return said;
  }
  const L = T + 14 * D;
  test("told once, a week before, by day; nothing more when the date passes and Claude still takes him", () => {
    expect(hears(() => L, 40)).toEqual(["7.0 tell signin-ends Friday, December 4"]);
    expect(hears(() => T + 6.5 * D, 3, { from: T + 12 * H })).toEqual(["1.0 tell signin-ends Thursday, November 26"]);   // first seen at 10 PM
  });
  test("signed in anew, before or after the date: one line, then nothing until a week before the next", () => {
    for (const s of [10, 16]) {
      const next = T + (s + 30) * D;
      expect(hears((t) => t < T + s * D ? L : next, 50).map((x) => x.split(" ").slice(0, 3).join(" "))).toEqual(["7.0 tell signin-ends", `${s}.0 clear signinend`, `${s + 23}.0 tell signin-ends`]);
    }
  });
  test("signed out before the date: that alarm takes its place, and no warning comes while it stands or isn't settled", () => {
    expect(hears(() => L, 13, { lost: (t) => t >= T + 9 * D ? true : undefined }).map((x) => x.slice(4))).toEqual(["tell signin-ends Friday, December 4", "clear signinend"]);
    for (const lost of [true, false]) expect(hears(() => L, 13, { lost: () => lost })).toEqual([]);
  });
  test("an end that creeps on is told once; one not known says nothing", () => {
    expect(hears((t) => t + 7 * D - (t % (8 * H)), 40).length).toBe(1);
    expect(hears((t) => L + (t > T + 8 * D ? 3 * H : 0), 13).length).toBe(1);
    expect(hears(() => 0, 40)).toEqual([]);
    expect(hears((t) => t > T + 8 * D ? 0 : L, 13).length).toBe(1);
  });
  test("the date is the renewal's own, or the access's with no renewal saved; the command prints that number and nothing of the file", () => {
    const end = (o: unknown) => signinEnd("/x", () => ({ ok: true, raw: Buffer.from(typeof o === "string" ? o : JSON.stringify({ claudeAiOauth: o })) }));
    expect(end({ accessToken: "a", refreshToken: "r", expiresAt: 5000, refreshTokenExpiresAt: 9000 })).toBe(9);
    expect(end({ accessToken: "a", expiresAt: 5000 })).toBe(5);
    expect([end({ accessToken: "a", refreshToken: "r", expiresAt: 5000 }), end("{"), end(undefined), signinEnd("/x", () => ({ ok: false, why: "missing" }))]).toEqual([0, 0, 0, 0]);
    const d = mkdtempSync(join(tmpdir(), "ahead-")), at = Math.floor(Date.now() / 1000) + D;
    writeFileSync(join(d, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "madeupaccess", refreshToken: "madeuprenew", expiresAt: 1, refreshTokenExpiresAt: at * 1000 } }), { mode: 0o600 });
    const r = Bun.spawnSync([process.execPath, join(import.meta.dir, "../rootfs/opt/cain/c1/signin-facts.ts"), "end", d]);
    expect(r.stdout.toString() + r.stderr.toString()).toBe(`${at}\n`);
  });
});

// notice.sh itself, with stand-ins for his bot and Home Assistant.
describe("in notice.sh", () => {
  function world() {
    const d = mkdtempSync(join(tmpdir(), "ahead-n-")), env: Record<string, string | undefined> = { ...process.env, NOTICE_HOUR: "12", PATH: [d, process.env.PATH ?? ""].join(process.platform === "win32" ? ";" : ":"), NOTICE_OPT: d, NOTICE_DATA: d, NOTICE_OPTIONS: join(d, "none.json"),
      NOTICE_PROBED: join(d, "probed"), NOTICE_BOOT: String(Math.floor(Date.now() / 1000)) };
    writeFileSync(join(d, "alert.sh"), `#!/bin/bash\n[ ! -e "${d}/down" ] || exit 1\nprintf '%s|%s\\n' "\${2:-push}" "\${1//$'\\n'/ }" >> "${d}/bot"\n`, { mode: 0o755 });
    if (!Bun.which("flock")) writeFileSync(join(d, "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(d, "probed"), `${Math.floor(Date.now() / 1000)} x\n`);
    return { d, env, run: (...a: string[]) => Bun.spawnSync(["bash", join(import.meta.dir, "../rootfs/opt/cain/notice.sh"), ...a], { env }).exitCode,
      bot: () => existsSync(join(d, "bot")) ? readFileSync(join(d, "bot"), "utf8").trim().split("\n") : [] };
  }
  test("neither is sent or tried again at night; each is said once by day and once when it is over", () => {
    const w = world();
    w.env.NOTICE_HOUR = "21";
    for (const k of ["usage-most", "signin-ends", "surface-stopped"]) expect(w.run("tell", k, "x")).toBe(4);
    w.env.NOTICE_HOUR = "20";
    writeFileSync(join(w.d, "down"), "");
    for (const k of ["usage-most", "signin-ends"]) expect(w.run("tell", k, "Sunday, November 22")).toBe(0);   // kept, not through
    Bun.spawnSync(["rm", join(w.d, "down")]);
    for (const h of ["21", "3", "8"]) { w.env.NOTICE_HOUR = h; w.run("tick"); }
    expect(w.bot()).toEqual([]);
    w.env.NOTICE_HOUR = "9"; w.run("tick"); w.run("tick");
    expect(w.bot().map((l) => l.split("** ")[0]).sort()).toEqual(["push|**Cain has used most of the week's Claude allowance", "push|**Cain's sign-in ends soon"]);
    w.env.NOTICE_HOUR = "3";
    expect([w.run("clear", "usage"), w.run("clear", "signinend"), w.run("clear", "usage")]).toEqual([0, 0, 0]);
    expect(w.bot().slice(2).map((l) => l.split("|")[0])).toEqual(["quiet", "quiet"]);
  });
  test("once he is told that Cain is signed out, the warning goes without a word", () => {
    const w = world();
    for (const a of [["tell", "signin-ends", "Sunday"], ["tell", "needs-signin", ""], ["clear", "signinend"], ["clear", "login"]]) expect(w.run(...a)).toBe(0);
    expect(w.bot().length).toBe(3);
    expect(w.bot()[2]).toBe("quiet|Cain's Claude sign-in works again.");
    // A sign-in alarm already over, its notification still to come down: the warning's end is said.
    const v = world(), nd = join(v.d, "c1", "notice.d");
    expect(v.run("tell", "signin-ends", "Sunday")).toBe(0);
    writeFileSync(join(nd, "login"), "kind needs-signin\ncause \nsent 1\nfp \ndiscord 0\nclear 1\nshown 1\ntold 0\nref \n");
    expect(v.run("clear", "signinend")).toBe(0);
    expect(v.bot().at(-1)).toBe("quiet|Cain is signed in anew, so the warning about his sign-in's end is over.");
  });
  test("a clear that can't be saved says so apart (6), so the probe keeps its told mark and clears again", () => {
    const w = world(), nd = join(w.d, "c1", "notice.d");
    for (const [k, g] of [["usage-most", "usage"], ["signin-ends", "signinend"]]) {
      expect(w.run("tell", k, "Sunday")).toBe(0);
      mkdirSync(join(nd, `.${g}.tmp`));
      expect([g, w.run("clear", g)]).toEqual([g, 6]);
      rmSync(join(nd, `.${g}.tmp`), { recursive: true });
      expect([g, w.run("clear", g), existsSync(join(nd, g))]).toEqual([g, 0, false]);
    }
  });
  test("one not yet through stays back on a retry while the usage limit's alarm stands", () => {
    const w = world();
    writeFileSync(join(w.d, "down"), "");
    for (const k of ["usage-most", "usage-limit"]) expect(w.run("tell", k, "x")).toBe(0);   // kept, not through
    rmSync(join(w.d, "down"));
    w.run("tick"); w.run("tick");
    expect(w.bot().map((l) => l.split("** ")[0])).toEqual(["push|**Cain hit his Claude usage limit"]);
  });
  test("held that way it is dropped, so it never comes after the limit's alarm once that is over", () => {
    const w = world(), nd = join(w.d, "c1", "notice.d");
    writeFileSync(join(w.d, "down"), "");
    for (const k of ["usage-most", "usage-limit"]) expect(w.run("tell", k, "x")).toBe(0);
    rmSync(join(w.d, "down"));
    w.run("tick");
    expect(existsSync(join(nd, "usage"))).toBe(false);
    rmSync(join(nd, "stuck"));                                           // the limit's alarm over
    w.run("tick"); w.run("tick");
    expect(w.bot().map((l) => l.split("** ")[0])).toEqual(["push|**Cain hit his Claude usage limit"]);
    // The week's reset then finds no notice to end: that is done (0), and the next week's count starts.
    const now = Math.floor(Date.now() / 1000), kept: UsageKept = { resets: now - 60, top: 85, told: true }, next = { used: 3, resets: now + 7 * D, at: now };
    expect(usageAhead(kept, next, now, TZ, w.run)).toEqual({ resets: now + 7 * D, top: 3 });
  });
  test("0.35.11. one that only his bot, or only Home Assistant, had goes no further once the limit's alarm is up, then or after it", () => {
    for (const first of ["bot", "ha"] as const) {
      const w = world(), nd = join(w.d, "c1", "notice.d"), ha = () => existsSync(join(w.d, "ha")) ? readFileSync(join(w.d, "ha"), "utf8").trim().split("\n") : [];
      writeFileSync(join(w.d, "none.json"), JSON.stringify({ notice_hook: "h".repeat(40) }));
      writeFileSync(join(w.d, "curl"), `#!/bin/bash\ncat > /dev/null\n[ ! -e "${w.d}/hadown" ] || exit 7\nfor a in "$@"; do case "$a" in *'"state":"on"'*) printf '%s\\n' "$a" >> "${w.d}/ha" ;; esac; done; exit 0\n`, { mode: 0o755 });
      const block = join(w.d, first === "bot" ? "hadown" : "down");
      writeFileSync(block, "");
      expect([first, w.run("tell", "usage-most", "Sunday"), w.run("tell", "usage-limit", "x")]).toEqual([first, 0, 0]);
      rmSync(block);
      w.run("tick");
      rmSync(join(nd, "stuck"));                                         // the limit's alarm over
      w.run("tick");
      const most = [w.bot().filter((l) => l.includes("most of the week")).length, ha().filter((l) => l.includes('"usage-most"')).length];
      expect([first, most, ha().filter((l) => l.includes('"usage-limit"')).length]).toEqual([first, first === "bot" ? [1, 0] : [0, 1], 1]);
      expect([first, w.run("clear", "usage"), existsSync(join(nd, "usage")), w.bot().at(-1)]).toEqual([first, 0, false, "quiet|The week's Claude allowance has reset, so the count of what Cain uses starts again."]);
    }
  }, 120_000);
});
