// Cain 0.30.3: his own ask for more review rounds works again. His review rule (R-013) caps a change at three
// outside review rounds, says Cain never asks or suggests more, and says "If Dane himself asks for more rounds,
// that is his call". Since 0.19.1 nothing could carry that call out: the grant card was retired, so the review
// service refused round 4 even after he asked (Dec 16, the recovery page). Now the grant card goes out only with
// his own words asking (keeper.sh review-grant --asked), opens with them, and his Grant tap on it is still the
// only thing that writes a grant. A grant card from before 0.19.1 carries no words of his and stays retired.
// The card and tap tests are the 0.18.0 ones (removed with the card in 0.19.1), brought back for the new card.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Brief } from "../rootfs/opt/cain/review/core.ts";
import { DEFAULTS, Runner, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import { countedRounds, emptyRounds, readRounds, type Rounds } from "../rootfs/opt/cain/review/rounds.ts";
import { emptyGrants, readGrants, recordGrant, GrantUnsaved, type GrantRec, type Grants } from "../rootfs/opt/cain/review/grants.ts";
import type { SeatAnswer } from "../rootfs/opt/cain/review/seats/common.ts";
import { GRANT_REPLACED, GRANT_UNSAVED, QUOTE_CHANGED, RETIRED_GRANT, askWords, retiredCard } from "../rootfs/opt/cain/link/core.ts";
import { linkRoutes } from "../rootfs/opt/cain/link/http.ts";
import { BOT, DAY, DM, keeperHolds, rig } from "./link-rig";

const NOW = new Date("2026-11-21T17:50:00Z");
const PRN = (n: number) => `https://github.com/HyndeSyte/harness/pull/${n}`;
const HEAD_A = "a".repeat(40);
const HIS = "Yes, one more round";                       // a laptop session's quote of his words
const HIS_MESSAGE = "Yes, one more round on the rollback keeper please";   // his own message in Discord, shown whole
const SHOWN = `Your message in Discord: "${HIS_MESSAGE}".`;
const grantRec = (key: string, rounds: number, over: Partial<GrantRec> = {}): GrantRec =>
  ({ id: `${key}+1${rounds}`, key, rounds, by: "owner", at: NOW.toISOString(), message: `1${rounds}`, reason: "The rollback keeper", item: "P46", pr: null, ...over });

function linkRig(rounds: Rounds, grants: Grants | null, o: { holds?: Record<string, any> } = {}) {
  const r = rig({ holds: keeperHolds(o.holds ?? {}) });
  r.pulls[PRN(46)] = { head: HEAD_A, open: true };
  const written: GrantRec[] = [];
  const decided: [string, string][] = [];
  const box = { rounds, grants, fail: false };
  Object.assign((r.link as any).d, {
    rounds: () => box.rounds, grants: () => box.grants, roundCap: () => 3,
    grant: (rec: GrantRec) => {
      if (box.fail) throw new GrantUnsaved("disk full");
      const had = written.find((x) => x.id === rec.id);
      if (had) return { rec: had, existed: true };
      written.push(rec);
      box.grants = { format: 1, grants: [...(box.grants?.grants ?? []), rec] };
      return { rec, existed: false };
    },
    decided: (id: string, choice: string) => { decided.push([id, choice]); return { choice, at: 0, existed: false }; },
  });
  return { r, written, decided, box };
}
const atCap = (serious = 2, state: "answered" | "lost" | "started" = "answered"): Rounds => {
  const r = emptyRounds();
  r.changes["pr-46"] = { pr: PRN(46), topic: "The rollback keeper", rounds: [1, 2, 3].map((n) => ({ id: `x-${n}`, at: `2026-11-2${n - 1}T00:00:00Z`,
    kind: (n === 1 ? "full" : "fixes") as any, state: n < 3 ? "answered" as const : state, ...(n === 3 && state === "answered" ? { serious } : {}) })) };
  return r;
};
// His ask in Discord by default: his own message in the DM, which the card shows whole and answers. A test that names
// where he asked (replyTo or from) gives it itself; a laptop ask gives Cain's quote of his words (asked).
const ask = (r: ReturnType<typeof rig>, over: Record<string, unknown> = {}) => r.link.reviewGrant({ item: "P46", change: PRN(46), rounds: 1,
  text: "The rollback keeper, which gives every install a way back",
  ...("replyTo" in over || "from" in over ? {} : { replyTo: r.his(HIS_MESSAGE).id }), ...over });
const laptop = (r: ReturnType<typeof rig>, over: Record<string, unknown> = {}) => ask(r, { from: "laptop", asked: HIS, ...over });
// The link's own HTTP route, as keeper.sh reaches it.
async function overHttp(r: ReturnType<typeof rig>, body: Record<string, unknown>): Promise<{ code: number; out: any }> {
  const routes = linkRoutes({ link: r.link, toHarness: async () => true });
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => routes(req, new URL(req.url), "cain", await req.text()) });
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/review-grant`, { method: "POST", body: JSON.stringify(body) });
    return { code: res.status, out: await res.json() };
  } finally { server.stop(true); }
}

describe("a grant card goes out only after he asked, showing his words", () => {
  test("from a laptop session, without his words asking, it's refused and nothing is posted", async () => {
    for (const asked of [undefined, "", "   ", '""']) {
      const t = linkRig(atCap(2), emptyGrants());
      await expect(laptop(t.r, { asked })).rejects.toThrow("a grant card goes only after Dane himself asked for more review rounds");
      expect(t.r.posts()).toBe(0);
    }
    const t = linkRig(atCap(2), emptyGrants());
    await expect(laptop(t.r, { asked: "x".repeat(201) })).rejects.toThrow("at most 200 characters");
    expect(t.r.posts()).toBe(0);
  });

  test("the card shows his whole message, then the change and the runner's own count; it never says he asked", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const res = await ask(t.r);
    expect(res.status).toBe("posted");
    const id = (res as any).message;
    expect(t.r.buttons(id)).toEqual(["Grant 1 more round", "No"]);
    const text = String(t.r.msg(id).content);
    expect(text.startsWith(`${SHOWN} The rollback keeper, which gives every install a way back (pull request 46).`)).toBe(true);
    expect(text).not.toContain("You asked");
    expect(text).not.toMatch(/\((Dashes|Spacing|Cut|A dash)/);                  // nothing changed, so no note
    expect(text).toContain("It has used all 3 of its outside review rounds, and its last round still left 2 serious findings.");
    expect(text).toContain("Grant it 1 more fix round, for 4 in all? If the last one still leaves something serious, it stays held.");
    expect(text).not.toContain("rollback armed");
    const m = t.r.state().messages[id];
    expect(m).toMatchObject({ kind: "ask", item: "P46", grant: { key: "pr-46", rounds: 1, pr: PRN(46), asked: HIS_MESSAGE, source: "discord" } });
    expect(retiredCard(m)).toBeNull();
    expect(t.written).toEqual([]);                                              // the command wrote nothing
  });

  test("his words go through the card gate like any card's", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    await expect(ask(t.r, { replyTo: t.r.his(`Yes, one more round on ${HEAD_A}`).id })).rejects.toThrow("didn't pass the card gate");
    expect(t.r.posts()).toBe(0);
  });

  test("still refused while the change has rounds left, its last round runs, the item is held elsewhere, or Stop holds", async () => {
    const left = emptyRounds();
    left.changes["pr-46"] = { rounds: [{ id: "x-1", at: "2026-11-20T00:00:00Z", kind: "full", state: "answered" }] };
    await expect(ask(linkRig(left, emptyGrants()).r)).rejects.toThrow("has rounds left (1 of 3 used): nothing to grant");
    await expect(ask(linkRig(atCap(2), { format: 1, grants: [grantRec("pr-46", 1)] }).r)).rejects.toThrow("has rounds left (3 of 4 used)");
    await expect(ask(linkRig(atCap(0, "started"), emptyGrants()).r)).rejects.toThrow("hasn't finished yet");
    await expect(ask(linkRig(atCap(2), emptyGrants(), { holds: { P46: { holder: "laptop:abc" } } }).r)).rejects.toThrow("held by another session");
    const s = linkRig(atCap(2), emptyGrants());
    s.r.stop.stopped = true; s.r.stop.at = s.r.t.now;
    await expect(ask(s.r)).rejects.toThrow("Everything is stopped");
    await expect(ask(linkRig(atCap(2), emptyGrants()).r, { rounds: 4 })).rejects.toThrow("rounds must be 1 to 3");
    await expect(ask(linkRig(atCap(2), null).r)).rejects.toThrow("grants file can't be read");
  });

  test("one open grant card a change: a second is refused while the first stands", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const id = ((await ask(t.r)) as any).message;
    await expect(ask(t.r, { rounds: 2 })).rejects.toThrow(`a grant card for pr-46 is already open`);
    await t.r.tap(t.r.msg(id), t.r.ids(id)[1]);                               // No
    expect((await ask(t.r, { rounds: 2 })).status).toBe("posted");
  });
});

describe("his Grant tap writes the grant; nothing else does", () => {
  test("Grant writes exactly that grant with his words, once, and Cain hears the new cap and to sort the last round by the rule", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const id = ((await ask(t.r)) as any).message;
    expect(await t.r.tap(t.r.msg(id), t.r.ids(id)[0])).toBe("to Cain");
    expect(t.written).toEqual([expect.objectContaining({ id: `pr-46+${id}`, key: "pr-46", rounds: 1, by: "owner", message: id, item: "P46", pr: PRN(46), asked: HIS_MESSAGE,
      source: "discord", asked_in: t.r.msg(id).message_reference.message_id })]);
    expect(t.decided).toEqual([[`grant:pr-46:${id}`, "Grant 1 more round"]]);
    const line = t.r.relayed.find((l) => l.includes('Dane tapped "Grant 1 more round"'))!;
    expect(line).toContain("He granted pr-46 1 more fix round. Its cap is now 4.");
    expect(line).toContain("sort it by his review rule");
    expect(line).not.toContain("puts the decision to him again");
    expect(String(t.r.msg(id).content)).toContain("You answered: Grant 1 more round");
    await t.r.tap(t.r.msg(id), t.r.ids(id)[0] ?? "q:x:0");                    // a second tap: dead
    expect(t.written.length).toBe(1);
  });

  test("No writes nothing; a grant that can't be kept leaves the card up and tells him", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const id = ((await ask(t.r)) as any).message;
    await t.r.tap(t.r.msg(id), t.r.ids(id)[1]);
    expect(t.written).toEqual([]);
    expect(t.r.relayed.join("\n")).toContain("No rounds were granted: pr-46 stays at its cap.");
    const u = linkRig(atCap(2), emptyGrants());
    u.box.fail = true;
    const id2 = ((await ask(u.r)) as any).message;
    expect(await u.r.tap(u.r.msg(id2), u.r.ids(id2)[0])).toBe("unsaved");
    expect(u.r.ephemerals().map((e: any) => e.content)).toContain(GRANT_UNSAVED);
    u.box.fail = false;
    await u.r.tap(u.r.msg(id2), u.r.ids(id2)[0]);
    expect(u.written.length).toBe(1);
  });

  test("his tap checks again first: a round running since writes nothing", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const id = ((await ask(t.r)) as any).message;
    t.box.rounds = atCap(0, "started");
    const line = "That change has a review round running now, so this grant can't be written";
    expect(await t.r.tap(t.r.msg(id), t.r.ids(id)[0])).toBe(`refused: ${line}`);
    expect(t.written).toEqual([]);
    expect(t.r.buttons(id)).toEqual([]);
  });

  test("it expires at the next morning check-in like his asks", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const id = ((await ask(t.r)) as any).message;
    const exp = t.r.state().messages[id].expires!;
    expect(exp - t.r.t.now).toBeLessThanOrEqual(DAY + 2 * 3_600_000);
    t.r.later(exp - t.r.t.now + 1);
    await t.r.tap(t.r.msg(id), t.r.ids(id)[0]);
    expect(t.written).toEqual([]);
  });

  test("the sweep leaves his card up, and still closes a grant card from before 0.19.1", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const id = ((await ask(t.r)) as any).message;
    await t.r.link.sweep();
    expect(t.r.state().messages[id].outcome).toBeUndefined();
    expect(t.r.buttons(id)).toEqual(["Grant 1 more round", "No"]);
    const s = t.r.state();
    delete (s.messages[id].grant as any).asked;                                 // the same card, as an old one looked
    t.r.setState(s);
    expect(retiredCard(t.r.state().messages[id])).toBe("grant");
    expect(await t.r.tap(t.r.msg(id), t.r.ids(id)[0])).toBe(`refused: ${RETIRED_GRANT}`);
    expect(t.written).toEqual([]);
  });

  test("0.30.3: a grant card whose words asking are empty is a retired one too, and his tap on it writes nothing", async () => {
    for (const empty of ["", "   "]) {
      const t = linkRig(atCap(2), emptyGrants());
      const id = ((await ask(t.r)) as any).message;
      const s = t.r.state();
      s.messages[id].grant!.asked = empty;
      t.r.setState(s);
      expect(retiredCard(t.r.state().messages[id])).toBe("grant");
      expect(await t.r.tap(t.r.msg(id), t.r.ids(id)[0])).toBe(`refused: ${RETIRED_GRANT}`);
      expect(t.written).toEqual([]);
    }
  });

  test("a grant written replaces any other open grant card for the change", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const a = ((await ask(t.r)) as any).message;
    const s = t.r.state(); s.messages[a].grant!.key = "pr-other"; t.r.setState(s);
    t.r.later(60_000);
    const b = ((await ask(t.r, { rounds: 2 })) as any).message;
    // Put back as still open (the newer card's post replaced it as the same question): the grant's own sweep must close it.
    const s2 = t.r.state(); s2.messages[a].grant!.key = "pr-46"; s2.messages[a].outcome = undefined; s2.messages[a].buttons = true; t.r.setState(s2);
    await t.r.tap(t.r.msg(b), t.r.ids(b)[0]);
    expect(t.r.state().messages[a]).toMatchObject({ outcome: "replaced", why: GRANT_REPLACED, buttons: false });
  });
});

// Cain 0.30.3: the card claims only what the link checks. An ask in Discord is his own message, read from his DM, at
// most a day old and used for one change only, and the card shows it whole as "Your message in Discord"; an ask from a
// laptop session is named on the card as Cain's quote. No card ever says "You asked".
describe("0.30.3: an ask in Discord shows his whole message", () => {
  test("the card shows his own message as the link read it, as a reply to it; Cain's words are never shown", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const his = t.r.his(HIS_MESSAGE);
    const id = ((await ask(t.r, { replyTo: his.id })) as any).message;
    expect(t.r.msg(id).message_reference.message_id).toBe(his.id);
    expect(t.r.calls.some((c) => c.method === "GET" && c.path === `/channels/${DM}/messages/${his.id}`)).toBe(true);
    expect(String(t.r.msg(id).content).startsWith(`${SHOWN} The rollback keeper`)).toBe(true);
    expect(t.r.state().messages[id].grant).toMatchObject({ source: "discord", askedIn: his.id, asked: HIS_MESSAGE });
  });

  test("a fragment can't stand for his message: \"Hold it, no more rounds\" is shown whole, so its words are plain to him", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const id = ((await ask(t.r, { replyTo: t.r.his("Hold it, no more rounds").id })) as any).message;
    const text = String(t.r.msg(id).content);
    expect(text.startsWith(`Your message in Discord: "Hold it, no more rounds". The rollback keeper`)).toBe(true);
    expect(text).not.toContain("You asked");
    expect(text).not.toContain("You asked for more review rounds");
  });

  test("--asked is refused with --reply-to, before his message is read: the card never shows Cain's words for a Discord ask", async () => {
    for (const asked of ["more rounds", "", "  ", true, 1]) {
      const t = linkRig(atCap(2), emptyGrants());
      const his = t.r.his("Hold it, no more rounds");
      await expect(ask(t.r, { asked, replyTo: his.id })).rejects.toThrow("--asked goes only with --from laptop");
      expect(t.r.calls.some((c) => c.path === `/channels/${DM}/messages/${his.id}`)).toBe(false);
      expect(t.r.posts()).toBe(0);
    }
  });

  test("a message that isn't his, or has no words, is refused and nothing is posted", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const bots = t.r.snowflake();
    t.r.posted[bots] = { id: bots, content: HIS_MESSAGE, components: [], author: { id: BOT }, timestamp: new Date(t.r.t.now).toISOString() };
    await expect(ask(t.r, { replyTo: bots })).rejects.toThrow("isn't one of his messages");
    await expect(ask(t.r, { replyTo: t.r.his(" \u2014 ").id })).rejects.toThrow("has no words to show");
    expect(t.r.posts()).toBe(0);
  });

  test("a long message is cut at a fixed length with an ellipsis, and the card says it was cut", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const long = `Yes, one more round ${"on the rollback keeper ".repeat(20)}please`;
    const id = ((await ask(t.r, { replyTo: t.r.his(long).id })) as any).message;
    const text = String(t.r.msg(id).content);
    const quoted = /^Your message in Discord: "([^"]*)"\. \(Cut short\.\) The rollback keeper/.exec(text);
    expect(quoted).not.toBeNull();
    expect([...quoted![1]].length).toBeLessThanOrEqual(300);              // at most 300, the ellipsis included
    expect([...quoted![1]].length).toBeGreaterThan(290);
    expect(quoted![1].endsWith("\u2026")).toBe(true);
    expect(long.startsWith(quoted![1].slice(0, -1))).toBe(true);
    expect(t.r.state().messages[id].grant!.asked).toBe(long);                 // the record keeps the text the link read
  });
});

describe("0.30.3: a recent message, used once", () => {
  test("a message of his more than 24 hours old is refused; one just under is shown", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const old = t.r.his(HIS_MESSAGE);
    t.r.later(DAY + 1);
    await expect(ask(t.r, { replyTo: old.id })).rejects.toThrow("more than 24 hours old");
    expect(t.r.posts()).toBe(0);
    const u = linkRig(atCap(2), emptyGrants());
    const fresh = u.r.his(HIS_MESSAGE);
    u.r.later(DAY - 60_000);
    expect((await ask(u.r, { replyTo: fresh.id })).status).toBe("posted");
  });

  test("its Discord time is the older of its id and its timestamp: a timestamp a day back refuses it", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const his = t.r.his(HIS_MESSAGE);
    t.r.posted[his.id].timestamp = new Date(t.r.t.now - DAY - 1).toISOString();
    await expect(ask(t.r, { replyTo: his.id })).rejects.toThrow("more than 24 hours old");
  });

  test("a message already used on a grant is refused, for this change or another", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const his = t.r.his(HIS_MESSAGE);
    const id = ((await ask(t.r, { replyTo: his.id })) as any).message;
    await t.r.tap(t.r.msg(id), t.r.ids(id)[0]);                               // Grant: the grant names his message
    expect(t.written[0].asked_in).toBe(his.id);
    t.box.rounds = atCap(2);
    t.box.rounds.changes["pr-46"].rounds.push({ id: "x-4", at: "2026-11-23T00:00:00Z", kind: "fixes" as any, state: "answered", serious: 1 });
    await expect(ask(t.r, { replyTo: his.id })).rejects.toThrow("already used for a grant");
    const other = linkRig(atCap(2), { format: 1, grants: [grantRec("pr-47", 1, { asked_in: his.id })] });
    other.r.posted[his.id] = t.r.posted[his.id];
    await expect(ask(other.r, { replyTo: his.id })).rejects.toThrow("already used for a grant");
    expect(other.r.posts()).toBe(0);
  });

  test("a message on an open grant card for another change is refused; the same change may reuse it only to replace its own open card", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const his = t.r.his(HIS_MESSAGE);
    const a = ((await ask(t.r, { replyTo: his.id })) as any).message;
    // The same message for another change at its cap: refused while that card stands.
    t.box.rounds.changes["pr-47"] = { ...t.box.rounds.changes["pr-46"], pr: PRN(47) };
    t.r.pulls[PRN(47)] = { head: HEAD_A, open: true };
    await expect(ask(t.r, { change: PRN(47), replyTo: his.id })).rejects.toThrow("already used for another grant card");
    // The same change, its open card stale (the head moved): the new card replaces it, on the same message.
    t.r.pulls[PRN(46)] = { head: "b".repeat(40), open: true };
    const b = ((await ask(t.r, { replyTo: his.id })) as any).message;
    expect(b).not.toBe(a);
    expect(t.r.state().messages[a].outcome).toBe("replaced");
    // Once that card is closed (No), the message is spent: not for this change, not for another.
    await t.r.tap(t.r.msg(b), t.r.ids(b)[1]);
    await expect(ask(t.r, { replyTo: his.id })).rejects.toThrow("already used for another grant card");
    await expect(ask(t.r, { change: PRN(47), replyTo: his.id })).rejects.toThrow("already used for another grant card");
  });
});

describe("0.30.3: from a laptop session, only the literal string \"laptop\"", () => {
  test("the card names Cain's quote and its source, and never says he asked", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const id = ((await laptop(t.r)) as any).message;
    const text = String(t.r.msg(id).content);
    expect(text.startsWith(`Cain quotes your words from a laptop session, which the link can't check: "${HIS}". The rollback keeper`)).toBe(true);
    expect(text).not.toContain("You asked");
    expect(t.r.msg(id).message_reference).toBeUndefined();
    expect(t.r.state().messages[id].grant).toMatchObject({ source: "laptop", asked: HIS });
    expect(t.r.state().messages[id].grant!.askedIn).toBeUndefined();
    await t.r.tap(t.r.msg(id), t.r.ids(id)[0]);
    expect(t.written).toEqual([expect.objectContaining({ asked: HIS, source: "laptop" })]);
    expect(t.written[0].asked_in).toBeUndefined();
  });

  test("no source, or both, is refused", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    await expect(ask(t.r, { replyTo: undefined, asked: HIS })).rejects.toThrow("say where he asked");
    await expect(ask(t.r, { from: "laptop", asked: HIS, replyTo: t.r.his(HIS_MESSAGE).id })).rejects.toThrow("not both");
    expect(t.r.posts()).toBe(0);
  });

  test("over HTTP: inherited names, arrays, other strings and non-strings are refused as --from", async () => {
    for (const from of ["constructor", "toString", "__proto__", "hasOwnProperty", ["laptop"], "Laptop", " laptop", "page", "", 1, true, { laptop: 1 }]) {
      const t = linkRig(atCap(2), emptyGrants());
      const res = await overHttp(t.r, { item: "P46", change: PRN(46), rounds: 1, text: "The rollback keeper", asked: HIS, from });
      expect([from, res.code]).not.toEqual([from, 200]);
      expect(JSON.stringify(res.out)).toContain("--from takes laptop");
      expect(t.r.posts()).toBe(0);
    }
    const t = linkRig(atCap(2), emptyGrants());
    const res = await overHttp(t.r, { item: "P46", change: PRN(46), rounds: 1, text: "The rollback keeper", asked: HIS, from: "laptop" });
    expect(res.code).toBe(200);
  });

  test("over HTTP: true, 1, an empty and a blank quote are refused, and nothing is posted", async () => {
    for (const asked of [true, 1, null, "", "  "]) {
      const t = linkRig(atCap(2), emptyGrants());
      const res = await overHttp(t.r, { item: "P46", change: PRN(46), rounds: 1, text: "The rollback keeper", asked, from: "laptop" });
      expect([asked, res.code]).not.toEqual([asked, 200]);
      expect(JSON.stringify(res.out)).toContain("a grant card goes only after Dane himself asked for more review rounds");
      expect(t.r.posts()).toBe(0);
    }
  });
});

