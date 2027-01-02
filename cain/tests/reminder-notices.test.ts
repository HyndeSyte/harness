// What the phone reminders say of themselves, sorted: HIS comes to him, because he has something to do; CAINS stays in the log and
// with Cain, because home repairs it or waits. A new one that isn't put in either list fails here. When each comes, comes once and
// ends: site-reminders.test.ts and reminders-shown.test.ts. Its way through notice.sh: alarm-format.test.ts.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as R from "../rootfs/opt/cain/link/reminders";
import * as S from "../rootfs/opt/cain/link/shown";

const AT = join(import.meta.dir, "../rootfs/opt/cain"), read = (p: string) => readFileSync(p, "utf8").replaceAll("\r\n", "\n");
const NOTICE = read(join(AT, "notice.sh")), PAGE = read(join(AT, "../../../../surface/app/src/components/Alerts.tsx"));
const LINK = ["reminders.ts", "shown.ts"].map((f) => read(join(AT, "link", f))).join("\n");

// By notice.sh's kind. All of each: what he does, and what happens until then.
const HIS: Record<string, RegExp[]> = {
  "reminders-stuck": [/^Look at your calendar for 3:00 PM\. /, /Until you hear that they work again, others may not come/],
  "reminder-missed": [/^Look at your calendar for 3:00 PM\. /, /open your site on your phone and see at the end of Home that alerts are on\. Until they are, others may not come/],
};
// What ends one, by notice.sh's group: only after he was told (notice.sh keeps what stands).
const ENDS = ["remindersoff"];
// On the site's page when he opens it: alerts are off on a device, which only he can change there.
const PAGES = ["stopped", "ended", "back", "elsewhere"];
// Lines for Cain, by the name of their words, and what they are of, by the name each is kept under.
const CAINS = ["ANEW_LINE", "CLOCK_LINE", "MINUTES_LINE", "MUTE_LINE", "NONE_LINE", "OFF_LINE", "OWN_LINE", "STEP_LINE", "UP_LINE", "lateLine", "lostLine"];
const OF = ["his alerts", "lacks", "late", "none", "shown", "skew", "slips", "turn", "unsaid", "upload"];

