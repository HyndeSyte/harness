// (0.4.0) What Keeper holds against an install with no tap (DOCS.md). Handed nothing that acts.
//   Only good news is a fact (the owner's taps, and well): missing, damaged or restored, it is held. A brake fails held:
//   whatever loosens a hold must be newer than every tightening, current to this disk and this key, and spent once.
//   Cain's token may make it stricter. Looser takes a word the link signs with its Ship key for the owner's tap (as core.ts
//   attestRotation), bound to the enrollment and a single-use challenge, which every tightening of its slot voids.
//   The mark tells a restore from a restart: at each taking back, each spent challenge and each change of the key, a new id
//   and a higher gen, written with the record to a file Keeper's backups leave out (main.ts holdMark), then to the state.
//   Same id and gen: the same disk, however long it was off. The one before it: a crash between the writes, so the file's
//   record counts. Else a restore. The key counts only as the file names it (enrollment and fingerprint).
import { type KeyObject, randomBytes, verify as edVerify } from "node:crypto";
import type { InstallRec } from "./install.ts";
import { REPORT_APPS } from "./report.ts";

export const CHALLENGE_MS = 10 * 60_000, FRESH_MS = 2 * 60_000, NAMED_MAX = 20, FILED_MAX = 50;
export const DRILL_WHY = "no drill of the install watch is on record yet";
const B64URL = /^[A-Za-z0-9_-]+$/, VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/, HEAD = /^[0-9a-f]{40}$/, FP = /^[0-9a-f]{16}$/;
const SLOTS = ["running", "alone", ...REPORT_APPS.keys()];   // what a tap loosens: his Stop, his switch, an App's pause

interface Install { version: string; since: number }
interface AppHold { pause?: { at: number; why: string }; bad?: Install; well?: Install }
// head "": none was named for that version. well: the watch found that version well, so its name may make room.
export interface Head { app: string; version: string; head: string; well?: true }
// taps: when he loosened each slot. gen: up at each mark. enroll, fp: the key confirmed on this disk. failed: never dropped.
// named: the newest first, at most NAMED_MAX. markErr: the last mark not written, paged once.
export interface Hold { taps?: Record<string, number>; stopped?: number; apps: Record<string, AppHold>; failed: Head[]; named: Head[];
  mark?: string; gen?: number; enroll?: string; fp?: string; markErr?: string; challenges?: Record<string, { value: string; at: number }> }
const emptyHold = (): Hold => ({ apps: {}, failed: [], named: [] });
const ms = (v: any) => Number.isFinite(v) && v > 0, is = (re: RegExp, v: any) => typeof v === "string" && re.test(v), opt = (v: any, ok: (v: any) => boolean) => v === undefined || ok(v);
const isInstall = (v: any) => is(VERSION, v?.version) && ms(v.since), isId = (v: any) => is(B64URL, v);
const isHead = (v: any) => REPORT_APPS.has(v?.app) && is(VERSION, v.version) && (v.head === "" || is(HEAD, v.head));
const isNamed = (v: any) => isHead(v) && opt(v.well, (w) => w === true);
const all = (ok: (v: any) => boolean) => (o: any) => o?.constructor === Object && Object.entries(o).every(([k, v]) => SLOTS.includes(k) && ok(v));
// Not whole: only what failed is kept.
export function parseHold(raw: any): Hold {
  const failed = Array.isArray(raw?.failed) ? raw.failed.filter(isHead) : [];
  const whole = failed.length === raw?.failed?.length && Array.isArray(raw.named) && raw.named.every(isNamed) && opt(raw.taps, all(ms)) && opt(raw.stopped, ms) && opt(raw.mark, isId) && opt(raw.enroll, isId)
    && opt(raw.gen, (g) => Number.isSafeInteger(g) && g >= 0) && opt(raw.fp, (f) => is(FP, f)) && opt(raw.markErr, (e) => typeof e === "string" && e.length <= 200)
    && opt(raw.challenges, all((c) => isId(c?.value) && ms(c.at))) && all((a) => !!a && opt(a.pause, (p) => ms(p?.at) && typeof p.why === "string") && opt(a.bad, isInstall) && opt(a.well, isInstall))(raw.apps);
  return whole ? raw : { ...emptyHold(), failed };
}

