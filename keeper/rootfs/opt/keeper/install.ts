// (0.3.0) The install watch: a new version of an App on option report (Harness) that doesn't come up working is told once
// through its own alert check (option harness_alert), with no word from Cain or Discord (DOCS.md, "A new Harness version
// that doesn't work"). It is handed two reads, the state's save, the log and a ping, so nothing here can restart, install,
// back up or restore. Off (nothing read, nothing kept) while harness_alert is empty.
//   an install  the installed version differs from the one kept. The first version seen is only kept; a restart, a rebuild
//               or a crash of the same version is no install.
//   works       GOOD_READS reads in a row (15 minutes) naming the installed version with status ok: longer than the 10
//               minutes Harness takes to call a hung loop stuck.
//   doesn't     after WATCH_MS of watching that version, never earlier: BAD_READS failed reads in a row (5 minutes), so a
//               slow start, a restart or a backup is no verdict; or, at twice that time, BAD_READS failed among the last
//               GOOD_READS (an App that keeps coming and going), whatever the read that makes it.
// Time watched is counted on a monotonic clock while Keeper runs and checkpointed in the record: a change of the device's
// clock moves nothing, and the time Keeper itself was down, or a gap over GAP_MS, isn't counted.
// It pings by itself, apart from Keeper's page queue: an unsent page here can't lapse the phone test or close Cain's gate.
// What it owes the owner is kept in the record's outbox, in order, until Healthchecks took it, through restarts and new
// versions, and addressed to one check (a hash of its URL): a change of harness_alert drops what the old check was owed, and
// tells the new one about trouble still open, so a "working again" only ever goes to a check that got the trouble.
import { createHash } from "node:crypto";
import { NOT_200, parseReport, REPORT_APPS, reportUrl } from "./report.ts";

export const WATCH_MS = 15 * 60_000;
export const GOOD_READS = 31;                    // reads 30 seconds apart: 15 minutes from the first to the last
export const BAD_READS = 10;
export const GAP_MS = 5 * 60_000;                // a longer gap between reads is time not watched: it doesn't count toward WATCH_MS
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const ID = /^[0-9a-f]{16}$/;
const OUT_MAX = 20;

// The check a message is for, never its address: the ping URL is the check's secret, so the state keeps only a hash of it.
export function checkKey(url: string): string { return createHash("sha256").update(url).digest("hex").slice(0, 16); }

// to: the check (checkKey). ok: a "working again", sent to the check itself; otherwise the trouble, sent to its /fail.
export interface Notice { to: string; ok: boolean; line: string }
// since: when Keeper first saw that version. watching: it isn't known to work yet. watched: the time it has been watched, ms.
// open: trouble was found and no version has worked since (kept through a newer install, so one trouble is one page).
// to: the check the open trouble was addressed to, the only one its "working again" goes to. out: messages owed, in order.
export interface InstallRec { version: string; since: number; watched?: number; watching?: true; open?: true; to?: string; out?: Notice[] }
// A record that isn't whole is dropped: the version is then kept afresh, and the next install is watched.
export function parseInstalls(raw: unknown): Record<string, InstallRec> {
  const out: Record<string, InstallRec> = {};
  for (const app of REPORT_APPS.keys()) {
    const x = (raw as any)?.[app];
    if (typeof x?.version !== "string" || !VERSION.test(x.version) || !(Number(x.since) > 0)) continue;
    const owed: Notice[] = (Array.isArray(x.out) ? x.out : []).filter((n: any) => typeof n?.to === "string" && ID.test(n.to) && typeof n.ok === "boolean" && typeof n.line === "string" && n.line.length <= 500)
      .map((n: any) => ({ to: n.to, ok: n.ok, line: n.line })).slice(-OUT_MAX);
    const open = x.open === true && typeof x.to === "string" && ID.test(x.to);
    out[app] = { version: x.version, since: Number(x.since), ...(Number(x.watched) > 0 ? { watched: Number(x.watched) } : {}), ...(x.watching === true ? { watching: true } : {}),
      ...(open ? { open: true, to: x.to } : {}), ...(owed.length ? { out: owed } : {}) };
  }
  return out;
}

const SAYS: Record<string, string> = { starting: "it is still starting", stuck: "it says it is stuck", degraded: "it is held by a problem it found as it started" };
// Why a read isn't good, in plain words; "" when it is. raw: readReport's answer; state: the Supervisor's word on the App.
// Only versions and these fixed words: nothing else the App said.
export function notWorking(version: string, raw: unknown, state: string): string {
  if (raw === null || raw === undefined) return state === "stopped" || state === "error" ? "Home Assistant shows it isn't running" : "it doesn't answer";
  const rep = parseReport(raw);
  if (!rep) return "its answer can't be read";
  if (rep.version !== version) return `version ${rep.version} is still the one answering`;
  return rep.status === "ok" ? "" : SAYS[rep.status] ?? "it doesn't say whether it is well";
}

