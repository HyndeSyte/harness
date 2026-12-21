// (0.2.0) The read-only watch on an App's own report. Option report names each App whose report is read, by its slug
// and optionally its port ("0fcc2575_harness" or "0fcc2575_harness:8098"; Harness answers GET /report with its version,
// build id and a few counts). The address is never taken from the option: the host is the slug's own hostname on the
// internal App network (underscores to hyphens) and the path is always /report, and only a slug on REPORT_APPS is read,
// so the option can't point Keeper at itself, the Supervisor, Home Assistant, an IP or a public host. Keeper reads it on
// every poll and writes what it sees to its log. That is all it does: nothing here registers, backs up,
// restores, stops, pages or changes an attempt, and nothing is kept in the state. It is apart from core.ts on purpose,
// with no way to reach a restore: the install check and the rollback don't read it (that is the next piece).
//   report: Harness runs 0.29.0 build 0123456789abcdef (status ok; outbox_queued 0, ...); read only
//   report: Harness didn't answer (read only: nothing is done)
//   report: Harness unreadable (read only: nothing is done)
//   report: Harness status ok to stuck (read only: nothing is done)
//   report: Harness answers as 0.29.0 while Home Assistant has 0.29.1 installed (read only: nothing is done)
//   report: Harness errors 3 to 9 (read only: nothing is done)
//   report: an entry is not a known report and is not read (read only: nothing is done)
export const REPORT_FORMAT = 1;
export const REPORT_RISE_MS = 60 * 60_000;       // a rising count is logged at most this often per App
export const REPORT_MAX_BYTES = 8192;
export const REPORT_LOOKUP_MS = 5_000;           // the installed version's lookup is waited for this long at most
export const REPORT_READ_MS = 5_000;             // the whole read, headers and body, is given up on after this
// Review fix: the only Apps whose report is read, with each one's default port. Any other slug is not a known report.
export const REPORT_APPS: ReadonlyMap<string, number> = new Map([["0fcc2575_harness", 8098]]);
export const NOT_KNOWN = "an entry is not a known report and is not read";
// Fix round: nothing a report says reaches the log unless it is on one of these lists or is a number. The version is three
// numbers; the build id is exactly what Harness's buildid.py makes (16 lowercase hex digits); the status is one of the words
// Harness's /report uses; the counts are these names. Any other field, name or value makes the whole report unreadable.
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/, BUILD = /^[0-9a-f]{16}$/;
export const STATUSES = ["ok", "stuck", "starting", "degraded", "unknown"];
export const COUNTS = ["outbox_queued", "outbox_dead", "handover_queue", "errors", "outward_unsettled", "record_errors", "counts_age_s"];
const FIELDS = ["format", "app", "version", "build", "status", "uptime_s", "invariants"];
// The counts that only ever mean trouble when they rise.
export const RISING = ["outbox_dead", "errors", "outward_unsettled", "record_errors"];
// What readReport answers for a body it won't use (too large, not JSON): never null, which is "no answer".
export const UNREADABLE = "unreadable";

export interface AppReport { version: string; build: string; status: string; invariants: Record<string, number | null> }

