// (0.4.0) What Keeper holds against an install with no tap (DOCS.md, "What Keeper holds about installs"). Handed nothing that acts.
//   Only good news is a fact (running, alone, clear, well): one that is missing, damaged or from a restored state is held.
//   Cain's token may make it stricter. Only the owner's tap makes it looser: a word the link signs with its Ship key for his
//   tap (as core.ts attestRotation), bound to the enrollment and a single-use challenge.
//   The mark tells a restored state from a restart. Every hold that takes something back makes a new id, written with the new
//   record to a file Keeper's backups leave out (main.ts holdMark), then to the state. Same id: the same disk, however long it
//   was off. The id before it: a crash between the two writes, so the file's record counts. Anything else: a restore.
import { type KeyObject, randomBytes, verify as edVerify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { InstallRec } from "./install.ts";
import { REPORT_APPS } from "./report.ts";

export const CHALLENGE_MS = 10 * 60_000, FRESH_MS = 2 * 60_000;
export const DRILL_WHY = "Keeper keeps no record yet that its install watch was drilled";
const B64URL = /^[A-Za-z0-9_-]+$/, VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/, HEAD = /^[0-9a-f]{40}$/;

interface Install { version: string; since: number }
interface AppHold { clear?: number; pause?: { at: number; why: string }; bad?: Install; well?: Install }
interface Head { app: string; version: string; head: string }   // head "": none was named for that version
// failed: never dropped. named: the last 20. enroll: the enrollment that was confirmed on this disk. challenges: the open one for
// each thing a tap can loosen (running, alone, or the App a clear is for).
export interface Hold { running?: number; stopped?: number; alone?: number; apps: Record<string, AppHold>; failed: Head[]; named: Head[];
  mark?: string; enroll?: string; challenges?: Record<string, { value: string; at: number }> }
export const emptyHold = (): Hold => ({ apps: {}, failed: [], named: [] });
// Every tap's word gone: after a restore, or when a part of the record isn't whole. well is the watch's own, and counts only
// while that very install is the installed one (view).
export function strict(h: Hold): Hold {
  delete h.running; delete h.alone; delete h.challenges; delete h.enroll;
  for (const a of Object.values(h.apps)) delete a.clear;
  return h;
}
const ms = (v: any) => Number.isFinite(v) && v > 0, is = (re: RegExp, v: any) => typeof v === "string" && re.test(v);
const isInstall = (v: any) => is(VERSION, v?.version) && ms(v.since);
const isHead = (v: any) => REPORT_APPS.has(v?.app) && is(VERSION, v.version) && (v.head === "" || is(HEAD, v.head));
const pick = (o: any, k: string, ok: (v: any) => boolean) => (ok(o?.[k]) ? { [k]: o[k] } : {});
export function parseHold(raw: any): Hold {
  const heads = (v: any) => (Array.isArray(v) ? v : []).filter(isHead), apps: Record<string, AppHold> = {};
  for (const app of REPORT_APPS.keys()) { const x = raw?.apps?.[app]; if (x) apps[app] = { ...pick(x, "clear", ms), ...pick(x, "pause", (p) => ms(p?.at) && typeof p.why === "string"), ...pick(x, "bad", isInstall), ...pick(x, "well", isInstall) }; }
  const h: Hold = { ...pick(raw, "running", ms), ...pick(raw, "stopped", ms), ...pick(raw, "alone", ms), apps, failed: heads(raw?.failed), named: heads(raw?.named), ...pick(raw, "mark", (v) => is(B64URL, v)), ...pick(raw, "enroll", (v) => is(B64URL, v)),
    ...pick(raw, "challenges", (v) => !!v && Object.values<any>(v).every((c) => typeof c?.value === "string" && ms(c.at))) };
  return isDeepStrictEqual(h, raw) && !(h.running && h.stopped) && !Object.values(apps).some((a) => a.clear && a.pause) ? h : strict(h);
}

interface HoldDeps {
  now: () => number; get: () => Hold; set: (h: Hold) => void; save: () => boolean; log: (line: string) => void;
  key: () => { key: KeyObject; enroll: string } | null;   // pinned, and confirmed (or once confirmed on this disk)
  mark: () => { read: () => any; write: (v: unknown) => void } | undefined;
  installs: () => Record<string, InstallRec>; open: () => string[];   // Keeper's own open attempts
}
interface HoldAnswer { status: number; body: Record<string, unknown> }
const same = (a: Install | undefined, b: Install) => a?.version === b.version && a.since === b.since;

export class InstallHold {
  private seen: Record<string, number> = {};   // when the watch last read each installed version
  constructor(private d: HoldDeps, public mono = () => performance.now()) {}
  private no(why: string, status = 409): HoldAnswer { this.d.log(`installs: refused: ${why}`); return { status, body: { status: "refused", why } }; }

  private unmarked = false;                                  // the last mark couldn't be written
  private mark(h: Hold): boolean {
    const was = h.mark ?? ""; h.mark = randomBytes(8).toString("hex");
    try { this.d.mark()!.write({ was, next: h }); this.unmarked = false; } catch { this.unmarked = true; this.d.log("installs: couldn't write the mark: held at the next start"); }
    return !this.unmarked;
  }
  // At Keeper's start, before it judges its key's confirmation; the start saves.
  start(): void {
    const h = this.d.get(), m = this.d.mark()?.read(), k = this.d.key();
    if (h.mark && m?.next?.mark === h.mark) { if (k) h.enroll = k.enroll; return; }
    if (h.mark && m?.was === h.mark) return this.d.set(parseHold(m.next));
    this.d.log("installs: no mark of this disk: stopped, asked first and paused until the owner's taps");
    this.mark(strict(h));
  }

  // From the install watch, which saves them with its page. bad: true once per install, so it can't set again a pause he ended.
  saw(app: string): void { this.seen[app] = this.mono(); }
  bad(app: string, r: Install, why: string): boolean {
    const h = this.d.get(), a = (h.apps[app] ??= {});
    if (same(a.bad, r)) return false;
    a.bad = { version: r.version, since: r.since }; delete a.well; delete a.clear; delete h.challenges?.[app];
    a.pause = { at: this.d.now(), why: `${r.version} didn't work after its install: ${why}` };
    h.failed.push({ app, version: r.version, head: h.named.find((n) => n.app === app && n.version === r.version)?.head ?? "" });
    this.d.log(`installs: ${app} is paused until the owner's tap: ${a.pause.why}`);
    this.mark(h);
    return true;
  }
  well(app: string, r: Install): void { (this.d.get().apps[app] ??= {}).well = { version: r.version, since: r.since }; }

  // GET /installs: nothing is saved. why: every reason against that head going in with no tap.
  view(app: string, version: string, head: string): HoldAnswer {
    if (!REPORT_APPS.has(app)) return this.no("Keeper watches no install of that App", 400);
    const h = this.d.get(), a = h.apps[app] ?? {}, r = this.d.installs()[app], known = !!r && this.mono() - this.seen[app] <= FRESH_MS, open = this.d.open();
    const state = !known ? "not known" : same(a.well, r) ? "well" : same(a.bad, r) ? "bad" : r.watching ? "watching" : "not known";
    const stop = h.stopped ? "stopped" : h.running ? "running" : "not known", paused = !a.clear;
    const paused_why = a.clear ? "" : a.pause?.why ?? "no tap of the owner's on record";
    const offered = !VERSION.test(version) || !HEAD.test(head) ? "not known" : h.failed.some((f) => f.app === app && (f.version === version || f.head === head)) ? "failed" : "not failed";
    const why = [stop === "running" ? "" : `the owner's Stop: ${stop}`, h.alone ? "" : "his switch is off, or not known", paused ? `paused: ${paused_why}` : "",
      state === "well" ? "" : `the installed version: ${state}`, open.length ? `an install is open: ${open.join(", ")}` : "",
      offered === "not failed" ? "" : `that version and head: ${offered}`, DRILL_WHY].filter(Boolean);
    return { status: 200, body: { app, auto: !why.length, why, stop, alone: !!h.alone, paused, paused_why, state, version: known ? r.version : null, offered } };
  }

  // On disk before it is answered. Not saved: a stricter one still holds in memory, a looser one is taken back.
  private commit(body: Record<string, unknown>, before?: Hold, marked = true): HoldAnswer {
    if (this.d.save() && marked) { this.d.log(`installs: ${body.status} ${body.say ?? ""}`); return { status: 200, body }; }
    if (before) this.d.set(before);
    return this.no("Keeper couldn't save its state", 503);
  }
  // Stricter. It voids the open challenge only where it takes back what he had loosened: else Cain's token could void his tap
  // for ever. His own Stop, signed, voids every one, so the link always signs it.
  private tighten(say: string, app: string, signed = false): HoldAnswer {
    const h = this.d.get(), now = this.d.now(), a = say === "pause" ? (h.apps[app] ??= {}) : {}, news = signed || !!(say === "stop" ? h.running : say === "ask" ? h.alone : a.clear);
    if (say === "stop") { h.stopped ??= now; delete h.running; } else if (say === "ask") delete h.alone; else { a.pause ??= { at: now, why: "Cain asked for it" }; delete a.clear; }
    if (signed) delete h.challenges;
    else if (news) delete h.challenges?.[say === "stop" ? "running" : say === "ask" ? "alone" : app];
    return this.commit({ status: "held", say }, undefined, news || this.unmarked ? this.mark(h) : true);
  }
  // POST /installs {do, ...}: stop, ask, pause (app), challenge (say, app) or word (word).
  tell(b: any): HoldAnswer {
    const what = b?.do, app = b?.app;
    if (what === "word") return this.word(b.word);
    if (what === "stop" || what === "ask" || (what === "pause" && REPORT_APPS.has(app))) return this.tighten(what, app);
    if (what !== "challenge" || !(b.say === "running" || b.say === "alone" || (b.say === "clear" && REPORT_APPS.has(app)))) return this.no("not a hold Keeper keeps", 400);
    const k = this.d.key(), all = (this.d.get().challenges ??= {}), slot = b.say === "clear" ? app : b.say, age = this.d.now() - all[slot]?.at;
    if (!k) return this.no("the Ship key isn't enrolled");
    const body = () => ({ status: "challenge", challenge: all[slot].value, enroll: k.enroll });
    if (age >= 0 && age <= CHALLENGE_MS) return { status: 200, body: body() };   // still open: asking again never voids it
    all[slot] = { value: randomBytes(12).toString("hex"), at: this.d.now() };
    return this.commit(body());
  }
  // "own1.<payload>.<signature>", payload {v: 1, kind: "installs", say, app, enroll, ...}. Looser, with its challenge: running,
  // alone (his switch on), clear (app's pause). With none: stop, and head (app, version, head: what an install is about to bring).
  private word(word: unknown): HoldAnswer {
    const k = this.d.key(), p = typeof word === "string" && word.length <= 1000 ? word.split(".") : [], sig = Buffer.from(p[2] ?? "", "base64url");
    let c: any = null;
    try { if (k && p.length === 3 && p[0] === "own1" && is(B64URL, p[1]) && is(B64URL, p[2]) && sig.length === 64 && edVerify(null, Buffer.from(`own1.${p[1]}`), k.key, sig)) c = JSON.parse(Buffer.from(p[1], "base64url").toString()); } catch { /* refused below */ }
    if (!c) return this.no("it isn't signed by the link's enrolled Ship key");
    const of = c.say === "clear" || c.say === "head";
    if (c.v !== 1 || c.kind !== "installs" || c.enroll !== k!.enroll || !["running", "alone", "clear", "stop", "head"].includes(c.say) || (of ? !REPORT_APPS.has(c.app) : c.app !== "")) return this.no("it isn't a word of the owner's about installs");
    if (c.say === "stop") return this.tighten("stop", "", true);
    const h = this.d.get(), now = this.d.now(), slot = c.app || c.say, ch = h.challenges?.[slot];
    if (c.say === "head") {
      if (!isHead(c) || !c.head || this.d.installs()[c.app]?.version === c.version || h.failed.some((f) => f.app === c.app && f.version === c.version)) return this.no("no head was named, or that version was installed already");
      h.named = [...h.named.filter((n) => n.app !== c.app || n.version !== c.version), { app: c.app, version: c.version, head: c.head }].slice(-20);
      return this.commit({ status: "named" });
    }
    if (!ch || c.challenge !== ch.value) return this.no("its challenge isn't the open one");
    delete h.challenges![slot];   // spent, whatever comes next
    if (now < ch.at || now - ch.at > CHALLENGE_MS) return this.no("its challenge is over 10 minutes old");
    const before = structuredClone(h);
    if (c.say === "running") { h.running = now; delete h.stopped; }
    else if (c.say === "alone") h.alone = now;
    else { const a = (h.apps[c.app] ??= {}); a.clear = now; delete a.pause; }
    return this.commit({ status: "taken", say: c.say }, before);
  }
}
