import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useMemo, useState, type ReactNode } from "react";
import type { Life } from "../../shared/life";
import { makeBoxPair, rawOf } from "../../shared/talk";
import type { ActDeps } from "../src/act-keep";
import { type Acts, ActsContext, useActs, useActsLive } from "../src/acts";
import { LIFE_OFF, LifeContext } from "../src/life-live";
import { type Things, useThings } from "../src/life-now";
import type { AnswerResult } from "../src/snapshot";

// How a tap joins the pages: useActsLive beside the list, and useThings, which every page reads. Home's word is made up
// here; against Cain's own code see cain/tests/site-page-acts.
const list = (over: Partial<Life> = {}): Life => ({ made: new Date(Date.now() - 60_000).toISOString().replace(/\.\d+Z$/, "Z"), tz: "UTC", things: [{ k: "a", t: "Fix the gate", a: "farm", who: "me", when: "week" }], duties: [], acts: true, ...over }) as Life;
let acts: Acts, seen: Things, nonces: string[], answer: (a: AnswerResult) => void;
function Spy() {
  acts = useActs();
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
async function open(life = list()) {
  const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const sender = { id: "d".repeat(16), key: privateKey, box: await makeBoxPair() }, inbox = await rawOf((await makeBoxPair()).publicKey);
  render(<Page life={life} sender={sender} inbox={inbox}><Spy /></Page>);
}
const word = (state: "applied" | "refused", why: string | null = null) => act(async () => answer({ nonce: nonces.at(-1)!, state, why } as AnswerResult));
beforeEach(() => ((nonces = []), localStorage.clear()));
afterEach(cleanup);

test("the list changes only at home's word, and an undo puts it back", async () => {
  await open();
  await waitFor(() => expect(acts.on).toBe(true));
  await act(async () => void expect(await acts.tap({ act: "done" }, "a")).toBe("kept"));
  await waitFor(() => expect(nonces).toHaveLength(1), { timeout: 5000 });
  expect([acts.all[0].state, acts.held("a"), seen.things![0].end]).toEqual(["waiting", true, undefined]);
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
  await act(async () => void (await acts.tap({ act: "done" }, "a")));
  await waitFor(() => expect(nonces).toHaveLength(1), { timeout: 5000 });
  await word("refused", "It changed since");
  await waitFor(() => expect(acts.all[0].state).toBe("refused"));
  expect([acts.all[0].why, seen.things![0].end, acts.held("a")]).toEqual(["It changed since", undefined, false]);
}, 20_000);
test("with a list that doesn't say taps are taken, they are off and the list is as it came", async () => {
  await open(list({ acts: undefined }));
  await waitFor(() => expect(seen.things).toHaveLength(1));
  await act(async () => {});
  expect([acts.on, acts.all, nonces]).toEqual([false, [], []]);
});
