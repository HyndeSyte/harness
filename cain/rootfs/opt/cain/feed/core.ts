// The surface feed's rules (Cain 0.21.0, DOCS.md "The surface feed"): pure functions, no files, no
// network. feed/main.ts (root) runs them; cain/tests/surface-feed.test.ts tests them.

import { createHash } from "node:crypto";
import { COPY_KINDS, listedInNeedsYou, NOTICE_LINES, RECORDS_COPY_FORMAT, REFUSED_409, REFUSED_DOWNGRADE, type HeldKind, type NoticeKind } from "../surface/shared/v5.ts";
export { listedInNeedsYou, NOTICE_LINES };
import type { SiteFile } from "../surface/shared/v6.ts";
import { isCount, isIsoTime } from "../surface/shared/canonical.ts";
export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
// The key listed active on main when this was built; its private half was in Cain's folder.
export const OLD_KEY_ID = "6cb795b5feece885";
export const OLD_KEY_PATH = "/data/cain/surface/key/surface.key";
export const PUT_HOST = "ingest.heycain.com";
export const PROBE_AGE = 30 * DAY;
export const TOO_OLD = "made_at is more than 24 hours old";
export const SIGNATURE = "signature does not verify under an active key";
// The longest single step of a tick (an exporter run as the uploader); the feed touches its status before
// each long step, and notice.sh alarms when the status is older than FEED_STALE_S (above this plus the
// minute's sleep). A spawn as the assistant or of notice.sh has CHILD_MS.
export const STEP_MS = 6 * MIN, CHILD_MS = 60_000, FEED_STALE_S = 900;
// A blocked prerequisite (the key list, the record, the owner's files) alarms after this long.
export const SETUP_GRACE = DAY;
// Cain 0.27.0: state/surface.md too (the hand-kept lines the exporter reads), so an edit to a line uploads.
// And state/later.md, what is put off, which goes up in snapshot version 8.
export const WATCHED = [/^state\/PENDING\.md$/, /^state\/holds\.json$/, /^state\/notes\//, /^state\/surface\.md$/, /^state\/later\.md$/];

// The Worker's answer to a probe. "worker" only with the Worker's own JSON body; "access" only with no
// JSON body at all and a refusal Access gives (a redirect, 401 or 403); anything else is unknown.
export interface Answer { from: "worker" | "access" | "unknown"; status: number; error?: string; stored?: boolean }
export function answerOf(status: number, body: string): Answer {
  let j: unknown = undefined;
  try { j = JSON.parse(body); } catch { /* not JSON */ }
  const o = j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
  if (o && typeof o.error === "string") return { from: "worker", status, error: o.error.slice(0, 200) };
  if (o && status === 200 && "stored" in o) return { from: "worker", status, stored: true };
  if (j === undefined && (status === 401 || status === 403 || (status >= 300 && status < 400))) return { from: "access", status };
  return { from: "unknown", status };
}
// A probe's verdict: pass, fail (the Worker answered otherwise), or unknown (try again).
export type Want = "fresh" | "refused";
export function verdict(want: Want, a: Answer): "pass" | "fail" | "unknown" {
  if (a.from !== "worker") return "unknown";
  if (want === "fresh") return a.status === 400 && a.error?.startsWith(TOO_OLD) ? "pass" : "fail";
  return a.status === 403 && a.error?.startsWith(SIGNATURE) ? "pass" : "fail";
}

// The key list's active entries (the image's vendored surface/public-keys.txt).
export const activeKeys = (text: string) =>
  text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && !l.endsWith(":retired"));

