// (0.4.0) The undo (DOCS.md, "The undo"): a backup of Harness alone when Cain's link asks as a Ship run starts, and one
// restore of it, code and data, at the install watch's bad verdict. A restore needs a backup armed in this run of Keeper
// (memory only), disarmed with the reason the page gives: made over MAX_AGE_MS before the install was seen or over
// MAX_OLD_MS before the restore (a steady clock), anything but the backed up version answered at all (readably or not), a version was judged working, the watch
// missed time, or it was used.
import { randomBytes } from "node:crypto";
import { type BackupInfo, REGISTRAR } from "./core.ts";
import { GAP_MS, type InstallRec } from "./install.ts";
import { parseReport, REPORT_APPS, reportUrl } from "./report.ts";
import type { supervisor } from "./supervisor.ts";

export const MAX_AGE_MS = 30 * 60_000, MAX_OLD_MS = 60 * 60_000, ASK_AGAIN_MS = 10 * 60_000, SAID_MS = 2 * 60_000, MIN_FREE = 1024 ** 3, KEEP = 2;
export const GIVE_UP = 30;                       // polls: 15 minutes

// snaps: Keeper's backups; slug: set once one is complete and read back whole; build: that version's build id. tried: the
// restore asked, of version to over version bad (failed: said not to have worked; over: closed); n: polls bad stayed since. bad: every version tried for.
type Snap = { name: string; slug?: string; version: string; build: string };
export interface UndoRec { snaps: Snap[]; tried?: { bad: string; to: string; build: string; n: number; state: "sent" | "failed" | "over" }; bad: string[] }
// From Keeper's state, carried by core.ts as saved. Nothing read here can cause a restore.
export function parseUndo(raw: any): Record<string, UndoRec> {
  const out: Record<string, UndoRec> = {}, str = (v: unknown) => typeof v === "string";
  for (const app of REPORT_APPS.keys()) {
    const x = raw?.[app], t = x?.tried;
    if (!Array.isArray(x?.snaps)) continue;
    out[app] = { snaps: x.snaps.filter((s: any) => [s?.name, s?.version, s?.build].every(str)), bad: [x.bad].flat().filter(str),
      ...([t?.bad, t?.to, t?.build].every(str) ? { tried: { ...t, n: Number(t.n) || 0 } } : {}) };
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
  read: (url: string | null) => Promise<unknown>;
  ports: () => Record<string, number>;             // option report
  keys: { store(name: string, key: string): boolean; load(name: string): string | null; drop(name: string): boolean };
  sup: Pick<ReturnType<typeof supervisor>, "appInfo" | "makeBackup" | "backupInfo" | "backups" | "deleteBackup" | "restore" | "diskFree" | "busy">;
}
export type Asked = { status: "ok" | "pending" | "refused"; why?: string };
// That App alone, that version, protected, not empty.
const whole = (b: BackupInfo | null, slug: string, version: string) => !!b && b.protected === true && b.addons.length === 1 && b.addons[0].slug === slug && b.addons[0].version === version && (b.sizeBytes ?? b.size ?? 0) > 0;

export class Undo {
  // The armed backup (seen: when the install after it was first seen), or why there is none.
  private armed = new Map<string, { name: string; version: string; mono: number; seen?: number } | string>();
  private making = new Set<string>();
  private said = new Map<string, [string, number]>();
  private beat = new Map<string, number>();
  private odd = false;
  constructor(private d: UndoDeps) {}
  private rec(slug: string): UndoRec { return (this.d.recs()[slug] ??= { snaps: [], bad: [] }); }
  private off(slug: string, why: string): void {
    if (typeof this.armed.get(slug) !== "object") return;
    this.armed.set(slug, why);
    this.d.log(`undo: off: ${why}`);
  }
  // POST /snapshot, answered at once: pending while it is made (the link asks again), ok for ASK_AGAIN_MS, a refusal once.
  ask(caller: string | null, slug: string): Asked {
    if (caller !== REGISTRAR || !REPORT_APPS.has(slug)) return { status: "refused", why: "only Cain's link asks, and only for Harness" };
    const a = this.armed.get(slug), no = this.said.get(slug), mono = this.d.mono();
    if (this.making.has(slug)) return { status: "pending" };
    if (typeof a === "object" && a.seen === undefined && mono - a.mono < ASK_AGAIN_MS) return { status: "ok" };
    if (this.said.delete(slug) && mono - no![1] < SAID_MS) return { status: "refused", why: no![0] };
    this.making.add(slug);
    void this.make(slug).catch((e) => `it failed (${String(e?.name ?? e).slice(0, 40)})`).then((why) => {
      this.making.delete(slug);
      if (why) { this.said.set(slug, [why, this.d.mono()]); this.d.log(`undo: no backup: ${why}`); }
    });
    return { status: "pending" };
  }
  // Before a backup and before a restore: nothing else running in Home Assistant, and room.
  private async clear(slug: string): Promise<string> {
    const busy = await this.d.sup.busy(slug), free = await this.d.sup.diskFree();
    if (!busy) return "Home Assistant's job list can't be read";
    if (busy.length) return `Home Assistant is busy with something else (${busy[0]})`;
    return free !== null && free >= MIN_FREE ? "" : "under 1 GB is free on the device, or that can't be read";
  }
  // "": made and armed. Only of a version the watch has no doubt about, which says ok right now.
  private async make(slug: string): Promise<string> {
    const d = this.d, who = d.name(slug), u = this.rec(slug), r = d.installs()[slug], full = "Keeper couldn't write the backup's key or its own record (a full disk?)";
    if (d.mono() - (this.beat.get(slug) ?? -Infinity) > GAP_MS) return "the install watch isn't running (harness_alert), so nothing would be put back";
    const info = await d.sup.appInfo(slug), rep = parseReport(await d.read(reportUrl(slug, d.ports()[slug])));
    if (!r || r.watching || r.open || info?.version !== r.version || info.state !== "started") return `Keeper hasn't seen the installed ${who} work`;
    if (rep?.version !== r.version || rep.status !== "ok") return `${who} doesn't say it is well right now`;
    const stop = await this.clear(slug);
    if (stop) return stop;
    const snap: Snap = { name: `keeper-undo-${rep.version}-${randomBytes(4).toString("hex")}`, version: rep.version, build: rep.build }, key = randomBytes(32).toString("hex");
    u.snaps.push(snap);
    if (!d.keys.store(snap.name, key) || !d.save()) return full;
    const b = await d.sup.makeBackup(slug, snap.name, key);
    if ("why" in b) return `Home Assistant didn't make the backup (${b.why})`;
    if (!whole(await d.sup.backupInfo(b.slug), slug, snap.version) || (await d.sup.appInfo(slug))?.version !== snap.version) return `the backup made isn't a whole one of ${who} ${snap.version}`;
    snap.slug = b.slug;
    if (!d.save()) { delete snap.slug; return full; }
    this.armed.set(slug, { name: snap.name, version: snap.version, mono: d.mono() });
    d.log(`undo: backup ${snap.name} is made`);
    // Only backups made here are deleted, found by the name Keeper gave (and the slug, once known); the newest KEEP stay.
    const keep = u.snaps.filter((s) => s.slug).slice(-KEEP), list = await d.sup.backups();
    for (const s of list ? u.snaps.filter((x) => !keep.includes(x)) : []) {
      const hit = list!.find((x) => x.name === s.name && (!s.slug || x.slug === s.slug));
      if (hit && !(await d.sup.deleteBackup(hit.slug))) continue;
      d.keys.drop(s.name);
      u.snaps.splice(u.snaps.indexOf(s), 1);
    }
    d.save();
    return "";
  }
  // Each poll the Supervisor answered. fresh: another version is installed.
  seen(slug: string, fresh: boolean): void {
    const a = this.armed.get(slug), mono = this.d.mono(), away = mono - (this.beat.get(slug) ?? mono) > GAP_MS;
    this.beat.set(slug, mono);
    if (typeof a !== "object") return;
    if (fresh) a.seen ??= mono;
    if (away) this.off(slug, "Keeper or Home Assistant was away for a while since the backup");
    else if (fresh && a.seen! - a.mono > MAX_AGE_MS) this.off(slug, "it was made over 30 minutes before the install");
  }
  // Each read while a version is under watch. Any answer that isn't clearly the backed up version's, whatever it says
  // ("starting" may be a long migration) and readable here or not (a newer report), means nothing is replaced. Answers
  // why an ok read of version doesn't count: until a "works" verdict closes the restore, the version put back must run
  // the build backed up.
  read(slug: string, version: string, raw: unknown): string {
    const a = this.armed.get(slug), t = this.d.recs()[slug]?.tried, rep = parseReport(raw);
    if (typeof a === "object" && raw != null && rep?.version !== a.version) this.off(slug, rep ? `version ${rep.version} did answer (${rep.status})` : `${this.d.name(slug)} answered at an earlier read, but Keeper couldn't read its answer, so it may have been working`);
    this.odd = !!t && t.state !== "over" && version === t.to && rep?.version === version && rep.build !== t.build;
    return this.odd ? "it isn't the build that was backed up" : "";
  }
  // The watch's bad verdict, once per trouble. raw: its last read. say: sets what the queued page says Keeper did.
  async bad(slug: string, bad: string, raw: unknown, say: (did: string) => void): Promise<void> {
    const d = this.d, who = d.name(slug), u = this.rec(slug), a = this.armed.get(slug), rep = parseReport(raw);
    const no = (why: string) => say(`Keeper did not put the version before it back: ${why}. It changed nothing.`);
    this.armed.delete(slug);
    if ((u.tried && u.tried.state !== "over") || u.bad.includes(bad)) return no("it already tried once for this version");
    if (typeof a !== "object") return no(a ?? "it has no backup made for this install (none was asked for, or Keeper was restarted since)");
    if (raw != null) return no(`version ${rep?.version} is still the one answering (${rep?.status})`);
    const s = u.snaps.find((x) => x.name === a.name && x.slug), key = d.keys.load(a.name);
    if (!s || !key || s.version === bad || a.seen === undefined) return no("its backup, or the backup's key, is missing");
    if (!whole(await d.sup.backupInfo(s.slug!), slug, s.version)) return no(`its backup of ${s.version} is gone or isn't whole`);
    const stop = await this.clear(slug);
    if (stop) return no(stop);
    const old = d.mono() - a.mono;
    if (old > MAX_OLD_MS) return no("its backup is over an hour old");
    if ((await d.read(reportUrl(slug, d.ports()[slug]))) != null) return no(`${who} answered at the last moment`);
    const t = u.tried = { bad, to: s.version, build: s.build, n: 0, state: "sent" } as NonNullable<UndoRec["tried"]>;
    u.bad = [...u.bad, bad].slice(-10);
    say(`Keeper got no answer from it at any read, so it is asking Home Assistant to put ${s.version} back from the backup Keeper made ${Math.round(old / 60_000)} minutes ago: what ${who} wrote since that backup is lost, and messages or calendar changes it made since may be made again.`);
    if (!d.save()) { t.state = "over"; return no("it couldn't write its own record first (a full disk?)"); }
    const res = await d.sup.restore(s.slug!, slug, key);
    d.log(`undo: asked to restore ${a.name} over ${bad}: ${res.kind} ${res.kind === "started" ? res.job : res.why}`);
    if (res.kind === "refused") { t.state = "over"; say(`Keeper asked Home Assistant to put ${s.version} back from its backup and was refused (HTTP ${res.status}). It will not ask again.`); }
  }
  // Each poll while trouble is open. Answers, once, the line for an undo that didn't work or was overtaken by an install.
  over(slug: string, version: string, bad: boolean): string {
    const t = this.d.recs()[slug]?.tried, who = this.d.name(slug);
    if (t?.state !== "sent") return "";
    const why = version === t.to ? (bad ? `${who} ${t.to} is installed again, but ${this.odd ? "it isn't the build Keeper backed up" : "it isn't working either"}` : "")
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
