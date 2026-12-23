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
//               GOOD_READS (an App that keeps coming and going).
// It pings by itself, apart from Keeper's page queue: an unsent page here can't lapse the phone test or close Cain's gate.
import { parseReport, REPORT_APPS, reportUrl } from "./report.ts";

export const WATCH_MS = 15 * 60_000;
export const GOOD_READS = 31;                    // reads 30 seconds apart: 15 minutes from the first to the last
export const BAD_READS = 10;
export const GAP_MS = 5 * 60_000;                // a longer gap between reads is time not watched: it doesn't count toward WATCH_MS
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

// since: when Keeper first saw that version. watching: it isn't known to work yet. told: the page went out and its "working
// again" is owed (kept through a newer install, so one trouble is one page). at: the last poll while watching.
export interface InstallRec { version: string; since: number; at?: number; watching?: true; told?: true }
// A record that isn't whole is dropped: the version is then kept afresh, and the next install is watched.
export function parseInstalls(raw: unknown): Record<string, InstallRec> {
  const out: Record<string, InstallRec> = {};
  for (const app of REPORT_APPS.keys()) {
    const x = (raw as any)?.[app];
    if (typeof x?.version !== "string" || !VERSION.test(x.version) || !(Number(x.since) > 0)) continue;
    out[app] = { version: x.version, since: Number(x.since), ...(Number(x.at) > 0 ? { at: Number(x.at) } : {}), ...(x.watching === true ? { watching: true } : {}), ...(x.told === true ? { told: true } : {}) };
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

export interface InstallDeps {
  now: () => number;
  alert: () => { url: string; why: string };                                    // core.ts installAlert: url "" while off, and why
  info: (slug: string) => Promise<{ version: string; state: string } | null>;   // the Supervisor; null: no answer
  read: (url: string | null) => Promise<unknown>;                               // report.ts readReport
  ping: (url: string, body: string) => Promise<boolean>;                        // true: Healthchecks took it
  recs: () => Record<string, InstallRec>;                                       // the records, in Keeper's state
  save: () => void;
  log: (line: string) => void;
  name: (slug: string) => string;
}

export class InstallWatch {
  private busy = false;
  private alertSaid: string | null = null;
  // The last reads of the version under watch, true a good one. Not kept: after a restart Keeper takes reads of its own.
  private reads = new Map<string, boolean[]>();
  private unsent = new Set<string>();
  constructor(private d: InstallDeps, private limitMs = 20_000) {}
  // No wait here is longer than limitMs, past each call's own timeout: one that hangs can't stop the watch for good.
  private async within<T, F>(p: Promise<T>, late: F): Promise<T | F> {
    let t: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([p, new Promise<F>((r) => { t = setTimeout(() => r(late), this.limitMs); })]); } catch { return late; } finally { clearTimeout(t); }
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
        if (url && !(await this.within(this.d.ping(`${url}/log`, "Keeper's install watch is on"), false))) this.d.log("install watch: Healthchecks didn't take a test ping to harness_alert: check that address");
      }
      if (!url) return;
      for (const [slug, port] of Object.entries(apps)) {
        try { await this.one(slug, port, url); } catch { /* a poll that throws is a missed read, never a verdict */ }
      }
    } finally { this.busy = false; }
  }
  private async one(slug: string, port: number, url: string): Promise<void> {
    const d = this.d, who = d.name(slug), recs = d.recs();
    const info = await this.within(d.info(slug), null);
    // The Supervisor doesn't answer: what is installed isn't known. Nothing is judged, and the reads from before don't count.
    if (!info || !VERSION.test(info.version)) { this.reads.delete(slug); return; }
    const now = d.now();
    let r = recs[slug];
    if (r?.version !== info.version) {
      d.log(`install watch: ${who} ${info.version} ${r ? `was installed over ${r.version}: watched until it has worked for 15 minutes` : "is installed; its next install is watched"}`);
      r = recs[slug] = { version: info.version, since: now, ...(r ? { watching: true } : {}), ...(r?.told ? { told: true } : {}) };
      this.reads.delete(slug); this.unsent.delete(slug);
      d.save();
    }
    if (!r.watching) return;
    // Time not watched (Keeper or the Supervisor away, the device's clock moved either way) is taken out of the wait.
    const gap = now - (r.at ?? r.since);
    if (gap < 0 || gap > GAP_MS) { r.since += gap; this.reads.delete(slug); }
    r.at = now;
    const why = notWorking(r.version, await this.within(d.read(reportUrl(slug, port)), null), info.state);
    const reads = [...(this.reads.get(slug) ?? []), !why].slice(-GOOD_READS), row = reads.slice(-BAD_READS), failed = reads.filter((ok) => !ok).length;
    this.reads.set(slug, reads);
    if (!failed && reads.length === GOOD_READS) {
      if (r.told && !(await this.tell(slug, url, `${who} ${r.version} is working again: it has answered and said it is well for 15 minutes.`))) return;
      delete r.watching; delete r.told; delete r.at;
      d.save();
      return d.log(`install watch: ${who} ${r.version} works: it answered and said it is well for 15 minutes`);
    }
    const age = now - r.since;
    const bad = !!why && ((age >= WATCH_MS && row.length === BAD_READS && !row.some(Boolean)) || (age >= 2 * WATCH_MS && failed >= BAD_READS));
    if (!bad || r.told) return;
    // told only once Healthchecks took it. Until then the next failed read tries again, and an App that comes good first pages no one.
    if (await this.tell(slug, `${url}/fail`, `${who} ${r.version} isn't working after ${Math.floor(age / 60_000)} minutes of Keeper watching it: ${why}. Keeper only watches: it changed nothing. It will say once when ${who} has worked again for 15 minutes.`)) { r.told = true; d.save(); }
  }
  private async tell(slug: string, url: string, line: string): Promise<boolean> {
    const ok = await this.within(this.d.ping(url, line), false);
    if (ok) { this.unsent.delete(slug); this.d.log(`owner: ${line}`); }
    else if (!this.unsent.has(slug)) { this.unsent.add(slug); this.d.log(`install watch: Healthchecks didn't take this line, tried again at each poll: ${line}`); }
    return ok;
  }
}