// Dashes and spacing: the gate refuses em dashes in a card, so the link turns each run into a comma, and the card's note
// says exactly what changed; anything else the gate would change refuses the card.
describe("0.30.3: dashes and spacing, said truthfully", () => {
  test("askWords: consecutive and boundary dashes, multiline text, and a note only for what changed", () => {
    expect(askWords("Yes, one more round")).toEqual({ text: "Yes, one more round", note: "" });
    expect(askWords("Yes \u2014 one more")).toEqual({ text: "Yes, one more", note: "(Dashes shown as commas.)" });
    expect(askWords("Yes\u2014\u2014\u2014one more")).toEqual({ text: "Yes, one more", note: "(Dashes shown as commas.)" });
    expect(askWords("Yes \u2014 \u2014 one more")).toEqual({ text: "Yes, one more", note: "(Dashes shown as commas.)" });
    expect(askWords("\u2014Yes, one more\u2014")).toEqual({ text: "Yes, one more", note: "(A dash at the start or end left out.)" });
    expect(askWords("Yes\none  more\n\nround")).toEqual({ text: "Yes one more round", note: "(Spacing tidied.)" });
    expect(askWords("Yes\n\u2014\none   more \u2014")).toEqual({ text: "Yes, one more",
      note: "(Dashes shown as commas, a dash at the start or end left out, spacing tidied.)" });
    expect(askWords("  Yes  ")).toEqual({ text: "Yes", note: "" });           // the ends of a message aren't shown either way
  });

  test("on the card: a multiline message with dashes is shown with them as commas, and the note says so", async () => {
    const t = linkRig(atCap(2), emptyGrants());
    const his = t.r.his("Yes \u2014\u2014 one more round\non it");
    const id = ((await ask(t.r, { replyTo: his.id })) as any).message;
    const text = String(t.r.msg(id).content);
    expect(text.startsWith(`Your message in Discord: "Yes, one more round on it". (Dashes shown as commas, spacing tidied.) The rollback keeper`)).toBe(true);
    expect(t.r.state().messages[id].grant!.asked).toBe("Yes \u2014\u2014 one more round\non it");   // as the link read it
  });

  test("words the gate would change any other way refuse the card with that refusal", async () => {
    // "add-on" passes the card gate (it's fixed to "App", not refused), so the quote would change: refused by name.
    const t = linkRig(atCap(2), emptyGrants());
    await expect(ask(t.r, { replyTo: t.r.his("Yes, one more round on the add-on").id })).rejects.toThrow(QUOTE_CHANGED);
    await expect(laptop(t.r, { asked: "Yes, one more round on the add-on" })).rejects.toThrow(QUOTE_CHANGED);
    expect(QUOTE_CHANGED).toContain("the message gate would change his words");
    expect(t.r.posts()).toBe(0);
  });
});

