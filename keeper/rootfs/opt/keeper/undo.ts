// (0.4.0) The undo (DOCS.md, "The undo"): a backup of Harness when Cain's link asks, and one restore of it after the
// install watch's bad verdict, only of a version that never ran (never shown started, never answered). The backup is armed
// in memory, bound to the next version, and any doubt disarms it for good, with the reason the page gives.
import { randomBytes } from "node:crypto";
import { type BackupInfo, REGISTRAR } from "./core.ts";
import { GAP_MS, type InstallRec } from "./install.ts";
import { type AppReport, NOT_200, parseReport, REPORT_APPS, reportUrl } from "./report.ts";
import type { supervisor } from "./supervisor.ts";

export const MAX_AGE_MS = 5 * 60_000, MAX_OLD_MS = 60 * 60_000, ASK_AGAIN_MS = 10 * 60_000, SAID_MS = 2 * 60_000, UNDO_MS = 5 * 60_000, MIN_FREE = 1024 ** 3, KEEP = 2;
export const GIVE_UP = 30;                             // polls: 15 minutes
const GO = ["error", "startup"];                       // never started

// snaps: Keeper's backups (slug: once read back whole). tried: the restore asked, of to over bad (failed: told it didn't
// work; over: closed); n: polls bad stayed since. bad: every version tried for.
type Snap = { name: string; slug?: string; version: string; build: string };
export interface UndoRec { snaps: Snap[]; tried?: { bad: string; to: string; build: string; n: number; state: "sent" | "failed" | "over" }; bad: string[] }
// Harness's outward work: the first three 0 at the backup, and none may move after it.
const out = (r?: AppReport | null) => ["outbox_queued", "handover_queue", "outward_unsettled", "outbox_dead", "record_errors"].map((k) => r?.invariants[k] ?? NaN).join(), CALM = /^0,0,0,\d+,\d+$/;
const heard = (who: string, raw: unknown, r = parseReport(raw)) => `${who} ${r ? `${r.version} build ${r.build} answered (${r.status})` : `answered ${raw === NOT_200 ? "with an HTTP error" : "in a way Keeper can't read"}`}`;
const RUN = /^[\w.:-]{1,80}$/;
export function parseUndo(raw: any): Record<string, UndoRec> {
  const out: Record<string, UndoRec> = {}, str = (v: unknown) => typeof v === "string";
  for (const app of REPORT_APPS.keys()) {
    const x = raw?.[app], t = x?.tried;
    if (!Array.isArray(x?.snaps)) continue;
    out[app] = { snaps: x.snaps.filter((s: any) => [s?.name, s?.version, s?.build].every(str)), bad: [x.bad].flat().filter(str),
      ...([t?.bad, t?.to, t?.build].every(str) && ["sent", "failed", "over"].includes(t.state) ? { tried: { ...t, n: Number(t.n) || 0 } } : {}) };
  }
  return out;
}

export interface UndoDeps {
  mono: () => number;
  installs: () => Record<string, InstallRec>;
  recs: () => Record<string, UndoRec>;
  save: () => boolean;                             // false: not on disk
  log: (line: string) => void;
  name: (slug: string) => string;
  read: (url: string | null) => Promise<unknown>;  // a non-200 counts as an answer
  ms?: number; end?: number;                       // tests: shorter deadlines
  ports: () => Record<string, number>;             // option report
  keys: { store(name: string, key: string): boolean; load(name: string): string | null; drop(name: string): boolean };
  sup: Pick<ReturnType<typeof supervisor>, "appInfo" | "makeBackup" | "backupInfo" | "backups" | "deleteBackup" | "restore" | "diskFree" | "busy">;
}
export type Asked = { status: "ok" | "pending" | "refused"; why?: string };
// That App alone, that version, protected, not empty.
const whole = (b: BackupInfo | null, slug: string, version: string) => !!b && b.protected === true && b.addons.length === 1 && b.addons[0].slug === slug && b.addons[0].version === version && (b.sizeBytes ?? b.size ?? 0) > 0;

