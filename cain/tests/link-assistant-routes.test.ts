// The link's routes for Cain's key (own-user review, point 2): every send made with his key runs the
// message gate fail-closed (a gate that throws refuses, nothing goes out), and his key is his user's
// alone, so the plugin's user (discord) or any other is refused.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { linkDecides } from "../rootfs/opt/cain/c1/contract";
import { CAIN_ROUTES } from "../rootfs/opt/cain/link/auth";
import { GATE_BROKEN, Refusal } from "../rootfs/opt/cain/link/core";
import { DM, HOUR, MIN, rig } from "./link-rig";
import { check as gateCheck } from "../rootfs/opt/cain/gate/rules";

const broken = () => { throw new Error("a rule broke"); };

describe("a gate that throws refuses Cain's words: nothing goes out", () => {
  test("an ask", async () => {
    const r = rig({ extra: { gate: broken } });
    await expect(r.link.ask({ text: "Book the plumber for Tuesday?", options: ["Yes", "Not now"], item: "none" }))
      .rejects.toThrow("the message gate couldn't check");
    expect(r.posts()).toBe(0);
  });
  test("the morning message", async () => {
    const r = rig({ extra: { gate: broken } });
    await expect(r.link.morning("## Thu Nov 12")).rejects.toBeInstanceOf(Refusal);
    expect(r.posts()).toBe(0);
  });
  test("the connector notice", async () => {
    const r = rig({ extra: { gate: broken } });
    await expect(r.link.connector({ item: "none", text: "Installing Harness 0.21.4" })).rejects.toBeInstanceOf(Refusal);
    expect(r.posts()).toBe(0);
  });
  test("with the gate working, the same ask goes out", async () => {
    const r = rig();
    await r.link.ask({ text: "Book the plumber for Tuesday?", options: ["Yes", "Not now"], item: "none" });
    expect(r.posts()).toBe(1);
  });
});

describe("a gate rule that keeps failing is told to him once, in the link's own words", () => {
  const ask = (r: ReturnType<typeof rig>) => r.link.ask({ text: "Book the plumber for Tuesday?", options: ["Yes", "Not now"], item: "none" }).catch(() => 0);
  const told = (r: ReturnType<typeof rig>) => r.calls.filter((c: any) => c.method === "POST" && c.body?.content === GATE_BROKEN).length;
  test("the line is fixed text that claims no more than it knows", () => {
    expect(GATE_BROKEN).toBe("Some of Cain's messages are being refused because the message check is failing. The App needs a fix.");
  });
  test("the third refusal in a row posts the fixed line; more refusals post nothing more", async () => {
    let broken = true;
    const r = rig({ extra: { gate: (t: string, ctx: any) => { if (broken) throw new Error("a rule broke"); return gateCheck(t, ctx); } } });
    await ask(r); await ask(r);
    await Bun.sleep(10);
    expect(told(r)).toBe(0);
    await ask(r); await Bun.sleep(10);
    expect(told(r)).toBe(1);
    await ask(r); await ask(r); await ask(r); await Bun.sleep(10);
    expect(told(r)).toBe(1);
    // Once one of his passes, three more failures in a row tell him again.
    broken = false; await ask(r);
    broken = true; await ask(r); await ask(r); await ask(r); await Bun.sleep(10);
    expect(told(r)).toBe(2);
  });
});

