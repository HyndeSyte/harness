// A change whose description names a parent ("Stacked on: #<n>") lands, and gets its Ship card, only once that
// parent is in main (Cain 0.35.19; link/merge.ts parentLanded, link/core.ts shipText). Against a small model of
// GitHub: pull requests by number, and a commit graph that git's fetch, rev-parse, merge-base and push read.
import { describe, expect, test } from "bun:test";
import { ACTIONS_APP, facts, land, parentLanded, parentLandedAt, statedParent, type MergeDeps } from "../rootfs/opt/cain/link/merge";
import { PR, rig, SHA1 } from "./link-rig";

const REPO = "HyndeSyte/harness";
const sha = (c: string) => c.repeat(40);
// main: M0 - P1 (the parent's reviewed head) - P2 (the parent with main merged in, the head it landed as) - M2.
// The change: H on M2. Off to the side: X (a parent that never landed), on M0.
const M0 = sha("a"), P1 = sha("b"), P2 = sha("c"), M2 = sha("d"), H = sha("e"), X = sha("f");
const PARENTS: Record<string, string> = { [P1]: M0, [P2]: P1, [M2]: P2, [H]: M2, [X]: M0 };
const open = (head: string, body?: string) => ({ state: "open", merged: false, base: { ref: "main" }, head: { sha: head, repo: { full_name: REPO } }, body });
const merged = (head: string) => ({ ...open(head), state: "closed", merged: true });

function gh(body: string | undefined | null, pulls: Record<number, any> = {}, main = M2) {
  const state = { main, local: new Map<string, string>(), pushes: [] as string[], asked: [] as string[], down: new Set<number>(), fetchFails: false };
  const isAncestor = (a: string, b: string) => { for (let c: string | undefined = b; c; c = PARENTS[c]) if (c === a) return true; return false; };
  const all: Record<number, any> = { 13: open(H, body ?? undefined), ...pulls };
  const d: MergeDeps = {
    api: async (path) => {
      state.asked.push(path);
      const m = /^\/repos\/HyndeSyte\/harness\/pulls\/(\d+)$/.exec(path);
      if (m) {
        if (state.down.has(Number(m[1]))) throw new Error("timeout");
        return all[Number(m[1])] ? { status: 200, body: all[Number(m[1])] } : { status: 404, body: null };
      }
      if (path.includes("/pulls/13/files")) return { status: 200, body: [] };
      if (path.includes("/check-runs")) {
        const name = new URL(`http://x${path}`).searchParams.get("check_name");
        const runs = ["pytest", "bun", "pr"].filter((n) => !name || n === name).map((n, i) => ({ id: 100 + i, name: n, status: "completed", conclusion: "success", app: { id: ACTIONS_APP } }));
        return { status: 200, body: { total_count: runs.length, check_runs: runs } };
      }
      if (path.includes("/actions/runs?")) return { status: 200, body: { total_count: 0, workflow_runs: [] } };
      return { status: 404, body: null };
    },
    git: async (args) => {
      const cmd = args.includes("fetch") ? "fetch" : args[0];
      if (cmd === "fetch") {
        if (state.fetchFails) return { code: 128, out: "", err: "ssh: connect to host github.com port 22: Connection timed out" };
        for (const spec of args.filter((a) => a.startsWith("+") && a.includes(":"))) {
          const [src, dst] = spec.slice(1).split(":");
          state.local.set(dst, src === "refs/heads/main" ? state.main : src);
        }
        return { code: 0, out: "", err: "" };
      }
      const at = (r: string) => state.local.get(r.replace(/\^\{commit\}$/, "")) ?? r.replace(/\^\{commit\}$/, "");
      if (cmd === "rev-parse") return { code: 0, out: `${at(args[args.length - 1])}\n`, err: "" };
      if (cmd === "merge-base") { const [a, b] = args.slice(-2).map(at); return { code: isAncestor(a, b) ? 0 : 1, out: "", err: "" }; }
      if (cmd === "push") { const to = args[args.length - 1].split(":")[0]; state.pushes.push(to); state.main = to; return { code: 0, out: "", err: "" }; }
      if (args.includes("cat-file")) return { code: 0, out: `tree ${M0}\nparent ${M2}\nauthor A <a@example.com> 1 +0000\ncommitter A <a@example.com> 1 +0000\n\nwork\n`, err: "" };
      if (args.includes("ls-tree")) return { code: 0, out: "", err: "" };
      return { code: 1, out: "", err: `unexpected git ${args.join(" ")}` };
    },
    stopped: () => false,
    landings: { keep: () => {}, before: () => null },
  };
  return { d, state };
}
const L = { repo: REPO, pr: 13, head: H };
const LANDED = { ok: true, already: false };
const refused = async (g: ReturnType<typeof gh>) => {
  const r = await land(g.d, L);
  expect(r.ok).toBe(false);
  expect(g.state.pushes).toEqual([]);                    // never lands
  expect(g.state.main).toBe(M2);
  return r as { ok: false; why: string; again: boolean };
};

