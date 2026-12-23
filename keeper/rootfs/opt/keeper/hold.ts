// (0.4.0) What Keeper holds against an install going in without the owner's tap, and its read-only answer about installs
// (DOCS.md, "What Keeper holds about installs"): a pause after a bad install, the versions and heads that failed, and a copy of
// the owner's Stop and of his switch, kept here so that a restore of Cain from an older backup brings none of them back.
// It answers and holds: it is handed the state, its save, the Ship key, two reads of the watch and the log, and nothing that
// can install, restart, back up, restore or land.
//   Only good news is kept as a fact (running, alone, clear, well), so a fact that is missing, damaged, from an older Keeper or
//   from a rewound state reads as stopped, off, paused or not known; never as fine.
//   Any call with Cain's App token may make it stricter (stop, ask, pause). Only the owner's tap makes it looser: a word the
//   link signs with its Ship key after checking the tap is his, as for the old key's rotation (core.ts attestRotation), bound to
//   the current enrollment and to a single-use challenge. Every Stop, ask, pause and bad install voids the open challenge, so
//   a word from before it never undoes it.
import { type KeyObject, randomBytes, verify as edVerify } from "node:crypto";
import { REPORT_APPS } from "./report.ts";
import type { InstallRec } from "./install.ts";

export const CHALLENGE_MS = 10 * 60_000;         // a challenge is good this long, and used once
export const NAMED_MAX = 20;                     // the heads named for coming installs that are kept, per App
export const DRILL_WHY = "Keeper keeps no record yet that its install watch was drilled";
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/, HEAD = /^[0-9a-f]{40}$/, B64URL = /^[A-Za-z0-9_-]+$/;
export const LOOSER = ["running", "alone", "clear"] as const, STRICTER = ["stop", "ask", "pause"] as const;

export interface Install { version: string; since: number }          // one install of an App: its version, and when it was first seen
export interface AppHold { clear?: number; pause?: { at: number; why: string }; bad?: Install; well?: Install }
export interface Head { app: string; version: string; head: string }  // head "": the link named none for that version
// running, alone: when his signed word said so. stopped: when Stop was last told. failed: never dropped. named: heads the link
// named before their install, so that a version that fails is remembered by its head too.
export interface Hold { running?: number; stopped?: number; alone?: number; apps: Record<string, AppHold>; failed: Head[]; named: Head[]; challenge?: { value: string; at: number } }
export const emptyHold = (): Hold => ({ apps: {}, failed: [], named: [] });

const ms = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const isObj = (v: any) => !!v && typeof v === "object" && !Array.isArray(v);
const isInstall = (v: any): v is Install => isObj(v) && typeof v.version === "string" && VERSION.test(v.version) && ms(v.since);
const isHead = (v: any): v is Head => isObj(v) && REPORT_APPS.has(v.app) && typeof v.version === "string" && VERSION.test(v.version) && typeof v.head === "string" && (v.head === "" || HEAD.test(v.head));
// Every fact that makes it looser, gone: after a rewind, and when any part of the record isn't whole.
export function strict(h: Hold): Hold {
  delete h.running; delete h.alone; delete h.challenge;
  for (const a of Object.values(h.apps)) { delete a.clear; delete a.well; }
  return h;
}
// One part that can't be read makes the whole record strict; what can be read of the failed heads, the pauses and Stop is kept.
export function parseHold(raw: any): Hold {
  const h = emptyHold();
  if (!isObj(raw)) return h;
  let whole = isObj(raw.apps) && Array.isArray(raw.failed) && Array.isArray(raw.named);
  const take = <T>(v: unknown, ok: (x: any) => x is T): T | undefined => { if (v === undefined) return undefined; if (ok(v)) return v; whole = false; return undefined; };
  const heads = (v: unknown) => (Array.isArray(v) ? v : []).flatMap((x) => { const y = take(x, isHead); return y ? [{ app: y.app, version: y.version, head: y.head }] : []; });
  h.failed = heads(raw.failed); h.named = heads(raw.named);
  for (const k of ["running", "stopped", "alone"] as const) { const v = take(raw[k], ms); if (v) h[k] = v; }
  for (const [app, x] of Object.entries<any>(isObj(raw.apps) ? raw.apps : {})) {
    if (!REPORT_APPS.has(app) || !isObj(x)) { whole = false; continue; }
    const a: AppHold = {}, clear = take(x.clear, ms), p = take(x.pause, (v): v is NonNullable<AppHold["pause"]> => isObj(v) && ms(v.at) && typeof v.why === "string");
    if (clear) a.clear = clear;
    if (p) a.pause = { at: p.at, why: p.why.slice(0, 300) };
    for (const k of ["bad", "well"] as const) { const v = take(x[k], isInstall); if (v) a[k] = { version: v.version, since: v.since }; }
    if (a.clear && a.pause) whole = false;
    h.apps[app] = a;
  }
  const c = raw.challenge;
  if (isObj(c) && typeof c.value === "string" && /^[0-9a-f]{24}$/.test(c.value) && ms(c.at)) h.challenge = { value: c.value, at: c.at };
  if (h.running && h.stopped) whole = false;
  return whole ? h : strict(h);
}