const uniq = (a: string[]) => [...new Set(a)].sort();
const body = (s: string, from: RegExp) => { const i = s.search(from); expect(i).toBeGreaterThan(-1); return s.slice(i, s.indexOf("\n}", i)); };
const arms = (s: string) => [...s.matchAll(/^\s*([a-z|-]+)\)/gm)].flatMap((m) => m[1].split("|")).filter((k) => k.startsWith("remind"));
// Everything the sources hold that isn't sorted above.
function unsorted(notice: string, link: string, page: string): string[] {
  const look: [string[], string[]][] = [
    [[...arms(body(notice, /^group_of\(\)/m)), ...arms(body(notice, /^alarm\(\)/m))], Object.keys(HIS)],
    [arms(body(notice, /^cleared_text\(\)/m)), ENDS],
    [[...link.matchAll(/this\.(?:is|push)\("([^"]+)"/g)].map((m) => m[1]), OF],
    [[...link.matchAll(/^export const (\w+(?:_LINE|Line))\b/gm)].map((m) => m[1]), CAINS],
    [[...link.matchAll(/notice\("tell", "([^"]+)"/g)].map((m) => m[1]), ["reminders"]],
    [[...page.matchAll(/^ {2}(\w+): "[^"]*\b(?:stopped|had stopped)\b/gm)].map((m) => m[1]), PAGES],
  ];
  return look.flatMap(([has, sorted]) => uniq(has).filter((k) => !sorted.includes(k)));
}

test("every notice is sorted, and a new one that isn't is named", () => {
  expect(unsorted(NOTICE, LINK, PAGE)).toEqual([]);
  const kinds = NOTICE.replace("    reminders-stuck) echo", "    reminders-odd) echo x ;;\n    reminders-stuck) echo"), line = `${LINK}\nexport const ODD_LINE = "x"; this.is("odd", true, ODD_LINE);`;
  expect(unsorted(kinds, LINK, PAGE)).toEqual(["reminders-odd"]);
  expect(unsorted(NOTICE, line, PAGE)).toEqual(["odd", "ODD_LINE"]);
  expect(unsorted(NOTICE, `${LINK}\nexport const ODD_LINE = "x";`, PAGE)).toEqual(["ODD_LINE"]);
  expect(unsorted(NOTICE, `${LINK}\nnotice("tell", "reminders-new")`, PAGE)).toEqual(["reminders-new"]);
  // And none sorted that is gone.
  expect(uniq(arms(body(NOTICE, /^group_of\(\)/m)))).toEqual(Object.keys(HIS).sort());
  expect(uniq([...LINK.matchAll(/^export const (\w+(?:_LINE|Line))\b/gm)].map((m) => m[1]))).toEqual([...CAINS].sort());
  expect(uniq([...LINK.matchAll(/this\.(?:is|push)\("([^"]+)"/g)].map((m) => m[1]))).toEqual(OF);
  // The other files of the link raise none of them but by the two ways above.
  const ways = readdirSync(join(AT, "link")).filter((f) => f.endsWith(".ts")).flatMap((f) => [...read(join(AT, "link", f)).matchAll(/notice\("tell", "(remind[^"]*)"/g)].map((m) => `${f} ${m[1]}`));
  expect(ways.sort()).toEqual(["main.ts reminder-missed", "reminders.ts reminders"]);
});

// Plain words: no code, no dash for a pause, nothing cut, nothing that says only what couldn't be read.
function plain(words: string) {
  expect(words).not.toMatch(/[–—…]|\.\.\.| - |\b[A-Z]{1,2}\d+\b|\b[45]\d\d\b|https?:|\/data\/|couldn't (be )?read|\bundefined\b|\bnull\b/);
  expect(words.trim()).toMatch(/[.a-z]$/);
}
test("what comes to him says what to do, where, and what happens until then", () => {
  for (const [kind, says] of Object.entries(HIS)) for (const where of ["for 3:00 PM", ""]) {
    const p = Bun.spawnSync(["bash", join(AT, "notice.sh"), "text", kind, where]), [title, message] = p.stdout.toString().split("\n");
    expect([kind, p.exitCode]).toEqual([kind, 0]);
    plain(title); plain(message); expect(message.length).toBeLessThan(260);
    if (where) for (const s of says) expect(message).toMatch(s); else expect(message).toMatch(/^Look at your calendar\. /);
  }
  for (const m of body(NOTICE, /^cleared_text\(\)/m).split("remindersoff)")[1].split(";;")[0].matchAll(/C[TM]="([^"]+)"/g)) plain(m[1]);
});

test("what stays with Cain tells him there is nothing to pass on, but of a reminder he wasn't told of", () => {
  const all: Record<string, unknown> = { ...R, ...S };
  for (const name of CAINS) {
    if (name === "lostLine" || name === "ANEW_LINE") continue;
    const l = all[name], line = typeof l === "function" ? String(l("no answer")) : String(l);
    if (name === "STEP_LINE") expect(line).toBe("His reminders and his site are in step again."); else expect([name, line.endsWith(S.HUSH)]).toEqual([name, true]);
  }
  const it = "As far as home knows, he wasn't told of", ends = (line: string) => line.slice(line.indexOf(". ") + 2);
  expect([[1, 1], [2, 2], [1, 0], [2, 0], [3, 2]].map(([n, told]) => ends(S.lostLine(n, told)))).toEqual([S.HUSH, S.HUSH, `${it} it.`, `${it} them.`, `${it} 1 of them.`]);
  expect(S.ANEW_LINE).toMatch(/as far as home knows he wasn't told of it\.$/);
});
