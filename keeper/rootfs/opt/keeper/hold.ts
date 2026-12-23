// (0.4.0) What Keeper holds against an install with no tap (DOCS.md). Handed nothing that acts.
//   Only good news is a fact (the owner's taps, and well): missing, damaged or restored, it is held. A brake fails held:
//   whatever loosens a hold must be newer than every tightening, current to this disk and this key, and spent once.
//   Cain's token may make it stricter. Looser takes a word the link signs with its Ship key for the owner's tap (as core.ts
//   attestRotation), bound to the enrollment and a single-use challenge, which every tightening of its slot voids.
//   The mark tells a restore from a restart: at each taking back, each spent challenge and each change of the key, a new id
//   and a higher gen, written with the record to a file Keeper's backups leave out (main.ts holdMark), then to the state.
//   Same id and gen: the same disk, however long it was off. The one before it: a crash between the writes, so the file's
//   record counts. Else a restore. The key counts only as the file names it (enrollment and fingerprint), and while confirmed;
//   with no mark file (a first start or a restore alike) no key is taken until it is confirmed again.
import { type KeyObject, randomBytes, verify as edVerify } from "node:crypto";
import type { InstallRec } from "./install.ts";
import { REPORT_APPS } from "./report.ts";

export const CHALLENGE_MS = 10 * 60_000, FRESH_MS = 2 * 60_000, NAMED_MAX = 20, NAMED_MS = 14 * 86_400_000, DAY_MS = 86_400_000, VOIDS_MAX = 3;
export const DRILL_WHY = "no drill of the install watch is on record yet";
const B64URL = /^[A-Za-z0-9_-]+$/, VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/, HEAD = /^[0-9a-f]{40}$/, FP = /^[0-9a-f]{16}$/;
const SLOTS = ["running", "alone", ...REPORT_APPS.keys()];   // what a tap loosens: his Stop, his switch, an App's pause

interface Install { version: string; since: number }
interface AppHold { pause?: { at: number; why: string }; bad?: Install; well?: Install }
// head "": none was named for that version. well: the watch found that version well, so its name may make room. at: named.
export interface Head { app: string; version: string; head: string; well?: true; at?: number }
// taps: when he loosened each slot. gen: up at each mark. enroll, fp: the key confirmed on this disk. failed: never dropped.
// named: work only, the newest first, at most NAMED_MAX (the bindings are in the file beside the mark). markErr: the last mark
// not written, paged once. journalErr: the failed list beside the mark wasn't read or written whole, paged once.
export interface Hold { taps?: Record<string, number>; stopped?: number; apps: Record<string, AppHold>; failed: Head[]; named: Head[];
  mark?: string; gen?: number; enroll?: string; fp?: string; markErr?: string; journalErr?: string; challenges?: Record<string, { value: string; at: number }> }
const emptyHold = (): Hold => ({ apps: {}, failed: [], named: [] });
const ms = (v: any) => Number.isFinite(v) && v > 0, is = (re: RegExp, v: any) => typeof v === "string" && re.test(v), opt = (v: any, ok: (v: any) => boolean) => v === undefined || ok(v);
const isInstall = (v: any) => is(VERSION, v?.version) && ms(v.since), isId = (v: any) => is(B64URL, v);
const isHead = (v: any) => REPORT_APPS.has(v?.app) && is(VERSION, v.version) && (v.head === "" || is(HEAD, v.head));
const isNamed = (v: any) => isHead(v) && opt(v.well, (w) => w === true) && opt(v.at, ms);
const isErr = (e: any) => typeof e === "string" && e.length <= 200;
const all = (ok: (v: any) => boolean) => (o: any) => o?.constructor === Object && Object.entries(o).every(([k, v]) => SLOTS.includes(k) && ok(v));
// Not whole: only what failed is kept.
export function parseHold(raw: any): Hold {
  const failed = Array.isArray(raw?.failed) ? raw.failed.filter(isHead) : [];
  const whole = failed.length === raw?.failed?.length && Array.isArray(raw.named) && raw.named.every(isNamed) && opt(raw.taps, all(ms)) && opt(raw.stopped, ms) && opt(raw.mark, isId) && opt(raw.enroll, isId)
    && opt(raw.gen, (g) => Number.isSafeInteger(g) && g >= 0) && opt(raw.fp, (f) => is(FP, f)) && opt(raw.markErr, isErr) && opt(raw.journalErr, isErr)
    && opt(raw.challenges, all((c) => isId(c?.value) && ms(c.at))) && all((a) => !!a && opt(a.pause, (p) => ms(p?.at) && typeof p.why === "string") && opt(a.bad, isInstall) && opt(a.well, isInstall))(raw.apps);
  return whole ? raw : { ...emptyHold(), failed };
}

