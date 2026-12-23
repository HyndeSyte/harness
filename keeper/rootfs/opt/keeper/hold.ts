// (0.4.0) What Keeper holds against an install with no tap (DOCS.md). Handed nothing that acts.
import { createHash, type KeyObject, randomBytes, verify as edVerify } from "node:crypto";
import type { InstallRec } from "./install.ts";
import { REPORT_APPS } from "./report.ts";

export const CHALLENGE_MS = 10 * 60_000, FRESH_MS = 2 * 60_000, NAMED_MAX = 20, NAMED_MS = 14 * 86_400_000, DAY_MS = 86_400_000, VOIDS_MAX = 3;
export const DRILL_WHY = "no drill of the install watch is on record yet";
const B64URL = /^[A-Za-z0-9_-]+$/, VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/, HEAD = /^[0-9a-f]{40}$/, FP = /^[0-9a-f]{16}$/;
const SLOTS = ["running", "alone", ...REPORT_APPS.keys()];   // what a tap loosens

interface Install { version: string; since: number }
interface AppHold { pause?: { at: number; why: string }; bad?: Install; well?: Install }
// head "": none named.
export interface Head { app: string; version: string; head: string; well?: true; at?: number }
// voids, said: Cain's cancellations, his notice. *Err: paged once. cp: the bindings acknowledged.
export interface Hold { cp?: { n: number; d: string }; taps?: Record<string, number>; stopped?: number; apps: Record<string, AppHold>; failed: Head[]; named: Head[];
  mark?: string; gen?: number; enroll?: string; fp?: string; markErr?: string; journalErr?: string; headsErr?: string; voids?: Record<string, number[]>; said?: Record<string, number>; challenges?: Record<string, { value: string; at: number }> }
const emptyHold = (): Hold => ({ apps: {}, failed: [], named: [] });
const ms = (v: any) => Number.isFinite(v) && v > 0, is = (re: RegExp, v: any) => typeof v === "string" && re.test(v), opt = (v: any, ok: (v: any) => boolean) => v === undefined || ok(v);
const isInstall = (v: any) => is(VERSION, v?.version) && ms(v.since), isId = (v: any) => is(B64URL, v);
const isHead = (v: any) => REPORT_APPS.has(v?.app) && is(VERSION, v.version) && (v.head === "" || is(HEAD, v.head));
const isNamed = (v: any) => isHead(v) && opt(v.well, (w) => w === true) && opt(v.at, ms);
const isErr = (e: any) => typeof e === "string" && e.length <= 200, err = (e: any) => `${e?.code ?? e?.message ?? e}`;
const dig = (l: string[], n: number) => createHash("sha256").update(l.slice(0, n).join("\n")).digest("hex").slice(0, 16);
const all = (ok: (v: any) => boolean) => (o: any) => o?.constructor === Object && Object.entries(o).every(([k, v]) => SLOTS.includes(k) && ok(v));
export function parseHold(raw: any): Hold {
  const failed = Array.isArray(raw?.failed) ? raw.failed.filter(isHead) : [];
  const whole = failed.length === raw?.failed?.length && Array.isArray(raw.named) && raw.named.every(isNamed) && opt(raw.taps, all(ms)) && opt(raw.stopped, ms) && opt(raw.mark, isId) && opt(raw.enroll, isId)
    && opt(raw.gen, (g) => Number.isSafeInteger(g) && g >= 0) && opt(raw.fp, (f) => is(FP, f)) && opt(raw.markErr, isErr) && opt(raw.journalErr, isErr) && opt(raw.headsErr, isErr) && opt(raw.cp, (c) => Number.isSafeInteger(c?.n) && is(FP, c.d))
    && opt(raw.voids, all((v) => Array.isArray(v) && v.length <= VOIDS_MAX && v.every(ms))) && opt(raw.said, all(ms))
    && opt(raw.challenges, all((c) => isId(c?.value) && ms(c.at))) && all((a) => a?.constructor === Object && opt(a.pause, (p) => ms(p?.at) && typeof p.why === "string") && opt(a.bad, isInstall) && opt(a.well, isInstall))(raw.apps);
  return whole ? raw : { ...emptyHold(), failed };
}