export class Undo {
  // The armed backup (to: the version it is bound to; c: out() at the backup), or why none.
  private armed = new Map<string, { name: string; version: string; build: string; run: string; mono: number; to?: string; c: string } | string>();
  private making = new Map<string, string>();
  private gen = new Map<string, number>();         // moved by another run's ask: a make arms only if it didn't
  private said = new Map<string, [string, number, string]>();
  private beat = new Map<string, number>();
  private odd = new Map<string, boolean>();
  private born = new Map<string, number>();        // when this run first knew a backup (steady clock)
  private task = new Set<string>();
  constructor(private d: UndoDeps) {}
  private w<T, F>(p: Promise<T>, late: F, ms = 30_000): Promise<T | F> {
    let t: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([p.catch(() => late), new Promise<F>((r) => { t = setTimeout(r, Math.min(ms, this.d.ms ?? ms), late); })]).finally(() => clearTimeout(t));
  }
  private rec(slug: string): UndoRec { return (this.d.recs()[slug] ??= { snaps: [], bad: [] }); }
  private no = (say: (l: string) => void, why: string) => say(`Keeper did not put the version before it back: ${why}. It changed nothing.`);
  private off(slug: string, why: string): void {
    if (typeof this.armed.get(slug) !== "object") return;
    this.armed.set(slug, why);
    this.d.log(`undo: off: ${why}`);
  }
  // POST /snapshot, per Ship run: pending while made, ok while armed, a refusal once. Another run's ask voids the backup
  // armed and any being made.
  ask(caller: string | null, slug: string, run: string): Asked {
    if (caller !== REGISTRAR || !REPORT_APPS.has(slug) || !RUN.test(run)) return { status: "refused", why: "only Cain's link asks, only for Harness, naming its run" };
    const a = this.armed.get(slug), no = this.said.get(slug), mono = this.d.mono(), m = this.making.get(slug);
    if (m === run) return { status: "pending" };
    if (m === undefined && typeof a === "object" && a.run === run && (a.to !== undefined || mono - a.mono < ASK_AGAIN_MS)) return { status: "ok" };
    this.gen.set(slug, (this.gen.get(slug) ?? 0) + 1);
    this.off(slug, "a new backup was asked for since");
    if (m !== undefined) return { status: "refused", why: "a backup for another Ship run was being made: neither is used" };
    if (this.said.delete(slug) && no![2] === run && mono - no![1] < SAID_MS) return { status: "refused", why: no![0] };
    this.making.set(slug, run);
    void this.make(slug, run, this.gen.get(slug)!).catch((e) => `it failed (${String(e?.name ?? e).slice(0, 40)})`).then((why) => {
      if (why) { this.said.set(slug, [why, this.d.mono(), run]); this.d.log(`undo: no backup: ${why}`); }
    }).finally(() => this.making.delete(slug));
    return { status: "pending" };
  }
  // Before a backup: nothing else running in Home Assistant, and room.
  private async clear(slug: string): Promise<string> {
    const busy = await this.w(this.d.sup.busy(slug), null), free = await this.w(this.d.sup.diskFree(), null);
    if (!busy) return "Home Assistant's job list can't be read";
    if (busy.length) return `Home Assistant is busy with something else (${busy[0]})`;
    return (free ?? 0) >= MIN_FREE ? "" : "under 1 GB is free on the device, or that can't be read";
  }
  // "": made and armed. Only of a version the watch has no doubt about, ok now with nothing waiting.
  private async make(slug: string, run: string, g: number): Promise<string> {
    const d = this.d, who = d.name(slug), u = this.rec(slug), r = d.installs()[slug], full = "Keeper couldn't write the backup's key or its own record (a full disk?)";
    if (d.mono() - (this.beat.get(slug) ?? -Infinity) > GAP_MS) return "the install watch isn't running (harness_alert), so nothing would be put back";
    const look = async () => [await this.w(d.sup.appInfo(slug), null), parseReport(await this.w(d.read(reportUrl(slug, d.ports()[slug])), null))] as const;
    const [info, rep] = await look();
    if (!r || r.watching || r.open || info?.version !== r.version || info.state !== "started") return `Keeper hasn't seen the installed ${who} work`;
    if (rep?.version !== r.version || rep.status !== "ok") return `${who} doesn't say it is well right now`;
    if (!CALM.test(out(rep))) return `${who} has messages or changes waiting, or Keeper can't read that, and a restore could lose or repeat them`;
    const stop = await this.clear(slug);
    if (stop) return stop;
    const snap: Snap = { name: `keeper-undo-${rep.version}-${randomBytes(4).toString("hex")}`, version: rep.version, build: rep.build }, key = randomBytes(32).toString("hex");
    u.snaps.push(snap); this.born.set(snap.name, d.mono());
    if (!d.keys.store(snap.name, key) || !d.save()) return full;
    const b = await this.w(d.sup.makeBackup(slug, snap.name, key), { why: "no answer in time" } as { why: string; none?: boolean }, 300_000);
    // Home Assistant made nothing: its record and key go at once. Otherwise it may yet be made: tidy finds it.
    if ("why" in b) { if (b.none) { u.snaps.splice(u.snaps.indexOf(snap), 1); d.keys.drop(snap.name); d.save(); } return `Home Assistant didn't make the backup (${b.why})`; }
    const [now, again] = await look();
    if (!whole(await this.w(d.sup.backupInfo(b.slug), null), slug, snap.version) || now?.version !== snap.version || again?.version !== snap.version || again?.build !== snap.build) return `the backup made isn't a whole one of ${who} ${snap.version} ${snap.build}`;
    snap.slug = b.slug;
    if (!d.save()) { delete snap.slug; return full; }
    if (out(again) !== out(rep)) return `${who}'s outward work moved while the backup was made`;
    const why = "another Ship run asked for a backup while this one was made";
    if (this.gen.get(slug) !== g) return (this.armed.set(slug, why), why);
    this.armed.set(slug, { name: snap.name, version: snap.version, build: snap.build, run, mono: d.mono(), c: out(rep) });
    d.log(`undo: backup ${snap.name} is made`);
    // Only backups made here are deleted, found by the name Keeper gave (and the slug, once known); the newest KEEP stay.
    const keep = u.snaps.filter((x) => x.slug).slice(-KEEP);
    await this.drop(slug, (s) => !!s.slug && !keep.includes(s));
    return "";
  }
  private async drop(slug: string, gone: (s: Snap, listed: boolean) => boolean): Promise<void> {
    const u = this.rec(slug), list = await this.w(this.d.sup.backups(), null);
    for (const s of list ? u.snaps.filter((x) => gone(x, list.some((y) => y.name === x.name))) : []) {
      const hit = list!.find((x) => x.name === s.name && (!s.slug || x.slug === s.slug));
      if (hit && !(await this.w(this.d.sup.deleteBackup(hit.slug), false))) continue;
      this.d.keys.drop(s.name);
      u.snaps.splice(u.snaps.indexOf(s), 1);
    }
    this.d.save();
  }
  // A backup never completed (no slug), not being made: deleted once listed, let go (and its key) an hour after born.
  async tidy(): Promise<void> {
    const m = this.d.mono(), age = (n: string) => m - (this.born.get(n) ?? (this.born.set(n, m), m));
    for (const slug of Object.keys(this.d.recs())) if (!this.making.has(slug)) await this.drop(slug, (s, listed) => !s.slug && (listed || age(s.name) > MAX_OLD_MS));
  }
  // Each poll the Supervisor answered: version is installed, in state; fresh: newly. A failed undo ends with any new install.
  seen(slug: string, version: string, fresh: boolean, state: string): void {
    const a = this.armed.get(slug), mono = this.d.mono(), away = mono - (this.beat.get(slug) ?? mono) > GAP_MS, t = this.d.recs()[slug]?.tried;
    this.beat.set(slug, mono);
    if (fresh && t?.state === "failed") t.state = "over";
    if (typeof a !== "object") return;
    if (away) return this.off(slug, "Keeper or Home Assistant was away for a while since the backup");
    if (version !== (a.to ?? a.version)) {
      if (a.to) return this.off(slug, `another version was installed after ${a.to}`);
      if (((a.to = version), mono - a.mono > MAX_AGE_MS)) return this.off(slug, "it was made over 5 minutes before the install");
    }
    if (a.to && state === "started") this.off(slug, `Home Assistant showed ${this.d.name(slug)} ${a.to} started, so it may have run`);
  }
  // Each read: any answer but the backed up version and build's, or a move of its counts, disarms. Answers why an ok read
  // doesn't count: until the undo's outcome is told, the version put back must run the build backed up.
  read(slug: string, version: string, raw: unknown): string {
    const a = this.armed.get(slug), t = this.d.recs()[slug]?.tried, rep = parseReport(raw), who = this.d.name(slug);
    if (typeof a === "object" && raw != null) {
      if (rep?.version !== a.version || rep?.build !== a.build) this.off(slug, heard(who, raw));
      else if (out(rep) !== a.c) this.off(slug, `${who}'s counts of outward work moved after the backup, or Keeper couldn't read them`);
    }
    const odd = t?.state === "sent" && version === t.to && rep?.version === version && rep?.build !== t.build;
    if (t && version === t.to) this.odd.set(slug, odd);
    return odd ? "it isn't the build that was backed up" : "";
  }
  // The bad verdict, once its page went out: apart from the poll, one task per App, nothing asked past one deadline.
  // say: adds a saved line.
  start(slug: string, bad: string, raw: unknown, state: string, say: (line: string) => void): void {
    const no = (why: string) => this.no(say, why);
    if (this.task.has(slug)) return no("an undo of it is still running");
    this.task.add(slug);
    const x = { late: false, sent: false }, end = setTimeout(() => { if (!x.sent) { x.late = true; this.task.delete(slug); no("its checks took over 5 minutes"); } }, this.d.end ?? UNDO_MS);
    void this.bad(slug, bad, raw, state, (l) => { if (!x.late) say(l); }, x).catch(() => !x.late && no("it failed")).finally(() => { clearTimeout(end); if (!x.late) this.task.delete(slug); });
  }
  private async bad(slug: string, bad: string, raw: unknown, state: string, say: (line: string) => void, x: { late: boolean; sent: boolean }): Promise<void> {
    const d = this.d, who = d.name(slug), u = this.rec(slug), a = this.armed.get(slug), no = (why: string) => this.no(say, why);
    this.armed.delete(slug);
    if ((u.tried && u.tried.state !== "over") || u.bad.includes(bad)) return no("it already tried once for this version");
    if (typeof a !== "object") return no(a ?? "it has no backup made for this install (none was asked for, or Keeper was restarted since)");
    if (a.to !== bad) return no(`its backup was made for the install of ${a.to}`);
    if (!GO.includes(state)) return no(`Home Assistant shows ${who} ${state}, not in error or starting`);
    if (raw != null) return no(heard(who, raw));
    const s = u.snaps.find((x) => x.name === a.name && x.slug), key = d.keys.load(a.name);
    if (!s || !key || s.version === bad) return no("its backup, or the backup's key, is missing");
    if (!(((await this.w(d.sup.diskFree(), null)) ?? 0) >= MIN_FREE)) return no("under 1 GB is free on the device, or that can't be read");
    if (!whole(await this.w(d.sup.backupInfo(s.slug!), null), slug, s.version)) return no(`its backup of ${s.version} is gone or isn't whole`);
    const old = d.mono() - a.mono;
    if (old > MAX_OLD_MS) return no("its backup is over an hour old");
    if ((await this.w(d.read(reportUrl(slug, d.ports()[slug])), null)) != null) return no(`${who} answered at the last moment`);
    // Jobs and install read before the record is saved and after it, then the ask with no wait between.
    const look = async () => JSON.stringify(await Promise.all([this.w(d.sup.busy(slug), null), this.w(d.sup.appInfo(slug), null)]));
    const was = await look(), [jobs, info] = JSON.parse(was);
    if (!jobs) return no("Home Assistant's job list can't be read");
    if (jobs.length) return no(`Home Assistant is busy with something else (${jobs[0]})`);
    if (info?.version !== bad || !GO.includes(info?.state)) return no("what Home Assistant has installed changed at the last moment");
    const { tried, bad: before } = u, t = u.tried = { bad, to: s.version, build: s.build, n: 0, state: "sent" } as NonNullable<UndoRec["tried"]>;
    u.bad = [...before, bad];
    const back = (why: string) => { u.tried = tried; u.bad = before; d.save(); return no(why); };
    if (!d.save()) return back("it couldn't write its own record first (a full disk?)");
    if ((await look()) !== was || x.late) return back("what Home Assistant has installed or is running changed at the last moment");
    say(`${who} ${bad} gave Keeper no answer at any read and Home Assistant never showed it started, so Keeper is asking Home Assistant to put ${s.version} back from the backup Keeper made ${Math.round(old / 60_000)} minutes ago: what ${who} wrote since that backup is lost, and messages or calendar changes it made since may be made again.`);
    if (!d.save()) return back("it couldn't write its own record (a full disk?), so it didn't ask after all");
    x.sent = true;
    const res = await this.w(d.sup.restore(s.slug!, slug, key), { kind: "unknown", why: "no answer in time" } as const, 130_000);
    d.log(`undo: asked to restore ${a.name} over ${bad}: ${res.kind} ${res.kind === "started" ? res.job : res.why}`);
    if (res.kind === "refused") { t.state = "over"; say(`Home Assistant refused Keeper's ask to put ${s.version} back (HTTP ${res.status}). Keeper will not ask again.`); }
    if (res.kind === "unknown") say(`Home Assistant gave no clear answer to Keeper's ask to put ${s.version} back (${res.why}), so it may or may not be done. Keeper will not ask again.`);
  }
  // Each poll while trouble is open. Answers, once, the line for an undo that didn't work or was overtaken by an install.
  over(slug: string, version: string, bad: boolean): string {
    const t = this.d.recs()[slug]?.tried, who = this.d.name(slug);
    if (t?.state !== "sent") return "";
    const why = version === t.to ? (bad ? `${who} ${t.to} is installed again, but ${this.odd.get(slug) ? "it isn't the build Keeper backed up" : "it isn't working either"}` : "")
      : version === t.bad && ++t.n >= GIVE_UP ? `${who} ${t.bad} is still the one installed 15 minutes after Keeper asked Home Assistant to put ${t.to} back` : "";
    const other = version !== t.to && version !== t.bad;
    if (why || other) t.state = other ? "over" : "failed";
    return other ? `${who} ${version} was installed after Keeper asked Home Assistant to put ${t.to} back, so that is no longer followed. Keeper does nothing more about it.`
      : why && `The undo didn't work: ${why}. Keeper does nothing more about it.`;
  }
  // The watch judged a version working: no backup made before that is put back. Answers what "working again" adds.
  well(slug: string, version: string): string {
    const t = this.d.recs()[slug]?.tried;
    this.off(slug, "a version was judged working since the backup");
    if (!t || t.state === "over") return "";
    const sent = t.state === "sent";
    t.state = "over";
    return sent && version === t.to ? ` Keeper asked Home Assistant to put it back from its backup after ${t.bad} gave Keeper no answer.` : "";
  }
}
