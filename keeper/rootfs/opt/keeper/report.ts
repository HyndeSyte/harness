// (0.2.0) The read-only watch on an App's own report. Option report names each App's report address on the internal
// App network ("slug=host:port/path"; Harness answers GET /report with its version, build id and a few counts). Keeper
// reads it on every poll and writes what it sees to its log. That is all it does: nothing here registers, backs up,
// restores, stops, pages or changes an attempt, and nothing is kept in the state. It is apart from core.ts on purpose,
// with no way to reach a restore: the install check and the rollback don't read it (that is the next piece).
//   report: Harness runs 0.30.0 build 0123456789abcdef (status ok; outbox_queued 0, ...); read only
//   report: Harness didn't answer (read only: nothing is done)
//   report: Harness unreadable (read only: nothing is done)
//   report: Harness status ok to stuck (read only: nothing is done)
//   report: Harness answers as 0.29.0 while Home Assistant has 0.30.0 installed (read only: nothing is done)
//   report: Harness errors 3 to 9 (read only: nothing is done)
export const REPORT_FORMAT = 1;
export const REPORT_RISE_MS = 60 * 60_000;       // a rising count is logged at most this often per App
export const REPORT_MAX_BYTES = 8192;
export const REPORT_LOOKUP_MS = 5_000;           // the installed version's lookup is given up on after this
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

export function reportUrl(hp: string): string | null {
  const m = /^([A-Za-z0-9.-]{1,253}:\d{1,5})(\/[A-Za-z0-9._\/-]{0,64})?$/.exec(hp);
  return m ? `http://${m[1]}${m[2] || "/report"}` : null;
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
// the read is cancelled the moment it is passed, so a large or endless body is never held.
export async function readReport(url: string | null): Promise<unknown> {
  if (!url) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(5_000), redirect: "manual" });
    if (r.status !== 200) { await r.body?.cancel().catch(() => {}); return null; }
    if (Number(r.headers.get("content-length") ?? 0) > REPORT_MAX_BYTES || !r.body) { await r.body?.cancel().catch(() => {}); return UNREADABLE; }
    const reader = r.body.getReader(), parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > REPORT_MAX_BYTES) { await reader.cancel().catch(() => {}); return UNREADABLE; }
      parts.push(value);
    }
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts))); } catch { return UNREADABLE; }
  } catch { return null; }
}

export interface ReportDeps { read: (url: string | null) => Promise<unknown>; installed: (slug: string) => Promise<string | null>; log: (line: string) => void; now: () => number; name: (slug: string) => string;
  lookupMs?: number }
interface Seen { said: string; report: AppReport | null; riseAt: number; base: Record<string, number>; id: string; status: string }

export class ReportWatch {
  private seen: Record<string, Seen> = {};
  private busy = false;
  constructor(private d: ReportDeps) {}
  // The newest whole report read for that App (null: none yet, or it stopped answering). For the next piece; unused here.
  last(slug: string): AppReport | null { return this.seen[slug]?.report ?? null; }
  // One poll at a time: a poll still running when the next is due makes that one a no-op, so readings never overlap.
  async poll(apps: Record<string, string>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const slug of Object.keys(this.seen)) if (!(slug in apps)) delete this.seen[slug];
      for (const [slug, hp] of Object.entries(apps)) {
        try { await this.one(slug, hp); } catch { /* a read that throws is only a missed reading */ }
      }
    } finally { this.busy = false; }
  }
  // The version Home Assistant has installed, or null when it doesn't answer in time.
  private installed(slug: string): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), this.d.lookupMs ?? REPORT_LOOKUP_MS); });
    return Promise.race([this.d.installed(slug).catch(() => null), late]).finally(() => clearTimeout(timer));
  }
  private async one(slug: string, hp: string): Promise<void> {
    const s = (this.seen[slug] ??= { said: "", report: null, riseAt: -Infinity, base: {}, id: "", status: "" });
    const who = this.d.name(slug), only = "(read only: nothing is done)";
    const raw = await this.d.read(reportUrl(hp));
    const rep = parseReport(raw);
    // Said once while it lasts; s.id is cleared so the version and build are said again when a whole report is back.
    const gap = (line: string) => { s.id = ""; if (s.said !== line) { s.said = line; this.d.log(`report: ${line}`); } };
    s.report = rep;
    if (raw === null || raw === undefined) return gap(`${who} didn't answer ${only}`);
    if (!rep) return gap(`${who} unreadable ${only}`);       // fixed words: nothing of what it held
    const installed = await this.installed(slug);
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
