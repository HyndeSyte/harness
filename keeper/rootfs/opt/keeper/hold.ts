// (0.4.0) What Keeper holds against an install with no tap (DOCS.md). Handed nothing that acts.
//   Only good news is a fact (the owner's taps, and well): missing, damaged or from a restored state, it is held.
//   Cain's token may make it stricter. Looser takes a word the link signs with its Ship key for the owner's tap (as core.ts
//   attestRotation), bound to the enrollment and a single-use challenge.
//   The mark tells a restore from a restart: each time something is taken back, a new id, written with the record to a file
//   Keeper's backups leave out (main.ts holdMark), then to the state. Same id: the same disk, however long it was off. The id
//   before it: a crash between the writes, so the file's record counts. Else: a restore.
import { type KeyObject, randomBytes, verify as edVerify } from "node:crypto";
import type { InstallRec } from "./install.ts";
import { REPORT_APPS } from "./report.ts";

export const CHALLENGE_MS = 10 * 60_000, FRESH_MS = 2 * 60_000;
export const DRILL_WHY = "Keeper keeps no record yet that its install watch was drilled";
const B64URL = /^[A-Za-z0-9_-]+$/, VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/, HEAD = /^[0-9a-f]{40}$/;
const SLOTS = ["running", "alone", ...REPORT_APPS.keys()];   // what a tap loosens: his Stop, his switch, an App's pause

interface Install { version: string; since: number }
interface AppHold { pause?: { at: number; why: string }; bad?: Install; well?: Install }
interface Head { app: string; version: string; head: string }   // head "": none was named for that version
// taps: when he loosened each slot. enroll: once confirmed on this disk. failed: never dropped. named: the newest 20 first.
export interface Hold { taps?: Record<string, number>; stopped?: number; apps: Record<string, AppHold>; failed: Head[]; named: Head[];
  mark?: string; enroll?: string; challenges?: Record<string, { value: string; at: number }> }
export const emptyHold = (): Hold => ({ apps: {}, failed: [], named: [] });
const ms = (v: any) => Number.isFinite(v) && v > 0, is = (re: RegExp, v: any) => typeof v === "string" && re.test(v), opt = (v: any, ok: (v: any) => boolean) => v === undefined || ok(v);
const isInstall = (v: any) => is(VERSION, v?.version) && ms(v.since), isId = (v: any) => is(B64URL, v);
const isHead = (v: any) => REPORT_APPS.has(v?.app) && is(VERSION, v.version) && (v.head === "" || is(HEAD, v.head));
const all = (ok: (v: any) => boolean) => (o: any) => o?.constructor === Object && Object.entries(o).every(([k, v]) => SLOTS.includes(k) && ok(v));
// Every part whole, or only what failed is kept, and all is held.
export function parseHold(raw: any): Hold {
  const failed = Array.isArray(raw?.failed) ? raw.failed.filter(isHead) : [];
  const whole = failed.length === raw?.failed?.length && Array.isArray(raw.named) && raw.named.every(isHead) && opt(raw.taps, all(ms)) && opt(raw.stopped, ms) && opt(raw.mark, isId) && opt(raw.enroll, isId)
    && opt(raw.challenges, all((c) => isId(c?.value) && ms(c.at))) && all((a) => !!a && opt(a.pause, (p) => ms(p?.at) && typeof p.why === "string") && opt(a.bad, isInstall) && opt(a.well, isInstall))(raw.apps);
  return whole ? raw : { ...emptyHold(), failed };
}

interface HoldDeps {
  now: () => number; get: () => Hold; set: (h: Hold) => void; save: () => boolean; log: (line: string) => void;
  key: () => { key: KeyObject; enroll: string } | null;   // pinned, and confirmed (or once confirmed on this disk)
  installs: () => Record<string, InstallRec>; open: () => string[];   // Keeper's own open attempts
}
interface HoldAnswer { status: number; body: Record<string, unknown> }
const same = (a: Install | undefined, b: Install) => a?.version === b.version && a.since === b.since;