// The stored grant is built from the link's state, never from the request.
describe("0.30.3: extra fields on /review-grant", () => {
  test("rounds outside 1 to 3 are refused; used, cap and by are ignored, and the grant comes from the link's own state", async () => {
    for (const rounds of [0, 4, -1, 1.5, "7"]) {
      const t = linkRig(atCap(2), emptyGrants());
      const res = await overHttp(t.r, { item: "P46", change: PRN(46), rounds, text: "The rollback keeper", reply_to: t.r.his(HIS_MESSAGE).id });
      expect(res.code).not.toBe(200);
      expect(t.r.posts()).toBe(0);
    }
    const t = linkRig(atCap(2), emptyGrants());
    const his = t.r.his(HIS_MESSAGE);
    const res = await overHttp(t.r, { item: "P46", change: PRN(46), rounds: 1, text: "The rollback keeper",
      reply_to: his.id, used: 0, cap: 99, by: "cain", source: "laptop", asked_in: "1", id: "pr-46+forged", key: "pr-99", reason: "forged" });
    expect(res.code).toBe(200);
    const id = res.out.message;
    expect(t.r.state().messages[id].grant).toMatchObject({ key: "pr-46", rounds: 1, used: 3, cap: 3, asked: HIS_MESSAGE, source: "discord", askedIn: his.id });
    await t.r.tap(t.r.msg(id), t.r.ids(id)[0]);
    expect(t.written).toEqual([{ id: `pr-46+${id}`, key: "pr-46", rounds: 1, by: "owner", at: expect.any(String), message: id,
      reason: "The rollback keeper", item: "P46", pr: PRN(46), asked: HIS_MESSAGE, source: "discord", asked_in: his.id }]);
  });
});