const PORT = /^[0-9]{1,5}$/;
const portOk = (p: unknown): p is number => Number.isInteger(p) && (p as number) >= 1 && (p as number) <= 65535;
// One entry of the option: "slug" or "slug:port", the slug on REPORT_APPS and the port 1 to 65535. Anything else is null.
export function parseReportEntry(entry: unknown): [string, number] | null {
  if (typeof entry !== "string") return null;
  const m = /^([a-z0-9_]{1,64})(?::([0-9]{1,5}))?$/.exec(entry.trim());
  if (!m || !REPORT_APPS.has(m[1])) return null;
  const port = m[2] === undefined ? REPORT_APPS.get(m[1])! : PORT.test(m[2]) ? Number(m[2]) : NaN;
  return portOk(port) ? [m[1], port] : null;
}
// The only address ever read: the known App's own hostname, its port, and /report. Checked again here, before any fetch.
export function reportUrl(slug: string, port: number): string | null {
  if (typeof slug !== "string" || !/^[a-z0-9_]{1,64}$/.test(slug) || !REPORT_APPS.has(slug) || !portOk(port)) return null;
  return `http://${slug.replace(/_/g, "-")}:${port}/report`;
}
const count = (v: unknown) => v === null || (Number.isSafeInteger(v) && (v as number) >= 0);
// Only a whole report of this format counts, with nothing in it that isn't listed above.
export function parseReport(raw: unknown): AppReport | null {
  const j: any = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  if (!j || Object.keys(j).some((k) => !FIELDS.includes(k)) || j.format !== REPORT_FORMAT || j.app !== "harness") return null;
  if (typeof j.version !== "string" || !VERSION.test(j.version) || typeof j.build !== "string" || !BUILD.test(j.build) || !STATUSES.includes(j.status)) return null;
  if (!(j.uptime_s === undefined || count(j.uptime_s))) return null;
  const inv = j.invariants && typeof j.invariants === "object" && !Array.isArray(j.invariants) ? j.invariants : null;
  if (!inv) return null;
  const invariants: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(inv)) {
    if (!COUNTS.includes(k) || !count(v)) return null;
    invariants[k] = v as number | null;
  }
  return { version: j.version, build: j.build, status: j.status, invariants };
}
// null: no answer. UNREADABLE: an answer that is over the cap or not JSON. The cap is counted in bytes as the body arrives, and
// the read is cancelled the moment it is passed, so a large or endless body is never held. The whole read, headers and body,
// has REPORT_READ_MS: a body that drips in under the cap is cancelled then and is no answer.
export async function readReport(url: string | null, ms = REPORT_READ_MS): Promise<unknown> {
  if (!url) return null;
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((r) => { timer = setTimeout(() => { ctl.abort(); r("late"); }, ms); });
  try {
    const r = await Promise.race([fetch(url, { signal: ctl.signal, redirect: "manual" }), late]);
    if (r === "late") return null;
    if (r.status !== 200) { void r.body?.cancel().catch(() => {}); return null; }
    if (Number(r.headers.get("content-length") ?? 0) > REPORT_MAX_BYTES || !r.body) { void r.body?.cancel().catch(() => {}); return UNREADABLE; }
    const reader = r.body.getReader(), parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const x = await Promise.race([reader.read(), late]);
      if (x === "late") { void reader.cancel().catch(() => {}); return null; }
      if (x.done) break;
      size += x.value.byteLength;
      if (size > REPORT_MAX_BYTES) { void reader.cancel().catch(() => {}); return UNREADABLE; }
      parts.push(x.value);
    }
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts))); } catch { return UNREADABLE; }
  } catch { return null; } finally { clearTimeout(timer); }
}

export interface ReportDeps { read: (url: string | null) => Promise<unknown>; installed: (slug: string) => Promise<string | null>; log: (line: string) => void; now: () => number; name: (slug: string) => string;
  lookupMs?: number }
interface Seen { said: string; report: AppReport | null; riseAt: number; base: Record<string, number>; id: string; status: string;
  lookId: string; installed: string | null }

