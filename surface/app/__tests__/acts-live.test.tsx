import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useMemo, useState, type ReactNode } from "react";
import type { Life } from "../../shared/life";
import { makeBoxPair, rawOf } from "../../shared/talk";
import { ACT_KEY, type ActDeps, forgetActs } from "../src/act-keep";
import { type Acts, ACTS_OFF, ActsContext, useActs, useActsLive } from "../src/acts";
import { TapTrouble } from "../src/components/TapTrouble";
import { Clock } from "../src/data";
import { LIFE_OFF, LifeContext } from "../src/life-live";
import { type Things, useThings } from "../src/life-now";
import type { AnswerResult } from "../src/snapshot";

jest.mock("expo-router", () => ({}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

// How a tap joins the pages: useActsLive beside the list, and useThings, which every page reads. Home's word is made up
// here; against Cain's own code see cain/tests/site-page-acts.
const K = "a".repeat(22);
const list = (over: Partial<Life> = {}): Life => ({ made: new Date(Date.now() - 60_000).toISOString().replace(/\.\d+Z$/, "Z"), tz: "UTC", things: [{ k: K, t: "Fix the gate", a: "farm", who: "me", when: "week" }], duties: [], acts: true, ...over }) as Life;
let acts: Acts, seen: Things, nonces: string[], answer: (a: AnswerResult) => void, drawn: number[];
function Spy() {
  acts = useActs();
  drawn.push(acts.all.length);
  seen = useThings(true);
  return null;
}
function Page({ life: body, sender, inbox, children }: { life: Life; sender: ActDeps["sender"]; inbox: string; children: ReactNode }) {
  const life = useMemo(() => ({ ...LIFE_OFF, state: "open" as const, body }), [body]);
  const [answers, setAnswers] = useState<readonly AnswerResult[]>([]);
  answer = (a) => setAnswers((all) => [...all, a]);
  const [post] = useState(() => async (e: Parameters<ActDeps["post"]>[0]) => {
    if (e.kind === "message") nonces.push(e.message.nonce);
    return { ok: true as const };
  });
  const [refetch] = useState(() => () => undefined);
  const live = useActsLive({ sender, ls: localStorage, inbox, answers, post, refetch, life });
  return <LifeContext.Provider value={life}><ActsContext.Provider value={live}>{children}</ActsContext.Provider></LifeContext.Provider>;
}
const device = async (id = "d") => ({ id: id.repeat(16), key: (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])).privateKey, box: await makeBoxPair() });
async function open(life = list(), own?: ActDeps["sender"]) {
  const sender = own ?? (await device()), inbox = await rawOf((await makeBoxPair()).publicKey);
  const page = (by: ActDeps["sender"], clock: Date | null = null) => <Clock.Provider value={clock}><Page life={life} sender={by} inbox={inbox}><Spy /></Page></Clock.Provider>;
  const { rerender } = render(page(sender));
  return { sender, again: (by = sender, clock: Date | null = null) => act(async () => rerender(page(by, clock))) };
}
const tapped = async () => {
  await waitFor(() => expect(acts.on).toBe(true));
  await act(async () => void (await acts.tap({ act: "done" }, K)));
  await waitFor(() => expect(nonces).toHaveLength(1), { timeout: 5000 });
};
const word = (state: "applied" | "refused", why: string | null = null) => act(async () => answer({ nonce: nonces.at(-1)!, state, why } as AnswerResult));
beforeEach(() => ((nonces = []), (drawn = []), localStorage.clear()));
afterEach(cleanup);

