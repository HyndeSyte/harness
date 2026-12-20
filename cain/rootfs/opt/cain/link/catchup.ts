// The changes waiting to ship, and their catch-ups (Cain 0.32.0). A change waits mostly behind landings, not on
// his tap: each landing leaves every other waiting change behind main, needing a catch-up (RELEASING.md Build
// step 10). So: a landing tells Cain to catch up every waiting change at once, up to CATCHUPS_AT_ONCE side by
// side, each start and end kept; a change at its review round cap lands before one it clashes with (read with
// git, before any landing), whose card waits meanwhile; and each change's times are kept in the link's own file
// (root's, 0600, appended and synced), so they outlast restarts. What his Ship tap approves doesn't change.
import { closeSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { syncFolder } from "./auth";
import { mergeFileResult, PINNED, PINNED_ENV, remote, versionLine, type MergeDeps } from "./merge";
import { countedRounds, type Rounds } from "../review/rounds";
import { effectiveCap, type Grants } from "../review/grants";

export const CATCHUPS_AT_ONCE = 3;
export const CATCHUP_LOST_MS = 2 * 3_600_000;   // a start with no end this long counts as lost: it holds no slot
export const EVENTS = ["ready", "card", "tapped", "start", "end", "landed", "installed", "held", "drop", "main", "checked", "unready"] as const;
export type Event = typeof EVENTS[number];
export type Line = { at: string; event: Event; pr: string; head?: string; branch?: string; result?: "ok" | "failed"; why?: string;
  run?: string; target?: string; behind?: boolean;   // review round 1, point 6: a catch-up's id, the main it targets, and main moving during it
  unverified?: boolean };                             // review round 2, point 4: an ok end whose main couldn't be read (a later "checked" line settles it)
export type Clash = { a: string; b: string; paths: string[] };
const PULL = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)$/;
// Review round 2, point 4: one key per pull request, whatever the case of its owner and repository.
export const canon = (pr: string) => { const m = PULL.exec(pr); return m ? `https://github.com/${m[1].toLowerCase()}/${m[2].toLowerCase()}/pull/${Number(m[3])}` : pr; };
const SHA = /^[0-9a-f]{40}$/;
const BRANCH = /^claude\/[A-Za-z0-9._-]+$/;
const HEADED = new Set<Event>(["ready", "card", "tapped", "start", "end", "landed", "installed"]);

// One change as its lines leave it. waiting: made ready or carded, and not landed, held or dropped since.
export type Change = { pr: string; head?: string; branch?: string; waiting: boolean; state?: "waiting" | "held" | "dropped" | "landed"; ready?: number; card?: number; tapped?: number;
  landed?: number; installed?: number; held?: number; run?: Run; caughtUp?: number; stale?: boolean; repair?: boolean; needsReady?: boolean;
  fresh?: number; runs?: Run[]; events?: { event: Event; at: number; why?: string }[] };
export type Run = { id?: string; target?: string; start: number; end?: number; result?: "ok" | "failed"; why?: string; behind?: boolean; unverified?: boolean };

// Kept as merge.ts landingLog keeps landings; a cut-off last line is cut away, and a line that doesn't read is
// skipped: these are times, and one bad line never hides the rest. Review round 1, point 4: compacted on write,
// so it never grows without end: the lines of a change that landed or was dropped more than KEEP_DAYS before the
// newest line are left out (with every older line saying main moved but the newest), the file rewritten whole
// and renamed into place.
export const KEEP_DAYS = 30;
// Review round 2, point 5: writes are whole. The compacted copy is written until every byte is (a write that makes no
// progress is refused), synced, and only then renamed into place; an append is one write, checked, and cut back if short.
// write: writeSync, or the tests' own.
export function changeLog(path: string, sync: (dir: string) => void = syncFolder, write: (fd: number, b: Buffer, off: number, len: number) => number = writeSync) {
  const parse = (text: string): Line[] => {
    const out: Line[] = [];
    const lines = text.split("\n");
    lines.pop();
    for (const s of lines) {
      try { const x = JSON.parse(s); if (EVENTS.includes(x?.event) && typeof x.pr === "string" && !Number.isNaN(Date.parse(x.at))) out.push(x); }
      catch { /* skipped */ }
    }
    return out;
  };
  return {
    add(...ls: Line[]): void {
      let made = false, text = "";
      try {
        text = statSync(path).size > 0 ? readFileSync(path, "utf8") : "";
        if (text && !text.endsWith("\n")) { text = text.slice(0, text.lastIndexOf("\n") + 1); truncateSync(path, Buffer.byteLength(text)); }
      } catch (e: any) { if (e?.code === "ENOENT") made = true; else throw e; }
      const kept = compact(parse(text), Math.max(...ls.map((l) => Date.parse(l.at))));
      if (kept) {
        const tmp = `${path}.tmp`;
        const buf = Buffer.from([...kept, ...ls].map((l) => `${JSON.stringify(l)}\n`).join(""));
        const fd = openSync(tmp, "w", 0o600);
        try {
          for (let off = 0; off < buf.length;) {
            const n = write(fd, buf, off, buf.length - off);
            if (!(n > 0)) throw new Error("a write of the compacted record made no progress");
            off += n;
          }
          fsyncSync(fd);
        } catch (e) { closeSync(fd); rmSync(tmp, { force: true }); throw e; }
        closeSync(fd);
        renameSync(tmp, path);
        sync(dirname(path));
        return;
      }
      const buf = Buffer.from(ls.map((l) => `${JSON.stringify(l)}\n`).join(""));
      const size = Buffer.byteLength(text);
      const fd = openSync(path, "a", 0o600);
      try {
        const n = write(fd, buf, 0, buf.length);
        if (n !== buf.length) { truncateSync(path, size); throw new Error(`a write of ${buf.length} bytes wrote ${n}`); }
        fsyncSync(fd);
      } finally { closeSync(fd); }
      if (made) sync(dirname(path));
    },
    read(): Line[] {
      let text: string;
      try { text = readFileSync(path, "utf8"); } catch (e: any) { if (e?.code === "ENOENT") return []; throw e; }
      return parse(text);
    },
  };
}