export class ReportWatch {
  // Review fix: a Map, so a slug such as "constructor" or "__proto__" is only ever its own entry.
  private seen = new Map<string, Seen>();
  // The slugs whose installed-version lookup is still outstanding: never a second one alongside it.
  private looking = new Set<string>();
  private busy = false;
  constructor(private d: ReportDeps) {}
  // The newest whole report read for that App (null: none yet, or it stopped answering). For the next piece; unused here.
  last(slug: string): AppReport | null { return this.seen.get(slug)?.report ?? null; }
  // One poll at a time: a poll still running when the next is due makes that one a no-op, so readings never overlap.
  async poll(apps: Record<string, number>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const slug of [...this.seen.keys()]) if (!Object.hasOwn(apps, slug)) this.seen.delete(slug);
      for (const [slug, port] of Object.entries(apps)) {
        try { await this.one(slug, port); } catch { /* a read that throws is only a missed reading */ }
      }
    } finally { this.busy = false; }
  }
  // The version Home Assistant has installed. Looked up only when a version and build is first seen, never while an
  // earlier lookup for the App is outstanding, and waited for at most lookupMs: a lookup that hangs is never stacked and
  // holds up nothing (its answer is used if it comes; until then the version is unknown).
  private async installed(slug: string, s: Seen, id: string): Promise<string | null> {
    if (s.lookId !== id && !this.looking.has(slug)) {
      s.lookId = id; s.installed = null; this.looking.add(slug);
      const p = Promise.resolve().then(() => this.d.installed(slug)).catch(() => null)
        .then((v) => { s.installed = v; }).finally(() => this.looking.delete(slug));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((r) => { timer = setTimeout(r, this.d.lookupMs ?? REPORT_LOOKUP_MS); });
      await Promise.race([p, late]).finally(() => clearTimeout(timer));
    }
    return s.lookId === id ? s.installed : null;
  }
  private async one(slug: string, port: number): Promise<void> {
    let s = this.seen.get(slug);
    if (!s) this.seen.set(slug, s = { said: "", report: null, riseAt: -Infinity, base: {}, id: "", status: "", lookId: "", installed: null });
    const only = "(read only: nothing is done)";
    // Said once while it lasts; s.id is cleared so the version and build are said again when a whole report is back.
    const gap = (line: string) => { s.id = ""; if (s.said !== line) { s.said = line; this.d.log(`report: ${line}`); } };
    const url = reportUrl(slug, port);
    if (!url) { s.report = null; return gap(`${NOT_KNOWN} ${only}`); }   // refused: never fetched, and nothing of the entry logged
    const who = this.d.name(slug);
    const raw = await this.d.read(url);
    const rep = parseReport(raw);
    s.report = rep;
    if (raw === null || raw === undefined) return gap(`${who} didn't answer ${only}`);
    if (!rep) return gap(`${who} unreadable ${only}`);       // fixed words: nothing of what it held
    const installed = await this.installed(slug, s, `${rep.version} ${rep.build}`);
    if (installed && VERSION.test(installed) && installed !== rep.version) return gap(`${who} answers as ${rep.version} while Home Assistant has ${installed} installed ${only}`);
    const num = (k: string) => typeof rep.invariants[k] === "number";
    if (s.id !== `${rep.version} ${rep.build}`) {             // a first reading, a new build, or back after a gap: said once, and the counts' base
      s.id = `${rep.version} ${rep.build}`; s.status = rep.status; s.said = ""; s.base = {};
      for (const k of RISING) if (num(k)) s.base[k] = rep.invariants[k] as number;
      const counts = COUNTS.filter((k) => k in rep.invariants).map((k) => `${k} ${rep.invariants[k] ?? "unknown"}`).join(", ");
      return this.d.log(`report: ${who} runs ${rep.version} build ${rep.build} (status ${rep.status}; ${counts}); read only`);
    }
    if (rep.status !== s.status) { this.d.log(`report: ${who} status ${s.status} to ${rep.status} ${only}`); s.status = rep.status; }
    // A count first known later, or one that fell (a restart counts from zero again), is the new base.
    for (const k of RISING) if (num(k) && (!(k in s.base) || (rep.invariants[k] as number) < s.base[k])) s.base[k] = rep.invariants[k] as number;
    const now = this.d.now();
    if (now - s.riseAt < REPORT_RISE_MS) return;
    const rose = RISING.filter((k) => num(k) && (rep.invariants[k] as number) > s.base[k]);
    if (!rose.length) return;
    this.d.log(`report: ${who} ${rose.map((k) => `${k} ${s.base[k]} to ${rep.invariants[k]}`).join(", ")} ${only}`);
    for (const k of rose) s.base[k] = rep.invariants[k] as number;
    s.riseAt = now;
  }
}