// Each call is handed a signal, aborted when the watch stops waiting for it: a late answer, or a late ping, never lands.
export interface InstallDeps {
  now: () => number;                                                            // the wall clock: only for since
  mono: () => number;                                                           // a monotonic clock, ms: time watched
  alert: () => { url: string; why: string };                                    // core.ts installAlert: url "" while off, and why
  info: (slug: string, signal: AbortSignal) => Promise<{ version: string; state: string } | null>;   // the Supervisor; null: no answer
  read: (url: string | null, signal: AbortSignal) => Promise<unknown>;          // report.ts readReport
  ping: (url: string, body: string, signal: AbortSignal) => Promise<boolean>;   // true: Healthchecks took it
  recs: () => Record<string, InstallRec>;                                       // the records, in Keeper's state
  save: () => void;
  log: (line: string) => void;
  name: (slug: string) => string;
}

export class InstallWatch {
  private busy = false;
  private alertSaid: string | null = null;
  // The last reads of the version under watch, true a good one, and the monotonic time of the last. Not kept: after a
  // restart Keeper takes reads of its own, and the time it was down isn't counted.
  private reads = new Map<string, boolean[]>();
  private last = new Map<string, number>();
  private unsent = new Set<string>();
  // (0.4.0) The undo (undo.ts), set by main.ts, alone backs up and restores; due: it starts once a bad page is sent.
  undo?: import("./undo.ts").Undo;
  private due = new Map<string, () => boolean>();
  private get did(): string { return this.undo ? "Keeper adds a line on whether it put the version before back. " : "Keeper only watches: it changed nothing. "; }
  constructor(private d: InstallDeps, private limitMs = 20_000) {}
  // No wait here is longer than limitMs, past each call's own timeout: one that hangs can't stop the watch for good, and
  // it is aborted then, so it can't complete afterwards.
  private async within<T, F>(call: (signal: AbortSignal) => Promise<T>, late: F): Promise<T | F> {
    const ctl = new AbortController();
    let t: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([call(ctl.signal), new Promise<F>((r) => { t = setTimeout(() => { ctl.abort(); r(late); }, this.limitMs); })]);
    } catch { ctl.abort(); return late; } finally { clearTimeout(t); }
  }
  // One poll at a time: one still running when the next is due makes that one a no-op.
  async poll(apps: Record<string, number>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const { url, why } = this.d.alert();
      if (this.alertSaid !== (url || why)) {
        this.alertSaid = url || why;
        this.d.log(url ? "install watch: on" : `install watch: off: ${why}`);
        // A log ping changes nothing at the check and pages no one.
        if (url && !(await this.within((s) => this.d.ping(`${url}/log`, "Keeper's install watch is on", s), false))) this.d.log("install watch: Healthchecks didn't take a test ping to harness_alert: check that address");
      }
      // Time switched off isn't watched.
      if (!url) { this.last.clear(); this.reads.clear(); return; }
      const key = checkKey(url);
      for (const [slug, port] of Object.entries(apps)) {
        try { this.address(slug, key); await this.one(slug, port, key); } catch { /* a poll that throws is a missed read, never a verdict */ }
        try { await this.flush(slug, url, key); } catch { /* tried again at the next poll */ }
        if (this.due.get(slug)?.()) this.due.delete(slug);
      }
    } finally { this.busy = false; }
  }
  // harness_alert names another check than the one the record's messages are for: what the old one is owed is dropped, and
  // trouble still open is told to the new one, so its "working again" has a trouble before it.
  private address(slug: string, key: string): void {
    const r = this.d.recs()[slug];
    if (!r || (!r.out?.some((n) => n.to !== key) && (!r.open || r.to === key))) return;
    const dropped = r.out?.filter((n) => n.to !== key).length ?? 0;
    r.out = r.out?.filter((n) => n.to === key);
    if (r.open && r.to !== key) { r.to = key; (r.out ??= []).unshift(...this.trouble(slug, r)); }
    if (!r.out?.length) delete r.out;
    this.d.save();
    this.d.log(`install watch: harness_alert names another check${dropped ? `: ${dropped} message(s) owed to the old one are dropped` : ""}${r.open ? `${dropped ? ";" : ":"} the trouble still open is told to the new one` : ""}`);
  }
  // The trouble's message, again for a new check (its words say only that it was found, as the first did).
  private trouble(slug: string, r: InstallRec): Notice[] {
    const who = this.d.name(slug);
    return [{ to: r.to!, ok: false, line: `${who} ${r.version} isn't working: Keeper found it so while watching it after an install and no version has worked since. ${this.did}It will say once when ${who} has worked again for 15 minutes.` }];
  }
  private async one(slug: string, port: number, key: string): Promise<void> {
    const d = this.d, who = d.name(slug), recs = d.recs();
    const info = await this.within((s) => d.info(slug, s), null);
    // The Supervisor doesn't answer: what is installed isn't known. Nothing is judged, and the reads from before don't count.
    if (!info || !VERSION.test(info.version)) {
      this.reads.delete(slug);
      this.undo?.read(slug, "", await this.within((s) => d.read(reportUrl(slug, port), s), null));
      return;
    }
    const mono = d.mono();
    let r = recs[slug];
    this.undo?.seen(slug, info.version, r?.version !== info.version, info.state);
    if (r?.version !== info.version) {
      d.log(`install watch: ${who} ${info.version} ${r ? `was installed over ${r.version}: watched until it has worked for 15 minutes` : "is installed; its next install is watched"}`);
      r = recs[slug] = { version: info.version, since: d.now(), ...(r ? { watching: true } : {}), ...(r?.open ? { open: true, to: r.to } : {}), ...(r?.out ? { out: r.out } : {}) };
      this.reads.delete(slug); this.last.delete(slug);
      d.save();
    }
    if (!r.watching) return void this.undo?.read(slug, r.version, await this.within((s) => d.read(reportUrl(slug, port), s), null));
    // Time watched, on the monotonic clock, between two polls of this run: a gap over GAP_MS (Keeper or the Supervisor away)
    // isn't counted, and the reads from before it don't count either. The first poll after a start counts nothing.
    const prev = this.last.get(slug), gap = prev === undefined ? -1 : mono - prev;
    if (gap >= 0 && gap <= GAP_MS) r.watched = (r.watched ?? 0) + gap;
    else if (prev !== undefined) this.reads.delete(slug);
    this.last.set(slug, mono);
    d.save();                                                 // the checkpoint: a restart keeps the time watched so far
    const raw = await this.within((s) => d.read(reportUrl(slug, port), s), null);
    const odd = this.undo?.read(slug, r.version, raw) ?? "", why = notWorking(r.version, raw === NOT_200 ? null : raw, info.state) || odd;
    const reads = [...(this.reads.get(slug) ?? []), !why].slice(-GOOD_READS), row = reads.slice(-BAD_READS), failed = reads.filter((ok) => !ok).length;
    this.reads.set(slug, reads);
    if (!failed && reads.length === GOOD_READS) {
      if (r.open) (r.out ??= []).push({ to: r.to!, ok: true, line: `${who} ${r.version} is working again: it has answered and said it is well for 15 minutes.` });
      const put = this.undo?.well(slug, r.version);          // (0.4.0) every "works" verdict disarms the undo's backup
      if (r.open && put) r.out!.at(-1)!.line += put;
      delete r.watching; delete r.open; delete r.to; delete r.watched;
      this.reads.delete(slug); this.last.delete(slug);
      d.save();
      return d.log(`install watch: ${who} ${r.version} works: it answered and said it is well for 15 minutes`);
    }
    const age = r.watched ?? 0;
    // The row needs this read failed; the count among the last GOOD_READS is judged on its own.
    const bad = (age >= WATCH_MS && !!why && row.length === BAD_READS && !row.some(Boolean)) || (age >= 2 * WATCH_MS && failed >= BAD_READS);
    const more = r.open && this.undo?.over(slug, r.version, bad);   // (0.4.0)
    if (more) { r.out = [...(r.out ?? []), { to: r.to!, ok: false, line: more }].slice(-OUT_MAX); d.save(); }
    if (!bad || r.open) return;
    const what = why || `${failed} of its last ${reads.length} reads failed`;
    r.open = true; r.to = key;
    (r.out ??= []).push({ to: key, ok: false, line: `${who} ${r.version} isn't working after ${Math.floor(age / 60_000)} minutes of Keeper watching it: ${what}. ${this.did}It will say once when ${who} has worked again for 15 minutes.` });
    r.out = r.out.slice(-OUT_MAX);
    d.save();
    // (0.4.0) the undo starts once this page is sent
    const n = r.out.at(-1)!, v = r.version, state = info.state, undo = this.undo;
    if (undo) this.due.set(slug, () => !d.recs()[slug]?.out?.includes(n) && (undo.start(slug, v, raw, state, (line) => {
      const q = d.recs()[slug];
      if (q) { q.out = [...(q.out ?? []), { to: q.to ?? key, ok: false, line }].slice(-OUT_MAX); d.save(); }
    }), true));
  }
  // The messages owed, in order, each until Healthchecks took it; one not taken holds those after it.
  private async flush(slug: string, url: string, key: string): Promise<void> {
    const r = this.d.recs()[slug];
    while (r?.out?.length && r.out[0].to === key) {
      const n = r.out[0], tag = `${slug} ${n.ok} ${n.line}`;
      if (!(await this.within((s) => this.d.ping(n.ok ? url : `${url}/fail`, n.line, s), false))) {
        if (!this.unsent.has(tag)) { this.unsent.add(tag); this.d.log(`install watch: Healthchecks didn't take this line, tried again at each poll: ${n.line}`); }
        return;
      }
      this.unsent.delete(tag);
      r.out.shift();
      if (!r.out.length) delete r.out;
      this.d.save();
      this.d.log(`owner: ${n.line}`);
    }
  }
}