// The lines to keep when some can go (null: nothing to leave out): a change that landed or was dropped, and has
// had no line since, more than KEEP_DAYS before now; every line saying main moved but the newest, past the same age.
function compact(lines: Line[], now: number): Line[] | null {
  const old = now - KEEP_DAYS * 86_400_000;
  const { changes } = changesOf(lines);
  const last = new Map<string, number>();
  for (const l of lines) if (l.event !== "main") last.set(l.pr, Math.max(last.get(l.pr) ?? 0, Date.parse(l.at)));
  const gone = new Set([...changes.values()].filter((c) => (c.state === "landed" || c.state === "dropped") && (last.get(c.pr) ?? now) < old).map((c) => c.pr));
  const mains = lines.filter((l) => l.event === "main");
  const newest = mains.reduce<Line | null>((a, l) => (!a || Date.parse(l.at) >= Date.parse(a.at) ? l : a), null);
  const kept = lines.filter((l) => (l.event === "main" ? l === newest || Date.parse(l.at) >= old : !gone.has(l.pr)));
  return kept.length < lines.length ? kept : null;
}

// Every change, and when main last moved, from the lines in order.
export function changesOf(lines: Line[]): { changes: Map<string, Change>; moved: number } {
  const changes = new Map<string, Change>();
  let moved = 0;
  for (const l of lines) {
    const t = Date.parse(l.at);
    if (l.event === "main") { moved = Math.max(moved, t); continue; }
    const key = canon(l.pr);
    const c = changes.get(key) ?? { pr: key, waiting: false, runs: [], events: [] };
    changes.set(key, c);
    // Review round 2, point 1: a head or branch is taken only from a line whose head GitHub vouched for (a command
    // checked it with the link's own read) or the link's own card, tap and landing; never a held or drop line.
    if (HEADED.has(l.event) && (l.event !== "end" || l.result === "ok")) { if (l.head) c.head = l.head; if (l.branch) c.branch = l.branch; }
    // Review round 1, point 9: ready and card keep the first time of each waiting period (a repeat doesn't move
    // it); fresh is the newest, for whether it is behind main.
    if (l.event === "ready" || l.event === "card") {
      if (!c.waiting) { c.ready = undefined; c.card = undefined; }   // a new waiting period starts afresh
      if (c[l.event] === undefined) c[l.event] = t;
      c.waiting = true; c.state = "waiting"; c.fresh = Math.max(c.fresh ?? 0, t);
      if (l.event === "ready") { c.repair = false; c.needsReady = false; }   // review round 2, points 3 and 7: a verified ready clears both
    }
    else if (l.event === "tapped" || l.event === "installed") c[l.event] = t;
    else if (l.event === "landed" || l.event === "held" || l.event === "drop") {
      c.waiting = false; c.state = l.event === "drop" ? "dropped" : l.event; if (l.event !== "drop") c[l.event] = t;
      if (c.run && !c.run.end) c.run.end = t;   // review round 2, point 8: the same run as in its history, never a copy
      c.events.push({ event: l.event, at: t, ...(l.why ? { why: l.why } : {}) });
    } else if (l.event === "start") {
      c.waiting = true; c.state = "waiting"; c.repair = false;   // an explicit start is a retry: it clears a manual repair
      c.run = { start: t, ...(l.run ? { id: l.run } : {}), ...(l.target ? { target: l.target } : {}) };
      c.runs.push(c.run);
    }
    else if (l.event === "end" && c.run && !c.run.end && (l.run ?? null) === (c.run.id ?? null)) {
      Object.assign(c.run, { end: t, result: l.result, ...(l.why ? { why: l.why } : {}), ...(l.behind ? { behind: true } : {}), ...(l.unverified ? { unverified: true } : {}) });
      // An ok end while main moved under it is still behind: offered again (review round 1, point 6).
      if (l.result === "ok" && (l.behind || l.unverified)) c.stale = true;
      else if (l.result === "ok") { c.caughtUp = t; c.stale = false; }
      // Review round 2, point 3: a failed catch-up waits on its merge by hand (and its review round): no catch-up is
      // suggested for it until a verified ready, or an explicit start, clears it.
      else if (l.result === "failed") c.repair = true;
    }
    // Review round 2, point 7: a capped change whose head moved without a catch-up still waits, needing a ready.
    else if (l.event === "unready" && c.waiting) c.needsReady = true;
    // Review round 2, point 4: a later read of main found it where that ok end's catch-up targeted: caught up after all.
    else if (l.event === "checked" && c.run?.unverified && c.run.end && (l.run ?? null) === (c.run.id ?? null)) {
      c.run.unverified = false; c.caughtUp = c.run.end; c.stale = false;
    }
  }
  return { changes, moved };
}

const running = (c: Change, now: number) => !!c.run && !c.run.end && now - c.run.start < CATCHUP_LOST_MS;
// Behind main as far as the lines tell: main moved since it was made ready and since its last catch-up.
const behind = (c: Change, moved: number) => c.waiting && !c.repair && (!!c.stale || moved > Math.max(c.fresh ?? c.ready ?? 0, c.caughtUp ?? 0, c.card ?? 0));