interface HoldDeps {
  now: () => number; st: () => { hold?: Hold; installs?: Record<string, InstallRec> }; save: () => boolean; log: (line: string) => void;
  pin: () => { key: KeyObject; enroll: string; fp: string; confirmed: boolean } | null;   // the pinned key, when it is the options' and enrolled
  open: () => string[];   // Keeper's own open attempts
  fault: (line: string, kind: string) => void;   // pages the owner (core.ts owner)
}
type HoldAnswer = { status: number; body: Record<string, unknown> };
const same = (a: Install | undefined, b: Install) => a?.version === b.version && a.since === b.since;
const sameHead = (a: Head, b: Head) => a.app === b.app && a.version === b.version && a.head === b.head;

export class InstallHold {
  private seen: Record<string, number> = {};   // when the watch last read each
  private voids: Record<string, number[]> = {}; private voidSaid: Record<string, number> = {};   // challenges an unsigned hold voided
  private bound?: Map<string, string>;   // (app, version) to the head first named for it, read once from the file
  // main.ts holdMark: the mark, and beside it (append only, a line each) the failed list, the head bindings and the marker of
  // this disk's first start.
  file?: { read: () => any; write: (v: unknown) => void; failed?: () => unknown[]; fail?: (f: Head) => void;
    heads?: () => unknown[]; bind?: (f: Head) => void; inited?: () => boolean; init?: () => void };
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
      if (!had && this.file) this.d.fault(`Keeper couldn't write its install hold's mark (${h.markErr}). At its next start it holds every install as if restored, until your taps.`, "hold mark");
    }
  }
  // The key, only as the mark file names it (never the state's own copy), and confirmed now: a rewind clears that.
  private key(): { key: KeyObject; enroll: string } | null {
    const p = this.d.pin(), m = (() => { try { return this.file?.read()?.next; } catch { return null; } })();
    return p?.confirmed && m?.enroll === p.enroll && m.fp === p.fp ? p : null;
  }
  // The failed list beside the mark: a read, an append or a line that isn't whole is paged once and shown (GET /installs).
  private journal(why: string | null): void {
    const h = this.h, had = h.journalErr;
    if (!why) { if (had) { delete h.journalErr; this.d.log("installs: the failed list beside the mark is read whole again"); } return; }
    h.journalErr = why.slice(0, 120); this.d.log(`installs: the failed list beside the mark: ${h.journalErr}`);
    if (!had) this.d.fault(`Keeper's list of failed installs beside its hold mark has a fault (${h.journalErr}). What failed is still kept in its state; a restore may not bring it back.`, "hold journal");
  }
  // The head first named for (app, version), kept for good beside the mark; "" when none. null: the bindings can't be read.
  private binds(): Map<string, string> | null {
    if (this.bound) return this.bound;
    try {
      const m = new Map<string, string>();
      for (const f of this.file?.heads?.() ?? []) if (isHead(f) && (f as Head).head) { const { app, version, head } = f as Head; if (!m.has(`${app} ${version}`)) m.set(`${app} ${version}`, head); }
      return (this.bound = m);
    } catch { this.d.log("installs: the head bindings beside the mark can't be read"); return null; }
  }
  private headOf(app: string, version: string): string {
    return this.binds()?.get(`${app} ${version}`) ?? this.h.named.find((n) => n.app === app && n.version === version)?.head ?? "";
  }
  private addFailed(list: unknown[]): number {
    const h = this.h; let n = 0;
    for (const f of list) if (isHead(f) && !h.failed.some((g) => sameHead(g, f as Head))) { const { app, version, head } = f as Head; h.failed.push({ app, version, head }); n++; }
    return n;
  }
  // The failed list kept beside the mark: every distinct one in the whole file.
  private filed(): Head[] {
    let raw: unknown[] = [];
    try { raw = this.file?.failed?.() ?? []; } catch (e: any) { this.journal(`not read: ${e?.code ?? e?.message ?? e}`); return []; }
    const ok = raw.filter(isHead) as Head[], out: Head[] = [];
    for (const { app, version, head } of ok) if (!out.some((g) => sameHead(g, { app, version, head }))) out.push({ app, version, head });
    this.journal(ok.length < raw.length ? `${raw.length - ok.length} line(s) not whole` : null);
    return out;
  }
  // At Keeper's start, after core.ts's rewind rule; the start saves.
  start(): void {
    const s = this.h, m = (() => { try { return this.file?.read(); } catch { return null; } })(), next = m?.next;
    const filedGen = Number.isSafeInteger(next?.gen) ? next.gen : 0, inited = (() => { try { return this.file?.inited?.() ?? true; } catch { return true; } })();
    if (!m && inited) this.d.log("installs: this disk was set up and its mark is gone: a restore");
    if (s.mark && m?.was === s.mark && next?.mark !== s.mark) this.d.st().hold = parseHold(next);   // a crash between the writes
    const h = this.h, restored = !h.mark || (next?.mark !== h.mark && m?.was !== h.mark) || (h.gen ?? 0) < filedGen;
    if (restored) {
      this.d.log("installs: a new or restored state: all held");
      delete h.taps; delete h.challenges;
      // no mark file: never trusted, not even at the first start (the state could be a restore); confirm the key again
      const p = this.d.pin(), keep = !!p?.confirmed && !!m && h.enroll === p.enroll && h.fp === p.fp && next?.enroll === p.enroll && next?.fp === p.fp;
      if (keep) { h.enroll = p!.enroll; h.fp = p!.fp; } else { delete h.enroll; delete h.fp; }
      h.gen = Math.max(h.gen ?? 0, filedGen);
    }
    // What failed after a backup stays failed: the mark's failed list and each App's bad record, and the list beside it.
    let back = this.addFailed([...(Array.isArray(next?.failed) ? next.failed : []), ...this.filed()]);
    for (const x of [next, h]) {
      const named = Array.isArray(x?.named) ? x.named.filter(isHead) as Head[] : [];
      for (const [app, a] of Object.entries(x?.apps ?? {}) as [string, any][]) {
        if (!REPORT_APPS.has(app) || !isInstall(a?.bad)) continue;
        const heads = new Set([this.headOf(app, a.bad.version), ...named.filter((n) => n.app === app && n.version === a.bad.version).map((n) => n.head)].filter(Boolean));
        back += this.addFailed((heads.size ? [...heads] : [""]).map((head) => ({ app, version: a.bad.version, head })));
      }
    }
    if (back) this.d.log(`installs: ${back} failed version(s) from the mark or the list beside it that the state didn't hold`);
    this.expire();
    if (restored) this.mark(h);
    if (!inited) try { this.file?.init?.(); } catch (e: any) { this.d.log(`installs: the marker of this disk's first start isn't written (${e?.code ?? e?.message ?? e})`); }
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
    const f = { app, version: r.version, head: this.headOf(app, r.version) };   // its binding, though its name was made room for
    this.addFailed([f]);
    try { this.file?.fail?.(f); } catch (e: any) { this.journal(`${app} ${r.version} not appended: ${e?.code ?? e?.message ?? e}`); }
    this.d.log(`installs: ${app} is paused: ${a.pause.why}`);
    this.mark(h);
    return true;
  }

  // GET /installs. why: every reason against that head going in with no tap.
  view(app: string, version: string, head: string): HoldAnswer {
    if (!REPORT_APPS.has(app)) return this.no("no install of that App is watched", 400);
    const h = this.h, a = h.apps[app] ?? {}, r = this.d.st().installs?.[app], known = !!r && this.mono() - this.seen[app] <= FRESH_MS, open = this.d.open();
    // a version failed, or a head named for it did: whatever came after, it never counts as well
    const failed = (v: string) => { const bh = this.headOf(app, v); return h.failed.some((f) => f.app === app && (f.version === v || (!!f.head && f.head === bh))); };
    const state = !known ? "not known" : failed(r.version) ? "failed" : same(a.well, r) ? "well" : r.watching ? "watching" : "not known";
    const stop = h.stopped ? "stopped" : h.taps?.running ? "running" : "not known", alone = !!h.taps?.alone;
    const paused_why = a.pause?.why ?? (h.taps?.[app] ? "" : "no tap on record"), paused = !!paused_why;
    const offered = !VERSION.test(version) || !HEAD.test(head) ? "not known" : h.failed.some((f) => f.app === app && (f.version === version || f.head === head)) ? "failed" : "not failed";
    const why = [stop !== "running" && `the owner's Stop: ${stop}`, !alone && "his switch: off", paused && `paused: ${paused_why}`,
      state === "failed" ? `the installed version: failed (${r!.version} didn't work after an install, so it never counts as well)` : state !== "well" && `the installed version: ${state}`,
      open.length && `an install is open: ${open.join(", ")}`, offered !== "not failed" && `that head: ${offered}`, DRILL_WHY].filter(Boolean);
    return { status: 200, body: { app, auto: !why.length, why, stop, alone, paused, paused_why, state, version: known ? r.version : null, offered, mark_ok: !h.markErr, mark_error: h.markErr ?? null,
      journal_ok: !h.journalErr, journal_error: h.journalErr ?? null } };
  }

  // Not saved: a stricter one holds in memory, a looser one is taken back (before).
  private commit(body: Record<string, unknown>, before?: Hold): HoldAnswer {
    this.d.log(`installs: ${body.status} ${body.say ?? ""}`);
    if (this.d.save()) return { status: 200, body };
    if (before) this.d.st().hold = before;
    return this.no("not saved", 503);
  }
  // Stricter: it always voids the slot's open challenge, and marks, so no word asked for before it loosens after it.
  private tighten(say: string, slot: string, signed = false): HoldAnswer {
    const h = this.h, at = this.d.now(), open = h.challenges?.[slot];
    if (!signed && open && at >= open.at && at - open.at <= CHALLENGE_MS) this.voided(slot, at);
    if (say === "stop") h.stopped ??= at;
    if (say === "pause") (h.apps[slot] ??= {}).pause ??= { at, why: "Cain asked for it" };
    delete h.taps?.[slot]; delete h.challenges?.[slot];
    this.mark(h);
    return this.commit({ status: "held", say });
  }
  // Cain's token voided his open challenge: three times in a day for one hold, he is told once that day.
  private voided(slot: string, at: number): void {
    const v = (this.voids[slot] = [...(this.voids[slot] ?? []).filter((t) => at - t < DAY_MS), at]);
    if (v.length < VOIDS_MAX || at - (this.voidSaid[slot] ?? -Infinity) < DAY_MS) return;
    this.voidSaid[slot] = at;
    const what = slot === "running" ? "your Stop" : slot === "alone" ? "your switch" : `the pause of ${slot}`;
    this.d.fault(`Your taps to loosen ${what} are being cancelled: Cain's App put the hold on again ${v.length} times today while your tap was on its way. If that wasn't you, look at Cain.`, "hold taps cancelled");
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
  // Names not installed now, older than NAMED_MS: work only, their bindings stay.
  private expire(): void {
    const h = this.h, at = this.d.now(), inst = this.d.st().installs ?? {};
    h.named = h.named.filter((n) => inst[n.app]?.version === n.version || at - (n.at ?? 0) <= NAMED_MS);
  }
  // A head word: what an install of (app, version) will bring. Once named, a version keeps its head for good (the binding
  // beside the mark): the same word again changes nothing, even once its name is gone, and another head is refused. The
  // list of names is made room for by expiry, or once a version was judged.
  private name(c: any): HoldAnswer {
    const h = this.h, binds = this.binds();
    if (!isHead(c) || !c.head) return this.no("it doesn't name a head");
    if (!binds) return this.no("the head bindings can't be read", 503);
    const was = binds.get(`${c.app} ${c.version}`), mine = h.named.filter((n) => n.app === c.app && n.version === c.version);
    if (was === c.head || (!was && mine.some((n) => n.head === c.head))) return { status: 200, body: { status: "named" } };
    if (was || mine.length) return this.no("that version is named with another head already");
    if (this.d.st().installs?.[c.app]?.version === c.version) return this.no("that version is installed already");
    if (h.failed.some((f) => f.app === c.app && (f.version === c.version || f.head === c.head))) return this.no("that version or head failed");
    this.expire();
    if (h.named.length >= NAMED_MAX) {
      const judged = (n: Head) => n.well || h.failed.some((f) => f.app === n.app && f.version === n.version);
      const i = h.named.findLastIndex(judged);
      if (i < 0) return this.no(`${NAMED_MAX} heads are named and none is judged yet`);
      h.named.splice(i, 1);
    }
    const f = { app: c.app, version: c.version, head: c.head };
    try { this.file?.bind?.(f); } catch (e: any) { return this.no(`its binding isn't written (${e?.code ?? e?.message ?? e})`, 503); }
    binds.set(`${c.app} ${c.version}`, c.head);
    h.named.unshift({ ...f, at: this.d.now() });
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
    if (c.say === "stop") return this.tighten("stop", slot, true);
    const before = structuredClone(h);
    (h.taps ??= {})[slot] = at;
    if (slot === "running") delete h.stopped; else delete h.apps[slot]?.pause;
    const r = this.commit({ status: "taken", say: slot }, before);
    if (r.status === 200) { this.mark(h); this.d.save(); }   // the file catches up with the loosening
    return r;
  }
}