describe("the gate notice counts as told only once it reached him", () => {
  const ask = (r: ReturnType<typeof rig>) => r.link.ask({ text: "Book the plumber for Tuesday?", options: ["Yes", "Not now"], item: "none" }).catch(() => 0);
  const tries = (r: ReturnType<typeof rig>) => r.calls.filter((c: any) => c.method === "POST" && c.body?.content === GATE_BROKEN).length;
  const delivered = (r: ReturnType<typeof rig>) => Object.values(r.posted).filter((m: any) => m.content === GATE_BROKEN).length;
  const gated = () => { let broken = true; return { set: (b: boolean) => { broken = b; },
    gate: (t: string, ctx: any) => { if (broken) throw new Error("a rule broke"); return gateCheck(t, ctx); } }; };
  test("the first send fails: the next gate failure sends it; delivered, it isn't repeated; a pass clears it", async () => {
    const g = gated();
    const r = rig({ extra: { gate: g.gate } });
    r.failing.add(`POST /channels/${DM}/messages`);
    await ask(r); await ask(r); await ask(r); await Bun.sleep(20);
    expect(tries(r)).toBeGreaterThan(0);
    expect(delivered(r)).toBe(0);
    r.failing.clear();
    const before = tries(r);
    await ask(r); await Bun.sleep(20);
    expect(tries(r)).toBe(before + 1);
    expect(delivered(r)).toBe(1);
    await ask(r); await ask(r); await Bun.sleep(20);
    expect(delivered(r)).toBe(1);
    g.set(false); await ask(r);
    g.set(true); await ask(r); await ask(r); await ask(r); await Bun.sleep(20);
    expect(delivered(r)).toBe(2);
  });
  test("one send at a time: failures while it is on its way send nothing more", async () => {
    const g = gated();
    const r = rig({ extra: { gate: g.gate } });
    r.gate.posts = true;
    await ask(r); await ask(r); await ask(r); await ask(r); await ask(r); await Bun.sleep(20);
    expect(tries(r)).toBe(1);
  });
  test("the link's timer tries again after a failed send, waiting longer each time, while the gate stays broken", async () => {
    const g = gated();
    const r = rig({ extra: { gate: g.gate } });
    r.failing.add(`POST /channels/${DM}/messages`);
    await ask(r); await ask(r); await ask(r); await Bun.sleep(20);
    const first = tries(r);
    r.link.gateRetry(); await Bun.sleep(20);
    expect(tries(r)).toBe(first);                       // within the first minute's wait
    r.t.now += MIN; r.link.gateRetry(); await Bun.sleep(20);
    const second = tries(r);
    expect(second).toBeGreaterThan(first);
    r.t.now += MIN; r.link.gateRetry(); await Bun.sleep(20);
    expect(tries(r)).toBe(second);                      // the wait doubled to two minutes
    r.failing.clear();
    r.t.now += MIN; r.link.gateRetry(); await Bun.sleep(20);
    expect(delivered(r)).toBe(1);
    r.t.now += HOUR; r.link.gateRetry(); await Bun.sleep(20);
    expect(delivered(r)).toBe(1);
  });
});

describe("his key is his user's alone", () => {
  const OPT = join(import.meta.dir, "../rootfs/opt/cain");
  test("the keys folder and his key are root:cain, closed to others; the plugin's user isn't in his group", () => {
    const lock = readFileSync(join(OPT, "c1/lock.sh"), "utf8");
    expect(lock).toContain("install -d -m 0710 -o root -g cain /run/cain ");
    expect(lock).toContain("install -d -m 0750 -o root -g cain /run/cain/keys");
    expect(lock).toContain("chown root:cain /run/cain/keys/*.key 2>/dev/null; chmod 0640 /run/cain/keys/*.key");
    const docker = readFileSync(join(import.meta.dir, "../Dockerfile"), "utf8");
    expect(docker).toMatch(/useradd -u 1001 -g discord /);
    expect(docker).not.toMatch(/useradd -u 1001[^\n]*-G[^\n]*cain/);
    expect(docker).not.toMatch(/usermod[^\n]*cain[^\n]*discord|gpasswd[^\n]*cain/);
  });
  test("a local caller without his key (the plugin's user, any other) is refused on every one of his routes", () => {
    for (const path of CAIN_ROUTES) {
      expect(linkDecides("own", { signed: false, relayKey: false, cainKey: false, local: true, path })).toEqual({ refuse: 403 });
      expect(linkDecides("own", { signed: false, relayKey: false, cainKey: true, local: false, path })).toEqual({ refuse: 403 });
    }
  });
  test("the route setup says so", () => {
    const main = readFileSync(join(OPT, "link/main.ts"), "utf8");
    expect(main).toContain("own-user review, point 2");
  });
});