// The order they land in: a change at its round cap first, then the oldest ready. So for any clash the
// change that lands first is the earlier one here.
export function order(cs: Change[], atCap: (pr: string) => boolean | null): Change[] {
  const cap = new Map(cs.map((c) => [c.pr, atCap(c.pr) === true]));
  return [...cs].sort((x, y) => Number(cap.get(y.pr)) - Number(cap.get(x.pr)) || (x.ready ?? x.card ?? 0) - (y.ready ?? y.card ?? 0) || x.pr.localeCompare(y.pr));
}

// Which waiting changes clash: each pair's heads merged (git merge-tree), and every path left in conflict that
// isn't release bookkeeping (an App's CHANGELOG.md, or its config.yaml or Dockerfile that merges clean with its
// version line set aside). Review round 1, point 3: only heads of pull requests in repo are read, each fetched on
// its own, so one that can't be fetched (or a pair git can't merge) is named in unread and spoils nothing else.
// Point 8: d.git is a copy of its own (the link's clash.git, never the landing copy); the heads go under a ref
// namespace of this read's own, removed after it whatever happened; and signal, once its caller gives up, stops
// the git that runs and every one after it.
export type ClashRead = { found: Clash[]; unread: string[] };
export async function clashes(d: Pick<MergeDeps, "git" | "remote">, repo: string, heads: { pr: string; head: string }[], signal?: AbortSignal): Promise<ClashRead> {
  const ns = `refs/waiting/${randomBytes(6).toString("hex")}`;
  try { return await clashesIn(d, repo, heads, ns, signal); }
  finally {
    const refs = await d.git(["for-each-ref", "--format=%(refname)", `${ns}/`], { timeoutMs: 30_000 });
    for (const r of refs.code === 0 ? refs.out.split("\n").filter((x) => x.startsWith(`${ns}/`)) : []) await d.git(["update-ref", "-d", r], { timeoutMs: 30_000 });
  }
}
async function clashesIn(d: Pick<MergeDeps, "git" | "remote">, repo: string, heads: { pr: string; head: string }[], ns: string, signal?: AbortSignal): Promise<ClashRead> {
  const unread: string[] = [];
  const ours = (pr: string) => { const m = PULL.exec(pr); return !!m && `${m[1]}/${m[2]}`.toLowerCase() === repo.toLowerCase(); };
  const hs: { pr: string; head: string }[] = [];
  for (const h of heads) {
    if (signal?.aborted) return { found: [], unread: ["all of them (its caller gave up)"] };
    if (!SHA.test(h.head) || !ours(h.pr)) { unread.push(`${short(h.pr)} (not a head in ${repo})`); continue; }
    const f = await d.git(["-c", "fetch.fsckObjects=true", "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", d.remote?.(repo) ?? remote(repo),
      `+${h.head}:${ns}/${hs.length}`], { ssh: true, timeoutMs: 90_000, signal });
    if (f.code !== 0) { unread.push(`${short(h.pr)} (its head couldn't be fetched)`); continue; }
    hs.push(h);
  }
  const git = (args: string[]) => d.git([...PINNED, ...args], { env: PINNED_ENV, timeoutMs: 60_000, signal });
  const found: Clash[] = [];
  for (let i = 0; i < hs.length; i++) for (let j = i + 1; j < hs.length; j++) {
    if (signal?.aborted) return { found, unread: [...unread, "the rest (its caller gave up)"] };
    const m = await git(["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", hs[i].head, hs[j].head]);
    if (m.code !== 0 && m.code !== 1) { unread.push(`${short(hs[i].pr)} with ${short(hs[j].pr)} (git couldn't merge them)`); continue; }
    if (m.code === 0) continue;
    const paths: string[] = [];
    for (const p of m.out.split("\0").slice(1).filter(Boolean)) if (!(await bookkeeping(git, hs[i].head, hs[j].head, p))) paths.push(p);
    if (paths.length) found.push({ a: hs[i].pr, b: hs[j].pr, paths: [...new Set(paths)].sort() });
  }
  return { found, unread };
}
async function bookkeeping(git: (a: string[]) => Promise<{ code: number; out: string }>, a: string, b: string, path: string): Promise<boolean> {
  if (/^[^/]+\/CHANGELOG\.md$/.test(path)) return true;
  const kind = /^[^/]+\/config\.yaml$/.test(path) ? "config.yaml" : /^[^/]+\/Dockerfile$/.test(path) ? "Dockerfile" : null;
  if (!kind) return false;
  const base = (await git(["merge-base", a, b])).out.trim();
  if (!SHA.test(base)) return false;
  const texts: string[] = [];
  for (const c of [base, a, b]) {
    const r = await git(["cat-file", "blob", `${c}:${path}`]);
    const v = r.code === 0 ? versionLine(r.out, kind) : null;
    if (!v) return false;
    texts.push(v.holed);
  }
  const dir = mkdtempSync(join(tmpdir(), "waiting-"));
  try {
    const [pb, pa, pc] = ["base", "a", "b"].map((x) => join(dir, x));
    writeFileSync(pb, texts[0]); writeFileSync(pa, texts[1]); writeFileSync(pc, texts[2]);
    return mergeFileResult((await git(["merge-file", "-p", "-q", pa, pb, pc])).code) === "clean";
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// Review round 2, point 8: the clash reads' own copy doesn't grow without end. After a read, once it holds more than
// CLASH_KEEP_BYTES, it is pruned (git gc --prune=now: the read's refs are gone, so what it fetched goes); if that fails
// or leaves it over the size, it is removed whole and made again, empty (git init --bare in the same folder).
export const CLASH_KEEP_BYTES = 512 * 1024 * 1024;
export function sizeOf(dir: string): number {
  let n = 0;
  let names: string[];
  try { names = readdirSync(dir); } catch { return 0; }
  for (const x of names) {
    const p = join(dir, x);
    try { const st = lstatSync(p); n += st.isDirectory() ? sizeOf(p) : st.size; } catch { /* gone meanwhile */ }
  }
  return n;
}
export async function pruneClash(git: MergeDeps["git"], dir: string, limit = CLASH_KEEP_BYTES): Promise<"kept" | "pruned" | "removed"> {
  if (sizeOf(dir) <= limit) return "kept";
  const r = await git(["gc", "--prune=now", "--quiet"], { timeoutMs: 300_000 }).catch(() => ({ code: 1 }));
  if (r.code === 0 && sizeOf(dir) <= limit) return "pruned";
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  await git(["init", "--bare", "--quiet"], { timeoutMs: 30_000 }).catch(() => null);
  return "removed";
}

// Whether a pull request is at its review round cap: its group's rounds counted against the cap and his grants.
export function atCapOf(r: Rounds, g: Grants | null, base: number, pr: string): boolean {
  const n = PULL.exec(pr)?.[3];
  if (!n) return false;
  const keys = new Set([`pr-${n}`]);
  for (const [k, c] of Object.entries(r.changes)) if (c.pr && c.pr.toLowerCase() === pr.toLowerCase()) keys.add(k);
  return [...keys].some((k) => countedRounds(r, k).length > 0 && countedRounds(r, k).length >= effectiveCap(base, r, g, k));
}

const short = (pr: string) => `#${PULL.exec(pr)?.[3] ?? pr}`;
const clashWords = (c: Clash, first: string) => {
  const other = c.a === first ? c.b : c.a;
  return `${short(first)} and ${short(other)} both change ${c.paths.slice(0, 3).join(", ")}${c.paths.length > 3 ? " and more" : ""}: ${short(first)} lands first, and ${short(other)}'s catch-up after it is resolved by hand, so it needs a fix-only review round before its card`;
};

export interface WaitingDeps {
  log: ReturnType<typeof changeLog>;
  now: () => number;
  atCap: (pr: string) => boolean | null;                         // null: the rounds can't be read (then not at its cap)
  clashes?: (heads: { pr: string; head: string }[], signal?: AbortSignal) => Promise<ClashRead>;
  note?: (line: string) => void;                                  // the link's log
  tell?: (line: string) => void;                                  // review round 2, point 6: a line to Cain (the link's notice path)
  // Review round 1, point 2: whether a change still waits. pull: the pull request as GitHub has it now (null: no answer).
  // Review round 2, point 2: inMain: that head is in main on GitHub now (null: no answer). Landed is only that, or the
  // landed line written after the push succeeded; never the landings record, which is written before the push.
  inMain?: (head: string) => Promise<boolean | null>;
  pull?: (pr: string) => Promise<Pull | null>;
  repo?: string;                                                  // the one repository /change takes (SHIP_REPO)
  main?: () => Promise<string | null>;                            // main's sha on GitHub now (null: no answer)
  runId?: () => string;                                           // a new catch-up's id (the tests' own)
}
export type Pull = { head: string; state: "open" | "closed"; merged: boolean; branch?: string };

export class Waiting {
  constructor(private d: WaitingDeps) {}

  // Review round 1, point 2: nothing waits forever. A change the link sees landed (main has its head, review round 2, or GitHub
  // says it merged), closed, or whose pull request's head moved off the one recorded (and no catch-up of it runs)
  // waits no more: written so, once, and left out. A read that doesn't answer leaves it waiting.
  private async live(c: Change): Promise<boolean> {
    if (!c.waiting) return false;
    const at = new Date(this.d.now()).toISOString();
    const end = (l: Partial<Line>) => {
      try { this.d.log.add({ at, pr: c.pr, ...(c.head ? { head: c.head } : {}), ...l } as Line); }
      catch (e) { this.unkept(`that ${c.pr} no longer waits (${l.event === "landed" ? "landed" : l.why})`, e); }
      c.waiting = false;
      return false;
    };
    if (c.head && this.d.inMain && (await this.d.inMain(c.head).catch(() => null)) === true) return end({ event: "landed" });
    const p = this.d.pull ? await this.d.pull(c.pr).catch(() => null) : null;
    if (!p) return true;
    if (p.merged) return end({ event: "drop", why: "merged outside the link" });
    if (p.state === "closed") return end({ event: "drop", why: "closed" });
    if (c.head && p.head !== c.head && !running(c, this.d.now())) {
      // Review round 2, point 7: a change at its round cap stays protected: it is marked as needing a ready (once) and still
      // counts in the gate, its clash read with GitHub's head now; any other change waits no more.
      if (this.d.atCap(c.pr) !== true) return end({ event: "drop", why: "its head moved" });
      if (!c.needsReady) {
        try { this.d.log.add({ at, event: "unready", pr: c.pr, why: "its head moved without a catch-up" }); }
        catch (e) { this.d.note?.(`couldn't keep that ${c.pr} needs a ready: ${String(e).slice(0, 80)}`); }
        c.needsReady = true;
      }
      c.head = p.head;
    }
    return true;
  }
  private async alive(cs: Change[]): Promise<Change[]> {
    const out: Change[] = [];
    for (const c of cs) if (await this.live(c)) out.push(c);
    return out;
  }

  // Review round 2, point 4: an ok end kept while main couldn't be read is caught up only once a later read of main finds
  // it where that catch-up targeted, with no landing since it started: then a "checked" line says so. true: caught up.
  private async verify(c: Change, moved: number, mainNow?: string | null): Promise<boolean> {
    const r = c.run;
    if (!r?.unverified || !r.target || moved > r.start || !this.d.main) return false;
    const m = mainNow !== undefined ? mainNow : await this.d.main().catch(() => null);
    if (!m || m !== r.target) return false;
    this.d.log.add({ at: new Date(this.d.now()).toISOString(), event: "checked", pr: c.pr, ...(r.id ? { run: r.id } : {}) });
    r.unverified = false; c.caughtUp = r.end; c.stale = false;
    return true;
  }

  // A time kept by the link itself (card, tapped, landed, main): never stops what it times.
  track(event: Event, raw: string, extra: Partial<Line> = {}): void {
    const pr = canon(raw);
    try { this.d.log.add({ at: new Date(this.d.now()).toISOString(), event, pr, ...extra }); }
    catch (e) {
      // Review round 2, point 6: a drop (his Not now) or a hold the record can't keep is heard, not only logged; a time is logged.
      if (event === "drop" || event === "held") this.unkept(`that ${pr} ${event === "drop" ? `was dropped${extra.why ? ` (${extra.why})` : ""}` : "is held"}`, e);
      else this.d.note?.(`couldn't keep a ${event} time for ${pr}: ${String(e).slice(0, 80)}`);
    }
  }

  // Review round 2, point 6: a hold or a drop the record couldn't keep, logged and said to Cain in one line.
  private unkept(what: string, e: unknown): void {
    const why = String(e).slice(0, 80);
    this.d.note?.(`couldn't keep ${what}: ${why}`);
    this.d.tell?.(`The link couldn't keep ${what} in its record of waiting changes (${why}), so that record may still count it as waiting. Run keeper.sh change held or drop for it again once the Pi can write; nothing to tell him unless it repeats.`);
  }

  // Review round 2, point 2: landed only by its landed line (written once the push succeeded); one whose head main has
  // but whose line is missing is found by live() and written then.
  private state() {
    return changesOf(this.d.log.read());
  }

  // The clashes among these changes, and, when any of it couldn't be read, why (unchecked): the order then
  // isn't checked, never "no clash" in silence (review round 1, point 3).
  private async clashed(cs: Change[], signal?: AbortSignal): Promise<{ found: Clash[]; unchecked?: string }> {
    const heads = cs.filter((c) => c.head).map((c) => ({ pr: c.pr, head: c.head! }));
    if (heads.length < 2) return { found: [] };
    if (!this.d.clashes) return { found: [], unchecked: "the link has no key to read them with git" };
    let r: ClashRead;
    try { r = await this.d.clashes(heads, signal); }
    catch (e) { return { found: [], unchecked: `the read with git failed (${String(e).slice(0, 80)})` }; }
    if (!r.unread.length) return { found: r.found };
    const unchecked = `git couldn't read ${r.unread.join(", ")}`;
    this.d.note?.(`the landing order wasn't checked whole: ${unchecked}`);
    return { found: r.found, unchecked };
  }

  // Main moved: one line for Cain naming every waiting change to catch up now, in landing order, with
  // the clashes among them. null when nothing waits.
  // Review round 1, point 7: a landing that can't be kept is said back (failed), for the link to tell Cain as well as
  // log; it is counted landed once its head is read in main.
  async moved(raw: string, head: string): Promise<{ text: string | null; failed?: string }> {
    const landed = canon(raw);
    const at = new Date(this.d.now()).toISOString();
    let failed: string | undefined;
    try { this.d.log.add({ at, event: "landed", pr: landed, head }, { at, event: "main", pr: landed, head }); }
    catch (e) {
      failed = `The link couldn't keep that ${landed} landed and main moved in its record of waiting changes (${String(e).slice(0, 80)}): its times there are short a landing, and it is counted landed once the link reads its head in main. Nothing to tell him; log a Build item if it repeats.`;
      this.d.note?.(`couldn't keep the landing of ${landed}: ${String(e).slice(0, 80)}`);
    }
    const text = await this.movedText(landed);
    return { text, ...(failed ? { failed } : {}) };
  }
  private async movedText(landed: string): Promise<string | null> {
    const { changes } = this.state();
    const now = this.d.now();
    const all = await this.alive([...changes.values()].filter((c) => c.waiting && c.pr !== landed));
    // Review round 2, point 3: a change waiting on its merge by hand isn't caught up by a Build now; it is named apart.
    const repair = all.filter((c) => c.repair);
    const waiting = order(all.filter((c) => !c.repair), this.d.atCap);
    if (!waiting.length) return null;
    const { found, unchecked } = await this.clashed(waiting);
    const lines = waiting.map((c, i) => `${i + 1}. ${c.pr}${c.branch ? ` on ${c.branch}` : ""}${this.d.atCap(c.pr) ? " (at its review round cap)" : ""}${running(c, now) ? " (a catch-up already runs: let it end, then start it again)" : ""}${c.needsReady ? " (its head moved without a catch-up: run keeper.sh change ready with its head now before its card)" : ""}`);
    const rank = new Map(waiting.map((c, i) => [c.pr, i]));
    const said = (found.length ? ` Clashes found before landing: ${found.map((c) => clashWords(c, rank.get(c.a)! < rank.get(c.b)! ? c.a : c.b)).join("; ")}.` : "")
      + (unchecked ? ` The landing order was not checked whole (${unchecked}): they go in this order anyway.` : "")
      + (repair.length ? ` Not caught up now: ${repair.map((c) => c.pr).join(", ")} (its catch-up failed, so it waits on its merge by hand and a fix-only review round, then keeper.sh change ready).` : "");
    return `Main moved: ${landed} landed. Catch up every change still waiting now, side by side, not one after another: up to ${CATCHUPS_AT_ONCE} Builds at once, each exactly RELEASING.md Build step 10 on its own branch, in this order (it is also the order they land in): ${lines.join(" ")}.${said} Run keeper.sh change start --pr <its url> before each Build, and keeper.sh change end --pr <its url> --result ok --head <new head> (or --result failed --why "<why>") when its report comes; then show its card on its newest review.`;
  }

  // Before a Ship card: refused while a waiting change at its round cap clashes with this one and
  // hasn't landed (it must land first). Anything git can't read lets the card go, but never in silence:
  // unchecked says why the order wasn't checked (review round 1, point 3).
  // Review round 1, point 5: run again inside the landing itself, so the order holds at landing, not only at card
  // time. Two changes at their cap that clash: the one ready first lands first, and the later one is refused and
  // held (written here), since no round is left to review its catch-up by hand: it needs a new change.
  async gate(raw: string, head: string, signal?: AbortSignal): Promise<{ refuse?: string; unchecked?: string }> {
    const pr = canon(raw);
    const { changes } = this.state();
    const mine = this.d.atCap(pr) === true;
    const me = changes.get(pr);
    const firsts = await this.alive([...changes.values()].filter((c) => c.waiting && c.pr !== pr && c.head && this.d.atCap(c.pr) === true));
    if (!firsts.length) return {};
    const { found, unchecked } = await this.clashed([{ pr, head, waiting: true }, ...firsts], signal);
    const ready = (c?: Change) => c?.ready ?? c?.card ?? this.d.now();
    for (const hit of found.filter((c) => c.a === pr || c.b === pr)) {
      const first = hit.a === pr ? hit.b : hit.a;
      const paths = hit.paths.slice(0, 3).join(", ");
      if (!mine)
        return { refuse: `${first} must land first: it is at its review round cap and clashes with this change (both change ${paths}), so if this one landed first it could never catch up cleanly. Show ${first}'s card first; this one can go once it lands, or once it is held or dropped (keeper.sh change held|drop)` };
      const other = changes.get(first);
      if (ready(other) > ready(me) || (ready(other) === ready(me) && first > pr)) continue;   // this one was ready first: it goes first
      const why = `both at the review round cap, it clashes with ${short(first)}, ready first`;
      if (me?.state !== "held") {
        try { this.d.log.add({ at: new Date(this.d.now()).toISOString(), event: "held", pr, head, why }); }
        catch (e) { this.unkept(`that ${pr} is held (${why})`, e); }
      }
      return { refuse: `${first} lands first, and this change is held: both are at their review round cap and change the same lines (${paths}), and ${short(first)} was ready first. Once it lands, this one's catch-up would be a merge by hand that no round is left to review. Tell him now, in one line, that ${short(pr)} is held because it clashes with ${short(first)}, which ships first, and that it needs a new change made after that one lands; nothing is his to do.` };
    }
    return unchecked ? { unchecked } : {};
  }

  // Cain's keeper.sh change <what> --pr <url> [...]: ready, start, end, installed, held, drop, show. One at a time
  // (review round 1, point 6), so a start is an atomic claim: two starts of one change can't both win.
  private chain: Promise<unknown> = Promise.resolve();
  command(b: any): Promise<{ status: string; said: string; changes?: unknown[]; run?: string }> {
    const run = this.chain.then(() => this.commandNow(b));
    this.chain = run.catch(() => {});
    return run;
  }
  private async commandNow(b: any): Promise<{ status: string; said: string; changes?: unknown[]; run?: string }> {
    const what = String(b?.what ?? "");
    if (what === "show") return this.show();
    const pm = PULL.exec(String(b?.pr ?? "").trim());
    if (!pm) return { status: "refused", said: "--pr takes the pull request's address" };
    const pr = canon(pm[0]);
    const repo = this.d.repo ?? "HyndeSyte/harness";
    if (`${pm[1]}/${pm[2]}`.toLowerCase() !== repo.toLowerCase()) return { status: "refused", said: `keeper.sh change is only for pull requests in ${repo}` };
    const head = b?.head ? String(b.head).trim().toLowerCase() : "";
    if (head && !SHA.test(head)) return { status: "refused", said: "--head takes the full 40-character head sha" };
    const branch = b?.branch ? String(b.branch).trim() : "";
    if (branch && !BRANCH.test(branch)) return { status: "refused", said: "--branch takes the change's claude/<slug> branch" };
    const why = String(b?.why ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    const extra = { ...(head ? { head } : {}), ...(branch ? { branch } : {}) };
    const now = this.d.now();
    const { changes } = this.state();
    const c = changes.get(pr);
    const keep = (l: Partial<Line>) => this.d.log.add({ at: new Date(now).toISOString(), pr, ...l } as Line);
    // Review round 2, point 1: every head is GitHub's. A head or branch named is kept only when it is the pull request's
    // head (and head branch) as the link's own GitHub read has it now; a pull request that read doesn't know, or a head
    // or branch that doesn't match, is refused. held and drop keep none (changesOf takes no head from them).
    const vouch = async (): Promise<{ p?: Pull; no?: string }> => {
      const p = this.d.pull ? await this.d.pull(pr).catch(() => null) : null;
      if (!p) return { no: "GitHub's answer for that pull request couldn't be read, so its head can't be checked: try again in a minute" };
      if (head && p.head !== head) return { no: `${head} isn't that pull request's head on GitHub (its head is ${p.head}): run it with the head as it is now` };
      if (branch && p.branch !== branch) return { no: `${branch} isn't that pull request's branch on GitHub${p.branch ? ` (its branch is ${p.branch})` : ""}` };
      return { p };
    };
    try {
      switch (what) {
        case "ready": {
          if (!head) return { status: "refused", said: "ready takes --head, the head its review stands for" };
          // Review round 1, point 4: kept only as the pull request's actual head, read with the link's own GitHub read.
          const v = await vouch();
          if (v.no) return { status: "refused", said: v.no };
          if (v.p!.merged || v.p!.state !== "open") return { status: "refused", said: "that pull request isn't open on GitHub, so it doesn't wait to ship" };
          keep({ event: "ready", ...extra });
          // Review round 2, point 1: the clash read fetches only heads GitHub still has for their pull requests.
          const others = await this.alive([...changes.values()].filter((x) => x.waiting && x.pr !== pr));
          const { found, unchecked } = await this.clashed([{ pr, head, waiting: true }, ...others]);
          const mine = found.filter((x) => x.a === pr || x.b === pr);
          // Review round 2, point 8: a repeated ready keeps its place, by the first ready time of its waiting period.
          const ranked = order([{ pr, head, waiting: true, ready: c?.waiting ? (c.ready ?? c.card ?? now) : now }, ...others], this.d.atCap).map((x) => x.pr);
          return { status: "ok", said: `Kept: ready for its card.${mine.length ? ` Clashes: ${mine.map((x) => clashWords(x, ranked.indexOf(x.a) < ranked.indexOf(x.b) ? x.a : x.b)).join("; ")}.` : ""}${unchecked ? ` Whether it clashes with the other waiting changes wasn't checked whole (${unchecked}); it is read again before its card.` : ""}` };
        }
        case "start": {
          // Review round 1, point 6: an atomic claim with an identity. Already running is said as such, never as a start;
          // a change held, dropped or landed (or closed on GitHub, or moved on) isn't caught up.
          if (c && running(c, now))
            return { status: "running", ...(c.run!.id ? { run: c.run!.id } : {}), said: `Its catch-up already runs${c.run!.id ? ` (run ${c.run!.id})` : ""}, since ${new Date(c.run!.start).toISOString()}: start no other; end that one with its run id.` };
          if (c?.state === "held" || c?.state === "dropped" || c?.state === "landed")
            return { status: "refused", said: `It is ${c.state}, so it isn't caught up: a change that waits again starts with keeper.sh change ready.` };
          if (c && !(await this.live(c))) return { status: "refused", said: "It no longer waits (GitHub says it closed or merged, or its head moved on), so it isn't caught up." };
          if (head || branch) { const v = await vouch(); if (v.no) return { status: "refused", said: v.no }; }
          const busy = [...changes.values()].filter((x) => x.pr !== pr && running(x, now));
          if (busy.length >= CATCHUPS_AT_ONCE)
            return { status: "refused", said: `${busy.length} catch-ups run now (${busy.map((x) => x.pr).join(", ")}): start this one when one of them ends; that end's answer names it.` };
          // Review round 2, point 4: a run's identity holds only with the main it targets; no readable main, no start.
          const target = this.d.main ? await this.d.main().catch(() => null) : null;
          if (!target || !SHA.test(target)) return { status: "refused", said: "main on GitHub couldn't be read, so the main this catch-up targets can't be kept: try again in a minute" };
          if (c?.run?.unverified && (await this.verify(c, this.state().moved, target)))
            return { status: "refused", said: "It is caught up already: main is still the one its last catch-up targeted (read now), so no catch-up is needed." };
          const id = this.d.runId?.() ?? randomBytes(6).toString("hex");
          keep({ event: "start", ...extra, run: id, target });
          return { status: "started", run: id, said: `Started: run ${id}${target ? `, catching up with main at ${target}` : ""}. Run its Build now, and when its report comes end it with --run ${id}.` };
        }
        case "end": {
          const result = b?.result === "ok" || b?.result === "failed" ? b.result : null;
          if (!result) return { status: "refused", said: "end takes --result ok or --result failed" };
          if (!c?.run) return { status: "refused", said: "no catch-up of it runs: start one first with keeper.sh change start" };
          // Review round 1, point 6: an end names its run; one that names a run replaced or ended changes nothing.
          const runId = String(b?.run ?? "").trim();
          if (!runId) return { status: "refused", said: "end takes --run, the id its start gave" };
          if (runId !== (c.run.id ?? "") || c.run.end) return { status: "stale", said: `Run ${runId.slice(0, 20)} isn't a catch-up of it that still runs (it was replaced, or already ended): nothing changed.` };
          if (result === "ok" && !head) return { status: "refused", said: "an ok end takes --head, the caught-up head" };
          if (result === "failed" && !why) return { status: "refused", said: "a failed end takes --why, in a few plain words" };
          if (result === "ok" || branch) { const v = await vouch(); if (v.no) return { status: "refused", said: v.no }; }
          const capped = this.d.atCap(pr) === true;
          // A change at its cap whose catch-up failed is held in the same write: it can't be caught up by hand.
          // Main moved while it ran (a landing since its start, or GitHub's main isn't the one it caught up with): it is
          // still behind, and offered again.
          const mainNow = result === "ok" && this.d.main ? await this.d.main().catch(() => null) : null;
          const stale = result === "ok" && (this.state().moved > c.run.start || (!!mainNow && mainNow !== c.run.target));
          // Review round 2, point 4: main unread (or a run with no target) can't vouch it is caught up: still behind until a
          // later read of main finds it where the run targeted.
          const unverified = result === "ok" && !stale && (!mainNow || !SHA.test(mainNow) || !c.run.target);
          const endLine = { at: new Date(now).toISOString(), pr, event: "end" as const, result, ...extra, ...(why ? { why } : {}), run: runId,
            ...(stale ? { behind: true } : {}), ...(unverified ? { unverified: true } : {}) };
          if (result === "failed" && capped) this.d.log.add(endLine, { at: endLine.at, pr, event: "held", why: `its catch-up failed: ${why}` });
          else this.d.log.add(endLine);
          const after = this.state();
          const cands = [...after.changes.values()].filter((x) => behind(x, after.moved) && !running(x, now) && x.pr !== pr);
          for (const x of cands) if (x.run?.unverified) await this.verify(x, after.moved);
          const next = order(cands.filter((x) => behind(x, after.moved)), this.d.atCap)[0];
          const nextLine = next ? ` Start the next catch-up now: ${next.pr}${next.branch ? ` on ${next.branch}` : ""}.` : "";
          if (unverified)
            return { status: "ok", said: `Kept, but main on GitHub couldn't be read, so whether ${head} is caught up isn't known: it counts as still behind until a later read of main finds it where this catch-up targeted. No card until then; start its catch-up again if an end or a main-moved line names it.${nextLine}` };
          if (result === "ok" && stale)
            return { status: "ok", said: `Kept, but main moved while it ran, so ${head} is still behind main: start its catch-up again now (keeper.sh change start), and no card until that one ends.${nextLine}` };
          if (result === "ok") return { status: "ok", said: `Kept: caught up at ${head}. Show its card on its newest review once its checks pass.${nextLine}` };
          const step = capped
            ? "it is at its review round cap, so a merge by hand can't be reviewed again: it stays held until a cut of the clashing part passes its cut check (Outside reviews), and nothing is his to do"
            : "a Build on its branch merges main by hand, then it gets a fix-only review round before its card; nothing is his to do";
          return { status: "ok", said: `Kept: its catch-up failed. Tell him now, in one line, that ${short(pr)} couldn't catch up with main (${why}) and what you do next: ${step}.${nextLine}` };
        }
        case "installed":
          if (head || branch) { const v = await vouch(); if (v.no) return { status: "refused", said: v.no }; }
          keep({ event: "installed", ...extra });
          return { status: "ok", said: "Kept: installed." };
        case "held": {
          if (!why) return { status: "refused", said: "held takes --why, in a few plain words" };
          // Held already, with nothing since that made it wait again: the line is said again, nothing is written twice.
          if (c?.state !== "held") keep({ event: "held", why });
          return { status: "ok", said: `Kept: held. Tell him now, in one line, that ${short(pr)} is held at its review round cap (${why}) and what happens next: a cut of what the finding is about, as a Build, and one cut check (Outside reviews); nothing is his to do.` };
        }
        case "drop":
          keep({ event: "drop", ...(why ? { why } : {}) });
          return { status: "ok", said: "Kept: no longer waiting." };
        default:
          return { status: "refused", said: "keeper.sh change takes ready, start, end, installed, held, drop or show" };
      }
    } catch (e) { return { status: "error", said: `the link couldn't keep it (${String(e).slice(0, 80)}): try again in a minute` }; }
  }

  // Each change's times, newest first, with how long each wait took: the measure of where changes wait.
  show(): { status: string; said: string; changes: unknown[] } {
    const { changes } = this.state();
    const iso = (t?: number) => (t ? new Date(t).toISOString() : null);
    const mins = (a?: number, b?: number) => (a && b && b >= a ? Math.round((b - a) / 60_000) : null);
    const all = [...changes.values()];
    // Review round 1, point 9: waiting counted over every change before the list is cut to the newest 30, and each
    // change lists every catch-up and every end of a waiting period (landed, held, dropped), not only the last.
    const waiting = all.filter((c) => c.waiting).length;
    const newest = (c: Change) => Math.max(c.ready ?? 0, c.card ?? 0, c.fresh ?? 0, ...(c.events ?? []).map((e) => e.at), ...(c.runs ?? []).map((r) => r.start));
    const list = all.sort((x, y) => newest(y) - newest(x)).slice(0, 30).map((c) => ({
      pr: c.pr, waiting: c.waiting, state: c.state ?? null, ...(c.repair ? { repair: true } : {}), ...(c.needsReady ? { needs_ready: true } : {}), ready: iso(c.ready), card: iso(c.card), tapped: iso(c.tapped), landed: iso(c.landed), installed: iso(c.installed),
      held: iso(c.held), catchup: c.run ? { start: iso(c.run.start), end: iso(c.run.end), result: c.run.result ?? null } : null,
      catchups: (c.runs ?? []).map((r) => ({ run: r.id ?? null, start: iso(r.start), end: iso(r.end), result: r.result ?? null, ...(r.behind ? { behind: true } : {}),
        ...(r.why ? { why: r.why } : {}), minutes: mins(r.start, r.end) })),
      events: (c.events ?? []).map((e) => ({ event: e.event, at: iso(e.at), ...(e.why ? { why: e.why } : {}) })),
      minutes: { ready_to_card: mins(c.ready, c.card), card_to_tap: mins(c.card, c.tapped), tap_to_landed: mins(c.tapped, c.landed),
        landed_to_installed: mins(c.landed, c.installed), catchup: mins(c.run?.start, c.run?.end) } }));
    return { status: "ok", said: `${waiting} waiting${all.length > list.length ? ` (the newest ${list.length} of ${all.length} changes listed)` : ""}.`, changes: list };
  }
}