export interface HoldDeps {
  now: () => number;
  get: () => Hold; set: (h: Hold) => void;                          // the record, in Keeper's state
  save: () => boolean;
  key: () => { key: KeyObject; enroll: string } | null;             // the pinned, confirmed Ship key and its enrollment; null: none
  installs: () => Record<string, InstallRec>;                       // the install watch's records
  open: () => string[];                                             // Keeper's own open attempts
  log: (line: string) => void;
}
export interface HoldAnswer { status: number; body: Record<string, unknown> }
const same = (a: Install | undefined, b: Install) => !!a && a.version === b.version && a.since === b.since;

export class InstallHold {
  // Set by main.ts: whether the watch is on and read that App's installed version just now. Until then nothing is known.
  fresh: (app: string) => boolean = () => false;
  constructor(private d: HoldDeps) {}
  private no(why: string, status = 409): HoldAnswer { this.d.log(`installs: refused: ${why}`); return { status, body: { status: "refused", why } }; }

  // -- from the install watch, in the same state write as its page: the caller saves ------------------------------------
  // True when it is news. Once per install, so a pause he cleared isn't set again by the same bad install.
  bad(app: string, r: Install, why: string): boolean {
    const h = this.d.get(), a = (h.apps[app] ??= {}), it = { version: r.version, since: r.since };
    if (same(a.bad, it)) return false;
    a.bad = it; delete a.well; delete a.clear; delete h.challenge;
    a.pause = { at: this.d.now(), why: `${r.version} didn't work after its install: ${why}`.slice(0, 300) };
    const head = h.named.find((n) => n.app === app && n.version === r.version)?.head ?? "";
    if (!h.failed.some((f) => f.app === app && f.version === r.version && f.head === head)) h.failed.push({ app, version: r.version, head });
    this.d.log(`installs: ${app} is paused until the owner's tap: ${a.pause.why}`);
    return true;
  }
  well(app: string, r: Install): void { (this.d.get().apps[app] ??= {}).well = { version: r.version, since: r.since }; }

  // -- the answer: read only, nothing is saved ----------------------------------------------------------------------------
  // why holds every reason Keeper knows against that head going in with no tap; auto is true only when there is none. The
  // link's own checks, its own Stop among them, come on top.
  view(app: string, version: string, head: string): HoldAnswer {
    if (!REPORT_APPS.has(app)) return { status: 400, body: { status: "refused", why: "Keeper watches no install of that App" } };
    const h = this.d.get(), a = h.apps[app] ?? {}, r = this.d.installs()[app], known = !!r && this.fresh(app);
    const state = !known ? "not known" : same(a.well, r) ? "well" : same(a.bad, r) ? "bad" : r.watching ? "watching" : "not known";
    const stop = h.stopped ? "stopped" : h.running ? "running" : "not known", paused = !a.clear;
    const pausedWhy = a.clear ? "" : a.pause?.why ?? "no tap of the owner's that ends the pause is on record";
    const offered = !VERSION.test(version) || !HEAD.test(head) ? "not known" : h.failed.some((f) => f.app === app && (f.version === version || f.head === head)) ? "failed" : "not failed";
    const open = this.d.open();
    const why = [stop === "running" ? "" : stop === "stopped" ? "the owner's Stop is on" : "whether the owner has stopped everything isn't known",
      h.alone ? "" : "the owner is asked first (his switch is off, or not known)", paused ? `installs with no tap are paused (${pausedWhy})` : "",
      state === "well" ? "" : state === "bad" ? "the installed version doesn't work" : state === "watching" ? "an install is still being watched" : "it isn't known whether the installed version works",
      known && r.open ? "trouble Keeper found is still open" : "", open.length ? `an install is open (${open.join(", ")})` : "",
      offered === "failed" ? "that version or head failed before" : offered === "not known" ? "no version and head were named" : "", DRILL_WHY].filter(Boolean);
    return { status: 200, body: { app, auto: !why.length, why, stop, alone: !!h.alone, paused, paused_why: pausedWhy, install: { state, version: known ? r.version : null, since: known ? new Date(r.since).toISOString() : null }, offered, at: new Date(this.d.now()).toISOString() } };
  }