interface HoldDeps {
  now: () => number; st: () => { hold?: Hold; installs?: Record<string, InstallRec> }; save: () => boolean; log: (line: string) => void;
  pin: () => { key: KeyObject; enroll: string; fp: string; confirmed: boolean } | null;   // the pinned key, when it is the options' and enrolled
  open: () => string[];   // Keeper's own open attempts
  fault: (line: string) => void;   // pages the owner (core.ts owner)
}
type HoldAnswer = { status: number; body: Record<string, unknown> };
const same = (a: Install | undefined, b: Install) => a?.version === b.version && a.since === b.since;
const sameHead = (a: Head, b: Head) => a.app === b.app && a.version === b.version && a.head === b.head;

export class InstallHold {
  private seen: Record<string, number> = {};   // when the watch last read each
  // main.ts holdMark: the mark, and the failed list kept beside it (append only).
  file?: { read: () => any; write: (v: unknown) => void; failed?: () => unknown[]; fail?: (f: Head) => void };
  constructor(private d: HoldDeps, public mono = () => performance.now()) {}
  private get h(): Hold { return (this.d.st().hold ??= emptyHold()); }
  private no(why: string, status = 409): HoldAnswer { this.d.log(`installs: refused: ${why}`); return { status, body: { status: "refused", why } }; }
  private mark(h: Hold): void {
    const was = h.mark, had = h.markErr;
    h.mark = randomBytes(8).toString("hex"); h.gen = (h.gen ?? 0) + 1; delete h.markErr;
    try {
      if (!this.file) throw new Error("no mark file");
      this.file.write({ was, next: h });
      if (had) this.d.log("installs: the mark is written again");
    } catch (e: any) {
      h.markErr = `${e?.code ?? e?.message ?? e}`.slice(0, 120);
      this.d.log(`installs: no mark written (${h.markErr}): held at the next start`);
      if (!had && this.file) this.d.fault(`Keeper couldn't write its install hold's mark (${h.markErr}). At its next start it holds every install as if restored, until your taps.`);
    }
  }
  // The key, only as the mark file names it: never the state's own copy.
  private key(): { key: KeyObject; enroll: string } | null {
    const p = this.d.pin(), m = (() => { try { return this.file?.read()?.next; } catch { return null; } })();
    return p && m?.enroll === p.enroll && m.fp === p.fp ? p : null;
  }
  private addFailed(list: unknown[]): number {
    const h = this.h; let n = 0;
    for (const f of list) if (isHead(f) && !h.failed.some((g) => sameHead(g, f as Head))) { const { app, version, head } = f as Head; h.failed.push({ app, version, head }); n++; }
    return n;
  }
  // The failed list kept beside the mark, the newest FILED_MAX of each App.
  private filed(): Head[] {
    let raw: unknown[] = []; try { raw = this.file?.failed?.() ?? []; } catch { this.d.log("installs: the failed list beside the mark can't be read"); }
    const ok = raw.filter(isHead) as Head[];
    return [...REPORT_APPS.keys()].flatMap((app) => ok.filter((f) => f.app === app).slice(-FILED_MAX));
  }
  // At Keeper's start, after core.ts's rewind rule; the start saves.
  start(): void {
    const s = this.h, m = (() => { try { return this.file?.read(); } catch { return null; } })(), next = m?.next;
    const filedGen = Number.isSafeInteger(next?.gen) ? next.gen : 0, first = !m && !s.mark;   // never marked here: 0.4.0's first start
    if (s.mark && m?.was === s.mark && next?.mark !== s.mark) this.d.st().hold = parseHold(next);   // a crash between the writes
    const h = this.h, restored = !h.mark || (next?.mark !== h.mark && m?.was !== h.mark) || (h.gen ?? 0) < filedGen;
    if (restored) {
      this.d.log("installs: a new or restored state: all held");
      delete h.taps; delete h.challenges;
      const p = this.d.pin(), keep = !!p?.confirmed && (first || (h.enroll === p.enroll && h.fp === p.fp && next?.enroll === p.enroll && next?.fp === p.fp));
      if (keep) { h.enroll = p!.enroll; h.fp = p!.fp; } else { delete h.enroll; delete h.fp; }
      h.gen = Math.max(h.gen ?? 0, filedGen);
    }
    // What failed after a backup stays failed: the mark's failed list and each App's bad record, and the list beside it.
    let back = this.addFailed([...(Array.isArray(next?.failed) ? next.failed : []), ...this.filed()]);
    for (const x of [next, h]) {
      const named = Array.isArray(x?.named) ? x.named.filter(isHead) as Head[] : [];
      for (const [app, a] of Object.entries(x?.apps ?? {}) as [string, any][]) {
        if (!REPORT_APPS.has(app) || !isInstall(a?.bad)) continue;
        const heads = named.filter((n) => n.app === app && n.version === a.bad.version).map((n) => n.head);
        back += this.addFailed((heads.length ? heads : [""]).map((head) => ({ app, version: a.bad.version, head })));
      }
    }
    if (back) this.d.log(`installs: ${back} failed version(s) from the mark or the list beside it that the state didn't hold`);
    if (restored) this.mark(h);
  }
  // core.ts, when the pinned key or its enrollment changes, or a rotation is attested: no challenge outlives it.
  keyed(): void {
    const h = this.h, p = this.d.pin();
    if (p?.confirmed) { h.enroll = p.enroll; h.fp = p.fp; } else { delete h.enroll; delete h.fp; }
    delete h.challenges;
    this.mark(h);
  }