describe("end to end: after his tap, the review service runs round 4", () => {
  test("refused at the cap before the grant; the grant his tap wrote lets round 4 in, and only one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "grant-asked-"));
    const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
      termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "record-queue"), relayFile: join(dir, "relay.queue"),
      roundsFile: join(dir, "rounds.json"), roundCap: 3, settingsFile: join(dir, "settings.json"), grantsFile: join(dir, "grants.json") };
    writeFileSync(cfg.termsFile, "# terms\nAcme Corp\n");
    const seat = async (): Promise<SeatAnswer> => ({ verdict: "approve_with_changes", findings: [{ rank: 1, problem: "SERIOUS: it can lose the way back", fix: "fix it" }], model: "m", cost_usd: 0.01 });
    const runner = new Runner(cfg, { seats: { gemini: seat }, now: () => NOW, rand: () => 0.5, log: () => {} });
    runner.writeSettings();
    const brief = (id: string): Brief => ({ id, topic: "The rollback keeper", question: "Is this sound?", body: "Keep a way back.",
      needs_facts: false, consequential: false, seats: ["gemini"], pr: PRN(46), label: "necessary-fix", item: "P46" });
    for (const id of ["k-1", "k-2", "k-3"]) { expect(runner.admitAndQueue(brief(id))).toBeNull(); await runner.tick(); }
    const refused = runner.admitAndQueue(brief("k-4"))!;
    expect(refused).toContain("ask him nothing about rounds, risk or cuts");
    expect(refused).not.toContain("review-grant");                            // 0.30.3: the command isn't put before him when blocked
    // His card and tap, on the runner's own files: the link reads its rounds and grants, and its grant writer is the
    // real one (recordGrant) on the runner's grants file. Nothing else writes that file in this test.
    const t = linkRig(emptyRounds(), emptyGrants());
    const own = { sync: () => {}, owner: { uid: process.getuid!(), gid: process.getgid!() } };
    Object.assign((t.r.link as any).d, {
      rounds: () => readRounds(cfg.roundsFile!), grants: () => readGrants(cfg.grantsFile!),
      grant: (rec: GrantRec) => recordGrant(cfg.grantsFile!, rec, own),
    });
    const id = ((await ask(t.r)) as any).message;
    expect(runner.admitAndQueue(brief("k-4"))).toContain("refused");          // the card alone admits nothing
    await t.r.tap(t.r.msg(id), t.r.ids(id)[0]);
    expect(readGrants(cfg.grantsFile!)!.grants).toEqual([expect.objectContaining({ key: "pr-46", rounds: 1, by: "owner", message: id, asked: HIS_MESSAGE, source: "discord" })]);
    // The grants file as the tap left it: 0640, owned by the configured identity (root:cain on the Pi; the test's own here).
    const st = statSync(cfg.grantsFile!);
    expect(st.mode & 0o777).toBe(0o640);
    expect([st.uid, st.gid]).toEqual([own.owner.uid, own.owner.gid]);
    expect(runner.admitAndQueue(brief("k-4"))).toBeNull();
    await runner.tick();
    expect(countedRounds(readRounds(cfg.roundsFile!)!, "pr-46").length).toBe(4);
    expect(runner.admitAndQueue(brief("k-5"))).toContain("refused");
  });
});