describe("the parent a description names", () => {
  test("is read as main's pr check reads it: a line of its own, one number", () => {
    expect(statedParent("What it does.\n\nStacked on: #408\n")).toBe(408);
    expect(statedParent("x\r\n  Stacked on: #7  \r\ny")).toBe(7);
    expect(statedParent("Stacked on: #408\nStacked on: #408")).toBe(408);         // the same one twice is one
    expect(statedParent("Stacked on: #408\nStacked on: #328")).toBe("many");
    for (const none of [undefined, null, "", 7, "It is stacked on: #408 for now", "Stacked on: #0", "Stacked on: 408", "Stacked on: #408.", "stacked on: #408", "Stacked on: #4080000000"])
      expect(statedParent(none)).toBe(null);
  });
});

describe("landing a change that names a parent", () => {
  test("no Stacked on line: it lands as before, and no other pull request is read", async () => {
    for (const body of [undefined, null, "", "Changelog: Cain x\nCaught up with main: 567228ad1f74"]) {
      const g = gh(body);
      expect(await land(g.d, L)).toEqual(LANDED);
      expect(g.state.main).toBe(H);
      expect(g.state.asked.filter((p) => /\/pulls\/\d+$/.test(p))).toEqual([`/repos/${REPO}/pulls/13`]);
    }
  });

  test("its parent landed as the head GitHub gives: it lands", async () => {
    const g = gh("Stacked on: #12", { 12: merged(P2) });
    expect(await land(g.d, L)).toEqual(LANDED);
    expect(g.state.pushes).toEqual([H]);
  });

  test("its parent gained only merges of main after this was cut from it, and landed as that later head: it lands", async () => {
    // The change was cut from P1; the parent then took main in and landed as P2, which holds P1.
    const g = gh("Stacked on: #12", { 12: merged(P2) });
    expect(await parentLanded(g.d, REPO, 13, "Stacked on: #12", M2)).toBe(null);
    expect(await land(g.d, L)).toEqual(LANDED);
    // And a parent that landed as the very head this was cut from.
    const h = gh("Stacked on: #12", { 12: merged(P1) });
    expect(await land(h.d, L)).toEqual(LANDED);
  });

  test("its parent is still open and not in main: refused, nothing pushed", async () => {
    const r = await refused(gh("Stacked on: #12", { 12: open(X) }));
    expect(r).toEqual({ ok: false, why: "its parent, #12, isn't in main yet: it lands after that one", again: false });
  });

  test("its parent was closed without landing: refused for good", async () => {
    const r = await refused(gh("Stacked on: #12", { 12: { ...open(X), state: "closed" } }));
    expect(r).toEqual({ ok: false, why: "its parent, #12, was closed without landing, so this holds changes that were never shipped", again: false });
    // Closed without landing even though its head happens to be in main: still refused.
    expect((await refused(gh("Stacked on: #12", { 12: { ...open(P1), state: "closed" } }))).again).toBe(false);
  });

  test("the line names the pull request itself: refused", async () => {
    const r = await refused(gh("Stacked on: #13"));
    expect(r).toEqual({ ok: false, why: "its description names itself as its parent (Stacked on: #13)", again: false });
  });

  test("two parent lines: refused", async () => {
    const r = await refused(gh("Stacked on: #12\nmore\nStacked on: #11", { 12: merged(P2), 11: merged(P1) }));
    expect(r.why).toBe("its description names more than one parent (Stacked on), so which must land first can't be told");
    expect(r.again).toBe(false);
  });

  test("GitHub doesn't answer about the parent: refused and said, to be tried again, never landed", async () => {
    const g = gh("Stacked on: #12", { 12: merged(P2) });
    g.state.down.add(12);
    expect(await refused(g)).toEqual({ ok: false, why: "GitHub didn't answer about its parent, #12, so whether that landed can't be told", again: true });
    g.state.down.clear();
    expect(await land(g.d, L)).toEqual(LANDED);            // once it answers
  });

  test("a parent GitHub doesn't have, one with no head, and one GitHub calls merged while main lacks its head: all refused", async () => {
    expect((await refused(gh("Stacked on: #99"))).why).toBe("its description names #99 as its parent, and GitHub has no such pull request");
    expect(await refused(gh("Stacked on: #12", { 12: { state: "closed", merged: true, head: {} } })))
      .toEqual({ ok: false, why: "GitHub didn't give the head of its parent, #12", again: true });
    expect(await refused(gh("Stacked on: #12", { 12: merged(X) })))
      .toEqual({ ok: false, why: "GitHub says its parent, #12, is merged, but main doesn't have that head", again: false });
  });

  test("a parent that has just landed and GitHub hasn't marked yet waits; it is not refused for good", async () => {
    const g = gh("Stacked on: #12", { 12: open(P2) });
    expect(await refused(g)).toEqual({ ok: false, why: "GitHub hasn't marked its parent, #12, as merged yet", again: true });
  });

  test("a change already in main asks nothing about its parent", async () => {
    const g = gh("Stacked on: #12", { 13: { ...merged(M2), body: "Stacked on: #12" }, 12: open(X) });
    expect(await land(g.d, { ...L, head: M2 })).toEqual({ ok: true, already: true });
    expect(g.state.pushes).toEqual([]);
  });
});