  // From the install watch, which saves. bad: once per install, so a pause he ended stays ended; true when it changed.
  saw(app: string): void { this.seen[app] = this.mono(); }
  unseen(app: string): void { delete this.seen[app]; }   // a read failed: what is installed isn't known
  well(app: string, r: Install): void {
    (this.h.apps[app] ??= {}).well = { version: r.version, since: r.since };
    for (const n of this.h.named) if (n.app === app && n.version === r.version) n.well = true;
  }
  bad(app: string, r: Install, why: string): boolean {
    const h = this.h, a = (h.apps[app] ??= {});
    if (same(a.bad, r)) return false;
    a.bad = { version: r.version, since: r.since }; delete a.well; delete h.taps?.[app]; delete h.challenges?.[app];
    a.pause = { at: this.d.now(), why: `${r.version} didn't work after its install: ${why}` };
    const heads = h.named.filter((n) => n.app === app && n.version === r.version).map((n) => n.head);
    for (const head of heads.length ? heads : [""]) {
      const f = { app, version: r.version, head };
      this.addFailed([f]);
      try { this.file?.fail?.(f); } catch { this.d.log(`installs: ${app} ${r.version} isn't in the failed list beside the mark`); }
    }
    this.d.log(`installs: ${app} is paused: ${a.pause.why}`);
    this.mark(h);
    return true;
  }

  // GET /installs. why: every reason against that head going in with no tap.
  view(app: string, version: string, head: string): HoldAnswer {
    if (!REPORT_APPS.has(app)) return this.no("no install of that App is watched", 400);
    const h = this.h, a = h.apps[app] ?? {}, r = this.d.st().installs?.[app], known = !!r && this.mono() - this.seen[app] <= FRESH_MS, open = this.d.open();
    // a version failed, or a head named for it did: whatever came after, it never counts as well
    const failed = (v: string) => h.failed.some((f) => f.app === app && (f.version === v || (!!f.head && h.named.some((n) => n.app === app && n.version === v && n.head === f.head))));
    const state = !known ? "not known" : failed(r.version) ? "failed" : same(a.well, r) ? "well" : r.watching ? "watching" : "not known";
    const stop = h.stopped ? "stopped" : h.taps?.running ? "running" : "not known", alone = !!h.taps?.alone;
    const paused_why = a.pause?.why ?? (h.taps?.[app] ? "" : "no tap on record"), paused = !!paused_why;
    const offered = !VERSION.test(version) || !HEAD.test(head) ? "not known" : h.failed.some((f) => f.app === app && (f.version === version || f.head === head)) ? "failed" : "not failed";
    const why = [stop !== "running" && `the owner's Stop: ${stop}`, !alone && "his switch: off", paused && `paused: ${paused_why}`,
      state === "failed" ? `the installed version: failed (${r!.version} didn't work after an install, so it never counts as well)` : state !== "well" && `the installed version: ${state}`,
      open.length && `an install is open: ${open.join(", ")}`, offered !== "not failed" && `that head: ${offered}`, DRILL_WHY].filter(Boolean);
    return { status: 200, body: { app, auto: !why.length, why, stop, alone, paused, paused_why, state, version: known ? r.version : null, offered, mark_ok: !h.markErr, mark_error: h.markErr ?? null } };
  }