export class InstallHold {
  private seen: Record<string, number> = {};   // when the watch last read each version
  file?: { read: () => any; write: (v: unknown) => void };   // main.ts holdMark
  constructor(private d: HoldDeps, public mono = () => performance.now()) {}
  private no(why: string, status = 409): HoldAnswer { this.d.log(`installs: refused: ${why}`); return { status, body: { status: "refused", why } }; }
  private mark(h: Hold): void {
    const was = h.mark; h.mark = randomBytes(8).toString("hex");
    try { this.file!.write({ was, next: h }); } catch { this.d.log("installs: no mark written: held at the next start"); }
  }
  // At Keeper's start, before the key's confirmation is judged there; the start saves.
  start(): void {
    const h = this.d.get(), m = this.file?.read(), k = this.d.key();
    if (!h.mark || (m?.next?.mark !== h.mark && m?.was !== h.mark)) { this.d.log("installs: a new or restored state: all held"); delete h.taps; delete h.challenges; delete h.enroll; return this.mark(h); }
    if (m.was === h.mark) this.d.set(parseHold(m.next));
    if (k) this.d.get().enroll = k.enroll;
  }

  // From the install watch, which saves them with its page. bad: true once per install, so a pause he ended stays ended.
  saw(app: string): void { this.seen[app] = this.mono(); }
  well(app: string, r: Install): void { (this.d.get().apps[app] ??= {}).well = { version: r.version, since: r.since }; }
  bad(app: string, r: Install, why: string): boolean {
    const h = this.d.get(), a = (h.apps[app] ??= {});
    if (same(a.bad, r)) return false;
    a.bad = { version: r.version, since: r.since }; delete a.well; delete h.taps?.[app]; delete h.challenges?.[app];
    a.pause = { at: this.d.now(), why: `${r.version} didn't work after its install: ${why}` };
    h.failed.push({ app, version: r.version, head: h.named.find((n) => n.app === app && n.version === r.version)?.head ?? "" });
    this.d.log(`installs: ${app} is paused until the owner's tap: ${a.pause.why}`);
    this.mark(h); return true;
  }

  // GET /installs: saves nothing. why: every reason against that head going in with no tap.
  view(app: string, version: string, head: string): HoldAnswer {
    if (!REPORT_APPS.has(app)) return this.no("no install of that App is watched", 400);
    const h = this.d.get(), a = h.apps[app] ?? {}, r = this.d.installs()[app], known = !!r && this.mono() - this.seen[app] <= FRESH_MS, open = this.d.open();
    const state = !known ? "not known" : same(a.well, r) ? "well" : same(a.bad, r) ? "bad" : r.watching ? "watching" : "not known";
    const stop = h.stopped ? "stopped" : h.taps?.running ? "running" : "not known", alone = !!h.taps?.alone;
    const paused_why = a.pause?.why ?? (h.taps?.[app] ? "" : "no tap of the owner's on record"), paused = !!paused_why;
    const offered = !VERSION.test(version) || !HEAD.test(head) ? "not known" : h.failed.some((f) => f.app === app && (f.version === version || f.head === head)) ? "failed" : "not failed";
    const why = [stop !== "running" && `the owner's Stop: ${stop}`, !alone && "his switch is off, or not known", paused && `paused: ${paused_why}`, state !== "well" && `the installed version: ${state}`,
      open.length && `an install is open: ${open.join(", ")}`, offered !== "not failed" && `that version and head: ${offered}`, DRILL_WHY].filter(Boolean);
    return { status: 200, body: { app, auto: !why.length, why, stop, alone, paused, paused_why, state, version: known ? r.version : null, offered } };
  }