describe("the card's own reading of the parent", () => {
  test("facts carry the parent named; parentLandedAt fetches main itself and judges the same way", async () => {
    const g = gh("Stacked on: #12", { 12: open(X) });
    expect((await facts(g.d, REPO, 13, H))?.parent).toBe(12);
    expect((await facts(gh("no line").d, REPO, 13, H))?.parent).toBe(null);
    expect((await facts(gh("Stacked on: #1\nStacked on: #2").d, REPO, 13, H))?.parent).toBe("many");
    expect((await parentLandedAt(g.d, REPO, 13))?.why).toBe("its parent, #12, isn't in main yet: it lands after that one");
    expect(g.state.local.get("refs/ship/card-main")).toBe(M2);
    expect(await parentLandedAt(gh("Stacked on: #12", { 12: merged(P2) }).d, REPO, 13)).toBe(null);
    expect(await parentLandedAt(gh("nothing").d, REPO, 13)).toBe(null);
    const f = gh("Stacked on: #12", { 12: merged(P2) });
    f.state.fetchFails = true;
    expect((await parentLandedAt(f.d, REPO, 13))?.again).toBe(true);        // main can't be fetched: not "in main"
    const down = gh("Stacked on: #12", { 12: merged(P2) });
    down.state.down.add(13);
    expect(await parentLandedAt(down.d, REPO, 13)).toEqual({ ok: false, why: "GitHub didn't answer about the pull request", again: true });
  });
});

describe("the Ship card of a change that names a parent", () => {
  const FACTS = { head: SHA1, commits: 2, files: 3, areas: [], title: "t", bumps: [{ app: "Cain", version: "0.35.19" }], merged: false };
  const card = (r: ReturnType<typeof rig>) => r.link.ship({ text: "Stop stays in reach.", item: "P64", pr: PR, head: SHA1 });
  const shipRig = (parent: any) => { const r = rig({ facts: true }); r.github.facts = { ...FACTS, parent } as any; return r; };

  test("no parent named: the card goes up, and the parent is never asked about", async () => {
    for (const parent of [null, undefined]) {
      const r = shipRig(parent);
      expect(((await card(r)) as any).status).toBe("posted");
      expect(r.github.asked).not.toContain("parent");
    }
  });

  test("its parent is in main: the card goes up", async () => {
    const r = shipRig(12);
    r.github.parent = null;
    expect(((await card(r)) as any).status).toBe("posted");
    expect(r.github.asked).toContain("parent");
  });

  test("its parent isn't in main, or two are named: no card, so he never sees a tap that can't land", async () => {
    const r = shipRig(12);
    r.github.parent = { ok: false, why: "its parent, #12, isn't in main yet: it lands after that one", again: false };
    await expect(card(r)).rejects.toThrow("its parent, #12, isn't in main yet: it lands after that one: no Ship card for it until then");
    const many = shipRig("many");
    many.github.parent = { ok: false, why: "its description names more than one parent (Stacked on), so which must land first can't be told", again: false };
    await expect(card(many)).rejects.toThrow("names more than one parent");
  });

  test("the parent can't be read (GitHub down, or the reading fails): no card, and Cain is told to try again", async () => {
    const r = shipRig(12);
    r.github.parent = { ok: false, why: "GitHub didn't answer about its parent, #12, so whether that landed can't be told", again: true };
    await expect(card(r)).rejects.toThrow("no Ship card for it until then; show it again in a minute");
    r.github.parent = "down";
    await expect(card(r)).rejects.toThrow("whether that parent is in main can't be read right now: show the card again in a minute");
  });

  test("a change already in main gets its card whatever it names: Ship only installs it", async () => {
    const r = shipRig(12);
    r.github.facts = { ...FACTS, parent: 12, merged: true } as any;
    r.github.main.push(SHA1);
    r.github.parent = { ok: false, why: "its parent, #12, isn't in main yet: it lands after that one", again: false };
    expect(((await card(r)) as any).status).toBe("posted");
  });
});
