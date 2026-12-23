// (0.4.0) What Keeper holds against an install going in with no tap, and its read-only answer about installs (DOCS.md, "What
// Keeper holds about installs"). It is handed the state, its save, the Ship key, two reads and the log: nothing that acts.
//   Only good news is a fact (running, alone, clear, well), so one that is missing, damaged, from an older Keeper or from a
//   rewound state reads as stopped, off, paused or not known; never as fine.
//   Any call with Cain's token may make it stricter. Only the owner's tap makes it looser: a word the link signs with its Ship
//   key once it checked the tap is his (as core.ts attestRotation), bound to the enrollment and to a single-use challenge.
//   Every Stop, ask, pause and bad install voids the open challenge, so a word from before it never undoes it.
import { type KeyObject, randomBytes, verify as edVerify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { InstallRec } from "./install.ts";
import { REPORT_APPS } from "./report.ts";

export const CHALLENGE_MS = 10 * 60_000;
export const DRILL_WHY = "Keeper keeps no record yet that its install watch was drilled";
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/, HEAD = /^[0-9a-f]{40}$/;

export interface Install { version: string; since: number }
export interface AppHold { clear?: number; pause?: { at: number; why: string }; bad?: Install; well?: Install }
export interface Head { app: string; version: string; head: string }   // head "": none was named for that version
// running, alone, clear: when his signed word said so. failed: never dropped. named: the last 20 heads named before an install.
export interface Hold { running?: number; stopped?: number; alone?: number; apps: Record<string, AppHold>; failed: Head[]; named: Head[]; challenge?: { value: string; at: number } }
export const emptyHold = (): Hold => ({ apps: {}, failed: [], named: [] });
// Every looser fact gone: after a rewind, and when any part of the record isn't whole.
export function strict(h: Hold): Hold {
  delete h.running; delete h.alone; delete h.challenge;
  for (const a of Object.values(h.apps)) { delete a.clear; delete a.well; }
  return h;
}
const ms = (v: any) => Number.isFinite(v) && v > 0, is = (re: RegExp, v: any) => typeof v === "string" && re.test(v);
const isInstall = (v: any) => is(VERSION, v?.version) && ms(v.since);
const isHead = (v: any) => REPORT_APPS.has(v?.app) && is(VERSION, v.version) && (v.head === "" || is(HEAD, v.head));
const pick = (o: any, k: string, ok: (v: any) => boolean) => (ok(o?.[k]) ? { [k]: o[k] } : {});
export function parseHold(raw: any): Hold {
  const heads = (v: any) => (Array.isArray(v) ? v : []).filter(isHead), apps: Record<string, AppHold> = {};
  for (const app of REPORT_APPS.keys()) { const x = raw?.apps?.[app]; if (x) apps[app] = { ...pick(x, "clear", ms), ...pick(x, "pause", (p) => ms(p?.at) && typeof p.why === "string"), ...pick(x, "bad", isInstall), ...pick(x, "well", isInstall) }; }
  const h: Hold = { ...pick(raw, "running", ms), ...pick(raw, "stopped", ms), ...pick(raw, "alone", ms), apps, failed: heads(raw?.failed), named: heads(raw?.named), ...pick(raw, "challenge", (c) => typeof c?.value === "string" && ms(c.at)) };
  return isDeepStrictEqual(h, raw) && !(h.running && h.stopped) && !Object.values(apps).some((a) => a.clear && a.pause) ? h : strict(h);
}

export interface HoldDeps {
  now: () => number; get: () => Hold; set: (h: Hold) => void; save: () => boolean; log: (line: string) => void;
  key: () => { key: KeyObject; enroll: string } | null;      // the pinned, confirmed Ship key and its enrollment
  installs: () => Record<string, InstallRec>;                // the install watch's records
  open: () => string[];                                      // Keeper's own open attempts
}
export interface HoldAnswer { status: number; body: Record<string, unknown> }
const same = (a: Install | undefined, b: Install) => a?.version === b.version && a.since === b.since;

export class InstallHold {
  // Set by main.ts: the watch is on and read that App's installed version just now. Until then nothing is known.
  fresh: (app: string) => boolean = () => false;
  constructor(private d: HoldDeps) {}
  private no(why: string, status = 409): HoldAnswer { this.d.log(`installs: refused: ${why}`); return { status, body: { status: "refused", why } }; }

  // From the install watch, which saves it with its page. True when it is news: once per install, so a pause he ended isn't
  // set again by the same one.
  bad(app: string, r: Install, why: string): boolean {
    const h = this.d.get(), a = (h.apps[app] ??= {});
    if (same(a.bad, r)) return false;
    a.bad = { version: r.version, since: r.since }; delete a.well; delete a.clear; delete h.challenge;
    a.pause = { at: this.d.now(), why: `${r.version} didn't work after its install: ${why}` };
    h.failed.push({ app, version: r.version, head: h.named.find((n) => n.app === app && n.version === r.version)?.head ?? "" });
    this.d.log(`installs: ${app} is paused until the owner's tap: ${a.pause.why}`);
    return true;
  }
  well(app: string, r: Install): void { (this.d.get().apps[app] ??= {}).well = { version: r.version, since: r.since }; }

  // GET /installs: nothing is saved. why: every reason Keeper knows against that head going in with no tap; auto only when
  // there is none. The link's own checks, its own Stop among them, come on top.
  view(app: string, version: string, head: string): HoldAnswer {
    if (!REPORT_APPS.has(app)) return { status: 400, body: { status: "refused", why: "Keeper watches no install of that App" } };
    const h = this.d.get(), a = h.apps[app] ?? {}, r = this.d.installs()[app], known = !!r && this.fresh(app), open = this.d.open();
    const state = !known ? "not known" : same(a.well, r) ? "well" : same(a.bad, r) ? "bad" : r.watching ? "watching" : "not known";
    const stop = h.stopped ? "stopped" : h.running ? "running" : "not known", paused = !a.clear;
    const paused_why = a.clear ? "" : a.pause?.why ?? "no tap of the owner's that ends the pause is on record";
    const offered = !VERSION.test(version) || !HEAD.test(head) ? "not known" : h.failed.some((f) => f.app === app && (f.version === version || f.head === head)) ? "failed" : "not failed";
    const why = [stop === "running" ? "" : `the owner's Stop: ${stop}`, h.alone ? "" : "his switch is off, or not known", paused ? `paused: ${paused_why}` : "",
      state === "well" ? "" : `the installed version: ${state}`, known && r.open ? "trouble Keeper found is still open" : "", open.length ? `an install is open: ${open.join(", ")}` : "",
      offered === "not failed" ? "" : `that version and head: ${offered}`, DRILL_WHY].filter(Boolean);
    return { status: 200, body: { app, auto: !why.length, why, stop, alone: !!h.alone, paused, paused_why, state, version: known ? r.version : null, offered, at: new Date(this.d.now()).toISOString() } };
  }

  // On disk before it is answered. A stricter change that couldn't be saved still holds in memory; a looser one is taken back.
  private commit(body: Record<string, unknown>, before?: Hold): HoldAnswer {
    if (this.d.save()) return { status: 200, body };
    if (before) this.d.set(before);
    return this.no("Keeper couldn't save its state", 503);
  }
  // POST /installs {do, ...}, from Cain's link.
  tell(b: any): HoldAnswer {
    const h = this.d.get(), now = this.d.now(), what = b?.do, app = b?.app;
    if (what === "word") return this.word(b.word);
    if (what === "challenge") {                                       // for one tap of his; the one before it is void
      const k = this.d.key();
      if (!k) return this.no("the Ship key isn't enrolled, so the owner's word can't be verified");
      h.challenge = { value: randomBytes(12).toString("hex"), at: now };
      return this.commit({ challenge: h.challenge.value });
    }
    if (what === "stop") { h.stopped ??= now; delete h.running; }
    else if (what === "ask") delete h.alone;
    else if (!REPORT_APPS.has(app)) return this.no("not a hold Keeper keeps, or not an App whose installs it watches", 400);
    else if (what === "pause") { const a = (h.apps[app] ??= {}); a.pause ??= { at: now, why: "Cain asked for it" }; delete a.clear; }
    else if (what === "head" && b.head !== "" && isHead(b)) {         // the head an install is about to bring; not changed after it
      if (this.d.installs()[app]?.version === b.version || h.failed.some((f) => f.app === app && f.version === b.version)) return this.no(`${b.version} was installed already`);
      h.named = [...h.named.filter((n) => n.app !== app || n.version !== b.version), { app, version: b.version, head: b.head }].slice(-20);
      return this.commit({ status: "named" });
    } else return this.no("not a hold Keeper keeps", 400);
    delete h.challenge;
    this.d.log(`installs: ${what}${what === "pause" ? ` ${app}` : ""}: held until the owner's tap`);
    return this.commit({ status: "held" });
  }
  // Looser, and only this way: "own1.<payload>.<signature>", payload {v: 1, kind: "installs", say, app, enroll, challenge}.
  // say: running (Turn back on), alone (his switch on), clear (that App's pause ends; app is "" for the other two).
  private word(word: unknown): HoldAnswer {
    const k = this.d.key(), p = typeof word === "string" && word.length <= 1000 ? word.split(".") : [];
    let c: any = null;
    try { if (k && p.length === 3 && p[0] === "own1" && edVerify(null, Buffer.from(`own1.${p[1]}`), k.key, Buffer.from(p[2], "base64url"))) c = JSON.parse(Buffer.from(p[1], "base64url").toString()); } catch { /* refused below */ }
    if (!c) return this.no("it isn't signed by the link's enrolled Ship key (Cain's own word never counts)");
    if (c.v !== 1 || c.kind !== "installs" || !(c.say === "clear" ? REPORT_APPS.has(c.app) : (c.say === "running" || c.say === "alone") && c.app === "")) return this.no("it isn't a word of the owner's about installs");
    const h = this.d.get(), ch = h.challenge, now = this.d.now();
    if (!ch || c.challenge !== ch.value || c.enroll !== k!.enroll) return this.no("its challenge isn't the open one (used, or something was held since): it needs a new tap");
    delete h.challenge;                                               // spent, whatever comes next
    if (now < ch.at || now - ch.at > CHALLENGE_MS) return this.no("its challenge is over 10 minutes old: it needs a new tap");
    const before = structuredClone(h);
    if (c.say === "running") { h.running = now; delete h.stopped; }
    else if (c.say === "alone") h.alone = now;
    else { const a = (h.apps[c.app] ??= {}); a.clear = now; delete a.pause; }
    this.d.log(`installs: the owner's tap: ${c.say} ${c.app}`);
    return this.commit({ status: "taken" }, before);
  }
}