  // On disk before it is answered. Not saved: a stricter one holds in memory, a looser one is taken back (before).
  private commit(body: Record<string, unknown>, before?: Hold): HoldAnswer {
    this.d.log(`installs: ${body.status} ${body.say ?? ""}`);
    if (this.d.save()) return { status: 200, body };
    if (before) this.d.set(before);
    return this.no("Keeper couldn't save its state", 503);
  }
  // Stricter. An open challenge is voided only where a tap is taken back, else Cain's token could void every tap to come. The
  // owner's own Stop, signed, spends it.
  private tighten(say: string, slot: string, signed = false): HoldAnswer {
    const h = this.d.get(), at = this.d.now(), news = signed || !!h.taps?.[slot];
    if (say === "stop") h.stopped ??= at;
    if (say === "pause") (h.apps[slot] ??= {}).pause ??= { at, why: "Cain asked for it" };
    delete h.taps?.[slot];
    if (news) { delete h.challenges?.[slot]; this.mark(h); }
    return this.commit({ status: "held", say });
  }
  // POST /installs {do, ...}: stop, ask, pause (app), challenge (say, a slot) or word (word).
  tell(b: any): HoldAnswer {
    const say = b?.do, slot = b?.say;
    if (say === "word") return this.word(b.word);
    if (say === "stop" || say === "ask") return this.tighten(say, say === "stop" ? "running" : "alone");
    if (say === "pause" && REPORT_APPS.has(b.app)) return this.tighten(say, b.app);
    if (say !== "challenge" || !SLOTS.includes(slot)) return this.no("not a hold Keeper keeps", 400);
    const k = this.d.key(), c = (this.d.get().challenges ??= {}), at = this.d.now();
    if (!k) return this.no("the Ship key isn't enrolled");
    // one still open is given again: asking never voids it
    if (!(at >= c[slot]?.at && at - c[slot].at <= CHALLENGE_MS)) c[slot] = { value: randomBytes(12).toString("hex"), at };
    return this.commit({ status: "challenge", challenge: c[slot].value, enroll: k.enroll });
  }
  // "own1.<payload>.<signature>", payload {v: 1, kind: "installs", say, enroll, ...}. say: a slot, or stop (as running), with
  // its challenge; or head, with none (app, version, head: what an install will bring).
  private word(word: unknown): HoldAnswer {
    const k = this.d.key(), [own, body, sig, more] = typeof word === "string" && word.length <= 1000 ? word.split(".") : [], raw = Buffer.from(sig ?? "", "base64url");
    let c: any = null;
    try { if (k && own === "own1" && isId(body) && isId(sig) && more === undefined && raw.length === 64 && edVerify(null, Buffer.from(`own1.${body}`), k.key, raw)) c = JSON.parse(Buffer.from(body, "base64url").toString()); } catch { /* refused below */ }
    if (c?.v !== 1 || c.kind !== "installs" || c.enroll !== k!.enroll) return this.no("it isn't signed by the link's Ship key for this");
    const h = this.d.get(), at = this.d.now(), slot = c.say === "stop" ? "running" : c.say, ch = h.challenges?.[slot];
    if (slot === "head" && isHead(c) && c.head && this.d.installs()[c.app]?.version !== c.version && !h.failed.some((f) => f.app === c.app && f.version === c.version)) {
      h.named = [{ app: c.app, version: c.version, head: c.head }, ...h.named].slice(0, 20);
      return this.commit({ status: "named" });
    }
    if (!SLOTS.includes(slot) || !ch || c.challenge !== ch.value) return this.no("its challenge isn't the open one");
    delete h.challenges![slot];   // spent, whatever comes next
    if (at < ch.at || at - ch.at > CHALLENGE_MS) return this.no("its challenge is too old");
    if (c.say === "stop") return this.tighten("stop", slot, true);
    const before = structuredClone(h);
    (h.taps ??= {})[slot] = at;
    if (slot === "running") delete h.stopped; else delete h.apps[slot]?.pause;
    return this.commit({ status: "taken", say: slot }, before);
  }
}