interface HoldDeps {
  now: () => number; st: () => { hold?: Hold; installs?: Record<string, InstallRec> }; save: () => boolean; log: (line: string) => void;
  pin: () => { key: KeyObject; enroll: string; fp: string; confirmed: boolean } | null;
  open: () => string[]; fault: (line: string, kind: string) => void;
}
type HoldAnswer = { status: number; body: Record<string, unknown> };
const same = (a: Install | undefined, b: Install) => a?.version === b.version && a.since === b.since;
const sameHead = (a: Head, b: Head) => a.app === b.app && a.version === b.version && a.head === b.head;
const PAGE = { journalErr: "Keeper's list of failed installs beside its hold mark has a fault (%). What failed is still kept in its state; a restore may not bring it back.",
  headsErr: "Keeper can't verify the code each version was named with (%). It takes no new name until a start reads it whole; if hold-init is missing, confirm the Ship key again at the device." };

export class InstallHold {
  private seen: Record<string, number> = {};
  private bound?: { m: Map<string, string>; sig: string; n: number; d: string };
  private q = 0; private dirty = false;   // in start() or tell(): the outer save
  file?: { read: () => any; write: (v: unknown) => void; failed?: () => unknown[]; fail?: (f: Head) => void; heads?: () => string; bind?: (f: Head) => void;
    put?: (l: Head[]) => void; inited?: () => boolean; init?: () => void; stamp?: () => string; mend?: (t: string) => void };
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
      h.markErr = err(e).slice(0, 120);
      this.d.log(`installs: no mark written (${h.markErr}): held at the next start`);
      if (!had && this.file) this.d.fault(`Keeper couldn't write its install hold's mark (${h.markErr}). At its next start it holds every install as if restored, until your taps.`, "hold mark");
    }
    if (!had !== !h.markErr) this.put();
  }
  private put(): void { if (this.q) this.dirty = true; else this.d.save(); }
  private run<T>(f: () => T, save = true): T {
    this.q++;
    try { return f(); } finally { if (!--this.q && this.dirty) { this.dirty = false; if (save) this.d.save(); } }
  }
  // The key as the mark names it, confirmed.
  private key(): { key: KeyObject; enroll: string } | null {
    const p = this.d.pin(), m = (() => { try { return this.file?.read()?.next; } catch { return null; } })();
    return p?.confirmed && m?.enroll === p.enroll && m.fp === p.fp ? p : null;
  }
  private told(k: "journalErr" | "headsErr", why: string | null): void {
    const h = this.h, had = h[k];
    if (why) {
      this.bound = undefined; h[k] = why.slice(0, 120); this.d.log(`installs: ${k}: ${h[k]}`);
      if (!had) this.d.fault(PAGE[k].replace("%", h[k]!), `hold ${k.slice(0, -3)}`);
    } else if (had) { delete h[k]; this.d.log(`installs: ${k} cleared`); }
    if (!why !== !had) this.put();
  }
  // Each version's first head, read again when the file changes; never short of the checkpoint, past which mend cuts a torn line.
  private binds(fresh = false, mend = false): { m: Map<string, string>; ok: boolean } {
    const f = this.file, h = this.h, cp = h.cp ?? { n: 0, d: dig([], 0) }; let sig = "", why: string | null = null, m = this.bound?.m, l: string[] = [];
    try { why = f?.inited?.() === false ? "hold-init is missing" : null; sig = f?.stamp?.() ?? ""; } catch (e: any) { why ??= `not read: ${err(e)}`; }
    if (fresh || why || !m || this.bound!.sig !== sig) {
      try { l = (f?.heads?.() ?? "").split("\n"); } catch (e: any) { why ??= `not read: ${err(e)}`; }
      let torn = l.pop();
      if (torn && mend && l.length >= cp.n && dig(l, cp.n) === cp.d) try { f!.mend!(l.map((x) => `${x}\n`).join("")); torn = ""; this.d.log("installs: a torn binding cut"); } catch { /* a fault */ }
      m = new Map();
      for (const x of [...l, ...torn ? ["-"] : []]) {
        let b: any; try { b = JSON.parse(x); } catch { /* not whole */ }
        if (!isHead(b) || !b.head) why ??= "a line not whole"; else if (!m.has(`${b.app} ${b.version}`)) m.set(`${b.app} ${b.version}`, b.head);
      }
      if (l.length < cp.n || dig(l, cp.n) !== cp.d) why ??= `not the ${cp.n} line(s) acknowledged`;
      this.bound = { m, sig, n: l.length, d: dig(l, l.length) };
      if (why) this.told("headsErr", why);
    }
    return { m, ok: !h.headsErr };
  }
  private heads(app: string, version: string, named = this.h.named): string[] {
    return [...new Set([this.binds().m.get(`${app} ${version}`), ...named.filter((n) => n.app === app && n.version === version).map((n) => n.head)])].filter((x): x is string => !!x);
  }
  private fails(app: string, version: string, named?: Head[]): Head[] { const hs = this.heads(app, version, named); return (hs.length ? hs : [""]).map((head) => ({ app, version, head })); }
  private addFailed(list: unknown[]): number {
    const h = this.h; let n = 0;
    for (const f of list) if (isHead(f) && !h.failed.some((g) => sameHead(g, f as Head))) { const { app, version, head } = f as Head; h.failed.push({ app, version, head }); n++; }
    return n;
  }
  // The failed list, and its lines not whole. null: not read.
  private filed(): [Head[], number] | null {
    let raw: unknown[] = [];
    try { raw = this.file?.failed?.() ?? []; } catch (e: any) { this.told("journalErr", `not read: ${err(e)}`); return null; }
    const ok = raw.filter(isHead) as Head[], out: Head[] = [];
    for (const { app, version, head } of ok) if (!out.some((g) => sameHead(g, { app, version, head }))) out.push({ app, version, head });
    return [out, raw.length - ok.length];
  }
  // After core.ts's rewind rule; core saves.
  start(): void { this.run(() => {
    const s = this.h, m = (() => { try { return this.file?.read(); } catch { return null; } })(), next = m?.next;
    const filedGen = Number.isSafeInteger(next?.gen) ? next.gen : 0, inited = this.file?.inited?.() ?? true;
    const had = !!(m || s.mark || s.gen || s.named.length);   // never a first start
    if (!inited && !had) try { this.file?.init?.(); } catch (e: any) { this.told("headsErr", `its first start isn't recorded: ${err(e)}`); }
    if (!m && inited) this.d.log("installs: this disk was set up and its mark is gone: a restore");
    if (s.mark && m?.was === s.mark && next?.mark !== s.mark) { const n = this.d.st().hold = parseHold(next); n.headsErr ??= s.headsErr; n.journalErr ??= s.journalErr; }   // a crash between the writes
    const h = this.h, restored = !h.mark || (next?.mark !== h.mark && m?.was !== h.mark) || (h.gen ?? 0) < filedGen;
    if (restored) {
      this.d.log("installs: a new or restored state: all held");
      delete h.taps; delete h.challenges;
      const p = this.d.pin(), keep = !!p?.confirmed && !!m && h.enroll === p.enroll && h.fp === p.fp && next?.enroll === p.enroll && next?.fp === p.fp;
      if (keep) { h.enroll = p!.enroll; h.fp = p!.fp; } else { delete h.enroll; delete h.fp; }
      h.gen = Math.max(h.gen ?? 0, filedGen);
    }
    if (next?.cp?.n > (h.cp?.n ?? -1)) h.cp = next.cp;
    this.binds(true, !!m);
    const got = this.filed();
    let back = this.addFailed([...(Array.isArray(next?.failed) ? next.failed : []), ...got?.[0] ?? []]);
    for (const x of [next, h]) {
      const named = Array.isArray(x?.named) ? x.named.filter(isHead) as Head[] : [];
      for (const [app, a] of Object.entries(x?.apps ?? {}) as [string, any][]) {
        if (!REPORT_APPS.has(app) || !isInstall(a?.bad)) continue;
        back += this.addFailed(this.fails(app, a.bad.version, named));
      }
    }
    back += this.addFailed(this.h.failed.flatMap((f) => this.fails(f.app, f.version, [])));
    if (got) try {
      if (got[1]) this.told("journalErr", `${got[1]} line(s) not whole`);
      if (got[1] || h.failed.some((f) => !got[0].some((g) => sameHead(f, g)))) this.file?.put?.(h.failed);
      this.told("journalErr", null);
    } catch (e: any) { this.told("journalErr", `not written again: ${err(e)}`); }
    if (back) this.d.log(`installs: ${back} failed version(s) from the mark or the list beside it that the state didn't hold`);
    this.expire();
    if (restored) this.mark(h);
    if (this.bound) this.told("headsErr", null);
  }, false); }
  // A new key or enrollment (rotated: kept).
  keyed(rotated = false): void {
    const h = this.h, p = this.d.pin();
    if (rotated) { /* as it was */ } else if (p?.confirmed) {
      h.enroll = p.enroll; h.fp = p.fp;
      // hold-init missing: his key-confirm writes it; the bindings now are the checkpoint
      if (this.file?.inited?.() === false) try { this.file.init!(); delete h.cp; delete h.headsErr; const b = this.binds(true).ok && this.bound; if (b) h.cp = { n: b.n, d: b.d }; this.d.log("installs: hold-init written"); }
      catch (e: any) { this.told("headsErr", `hold-init not written: ${err(e)}`); }
    } else { delete h.enroll; delete h.fp; }
    delete h.challenges;
    this.mark(h);
  }

  // The install watch's, which saves.
  saw(app: string): void { this.seen[app] = this.mono(); }
  unseen(app: string): void { delete this.seen[app]; }
  well(app: string, r: Install): void {
    (this.h.apps[app] ??= {}).well = { version: r.version, since: r.since };
    for (const n of this.h.named) if (n.app === app && n.version === r.version) n.well = true;
  }
  bad(app: string, r: Install, why: string): boolean {
    const h = this.h, a = (h.apps[app] ??= {});
    if (same(a.bad, r)) return false;
    a.bad = { version: r.version, since: r.since }; delete a.well; delete h.taps?.[app]; delete h.challenges?.[app];
    a.pause = { at: this.d.now(), why: `${r.version} didn't work after its install: ${why}` };
    for (const f of this.fails(app, r.version)) {
      this.addFailed([f]);
      try { this.file?.fail?.(f); } catch (e: any) { this.told("journalErr", `${app} ${r.version} not appended: ${err(e)}`); }
    }
    this.d.log(`installs: ${app} is paused: ${a.pause.why}`);
    this.mark(h);
    return true;
  }

  // GET /installs.
  view(app: string, version: string, head: string): HoldAnswer {
    if (!REPORT_APPS.has(app)) return this.no("no install of that App is watched", 400);
    const h = this.h, a = h.apps[app] ?? {}, r = this.d.st().installs?.[app], known = !!r && this.mono() - this.seen[app] <= FRESH_MS, open = this.d.open(), { m, ok } = this.binds();
    const failed = (v: string) => { const hs = this.heads(app, v); return h.failed.some((f) => f.app === app && (f.version === v || hs.includes(f.head))); };
    const state = !known ? "not known" : failed(r.version) ? "failed" : same(a.well, r) ? "well" : r.watching ? "watching" : "not known";
    const stop = h.stopped ? "stopped" : h.taps?.running ? "running" : "not known", alone = !!h.taps?.alone;
    const paused_why = a.pause?.why ?? (h.taps?.[app] ? "" : "no tap on record"), paused = !!paused_why;
    const bound = m.get(`${app} ${version}`), offered = !VERSION.test(version) || !HEAD.test(head) ? "not known" : h.failed.some((f) => f.app === app && (f.version === version || f.head === head)) ? "failed"
      : !ok ? "not known" : bound !== head ? "not named" : "not failed";
    const why = [stop !== "running" && `the owner's Stop: ${stop}`, !alone && "his switch: off", paused && `paused: ${paused_why}`,
      state === "failed" ? `the installed version: failed (${r!.version} didn't work after an install, so it never counts as well)` : state !== "well" && `the installed version: ${state}`,
      open.length && `an install is open: ${open.join(", ")}`, !ok && `the head bindings: ${h.headsErr}`, offered !== "not failed" && `that head: ${offered}${offered === "not named" ? ` (${bound ? "another head is" : "none is"} named for ${version})` : ""}`, DRILL_WHY].filter(Boolean);
    return { status: 200, body: { app, auto: !why.length, why, stop, alone, paused, paused_why, state, version: known ? r.version : null, offered, mark_ok: !h.markErr, mark_error: h.markErr ?? null,
      journal_ok: !h.journalErr, journal_error: h.journalErr ?? null, heads_ok: ok, heads_error: h.headsErr ?? null } };
  }

  // Not saved: a stricter one holds, a looser is taken back.
  private commit(body: Record<string, unknown>, before?: Hold): HoldAnswer {
    this.d.log(`installs: ${body.status} ${body.say ?? ""}`);
    const ok = this.d.save(); this.dirty = false;
    if (ok) return { status: 200, body };
    if (before) this.d.st().hold = before;
    return this.no("not saved", 503);
  }
  private tighten(say: string, slot: string, signed = false): HoldAnswer {
    const h = this.h, at = this.d.now(), open = h.challenges?.[slot];
    if (!signed && open && at >= open.at && at - open.at <= CHALLENGE_MS) this.voided(slot, at);
    if (say === "stop") h.stopped ??= at;
    if (say === "pause") (h.apps[slot] ??= {}).pause ??= { at, why: "Cain asked for it" };
    delete h.taps?.[slot]; delete h.challenges?.[slot];
    this.mark(h);
    return this.commit({ status: "held", say });
  }
  // Three in a day for one hold: told once that day.
  private voided(slot: string, at: number): void {
    const h = this.h, v = ((h.voids ??= {})[slot] = [...(h.voids[slot] ?? []).filter((t) => at - t < DAY_MS), at].slice(-VOIDS_MAX)), said = (h.said ??= {});
    if (v.length < VOIDS_MAX || at - (said[slot] ?? -Infinity) < DAY_MS) return;
    said[slot] = at;
    const what = slot === "running" ? "your Stop" : slot === "alone" ? "your switch" : `the pause of ${slot}`;
    this.d.fault(`Your taps to loosen ${what} are being cancelled: Cain's App put the hold on again ${VOIDS_MAX} times today while your tap was on its way. If that wasn't you, look at Cain.`, "hold taps cancelled");
  }
  // POST /installs.
  tell(b: any): HoldAnswer { return this.run(() => this.ask(b)); }
  private ask(b: any): HoldAnswer {
    const what = b?.do, slot = b?.say, held = what === "stop" ? "running" : what === "ask" ? "alone" : what === "pause" && REPORT_APPS.has(b.app) ? b.app : "";
    if (held) return this.tighten(what, held);
    if (what === "word") return this.word(b.word);
    if (what !== "challenge" || !SLOTS.includes(slot)) return this.no("not a hold Keeper keeps", 400);
    const k = this.key(), c = (this.h.challenges ??= {}), at = this.d.now();
    if (!k) return this.no(this.d.pin() ? "the Ship key isn't confirmed: confirm it again at the device" : "no enrolled Ship key");
    if (!(at >= c[slot]?.at && at - c[slot].at <= CHALLENGE_MS)) c[slot] = { value: randomBytes(12).toString("hex"), at };
    return this.commit({ status: "challenge", challenge: c[slot].value, enroll: k.enroll });
  }
  private expire(): void {
    const h = this.h, at = this.d.now(), inst = this.d.st().installs ?? {};
    h.named = h.named.filter((n) => inst[n.app]?.version === n.version || at - (n.at ?? 0) <= NAMED_MS);
    for (const s in h.voids) if (!(h.voids[s] = h.voids[s].filter((t) => at - t < DAY_MS)).length) delete h.voids[s];
    for (const s in h.said) if (at - h.said[s] >= DAY_MS) delete h.said[s];
  }
  private name(c: any): HoldAnswer {
    const h = this.h;
    if (!isHead(c) || !c.head) return this.no("it doesn't name a head");
    const { m: binds, ok } = this.binds(), f = { app: c.app, version: c.version, head: c.head };
    if (!ok || h.journalErr) return this.no(`not verified: ${h.headsErr ?? h.journalErr}`, 503);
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
    try { this.file?.bind?.(f); } catch (e: any) { this.told("headsErr", `not written: ${err(e)}`); return this.no(`its binding isn't written (${err(e)})`, 503); }
    const b = this.binds(true).ok && this.bound;
    if (!b) return this.no(`not verified: ${h.headsErr}`, 503);
    h.cp = { n: b.n, d: b.d }; h.named.unshift({ ...f, at: this.d.now() }); this.mark(h);
    return this.commit({ status: "named" });
  }
  // "own1.<payload>.<signature>"
  private word(word: unknown): HoldAnswer {
    const k = this.key(), [own, body, sig, more] = typeof word === "string" && word.length <= 1000 ? word.split(".") : [], raw = Buffer.from(sig ?? "", "base64url");
    let c: any = null;
    try { if (k && own === "own1" && isId(body) && isId(sig) && more === undefined && raw.length === 64 && edVerify(null, Buffer.from(`own1.${body}`), k.key, raw)) c = JSON.parse(Buffer.from(body, "base64url").toString()); } catch { /* refused */ }
    if (c?.v !== 1 || c.kind !== "installs" || c.enroll !== k!.enroll) return this.no("it isn't signed by the link's Ship key for this");
    if (c.say === "head") return this.name(c);
    const h = this.h, at = this.d.now(), slot = c.say === "stop" ? "running" : c.say, ch = h.challenges?.[slot];
    if (!SLOTS.includes(slot) || !ch || c.challenge !== ch.value) return this.no("its challenge isn't the open one");
    delete h.challenges![slot]; this.mark(h);   // spent
    if (at < ch.at || at - ch.at > CHALLENGE_MS) { this.dirty = true; return this.no("its challenge is too old"); }
    if (c.say === "stop") return this.tighten("stop", slot, true);
    const before = structuredClone(h);
    (h.taps ??= {})[slot] = at;
    if (slot === "running") delete h.stopped; else delete h.apps[slot]?.pause;
    const r = this.commit({ status: "taken", say: slot }, before);
    if (r.status === 200) { this.mark(h); this.dirty = true; }
    return r;
  }
}
