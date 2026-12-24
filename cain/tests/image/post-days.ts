// His days ahead with a marked title, posted to the running link signed as the calendar App signs them (in.sh, ship-card).
// Prints the answers: the days, the same size on another route, an unsigned post, a wrong signature, and one over the size.
//   bun post-days.ts <the App's code> <the bot token> <the marked title> [the link's address]
const [opt, token, title, link = "http://127.0.0.1:8097"] = process.argv.slice(2);
const { SIG_CONTEXT, SIG_HEADER, signRequest } = await import(`${opt}/link/auth.ts`);
const { hmacKey } = await import(`${opt}/link/watch.ts`);
const made = new Date().toISOString().replace(/\.\d+Z$/, "Z"), day = made.slice(0, 10);
const next = new Date(Date.parse(made) + 86_400_000).toISOString().slice(0, 10);
const events = Array.from({ length: 200 }, (_, i) => ({ k: `k${String(i).padStart(3, "0")}`, t: `${title} ${"x".repeat(60)}`, s: day, e: next, c: "me", p: `${title} Street` }));
const body = JSON.stringify({ v: 1, made, tz: "UTC", from: day, to: day, read: { me: made, family: made, work: null }, events, work: [] });
const big = JSON.stringify({ v: 1, pad: `${title} `.repeat(20_000) });
const post = async (path: string, signed = true, raw = body, from = token) => {
  const headers: Record<string, string> = signed ? { [SIG_HEADER]: signRequest(hmacKey(from, SIG_CONTEXT), "POST", path, raw) } : {};
  const r = await fetch(link + path, { method: "POST", body: raw, headers });
  await r.body?.cancel();
  return r.status;
};
console.log([await post("/calendar"), await post("/card"), await post("/calendar", false), await post("/calendar", true, body, "another"), await post("/calendar", true, big)].join(", "));
