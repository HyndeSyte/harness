// (0.2.0) The read-only watch on an App's own report. Option report names each App's report address on the internal
// App network ("slug=host:port/path"; Harness answers GET /report with its version, build id and a few counts). Keeper
// reads it on every poll and writes what it sees to its log. That is all it does: nothing here registers, backs up,
// restores, stops, pages or changes an attempt, and nothing is kept in the state. It is apart from core.ts on purpose,
// with no way to reach a restore: the install check and the rollback don't read it (that is the next piece).
//   report: Harness runs 0.30.0 build 0123456789abcdef (status ok; outbox_queued 0, ...); read only
//   report: Harness didn't answer (read only: nothing is done)
//   report: Harness answers as 0.29.0 while Home Assistant has 0.30.0 installed (read only: nothing is done)
//   report: Harness errors 3 to 9 (read only: nothing is done)
export const REPORT_FORMAT = 1;
export const REPORT_RISE_MS = 60 * 60_000;       // a rising count is logged at most this often per App
export const REPORT_MAX_BYTES = 8192;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/, BUILD = /^[0-9A-Za-z._-]{4,64}$/, NAME = /^[a-z_]{1,40}$/, STATUS = /^[a-z]{1,20}$/;
// The counts that only ever mean trouble when they rise.
export const RISING = ["outbox_dead", "errors", "outward_unsettled", "record_errors"];

export interface AppReport { version: string; build: string; status: string; invariants: Record<string, number | null> }

export function reportUrl(hp: string): string | null {
  const m = /^([A-Za-z0-9.-]{1,253}:\d{1,5})(\/[A-Za-z0-9._\/-]{0,64})?$/.exec(hp);
  return m ? `http://${m[1]}${m[2] || "/report"}` : null;
}
// Only a whole report of this format counts: a version, a build id, and counts that are whole numbers or null.
export function parseReport(raw: unknown): AppReport | null {
  const j: any = raw && typeof raw === "object" ? raw : null;
  if (!j || j.format !== REPORT_FORMAT || typeof j.version !== "string" || !VERSION.test(j.version) || typeof j.build !== "string" || !BUILD.test(j.build)) return null;
  const inv = j.invariants && typeof j.invariants === "object" && !Array.isArray(j.invariants) ? j.invariants : null;
  if (!inv) return null;
  const invariants: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(inv).slice(0, 20)) {
    if (!NAME.test(k) || !(v === null || (Number.isSafeInteger(v) && (v as number) >= 0))) return null;
    invariants[k] = v as number | null;
  }
  return { version: j.version, build: j.build, status: typeof j.status === "string" && STATUS.test(j.status) ? j.status : "unknown", invariants };
}
export async function readReport(url: string | null): Promise<unknown> {
  if (!url) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(5_000), redirect: "manual" });
    if (r.status !== 200) return null;
    const text = await r.text();
    return text.length <= REPORT_MAX_BYTES ? JSON.parse(text) : null;
  } catch { return null; }
}

export interface ReportDeps { read: (url: string | null) => Promise<unknown>; installed: (slug: string) => Promise<string | null>; log: (line: string) => void; now: () => number; name: (slug: string) => string }
interface Seen { said: string; report: AppReport | null; riseAt: number; base: Record<string, number> }

export class ReportWatch {
  private seen: Record<string, Seen> = {};
  constructor(private d: ReportDeps) {}
  // The newest whole report read for that App (null: none yet, or it stopped answering). For the next piece; unused here.
  last(slug: string): AppReport | null { return this.seen[slug]?.report ?? null; }
  async poll(apps: Record<string, string>): Promise<void> {
    for (const slug of Object.keys(this.seen)) if (!(slug in apps)) delete this.seen[slug];
    for (const [slug, hp] of Object.entries(apps)) {
      try { await this.one(slug, hp); } catch { /* a read that throws is only a missed reading */ }
    }
  }
  private async one(slug: string, hp: string): Promise<void> {
    const s = (this.seen[slug] ??= { said: "", report: null, riseAt: -Infinity, base: {} });
    const who = this.d.name(slug), only = "(read only: nothing is done)";
    const rep = parseReport(await this.d.read(reportUrl(hp)));
    const say = (line: string) => { if (s.said !== line) { s.said = line; this.d.log(`report: ${line}`); } };
    s.report = rep;
    if (!rep) return say(`${who} didn't answer ${only}`);
    const installed = await this.d.installed(slug).catch(() => null);
    if (installed && installed !== rep.version) return say(`${who} answers as ${rep.version} while Home Assistant has ${installed} installed ${only}`);
    const counts = Object.entries(rep.invariants).map(([k, v]) => `${k} ${v ?? "unknown"}`).join(", ");
    const runs = `${who} runs ${rep.version} build ${rep.build}`;
    if (!s.said.startsWith(`${runs} (`)) {               // a first reading, a new build, or back after a gap: said once, and the counts' base
      s.base = {};
      for (const k of RISING) if (typeof rep.invariants[k] === "number") s.base[k] = rep.invariants[k] as number;
      return say(`${runs} (status ${rep.status}; ${counts}); read only`);
    }
    for (const k of RISING) if (!(k in s.base) && typeof rep.invariants[k] === "number") s.base[k] = rep.invariants[k] as number;   // a count first known later
    const now = this.d.now();
    if (now - s.riseAt < REPORT_RISE_MS) return;
    const rose = RISING.filter((k) => typeof rep.invariants[k] === "number" && k in s.base && (rep.invariants[k] as number) > s.base[k]);
    if (!rose.length) return;
    this.d.log(`report: ${who} ${rose.map((k) => `${k} ${s.base[k]} to ${rep.invariants[k]}`).join(", ")} ${only}`);
    for (const k of rose) s.base[k] = rep.invariants[k] as number;
    s.riseAt = now;
  }
}
