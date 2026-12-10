// What a line from another program may say in Cain's App log (Cain 0.28.10, the privacy pass).
// The Discord plugin's server writes free text to its stderr, and that text can carry a message's
// words, a person's name or a calendar event's title. So such a line is never logged as it is: only
// its shape is, which is its length, a kind word when it starts with one (Error, TypeError, warn),
// and any system error codes (ECONNRESET) or HTTP statuses in it. Nothing else of its text.

const KINDS = /^(?:[A-Z][A-Za-z]*(?:Error|Exception|Warning)|error|warn|warning|info|debug|fatal|panic)\b/i;
const CODE = /\bE[A-Z]{3,15}\b/g;
const STATUS = /\b(?:status|HTTP|code)\s*[:=]?\s*([1-5]\d\d)\b/gi;

export function shapeOf(line: string): string {
  const text = String(line ?? "");
  const kind = KINDS.exec(text.trimStart())?.[0];
  const codes = new Set<string>();
  for (const m of text.matchAll(CODE)) codes.add(m[0]);
  for (const m of text.matchAll(STATUS)) codes.add(`HTTP ${m[1]}`);
  const parts = [`${text.length} characters`];
  if (kind) parts.push(kind);
  if (codes.size) parts.push([...codes].slice(0, 4).join(" "));
  return `a line of ${parts.join(", ")} (its text isn't logged)`;
}

// A line from the Discord plugin's server's stderr: its shape goes to the log as "plugin: ...", and to
// the last three kept for the line logged when the server stops. A connect line is said as that alone.
export function pluginLine(l: string, log: (line: string) => void, tail: string[]): void {
  if (!l.trim()) return;
  const said = /^\s*gateway connected\b/i.test(l) ? "gateway connected" : shapeOf(l);
  log(`plugin: ${said}`);
  tail.push(said);
  if (tail.length > 3) tail.shift();
}