test("the list changes only at home's word, and an undo puts it back", async () => {
  await open();
  await waitFor(() => expect(acts.on).toBe(true));
  await act(async () => void expect(await acts.tap({ act: "done" }, K)).toBe("kept"));
  await waitFor(() => expect(nonces).toHaveLength(1), { timeout: 5000 });
  expect([acts.all[0].state, acts.held(K), seen.things![0].end]).toEqual(["waiting", true, undefined]);
  await word("applied");
  await waitFor(() => expect(seen.things![0].end).toBe("done"));
  await act(async () => void (await acts.undo(acts.all[0])));
  await waitFor(() => expect(nonces).toHaveLength(2), { timeout: 5000 });
  expect(seen.things![0].end).toBe("done");
  await word("applied");
  await waitFor(() => expect(seen.things![0].end).toBeUndefined());
}, 20_000);
test("a refusal changes nothing on the list and keeps home's reason", async () => {
  await open();
  await waitFor(() => expect(acts.on).toBe(true));
  await act(async () => void (await acts.tap({ act: "done" }, K)));
  await waitFor(() => expect(nonces).toHaveLength(1), { timeout: 5000 });
  await word("refused", "It changed since");
  await waitFor(() => expect(acts.all[0].state).toBe("refused"));
  expect([acts.all[0].why, seen.things![0].end, acts.held(K)]).toEqual(["It changed since", undefined, false]);
}, 20_000);
test("with a list that doesn't say taps are taken, they are off and the list is as it came", async () => {
  await open(list({ acts: undefined }));
  await waitFor(() => expect(seen.things).toHaveLength(1));
  await act(async () => {});
  expect([acts.on, acts.all, nonces]).toEqual([false, [], []]);
});
test("the day is the clock's, on a page left open overnight with nothing tapped", async () => {
  const t = await open();
  await t.again(t.sender, new Date("2026-10-01T23:59:00Z"));
  expect(acts.today).toBe("2026-10-01");
  await t.again(t.sender, new Date("2026-10-02T00:00:00Z"));
  expect(acts.today).toBe("2026-10-02");
});
test("another device's taps aren't drawn, not even once", async () => {
  const t = await open();
  await tapped();
  await word("applied");
  await waitFor(() => expect(seen.things![0].end).toBe("done"));
  drawn = [];
  await t.again(await device("e"));
  expect([Math.max(...drawn), seen.things![0].end]).toEqual([0, undefined]);
}, 20_000);
test("once the device is removed here nothing of it is saved or sent", async () => {
  await open();
  await tapped();
  await act(async () => forgetActs(localStorage, "d".repeat(16)));
  await word("applied");
  await act(async () => void expect(await acts.tap({ act: "gone" }, K)).toBe("waits"));
  await act(async () => void window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(acts.all).toEqual([]));
  expect([nonces.length, Object.keys(localStorage).filter((k) => k.startsWith(ACT_KEY))]).toEqual([1, []]);
}, 20_000);
test("a tap kept here isn't sent to an App that takes none, and goes once one does", async () => {
  const t = await open();
  await tapped();
  await act(async () => new Promise((f) => setTimeout(f, 200))); // the post is over and written
  cleanup();
  const at = Date.now() + 2 * 3_600_000, later = jest.spyOn(Date, "now").mockImplementation(() => at);
  await open(list({ acts: undefined }), t.sender);
  await act(async () => void window.dispatchEvent(new Event("online")));
  await act(async () => new Promise((f) => setTimeout(f, 500)));
  expect(nonces).toHaveLength(1);
  cleanup();
  await open(list(), t.sender);
  await act(async () => new Promise((f) => setTimeout(f, 500)));
  later.mockRestore();
  expect(nonces).toHaveLength(2);
}, 20_000);
test("a store that throws: the tap isn't kept, he is told so, and nothing is left unhandled", async () => {
  const lost: unknown[] = [], on = (e: unknown) => void lost.push(e);
  process.on("unhandledRejection", on);
  await open();
  await tapped();
  const broken = jest.spyOn(Storage.prototype, "key").mockImplementation(() => { throw new Error("no store"); });
  localStorage.setItem(`${ACT_KEY}x`, "1");
  await word("applied");
  await act(async () => void expect(await acts.tap({ act: "done" }, K)).toBe("full"));
  await act(async () => new Promise((f) => setTimeout(f, 50)));
  broken.mockRestore();
  process.off("unhandledRejection", on);
  expect([acts.full, lost, nonces.length]).toEqual([K, [], 1]);
}, 20_000);
test("what can't be read is said, and closes; what can't be saved is said while a tap waits on it", async () => {
  const say = (over: Partial<Acts>) => <ActsContext.Provider value={{ ...ACTS_OFF, ...over }}><TapTrouble /></ActsContext.Provider>;
  const { rerender } = render(say({}));
  expect(screen.queryByTestId("tap-trouble")).toBeNull();
  rerender(say({ trouble: { unread: 1, unsaved: false } }));
  expect(screen.getByTestId("tap-trouble").textContent).toContain("One tap saved on this device can't be read, so what came of it isn't known.");
  await act(async () => void fireEvent.click(screen.getByTestId("tap-trouble-ok")));
  expect(screen.queryByTestId("tap-trouble")).toBeNull();
  rerender(say({ trouble: { unread: 2, unsaved: false } }));
  expect(screen.getByTestId("tap-trouble").textContent).toContain("2 taps");
  rerender(say({ trouble: { unread: 1, unsaved: true } }));
  expect(screen.queryByTestId("tap-trouble")).toBeNull();
  rerender(say({ trouble: { unread: 1, unsaved: true }, all: [{ state: "waiting" } as Acts["all"][number]] }));
  expect(screen.getByTestId("tap-trouble").textContent).toContain("can't save right now");
});