// Terms the assistant proposes (point 14): plain words only, appended to added-terms.txt by root.
export const TERM_RE = /^[A-Za-z][A-Za-z' -]{1,47}$/;
export const TERMS_MAX_LINES = 200, TERMS_MAX_BYTES = 16 * 1024;
// The added terms file root keeps (the exporter's --added-terms takes up to 64 KB): a merge past it is refused.
export const ADDED_MAX = 64 * 1024;
export function proposedTerms(text: string, have: Set<string>): { add: string[]; bad: number[] } {
  const add: string[] = [], bad: number[] = [];
  if (Buffer.byteLength(text) > TERMS_MAX_BYTES || text.includes("\0")) return { add, bad: [0] };
  text.split("\n").slice(0, TERMS_MAX_LINES).forEach((raw, i) => {
    const t = raw.trim().replace(/\s+/g, " ");
    if (!t) return;
    if (!TERM_RE.test(t)) return void bad.push(i + 1);
    if (!have.has(t.toLowerCase()) && !add.some((a) => a.toLowerCase() === t.toLowerCase())) add.push(t);
  });
  return { add, bad };
}

// The exporter's counts line (surface/export --unattended --dry-run).
// vocab: of the rows up, those that pass only because of the exporter's large word list; allow: those a
// name-like word would have left out but for the owner's allow list (round 2, point 5).
export interface Counts { rowsIn: number; term: number; word: number; other: number; up: number; vocab: number; allow: number; unread?: number }
export function countsOf(stderr: string): Counts | null {
  const m = /^unattended: (\d+) in, (\d+) term, (\d+) word, (\d+) other, (\d+) up, (\d+) by the vocabulary, (\d+) by the allow list\.$/m.exec(stderr);
  if (!m) return null;
  const [rowsIn, term, word, other, up, vocab, allow] = m.slice(1).map(Number);
  return rowsIn === term + word + other + up && vocab <= up && allow <= up ? { rowsIn, term, word, other, up, vocab, allow } : null;
}
// Cain 0.35.13: the counts without the rows that can't be read, which have a count of their own.
export const readable = (c: Counts | null, unread = 0): Counts | null =>
  c && unread <= c.other ? { ...c, rowsIn: c.rowsIn - unread, other: c.other - unread, unread } : null;
// Cain 0.35.7: an open row with no line in state/surface.md yet can't be on the site, and new work adds them all day,
// so the feed leaves them out of its counts (rows in, and other): they never make a jump in rows left out. The number
// is the exporter's own, from its dry run line; one larger than its other rows is not taken. Review round 1, point 3:
// only a row never on the site leaves the count. `lost` is how many of them were on the site at the last upload and
// have lost their line since (lostRows): those still count as left out, so a truncated or badly merged
// state/surface.md stops the upload. Null (can't tell) takes none out.
export function lineRows(c: Counts | null, stderr: string, lost: number | null = null): Counts | null {
  const nl = Number(/^Dry run: .* (\d{1,9}) with no line in state\/surface\.md yet\./m.exec(stderr)?.[1] ?? 0);
  const take = lost === null ? 0 : nl - lost;
  return c && take > 0 && nl <= c.other ? { ...c, rowsIn: c.rowsIn - take, other: c.other - take } : c;
}
// 0.35.8 review round 1, point 4: the rows on the site at the last upload (its up row digests) that are now open with
// no line (the exporter's own noLine digests, intersected with them); a row the filter now holds for another reason is
// counted where it is held, never here. Both sets are stable row ids (lib.ts rowIdPrint: the digest of the row's id,
// never of its words), so a reworded row is the same row. Null when either isn't known: none taken out.
export function lostRows(onSite: Set<string> | null, rows: { noLine?: string[] } | null): number | null {
  if (!onSite || !rows?.noLine) return null;
  return new Set(rows.noLine.filter((x) => onSite.has(x))).size;
}
// Review round 1, point 2: the basis a count of rows left out was made on. A saved count (the last upload's left, a dry
// run's left) from before lineRows counted every row with no line too, so it can't be set against a count made now.
// One from before is worked out again from its report: its held row digests are the rows its filter left out or
// skipped (each row once), never more than it would count now, so the stop check is never looser. None: null, and
// the next upload waits on a fresh dry run.
export const BASIS = 2;
export function leftBase(x: { left: number; basis?: number }, held: string[] | null | undefined): number | null {
  return x.basis === BASIS ? x.left : held ? new Set(held).size : null;
}
export const leftOf = (c: Counts) => c.term + c.word + c.other;
export const approvalOf = (stderr: string) => /--approved (\S+) --approve ([0-9a-f]{64})/.exec(stderr)?.slice(1) ?? null;

// The gate between check and put (design section 6): a jump in rows left out, a jump in new rows up only
// through the vocabulary or the allow list (Cain 0.24.0), or an empty list.
export const isJump = (left: number, base: number) => left >= base + 5 && left >= 2 * base;
// Cain 0.35.13: the rows the exporter couldn't read, apart from the private ones and those with no line yet: the row
// warnings of its private report, each with the item's id as the pinned list has it, or its line there without one, and
// a key to know it by; never its text. Null when the report has no such part, or one with a line of
// any other shape: what isn't understood is never passed over, so the check then counts nothing and nothing is uploaded. The rows with no id are one thing between
// them (NO_ID): a line moves with every row added above it, so no row is known by its line. The lines are only what
// the message shows; what tells a new row from the ones already told is the short digests of the rows' own text
// (sigs: digests only, sorted, the first 20, with the rows past them known by their count).
export const ROW_WARNINGS = "row warnings (fix the row in the record):";
export interface Unread { key: string; name: string; rows?: number; sigs?: string[] }
export const NO_ID = "no id", SIGS = 20;
// What a telling covered: the digests then, and how many rows stood past the ones kept.
export interface Seen { sigs: string[]; more: number }
export const seenOf = (x: { sigs?: string[]; rows?: number }): Seen => ({ sigs: x.sigs ?? [], more: Math.max(0, (x.rows ?? 0) - (x.sigs ?? []).length) });
// True when a row stands that the last telling didn't cover: a digest more than it held (two rows alike are two), or
// more rows past the bound. A state saved before the digests has no telling to compare: nothing was told yet.
export function unreadNews(x: { sigs?: string[]; rows?: number }, seen?: Seen): boolean {
  if (!Array.isArray(seen?.sigs)) return true;
  const left = [...seen!.sigs], now = seenOf(x);
  return now.more > (seen!.more ?? 0) || now.sigs.some((s) => { const i = left.indexOf(s); return i < 0 || (left.splice(i, 1), false); });
}
// At most once a day; a last time ahead of the clock (the clock was set back) is no wait at all.
export const unreadLate = (last: number, now: number) => last > now || now - last >= DAY;
export function unreadOf(report: string, pending: string): Unread[] | null {
  const part = report.split(`\n${ROW_WARNINGS}`)[1]?.split("\n\n")[0], rows = pending.split("\n");
  if (part === undefined || part.split("\n").some((l) => l.trim() && !/^.*PENDING\.md:\d+: row (?:skipped|left out), /.test(l))) return null;
  const out: Unread[] = [], lines: string[] = [], sigs: string[] = [];
  for (const [, n] of part.matchAll(/^.*PENDING\.md:(\d+): row (?:skipped|left out), /gm)) {
    const raw = rows[Number(n) - 1] ?? "", id = /^\s*\|\s*([A-Za-z]{1,3}\d{1,9})\s*\|/.exec(raw)?.[1].toUpperCase();
    if (id) out.push({ key: id, name: id });
    else lines.push(`line ${n}`), sigs.push(createHash("sha256").update(raw).digest("hex").slice(0, 16));
  }
  // 10 lines named at most: the line he reads is cut at 400 characters.
  if (lines.length) out.push({ key: NO_ID, name: lines.slice(0, 10).join(", ") + (lines.length > 10 ? ` and ${lines.length - 10} more` : ""), rows: lines.length, sigs: sigs.sort().slice(0, SIGS) });
  return out;
}
// The row digests from the exporter's private report (Cain 0.24.0): digests only, never row text. Null when the
// report has no such line (an exporter from before 0.24.0).
export const ROW_PRINTS = "row digests (rows up only through the large word list or the allow list): ";
export function printsOf(report: string, prefix = ROW_PRINTS): string[] | null {
  const line = report.split("\n").find((l) => l.startsWith(prefix));
  if (line === undefined) return null;
  const ps = line.slice(prefix.length).split(" ").filter(Boolean);
  return ps.every((x) => /^[0-9a-f]{16}$/.test(x)) ? ps : null;
}
// Cain 0.29.1: the stable digests of the rows held back (left out or skipped) and of the rows up, from the same
// private report (the exporter's HELD_PRINTS and UP_PRINTS). Null when the report has no such line (an exporter from
// before 0.29.1): a carry then never rests on it.
export const HELD_PRINTS = "held row digests (rows left out or skipped): ";
export const UP_PRINTS = "up row digests (every row up): ";
// Review round 2: noId, how many held rows have no stable id (HELD_NO_ID); left out when the report doesn't say.
export const HELD_NO_ID = "held rows with no stable id: ";
// 0.35.8 review round 1, point 4: noLine, the open rows with no line yet (NOLINE_PRINTS); none when the report doesn't say.
export const NOLINE_PRINTS = "no line row digests (open rows with no line in state/surface.md yet): ";
export function rowsOf(report: string): { held: string[]; up: string[]; noId?: number; noLine?: string[] } | null {
  const held = printsOf(report, HELD_PRINTS), up = printsOf(report, UP_PRINTS), nl = printsOf(report, NOLINE_PRINTS);
  const n = report.split("\n").find((l) => l.startsWith(HELD_NO_ID))?.slice(HELD_NO_ID.length);
  return held && up ? { held, up, ...(n !== undefined && /^\d+$/.test(n) ? { noId: Number(n) } : {}), ...(nl ? { noLine: nl } : {}) } : null;
}
// The rows up only through a word list that are new: not among the known digests (the approved dry run's and
// the last upload's). They hold the upload only when they jump against the reference (the newer of the two),
// in isJump's shape: at least 5 new, and at least as many as the reference had.
export function newRows(prints: string[], known: string[]): number {
  const k = new Set(known);
  return new Set(prints.filter((x) => !k.has(x))).size;
}
export function gate(c: Counts, base: number, prints: string[], known: string[], ref: number): "ok" | "jump" | "vocab" | "empty" {
  if (c.rowsIn === 0 || c.up === 0) return "empty";
  if (isJump(leftOf(c), base)) return "jump";
  return isJump(ref + newRows(prints, known), ref) ? "vocab" : "ok";
}

// Cain 0.29.1 (Dane, Dec 11, "Yes, keep it"): his approval binds to his filter (private terms, settings, the exporter's
// word lists), not to the exporter's code, which reaches the Pi only through outside review and his Ship tap. A new
// exporter may rest on the approval of the last upload when only its code moved: the same filter, the same added
// terms, his enabled file as it stood, the last upload's commit still there, that upload's row digests and held row
// digests at hand, and the last upload still a carry source (noCarry: a change to his enabled file, the filter or the
// added terms since it was made ends that for good, even once the old value is back).
export interface LastUp { owner: string; added: string; left: number; up: number; prints?: string[]; filter?: string; enabled?: string; held?: string[]; noCarry?: boolean }
export function mayCarry(last: LastUp | undefined, now: { enabled: string; filter: string; added: string; owner: string }, gone: boolean): boolean {
  return !!last && !gone && !last.noCarry && now.enabled !== "" && last.enabled === now.enabled && !!last.filter && last.filter === now.filter
    && last.added === now.added && last.owner !== now.owner && !!last.prints;
}
// Whether the new exporter's check, on the live inputs, may go up under the carried approval: every row the last upload
// held back is still held back or gone (by its stable digest, so a one-for-one swap, one held row let up and a new one
// held, never passes on its counts), the gate against the last upload (no jump in rows left out, no jump in new rows up
// only through a word list, not empty), and rows up growing no faster than rows in. Null when it holds; otherwise why not.
export function carryHolds(c: Counts, prints: string[], last: LastUp, rows: { held: string[]; up: string[] } | null): string | null {
  if (!last.held) return "the last upload kept no held row digests";
  if (!rows) return "the new check gave no held row digests";
  const up = new Set(rows.up), out = last.held.filter((x) => up.has(x)).length;
  if (out) return `${out} row${out === 1 ? "" : "s"} the last upload held back would go up`;
  const g = gate(c, last.left, prints, last.prints ?? [], (last.prints ?? []).length);
  if (g === "empty") return "the list is empty";
  if (g === "jump") return `rows left out jumped: ${leftOf(c)} against ${last.left}`;
  if (g === "vocab") return "many new rows up only through a word list";
  const before = last.left + last.up;
  if (c.up - last.up > Math.max(0, c.rowsIn - before)) return `${c.up} up against ${last.up}, with ${c.rowsIn} rows in against ${before}`;
  return null;
}
// Review round 2: the baseline, the rows held back by the upload that followed the owner's own approval of a dry run
// (id, the enabled id), kept until he approves another; noId when any of them had no stable id, or the report didn't
// say. Every upload under a carry is refused (null when it may go) when a row about to go up is one of them, or when
// the baseline, its stable ids or the check's row digests are missing.
// 0.35.8 review round 1, point 7: cut, the rows whose approval record SAID_MAX later words pushed out; gone, the rows
// whose words went when they left the open list. Kept so a refusal can say why (whyRefused).
export interface Base { id: string; held?: string[]; noId: boolean; texts?: Record<string, Said[]>; out?: Texts; cut?: string[]; gone?: string[] }
// Cain 0.35.7: what he held back is a row's words, not its number. texts keeps, per baseline row, every digest of its
// words (feed/main.ts rowTexts) it was held back with: at his approval, and at each later check that still held it
// (noteHeld). out keeps the baseline rows the last upload sent up, with the words they went up with (noteUp).
// A baseline row may go up when it is on his site already with these very words; and, under a carry that has
// uploaded before (proven: the same exporter, filter and added terms), with words never held: the record changed,
// not the code, and the exporter judges them as it does a new row's. So a new exporter's first upload lets up no
// baseline row that isn't up already, reworded or not. Words held before, a row with no words kept, or none
// readable now, are refused as before: no exporter lets up what was held, at once or later.
// Review round 1, point 1: each digest says how it was kept ("approval": at the upload that followed his approval;
// "held": a later check). Only a row whose first digest was kept at his approval may go up for new words: one whose
// words were first read later (every baseline from before 0.35.7) is refused, since the words it was held back with at
// his approval were never seen. Point 8: at most SAID_MAX digests a row, the newest; the oldest dropped first, so a
// row that loses its approval digest that way is refused from then on.
export type Texts = Record<string, string>;
export interface Said { d: string; how: "approval" | "held" }
export const SAID_MAX = 32;
const digestOf = (x: Said | string) => (typeof x === "string" ? x : x?.d);
const mayGoUp = (base: Base, now: Texts, x: string, proven: boolean) => {
  if (!now[x]) return false;
  if (base.out?.[x] === now[x]) return true;
  const t = base.texts?.[x];
  return proven && Array.isArray(t) && t.length > 0 && typeof t[0] === "object" && t[0]?.how === "approval" && !t.some((y) => digestOf(y) === now[x]);
};
export function baseRefuses(base: Base | undefined, rows: { held: string[]; up: string[] } | null, now: Texts = {}, proven = false): string | null {
  if (!base?.held) return "no held row digests from the last approved upload";
  if (base.noId) return "a row the last approved upload held back has no stable id";
  if (!rows) return "the new check gave no row digests";
  const b = new Set(base.held), out = rows.up.filter((x) => b.has(x) && !mayGoUp(base, now, x, proven)).length;
  return out ? `${out} row${out === 1 ? "" : "s"} the last approved upload held back would go up` : null;
}
// `open`: the open rows' digests in the record now; a row no longer there loses its words (point 8). Null: none dropped.
export function noteHeld(base: Base | undefined, rows: { held: string[] } | null, now: Texts, how: Said["how"] = "held", open: Set<string> | null = null): void {
  if (!base?.held || !rows) return;
  const b = new Set(base.held);
  for (const x of rows.held) {
    if (!b.has(x) || !now[x]) continue;
    const t = base.texts?.[x] ?? [];
    if (t.some((y) => digestOf(y) === now[x])) continue;
    const all = [...t, { d: now[x], how }];
    if (all.length > SAID_MAX && all.slice(0, all.length - SAID_MAX).some((y) => typeof y === "object" && y?.how === "approval")) base.cut = [...new Set([...(base.cut ?? []), x])];
    (base.texts ??= {})[x] = all.slice(-SAID_MAX);
  }
  if (open && base.texts) for (const x of Object.keys(base.texts)) if (!open.has(x)) { delete base.texts[x]; base.gone = [...new Set([...(base.gone ?? []), x])]; }
}
// Point 7: why each baseline row about to go up is refused, in words he can act on (no row's text), each cause once.
export function whyRefused(base: Base | undefined, rows: { up: string[] } | null, now: Texts = {}, proven = false): string[] {
  if (!base?.held || base.noId || !rows) return [];
  const b = new Set(base.held), out = new Set<string>();
  for (const x of rows.up) {
    if (!b.has(x) || mayGoUp(base, now, x, proven)) continue;
    const t = base.texts?.[x], first = Array.isArray(t) && typeof t[0] === "object" ? t[0] : undefined;
    out.add(!now[x] ? "a row's words can't be read now"
      : t?.some((y) => digestOf(y) === now[x]) ? "a row's words now are words held back before"
      : !proven ? "a new exporter's first upload lets up no row held back at his approval"
      : base.gone?.includes(x) ? "a row held back at his approval left the open list and reopened, so its words at his approval are gone"
      : base.cut?.includes(x) ? `a row held back at his approval was reworded more than ${SAID_MAX} times, which pushed out its record of his approval`
      : first?.how === "approval" ? "a row held back at his approval would go up"
      : "a row held back at his approval has no record of its words then (kept before 0.35.7)");
  }
  return [...out];
}
export function noteUp(base: Base | undefined, rows: { up: string[] } | null, now: Texts): void {
  if (!base?.held) return;
  const up = new Set(rows?.up ?? []);
  base.out = Object.fromEntries(base.held.filter((x) => up.has(x) && now[x]).map((x) => [x, now[x]]));
}
// Cain 0.35.7: the dry run his Turn it on card is for (the link's /feed-dry): the newest passing one made under this
// filter since the last upload, with its six card numbers (rows in, private term, word, up, vocabulary, allow list); a
// dry run from before 0.35.7 kept none, so they are read from its notice as it was raised. No numbers, no card.
// 0.35.8 review round 1, point 5: the notice's third count is word and other together, so it goes in as other (word 0).
export const dryNumbers = (cause: string | undefined, id: string): number[] | undefined =>
  new RegExp(`^${id}( \\d{1,9}){6}( again)?$`).test(cause ?? "") ? cause!.split(" ").slice(1, 7).map(Number).map((x, i) => (i === 2 ? 0 : x)) : undefined;
// Round 2, point 1: none when any newer dry run exists, under any filter, failed or not.
export function standingDry<T extends { owner: string; pass: boolean; prints?: string[]; at: number }>(dry: Record<string, T>, owner: string, since: number): [string, T] | null {
  const xs = Object.entries(dry).filter(([k, x]) => /^[0-9a-f]{16}$/.test(k) && x.pass && !!x.prints && x.owner === owner && x.at > since);
  const top = xs.sort((a, b) => b[1].at - a[1].at)[0];
  return top && !Object.entries(dry).some(([k, x]) => k !== top[0] && x.at > top[1].at) ? top : null;
}
// Cain 0.35.7: a site that stays behind is put in front of Cain once, to write where he reads at every check-in (an
// item in his record), and once more when it clears. Told only after PAUSE_TELL, so a retry that heals says nothing;
// the caller keeps `told` only once the link took its line. Review round 1, point 6: a tick is "ok" (it uploaded, or
// nothing was due), "benign" (an explicit list: a setup wait, the failed dry run's backoff) or "paused" (anything else).
// 0.35.8 review round 1, point 1: benign means only that a single one doesn't start the clock. The first benign tick
// with no pause leaves a soft one; a second in a row makes it a pause from the first, and a pause advances to its tell on
// benign ticks as on paused ones, so a dry run that keeps failing, or setup that never finishes, is told. Point 2: an
// ok tick after a told pause says back once, with no pause: the caller clears it once the link took the line.
export const PAUSE_TELL = 30 * MIN;
export interface Pause { since: number; told?: boolean; soft?: boolean }
export const UP_OK = new Set(["uploaded", "up to date"]);
export const BENIGN = new Set(["the dry run failed; it runs again later"]);
export const tickKind = (why: string, setupWait: boolean): "ok" | "benign" | "paused" => (UP_OK.has(why) ? "ok" : setupWait || BENIGN.has(why) ? "benign" : "paused");
export function pauseStep(p: Pause | undefined, kind: "ok" | "benign" | "paused" | boolean, now: number): { pause?: Pause; say?: "paused" | "back" } {
  const k = kind === true ? "ok" : kind === false ? "paused" : kind;
  if (k === "ok") return p?.told ? { say: "back" } : {};
  if (k === "benign" && !p) return { pause: { since: now, soft: true } };
  const q: Pause = p && !(p.soft && k === "paused") ? { since: p.since, ...(p.told ? { told: true } : {}) } : { since: now };
  return { pause: q, ...(!q.told && now - q.since >= PAUSE_TELL ? { say: "paused" as const } : {}) };
}
// Cain 0.29.1, review round 1: a carry in force, checked on every use against the live inputs it was made under (the
// filter digest, the added terms digest, the enabled value) and the exporter it was made for. "end" ends it for good
// (and the last upload as a carry source); "other" is only another exporter (a fresh carry check may follow).
export interface Carry { enabled: string; owner: string; id: string; filter: string; added: string }
export function carryStands(cr: Carry, now: { enabled: string; filter: string; added: string; owner: string }): "ok" | "end" | "other" {
  if (now.enabled === "" || cr.enabled !== now.enabled || cr.filter !== now.filter || cr.added !== now.added) return "end";
  return cr.owner === now.owner ? "ok" : "other";
}
// Whether a tick's live inputs end the last upload as a carry source for good: his enabled file empty, unreadable or
// another value than it recorded, or the filter or added terms moved since. Never for an upload from before 0.29.1
// (it recorded none of them, and mayCarry refuses it anyway).
export function endsCarry(last: LastUp | undefined, now: { enabled: string; filter: string; added: string }): boolean {
  if (!last || last.noCarry || last.enabled === undefined) return false;
  return now.enabled === "" || now.enabled !== last.enabled || last.filter !== now.filter || last.added !== now.added;
}

// The notice groups of the feed's alarms (notice.sh's group_of), and the ones a good upload clears together
// ("notice.sh clear surface"). The lock failure has its own group (Cain 0.24.0).
export const GROUPS: Record<string, string> = {
  "surface-off": "surfaceoff", "surface-dropped": "surfacedrop", "surface-empty": "surfaceempty", "surface-rotation": "surfacerot",
  "surface-lock": "surfacelock", "surface-stale": "surfacestale", "surface-setup": "surfacesetup", "surface-ready": "surfaceready",
  "surface-dryrun": "surfacedry", "surface-stopped": "surfacewd",
};
// The pause for a new filter is among them: an upload goes through only once no pause stands, and one that comes back
// in the same words is then told again.
export const FAILURES = ["surface-off", "surface-dropped", "surface-empty", "surface-rotation", "surface-lock", "surface-dryrun"];
// At most one dry run ask a day because of the word-list gate.
export const ASK_GAP = DAY;

// Whether a diff between the last uploaded commit and the tip touches what the exporter reads.
export const touches = (names: string[]) => names.some((n) => WATCHED.some((r) => r.test(n)));

// The mirror's cadence (point 15): ls-remote every minute, 5 minutes after an error.
export const nextLook = (now: number, ok: boolean) => now + (ok ? MIN : 5 * MIN);
// A failed dry run is tried again on the next relevant change, or after 1, 2, 4 ... hours (at most a day).
export const dryBackoff = (n: number) => Math.min(HOUR * 2 ** Math.max(0, n - 1), DAY);
// Cain 0.27.1: a failed run copy or upload (the network, the site) retries after 5, 10, 20, 40 minutes, then hourly.
export const retryBackoff = (n: number) => Math.min(5 * MIN * 2 ** Math.max(0, n - 1), HOUR);
// Cain 0.27.1: the exporter's own refusal of the check (surface/export EXIT_DRY_REFUSED), and only
// that, waits for the record's next change; any other failed check (exit 1 from a crash, no result, no approval at
// exit 0) is the machine and retries.
export const EXIT_REFUSED = 5;
// A failed check's surface-off notice: its text says what happens next, and its dedup key (what raise compares)
// is the outcome alone (review round 1 of 0.27.1): REFUSED for the exporter's refusal, RETRYING for every failure of
// the machine (a crashed or timed-out check, one with no approval, a failed run copy, a failed upload), never a tip,
// a policy key, an exit code or counts. So one refusal episode is one notice however many commits or live-row
// changes it stands through, one outage of alternating failures is one notice, and a change of outcome (retrying to
// refused, or back) is told again. A key saved by an older version is not adopted: at most one more notice after the
// install.
export const REFUSED = "refused", RETRYING = "retrying";
export const SOON = "it retries soon";
export function checkNotice(code: number, counts: Counts | null, refused: boolean) {
  return {
    cause: `the check failed (exit ${code})${counts ? `, ${counts.rowsIn} rows in, ${counts.up} up` : ""}; ${refused ? "it waits for the next change to your list" : SOON}`,
    same: refused ? REFUSED : RETRYING,
  };
}

// The rotation's state, kept in rotation.json (answers, times; never a token).
export interface Probe { at: number; answer: Answer; verdict: string }
export interface Rotation {
  a?: Probe;                                   // Phase A: the old key with the new tokens, "fresh"
  b?: { at: number; key: string; opts: string; b0: Probe; b1: Probe; pass: boolean };
  bSince?: number;                             // first Phase B attempt not yet passed
  bTried?: number;                             // the last attempt: at most one an hour
}
// Whether Phase B stands for uploads now (point 9): passed under 25 hours ago, for this key and options.
export const bStands = (r: Rotation, key: string, opts: string, now: number) =>
  !!r.b && r.b.pass && r.b.key === key && r.b.opts === opts && now - r.b.at < 25 * HOUR;
// Whether Phase B runs this tick: never passed (hourly), other key or options, or a day since.
export function bDue(r: Rotation, key: string, opts: string, now: number): boolean {
  if (!r.b || r.b.key !== key || r.b.opts !== opts) return true;
  return now - r.b.at >= (r.b.pass ? DAY : HOUR);
}

// The rotation alarms (points 5, 8): why surface-rotation stands now, or null.
export interface Setup { firstStart: number; optsOk: boolean; expires?: string; aPassed: boolean; bFailedSince?: number }
export function rotationAlarm(s: Setup, now: number): string | null {
  if (!s.optsOk && now - s.firstStart >= DAY) return "the feed's options are not set";
  if (!s.aPassed && now - s.firstStart >= DAY) return "the old key has not been checked live";
  if (s.bFailedSince !== undefined && now - s.bFailedSince >= DAY) return "the rotation is not proven";
  const exp = s.expires ? Date.parse(s.expires + "T00:00:00Z") : NaN;
  if (s.optsOk && now >= exp - 30 * DAY) return "the Access service token expires within 30 days";
  return null;
}

// --- what waits on his tap in Discord (Cain 0.27.0; the site's Needs you) --------------------------------

// The link's own records (/data/link/state.json and its second copy, root's; link/core.ts State), read
// only. Every message the link tracks whose buttons are up and that waits on his tap: Cain's asks and Ship
// cards (kind ask, ship: the question as posted, q.q), the specialist's cards (kind card with its card:
// that card's whole text, its title the first line), and the link's own cards that ask a tap (rotation,
// drill, retry, a drill page's Clear: no text kept, so the site shows the generic line). Its buttons are up
// when the link says so (buttons), it has no outcome (answered, expired, replaced) and its own expiry hasn't
// passed; one Discord no longer has (gone) is left out. Stop, Turn back on, the morning message and his plain
// replies wait on nothing and are never rows, nor is a specialist's card that offers no choice (asksChoice).
// Round 1 of review: the privacy rules run on the full text before any title is taken or anything cut.
// Round 2: they run here, in root's feed (feed/main.ts liveFilter, the exporter's own rules), never in the
// uploader: what the uploader is handed (filtered) is only each row's excerpt that passed, or null (the
// generic line), with its metadata. A text too long to check whole (past TEXT_MAX) is null.
// Cain 0.27.6: `notice` is the kind the link recorded for one of its own notices (its question's prefix). Here it only
// strips the row's text (the row goes to the uploader with none) and changes the waiting key (waitingKey). It never
// reaches the exporter: the exporter reads the kinds only from the link's records at their fixed path, through its own
// reader (export/lib.ts linkNotices), and shows a kind's fixed line (shared/v5.ts NOTICE_LINES) from that alone.
export interface WaitRow { message: string; text: string | null; posted: number; item: string | null; title?: "first-line"; notice?: NoticeKind }
export interface Waiting { dm: string; rows: WaitRow[] }
export const TEXT_MAX = 4000; // the exporter's MATCH_SPAN
const ASKS_TAP = /^(rotation|drill|drill-page|retry):/;
// Cain 0.27.5: a specialist's card waits on him only when it asks him to choose. Round 1 of review: decided from what
// the card is, never its wording alone. The specialist says what each card is when it posts or edits it (harness
// choices.card_role, read from what its buttons do: an Approve, a choice still open, an Undo, a used-up button), and
// the link keeps that per message beside its labels, rewriting or clearing both on every edit of its buttons
// (link/core.ts Shown.role). A receipt whose only buttons are its Undo and the toggle row (Stop, Turn back on), or a
// notice with only the toggle row, waits on nothing, nor does an answered card (its choice stored, the specialist's
// own state, tagged only on the edit that puts up the used-up "Stored: ..." button, and dropped only while every
// button but the toggle row is one). Any other role counts. Round 2 of review: a record with no readable role falls
// back on its labels only when the link that wrote it kept no roles (posted and last edited before 0.27.5, no roled
// mark), and then only on the exact labels tests/test_card_role.py proves from the specialist's own builders sit on a
// receipt alone (RECEIPT_ONLY_LABELS) or are the toggle row (TOGGLE_LABELS); a record this link posted or edited with
// no role counts. The "Undo all <n>" form (RECEIPT_PATTERNS) is read only on a card the specialist names a receipt.
// Only feed/main.ts waiting() calls waitingOf, so these rows leave only: the site's Needs you list and its "more"
// count (waiting_more), the dry run's count of what waits on his tap, the key that makes an upload due (waitingKey: a
// receipt coming or going no longer makes one due) with its live counter, and root's report of held texts. Cain's
// morning message, the specialist's digest waiting lines and keeper.sh waiting don't read it and are unchanged.
export const TOGGLE_LABELS: readonly string[] = ["Stop", "Turn back on"];
export const RECEIPT_ONLY_LABELS: readonly string[] = ["Undo", "Undo both", "Undo these"];
export const RECEIPT_PATTERNS: readonly RegExp[] = [/^Undo all \d+$/];
const STORED = "Stored: ";
const toggle = (l: string) => TOGGLE_LABELS.includes(l);
const receiptLabel = (l: string, named: boolean) => RECEIPT_ONLY_LABELS.includes(l) || (named && RECEIPT_PATTERNS.some((p) => p.test(l)));
export function asksChoice(labels: unknown, role?: unknown, roled?: unknown): boolean {
  if (role === "approval" || role === "question") return true;
  if (!Array.isArray(labels) || labels.length === 0 || !labels.every((l) => typeof l === "string")) return true;
  const ls = labels as string[];
  if (role === "answered") return !(ls.some((l) => l.startsWith(STORED)) && ls.every((l) => toggle(l) || l.startsWith(STORED)));
  if (role === "receipt") return !ls.every((l) => toggle(l) || receiptLabel(l, true));
  if (role === "notice") return !ls.every(toggle);
  if (roled === true) return true;            // written by a link that keeps roles, and none readable: counts
  return !ls.every((l) => toggle(l) || receiptLabel(l, false));   // a record from before roles: exact labels only
}
const SNOWFLAKE = /^[1-9]\d{14,21}$/;
const snowTime = (id: string) => Number((BigInt(id) >> 22n) + 1420070400000n);
const full = (t: unknown) => (typeof t === "string" && t.trim() && t.length <= TEXT_MAX ? t : null);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const absent = (v: unknown) => v === undefined || v === null;
// The kinds and outcomes the link writes (link/core.ts Kind, Shown.outcome).
const KINDS = new Set(["ask", "ship", "card", "morning", "legacy", "notice", "plain"]);
const OUTCOMES = new Set(["answered", "expired", "replaced"]);
// One message record of the link's (link/core.ts Shown), checked strictly against the shape the link writes:
// a record counts only when every field that decides whether it is open is present and valid. Every record:
// its id a Discord id, digest a string, until a time, kind one of the link's kinds, buttons true or false,
// outcome absent or one of the link's three, gone absent or true or false. A record that could still be open
// (kind ask, ship, card or notice, buttons up, no outcome, not gone) also needs what decides it and its row:
// item and question strings, posted a time the snapshot can carry (round 2 of review, point 3: one
// Date.toISOString writes as the exact ISO time the site checks), expires a time or null (present: the link
// always writes it), and for an ask or Ship card its question text (q.q, a string), for a card its card
// number (the link's Stop card, question "stop", carries none). An empty or incomplete record fails, null
// included where the link never writes one; one failing record makes its whole copy unusable (usableLink).
// Round 2 of review, point 4: messageProblem names the first field that fails ("" for the id or the record
// itself), so the status and the alarm can say which record it was; null when the record is fine.
const isoOk = (ms: number) => { const d = new Date(ms); return !Number.isNaN(d.getTime()) && isIsoTime(d.toISOString()); };
export function messageProblem(id: string, m: unknown): string | null {
  if (!SNOWFLAKE.test(id)) return "its id";
  if (!isObj(m)) return "the record";
  if (typeof m.digest !== "string") return "digest";
  if (!num(m.until)) return "until";
  if (typeof m.kind !== "string" || !KINDS.has(m.kind)) return "kind";
  if (typeof m.buttons !== "boolean") return "buttons";
  if (m.outcome !== undefined && !(typeof m.outcome === "string" && OUTCOMES.has(m.outcome))) return "outcome";
  if (m.gone !== undefined && typeof m.gone !== "boolean") return "gone";
  const candidate = ["ask", "ship", "card", "notice"].includes(m.kind) && m.buttons && m.outcome === undefined && m.gone !== true;
  if (!candidate) return null;
  if (typeof m.item !== "string") return "item";
  if (typeof m.question !== "string") return "question";
  if (!(typeof m.posted === "number" && Number.isSafeInteger(m.posted) && m.posted > 0 && isoOk(m.posted))) return "posted";
  if (!(m.expires === null || num(m.expires))) return "expires";
  if (m.kind === "ask" || m.kind === "ship") return isObj(m.q) && typeof m.q.q === "string" ? null : "q.q";
  if (m.kind === "card" && m.question !== "stop") return typeof m.card === "number" && Number.isSafeInteger(m.card) ? null : "card";
  return null;
}
export const messageOk = (id: string, m: unknown) => messageProblem(id, m) === null;
// A copy of the link's records the feed can use: an object with a messages object whose every record passes
// messageOk, cards an object or absent (the link's fresh state may have none), a dm absent (null too, as
// forget() leaves it) or a Discord id, and a saveGen absent or a count. Anything else is unusable, never read
// as an empty list, and a copy with one failing record is unusable whole (its other copy is then used, and
// with neither usable nothing new goes up for the live list). linkProblem says why (point 4: the first
// failing message's id and field), null when the copy is usable.
export interface LinkCopy { dm?: string | null; saveGen?: number; cards?: Record<string, unknown> | null; messages: Record<string, unknown> }
export function linkProblem(v: unknown): string | null {
  if (!isObj(v)) return "not an object";
  if (!isObj(v.messages)) return "no messages";
  if (!absent(v.cards) && !isObj(v.cards)) return "cards";
  if (!absent(v.dm) && !(typeof v.dm === "string" && SNOWFLAKE.test(v.dm))) return "dm";
  if (!(v.saveGen === undefined || (typeof v.saveGen === "number" && Number.isSafeInteger(v.saveGen) && v.saveGen >= 0))) return "saveGen";
  for (const [id, m] of Object.entries(v.messages)) {
    const f = messageProblem(id, m);
    if (f !== null) return `message ${SNOWFLAKE.test(id) ? id : JSON.stringify(id.slice(0, 40))}: ${f}`;
  }
  return null;
}
export function usableLink(v: unknown): v is LinkCopy { return linkProblem(v) === null; }
// The open rows of a usable copy (usableLink), with the DM to link them under: the copy's own, else the one
// last seen (`dmSeen`). Null only when no DM is known yet (nothing to send; the snapshot stays version 4).
// Fix round of 0.27.6: what Needs you lists is one test, listedInNeedsYou (surface/shared/v5.ts), shared by this feed,
// the link's sweep (link/core.ts noticeOver) and the exporter's reader of the link's records (export/lib.ts linkNotices).
export function waitingOf(state: unknown, now: number, dmSeen?: string): Waiting | null {
  if (!usableLink(state)) return null;
  const dm = typeof state.dm === "string" ? state.dm : dmSeen;
  if (!dm || !SNOWFLAKE.test(dm)) return null;
  const cards = (isObj(state.cards) ? state.cards : {}) as Record<string, { text?: unknown }>;
  const rows: WaitRow[] = [];
  for (const [id, raw] of Object.entries(state.messages)) {
    if (!SNOWFLAKE.test(id) || !isObj(raw)) continue;
    const m = raw as { kind?: unknown; buttons?: unknown; outcome?: unknown; expires?: unknown; gone?: unknown; question?: unknown;
      q?: { q?: unknown }; card?: unknown; item?: unknown; posted?: unknown; labels?: unknown; role?: unknown; roled?: unknown };
    if (!listedInNeedsYou(m, now)) continue;
    let text: string | null, title: "first-line" | undefined, notice: NoticeKind | undefined;
    if (m.kind === "ask" || m.kind === "ship") text = full(isObj(m.q) ? m.q.q : undefined);
    else if (m.kind === "card" && typeof m.card === "number" && m.question !== "stop") {
      if (!asksChoice(m.labels, m.role, m.roled)) continue;
      text = full(cards[String(m.card)]?.text); title = "first-line"; }
    else if (m.kind === "notice" && typeof m.question === "string" && ASKS_TAP.test(m.question)) {
      text = null; notice = ASKS_TAP.exec(m.question)![1] as NoticeKind; }
    else continue;
    const item = typeof m.item === "string" && /^[A-Za-z]{1,3}\d+$/.test(m.item) ? m.item.toUpperCase() : null;
    const posted = typeof m.posted === "number" && Number.isSafeInteger(m.posted) && m.posted > 0 ? m.posted : snowTime(id);
    rows.push({ message: id, text, posted, item, ...(title ? { title } : {}), ...(notice ? { notice } : {}) });
  }
  rows.sort((a, b) => b.posted - a.posted || (a.message < b.message ? -1 : 1));
  return { dm, rows };
}
// The link's state as it reads it: each copy checked strictly and whole (usableLink) first, then, of the usable ones
// (the second written first), the one with the higher saveGen. Texts in, so this stays pure. `state` is null when
// neither copy is usable (missing, unparsable, or the wrong shape), which never stands for "no rows"; `why` then
// names each copy's problem. Round 2 of review, point 2: `gen` is the chosen copy's saveGen (0 when it has none),
// so the feed can refuse a copy older than one it already used, and `older` says the other copy was set aside
// though it looked newer (its saveGen higher, or unreadable), with why.
// Cain 0.28.2: root's copy of the link's records for the uploader (export/link-records.ts LINK_RECORDS), made from the
// copy this feed chose (linkRead). Fix round 1: a closed projection (shared/v5.ts RECORDS_COPY_FORMAT), computed here:
// per record Needs you lists now (listedInNeedsYou, at root's clock), only its message id, its kind from the fixed list
// (COPY_KINDS) and that it is open. Never its question, its buttons' labels or any other field: the kind is worked out
// here from what the link recorded (recordsKind), so nothing of a record's words is copied.
export const RECORDS_COPY = "link-records.json";
export type CopyKind = NoticeKind | HeldKind;
export function recordsKind(m: Record<string, unknown>): CopyKind | null {
  if (m.kind === "notice") return typeof m.question === "string" ? (ASKS_TAP.exec(m.question)?.[1] as NoticeKind | undefined) ?? null : null;
  // The calendar specialist's card: one the link posted for it, by its card number (link/core.ts writerOf). The Stop
  // card and any other card kind give none, so a held row of theirs keeps the generic line.
  if (m.kind === "card") return typeof m.card === "number" && Number.isSafeInteger(m.card) && m.question !== "stop" ? "calendar" : null;
  if (m.kind === "ask") return "ask";
  if (m.kind === "ship") return "ship";
  return null;
}
export function recordsProjection(state: LinkCopy, now: number): Record<string, { kind: CopyKind; open: true }> {
  const out: Record<string, { kind: CopyKind; open: true }> = {};
  for (const [id, m] of Object.entries(state.messages)) {
    if (!SNOWFLAKE.test(id) || !isObj(m) || !listedInNeedsYou(m, now)) continue;
    const kind = recordsKind(m as Record<string, unknown>);
    if (kind !== null && COPY_KINDS.has(kind)) out[id] = { kind, open: true };
  }
  return out;
}
// The file itself: bound to the waiting file of the same run by `run` (shared/v5.ts isRunId), which the reader checks.
export function recordsCopy(state: LinkCopy, dm: string, now: number, run: string): string {
  return JSON.stringify({ format: RECORDS_COPY_FORMAT, run, dm, messages: recordsProjection(state, now) });
}
export interface LinkRead { state: LinkCopy | null; gen: number; why: string | null; older: string | null }
export function linkRead(a: string | null, b: string | null): LinkRead {
  const parse = (t: string | null, name: string) => {
    if (t === null) return { v: null, why: `${name}: missing or unreadable`, gen: null };
    let v: unknown;
    try { v = JSON.parse(t); } catch { return { v: null, why: `${name}: not JSON`, gen: null }; }
    const g = isObj(v) && typeof v.saveGen === "number" && Number.isSafeInteger(v.saveGen) ? v.saveGen : isObj(v) && v.saveGen === undefined ? 0 : null;
    const p = linkProblem(v);
    return p === null ? { v: v as LinkCopy, why: null, gen: g ?? 0 } : { v: null, why: `${name}: ${p}`, gen: g };
  };
  const x = parse(a, "state.json"), y = parse(b, "state.json.2");
  if (!x.v && !y.v) return { state: null, gen: 0, why: `${x.why}; ${y.why}`, older: null };
  const [use, other] = !x.v ? [y, x] : !y.v ? [x, y] : (y.gen ?? 0) > (x.gen ?? 0) ? [y, x] : [x, y];
  const older = !other.v && !/: missing or unreadable$/.test(other.why ?? "") && (other.gen === null || other.gen > (use.gen ?? 0)) ? other.why : null;
  return { state: use.v, gen: use.gen ?? 0, why: null, older };
}
export const linkState = (a: string | null, b: string | null): unknown => linkRead(a, b).state;
// How long the link's records may stay unusable before the feed raises it (meanwhile nothing goes up, so the
// site keeps what it last showed; no rows are kept or republished).
export const LINK_GRACE = 10 * MIN;
export const LINK_UNREADABLE = "the link's records can't be read, so your site keeps the questions it last showed";
// Round 2 of review, point 2: the only usable copy is older than one the feed already used: held like an
// unreadable one until the link writes again.
export const LINK_BEHIND = "the link's only usable copy is older than one already used";
// What makes an upload due: a digest of the rows (message, the full text, item, title; never posted, which
// doesn't change), so an edit anywhere in a text counts, not only in what the site shows.
// Fix round 2 of 0.27.6: and `records`, what the exporter's reader of the link's records gives for them (lib.ts
// linkNoticesKey: why it refused them, or the open notices it read), so a copy repaired after a refusal changes the key
// and the next upload brings the fixed lines back.
export const waitingKey = (w: Waiting | null, records?: string) =>
  w ? createHash("sha256").update(JSON.stringify([w.dm, w.rows.map((r) => [r.message, r.text, r.item, r.title ?? null, ...(r.notice ? [r.notice] : [])]),
    ...(records !== undefined ? [records] : [])])).digest("hex") : "none";
// Cain 0.28.0: what lets him answer from the site (the link's /data/link/site.json, shared/v6.ts SiteFile) joins
// that key: its seq (which the link grows on every write) and a digest of its settled answers, enrolled devices
// and the enrollment waiting on his tap (review round 2), so a settled answer, a new device or a new enrollment
// uploads on the next tick, even under the same seq. With no site file the key is waitingKey's alone (the
// snapshot then goes with EMPTY_SITE); with no rows (no DM known) it stays "none", as nothing is sent.
// Cain 0.30.0: and a digest of the sealed talk when there is one, so a new entry in the thread uploads at once.
export const siteKey = (s: SiteFile) =>
  `${s.seq}:${createHash("sha256").update(JSON.stringify([s.answers.map((a) => [a.nonce, a.state, a.why]), s.devices.map((d) => [d.id, d.label]),
    s.pending ? [s.pending.id, s.pending.code] : null, ...(s.talk ? [s.talk] : [])])).digest("hex").slice(0, 16)}`;
// Review round 2: what goes as the waiting file's `site` field when the link's site file is missing or malformed
// (or no policy could be made): no offers, no answers, no devices, nothing pending. The snapshot stays version 6
// whenever rows go up, never falling back to version 5: once a version 6 is stored, the Worker refuses an older
// version at the same record revision (DOWNGRADE_V6) until the next record commit, so a fallback would hold
// every live change until then. The site shows every row as a link to Discord meanwhile.
export const EMPTY_SITE: Readonly<SiteFile> = Object.freeze({ v: 1, seq: 0, offers: {}, answers: [], devices: [], pending: null, talk: null });
export const liveKey = (w: Waiting | null, s: SiteFile | null, records?: string) =>
  !w ? "none" : s ? createHash("sha256").update(`${waitingKey(w, records)}\0${siteKey(s)}`).digest("hex") : waitingKey(w, records);
// The overdue promises for his site, from the record keeper's own status (/data/record-holds.json, its `overdue`,
// worked out by record/core.ts and never again here): the item each is on and its days late. Its words, party and
// area stay on the Pi. Null when it isn't a current count: an unreadable status, an error in place of a count, one
// the keeper marked stale, one older than LATE_MAX_AGE (the keeper works it out every round), one dated more than
// LATE_SKEW ahead of this clock, or an item that isn't a code as the keeper takes one. Never a zero. Null too when
// the keeper has never seen a promise recorded: its `commitments.next` (record/core.ts, the next K id, 1 in an empty
// store and stepped by every commitment made, never lowered) is missing or 1. A lifetime marker, not the count held,
// so a store whose promises were all cleared still counts zero late. Nothing written down is not nothing late, and
// the site says it can't tell.
export const LATE_MAX_AGE = HOUR, LATE_SKEW = 5 * MIN;
// record/core.ts's ITEM, held the same by a test; not imported, since the signer (side.ts) loads this file.
export const LATE_ITEM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
export interface Late { item: string; days: number }
// What the exporter reads them from (surface/README.md, version 8): a file of their own, the count with the list.
export const overdueFile = (list: Late[] | null) => JSON.stringify(list && { count: list.length, list });
export function lateOf(status: string | null, now: number): Late[] | null {
  let o: any, held: unknown;
  try { const j = JSON.parse(status ?? ""); o = j.overdue; held = j.commitments?.next; } catch { return null; }
  if (!isCount(held) || held <= 1) return null;
  if (!o || typeof o !== "object" || o.error || o.stale || !isIsoTime(o.at)) return null;
  const age = now - Date.parse(o.at);
  if (age > LATE_MAX_AGE || age < -LATE_SKEW) return null;
  if (!Array.isArray(o.list) || o.list.length !== o.count) return null;
  const list = o.list.map((c: any) => ({ item: c?.item, days: c?.days }));
  return list.every((c: any) => typeof c.item === "string" && LATE_ITEM.test(c.item) && isCount(c.days) && c.days > 0) ? list : null;
}
// The live number the snapshot carries (shared/v5.ts): seconds since the epoch when the rows last changed,
// and always above the last one used, so the Worker takes the newer rows at the same record revision.
export const nextLive = (last: number | undefined, now: number) => Math.max((last ?? 0) + 1, Math.floor(now / 1000));
// Round 1 of review: an upload the Worker refused (409), named in the alarm: a version 4 at a version 5's own
// revision (a rollback), or another conflict at the stored snapshot's revision. Null for any other failure.
// Round 2: read from the exporter's fixed lines on stderr (shared/v5.ts REFUSED_DOWNGRADE, REFUSED_409),
// which side.ts hands back whole (its last 8000 characters).
export const REFUSED_NAMED = "the Worker refused it: an older snapshot version can't replace the version 5 one at the same record revision";
export function refusalOf(err: string): string | null {
  const lines = err.split("\n").map((l) => l.trim());
  if (lines.includes(REFUSED_DOWNGRADE)) return REFUSED_NAMED;
  const other = lines.find((l) => l.startsWith(REFUSED_409));
  return other !== undefined ? `the Worker refused it as a conflict: ${other.slice(REFUSED_409.length)}` : null;
}