  // -- from Cain's link ------------------------------------------------------------------------------------------------------
  // A change that must be on disk before it is answered. A stricter one that couldn't be saved still holds in memory; a looser
  // one is taken back.
  private commit(before: Hold | null, ok: Record<string, unknown>): HoldAnswer {
    let saved = false; try { saved = this.d.save(); } catch { /* not saved */ }
    if (saved) return { status: 200, body: ok };
    if (before) this.d.set(before);
    return this.no("Keeper couldn't save its state", 503);
  }
  // Stricter: Stop, "ask me first", or a pause of one App. No signature: it can only hold more.
  hold(what: string, app: string): HoldAnswer {
    const h = this.d.get(), now = this.d.now();
    if (what === "pause" && !REPORT_APPS.has(app)) return this.no("Keeper watches no install of that App", 400);
    if (what === "stop") { h.stopped ??= now; delete h.running; }
    else if (what === "ask") delete h.alone;
    else if (what === "pause") { const a = (h.apps[app] ??= {}); if (!a.pause) a.pause = { at: now, why: "Cain asked for it" }; delete a.clear; }
    else return this.no("not a hold Keeper keeps", 400);
    delete h.challenge;
    this.d.log(`installs: ${what}${what === "pause" ? ` ${app}` : ""} is held until the owner's tap`);
    return this.commit(null, { status: "held", what });
  }
  // The head an install is about to bring, named by the link as it lands. A version already installed keeps the head it has.
  name(app: string, version: string, head: string): HoldAnswer {
    if (!REPORT_APPS.has(app) || !VERSION.test(version) || !HEAD.test(head)) return this.no("no App, version and head were named", 400);
    const h = this.d.get(), was = h.named.find((n) => n.app === app && n.version === version);
    if (was?.head === head) return { status: 200, body: { status: "named" } };
    if (this.d.installs()[app]?.version === version || h.failed.some((f) => f.app === app && f.version === version)) return this.no(`${version} was installed already`);
    h.named = [...h.named.filter((n) => n !== was), { app, version, head }].slice(-NAMED_MAX);
    return this.commit(null, { status: "named" });
  }
  // A fresh challenge, for one tap of his. The one before it is void.
  challenge(): HoldAnswer {
    const k = this.d.key();
    if (!k) return this.no("the Ship key isn't enrolled, so the owner's word can't be verified");
    const h = this.d.get();
    h.challenge = { value: randomBytes(12).toString("hex"), at: this.d.now() };
    return this.commit(null, { challenge: h.challenge.value, enroll_id: k.enroll });
  }
  // Looser, and only this way: "own1.<payload>.<signature>", payload {v: 1, kind: "installs", say, app, enroll, challenge}.
  // say: running (Turn back on), alone (his switch on), clear (that App's pause ends; app "" for the other two).
  word(word: unknown): HoldAnswer {
    const k = this.d.key(), parts = typeof word === "string" && word.length <= 1000 ? word.split(".") : [], bytes = (t: string) => Buffer.from(t, "base64url");
    if (!k) return this.no("the Ship key isn't enrolled, so the owner's word can't be verified");
    let c: any = null;
    if (parts.length === 3 && parts[0] === "own1" && B64URL.test(parts[1]) && B64URL.test(parts[2])) {
      try { if (bytes(parts[2]).length === 64 && edVerify(null, Buffer.from(`own1.${parts[1]}`), k.key, bytes(parts[2]))) c = JSON.parse(bytes(parts[1]).toString("utf8")); } catch { c = null; }
    }
    if (!isObj(c)) return this.no("it isn't signed by the link's Ship key (Cain's own word never counts)");
    if (c.v !== 1 || c.kind !== "installs" || !LOOSER.includes(c.say) || (c.say === "clear" ? !REPORT_APPS.has(c.app) : c.app !== "")) return this.no("it isn't a word of the owner's about installs");
    const h = this.d.get(), ch = h.challenge, now = this.d.now();
    if (!ch || c.challenge !== ch.value || c.enroll !== k.enroll) return this.no("its challenge isn't the one open now (used, or something was stopped or paused since): it needs a new tap");
    delete h.challenge;                                               // spent, whatever comes next
    if (now < ch.at || now - ch.at > CHALLENGE_MS) { this.d.save(); return this.no("its challenge is over 10 minutes old: it needs a new tap"); }
    const before = structuredClone(h);
    if (c.say === "running") { h.running = now; delete h.stopped; }
    else if (c.say === "alone") h.alone = now;
    else { const a = (h.apps[c.app] ??= {}); a.clear = now; delete a.pause; }
    const r = this.commit(before, { status: "taken", say: c.say });
    if (r.status === 200) this.d.log(`installs: the owner's tap: ${c.say}${c.app ? ` ${c.app}` : ""}`);
    return r;
  }
  // Keeper's own state was rewound (a restore, or a long stop): what it holds may be from before a Stop or a bad install.
  rewound(): void { strict(this.d.get()); this.d.log("installs: Keeper's state may be an older one: stopped, asked first and paused until the owner's taps"); }
}