  // Not saved: a stricter one holds in memory, a looser one is taken back (before).
  private commit(body: Record<string, unknown>, before?: Hold): HoldAnswer {
    this.d.log(`installs: ${body.status} ${body.say ?? ""}`);
    if (this.d.save()) return { status: 200, body };
    if (before) this.d.st().hold = before;
    return this.no("not saved", 503);
  }
  // Stricter: it always voids the slot's open challenge, and marks, so no word asked for before it loosens after it.
  private tighten(say: string, slot: string): HoldAnswer {
    const h = this.h, at = this.d.now();
    if (say === "stop") h.stopped ??= at;
    if (say === "pause") (h.apps[slot] ??= {}).pause ??= { at, why: "Cain asked for it" };
    delete h.taps?.[slot]; delete h.challenges?.[slot];
    this.mark(h);
    return this.commit({ status: "held", say });
  }
  // POST /installs {do}: stop, ask, pause (app), challenge (say: a slot) or word (word).
  tell(b: any): HoldAnswer {
    const what = b?.do, slot = b?.say, held = what === "stop" ? "running" : what === "ask" ? "alone" : what === "pause" && REPORT_APPS.has(b.app) ? b.app : "";
    if (held) return this.tighten(what, held);
    if (what === "word") return this.word(b.word);
    if (what !== "challenge" || !SLOTS.includes(slot)) return this.no("not a hold Keeper keeps", 400);
    const k = this.key(), c = (this.h.challenges ??= {}), at = this.d.now();
    if (!k) return this.no("no enrolled Ship key");
    // asking never voids one still open
    if (!(at >= c[slot]?.at && at - c[slot].at <= CHALLENGE_MS)) c[slot] = { value: randomBytes(12).toString("hex"), at };
    return this.commit({ status: "challenge", challenge: c[slot].value, enroll: k.enroll });
  }
  // A head word: what an install of (app, version) will bring. Once named, a version keeps its head: the same word again
  // changes nothing, another head is refused, and a name is made room for only once its version was judged.
  private name(c: any): HoldAnswer {
    const h = this.h;
    if (!isHead(c) || !c.head) return this.no("it doesn't name a head");
    const mine = h.named.filter((n) => n.app === c.app && n.version === c.version);
    if (mine.some((n) => n.head === c.head)) return { status: 200, body: { status: "named" } };
    if (mine.length) return this.no("that version is named with another head already");
    if (this.d.st().installs?.[c.app]?.version === c.version) return this.no("that version is installed already");
    if (h.failed.some((f) => f.app === c.app && (f.version === c.version || f.head === c.head))) return this.no("that version or head failed");
    if (h.named.length >= NAMED_MAX) {
      const judged = (n: Head) => n.well || h.failed.some((f) => f.app === n.app && f.version === n.version);
      const i = h.named.findLastIndex(judged);
      if (i < 0) return this.no(`${NAMED_MAX} heads are named and none is judged yet`);
      h.named.splice(i, 1);
    }
    h.named.unshift({ app: c.app, version: c.version, head: c.head });
    return this.commit({ status: "named" });
  }
  // "own1.<payload>.<signature>", payload {v: 1, kind: "installs", say, enroll, ...}. say: a slot, or stop (as running), with
  // its challenge; or head, with none (app, version, head).
  private word(word: unknown): HoldAnswer {
    const k = this.key(), [own, body, sig, more] = typeof word === "string" && word.length <= 1000 ? word.split(".") : [], raw = Buffer.from(sig ?? "", "base64url");
    let c: any = null;
    try { if (k && own === "own1" && isId(body) && isId(sig) && more === undefined && raw.length === 64 && edVerify(null, Buffer.from(`own1.${body}`), k.key, raw)) c = JSON.parse(Buffer.from(body, "base64url").toString()); } catch { /* refused */ }
    if (c?.v !== 1 || c.kind !== "installs" || c.enroll !== k!.enroll) return this.no("it isn't signed by the link's Ship key for this");
    if (c.say === "head") return this.name(c);
    const h = this.h, at = this.d.now(), slot = c.say === "stop" ? "running" : c.say, ch = h.challenges?.[slot];
    if (!SLOTS.includes(slot) || !ch || c.challenge !== ch.value) return this.no("its challenge isn't the open one");
    delete h.challenges![slot]; this.mark(h);   // spent, whatever comes next, and marked: a restore can't bring it back
    if (at < ch.at || at - ch.at > CHALLENGE_MS) { this.d.save(); return this.no("its challenge is too old"); }
    if (c.say === "stop") return this.tighten("stop", slot);
    const before = structuredClone(h);
    (h.taps ??= {})[slot] = at;
    if (slot === "running") delete h.stopped; else delete h.apps[slot]?.pause;
    const r = this.commit({ status: "taken", say: slot }, before);
    if (r.status === 200) { this.mark(h); this.d.save(); }   // the file catches up with the loosening
    return r;
  }
}
