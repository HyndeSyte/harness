import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { Linking } from "react-native";
import { momentOf } from "../../shared/calendar";
import type { Choice, Life, Thing } from "../../shared/life";
import type { Pending } from "../src/answers";
import { makeFixture } from "../src/dev/fixture";
import { shut, unlock } from "../src/lock";
import { askId } from "../src/model";
import { toBoard, type Board, type Row } from "../src/snapshot";

// Cain's questions against every mark a thing can have, on every page that shows one, with the lock shut and open. What must not be seen is a made-up
// word and a made-up number, looked for in the page's text, in every label and value, and in what is read aloud: nothing here
// can lean on how an amount is written.
const WORD = "zebrawood";
const NUM = "73915";
const SECRET = /zebrawood|73915|7391|3915/i;
const SEEN = "bluegate"; // in every line of what is marked "all"

let mockPath = "";
let mockId = "money";
let mockK = "";
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, replace: jest.fn(), dismissTo: jest.fn(), canGoBack: () => true, back: jest.fn() }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), useLocalSearchParams: () => ({ id: mockId, k: mockK, at: "1" }), usePathname: () => mockPath, Redirect: () => null }));
const mockNow = new Date(2027, 0, 5, 9, 0);
let mockBoard: Board;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ board: mockBoard, now: mockNow, condition: "ready", reason: null, refreshing: false, refresh: async () => {} }), useNow: () => mockNow }));
let mockLife: Life;
let mockState = "open";
jest.mock("../src/life-live", () => ({ ...jest.requireActual("../src/life-live"), useLife: () => ({ ...jest.requireActual("../src/life-live").LIFE_OFF, state: mockState, body: mockState === "open" ? mockLife : null }) }));
let mockPending: Pending[] = [];
let mockPhase = "ready";
let mockProve: jest.Mock | null = jest.fn();
const mockChoose = jest.fn();
const mockClear = jest.fn();
jest.mock("../src/answering", () => ({ ...jest.requireActual("../src/answering"), useAnswering: () => ({ ...jest.requireActual("../src/answering").ANSWERING_OFF, phase: mockPhase, prove: mockProve, pending: mockPending, choose: mockChoose, clear: mockClear }) }));
const mockSaid = jest.fn();
jest.mock("../src/aloud", () => ({ useAloud: () => ({ on: false, toggle: mockSaid }) }));
let mockIds: string[] = [];
jest.mock("../src/alerts", () => ({ ...jest.requireActual("../src/alerts"), alerted: async () => mockIds }));

import Cain from "../src/app/cain";
import Today from "../src/app/index";
import NeedsYou from "../src/app/needs-you";
import Question from "../src/app/question";
import { AnswerBlock, RowAnswer } from "../src/components/Answer";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

// One of each place a thing can stand in, for each mark and in three parts of life.
const PLACES: Record<string, Partial<Thing>> = {
  now: { who: "me", when: "now", by: "2027-01-05" },
  week: { who: "me", when: "week", by: "2027-01-08" },
  late: { who: "me", when: "now", by: "2027-01-01" },
  later: { who: "me", when: "later" },
  aside: { who: "me", when: "parked", back: "2027-03-01" },
  cain: { who: "cain", when: "week" },
  wait: { who: "wait", when: "week" },
  ended: { who: "me", when: "week", end: "done", ended: "2027-01-04" },
  pick: { who: "me", when: "now", by: "2027-01-06" },
};
const choice = (s: string, cost?: string): Choice => ({ q: `Which ${s}?`, opts: [{ t: `Wide ${s}`, good: `Good ${s}`, bad: `Bad ${s}`, crowds: `Out ${s}`, time: `Days ${s}`, ...(cost ? { cost } : {}) }, { t: `Slim ${s}`, ...(cost ? { cost } : {}) }], pick: 0, why: `As ${s}`, lacks: [`If ${s}`] });
const words = (s: string, cost?: string) => ({ about: `Said ${s}`, next: `Send ${s}`, mine: `Bring ${s}`, can: `Order ${s}`, time: `Days ${s}`, ends: `Sent ${s}`, from: `A note on ${s}`, ...(cost ? { cost } : {}) });
const PARTS = ["money", "home", "health"] as const;
const all: Thing[] = PARTS.flatMap((a) =>
  Object.entries(PLACES).flatMap(([place, over]) =>
    (["none", "name", "all"] as const).map((mark): Thing => {
      const s = mark === "all" ? `${SEEN} ${a} ${place}` : `${WORD} ${NUM} ${a} ${place}`;
      const cost = mark === "all" ? undefined : NUM;
      return { k: `${mark}-${a}-${place}`, a, t: mark === "name" ? `Named ${a} ${place}` : `Thing ${s}`, who: "me", when: "week", ...over, ...words(s, cost), ...(over.who === "wait" ? { whom: `Shop ${s}` } : {}), ...(place === "pick" ? { choice: choice(s, cost) } : {}), ...(mark === "none" ? {} : { shows: mark }) };
    }),
  ),
);
const of = (k: string) => all.find((t) => t.k === k)!;
const LIFE: Life = {
  v: 1, made: momentOf(mockNow.getTime()), tz: "UTC", more: 0, things: all,
  duties: PARTS.flatMap((a) => [{ a, t: `Job ${WORD}`, how: `${NUM} a month` }, { a, t: `Job ${SEEN}`, how: "Daily", shows: "all" as const }]),
};
// Cain's questions: one for each choice there is, one that is nobody's, and one whose answers aren't quite the thing's.
const card = (n: number) => String(200000000000000000n + BigInt(n));
const row = (n: number, text: string, labels: string[] | null): Row => ({
  text, link: `https://discord.com/channels/@me/100000000000000001/${card(n)}`, posted: new Date(mockNow.getTime() - n * 3_600_000).toISOString(), item: null,
  ...(labels ? { offer: { card: card(n), rev: "0123456789abcdef", choices: labels.map((label) => ({ label, strong: false })) } } : {}),
});
const askOf = (n: number, k: string) => row(n, of(k).choice!.q, of(k).choice!.opts.map((o) => o.t));
const good = askOf(1, "all-home-pick");
const bad = [askOf(2, "none-home-pick"), askOf(3, "name-home-pick"), row(4, `Ship ${WORD}?`, [`Yes ${NUM}`, "Not needed"]), row(5, of("all-money-pick").choice!.q, [`Wide ${NUM}`, "Not needed"])];
const priv = askOf(6, "all-health-pick"); // its words are its own, so they are looked for by themselves
const boardOf = (waiting: Row[], items: Board["items"] = []): Board => ({ ...toBoard({ ...makeFixture(mockNow), waiting }), items, answers: [], devices: [] });
beforeEach(() => {
  mockLife = LIFE;
  mockState = "open";
  mockBoard = boardOf([good, ...bad, priv]);
  mockIds = [good, ...bad, priv].map(askId);
  mockPending = [];
  mockPhase = "ready";
  mockProve = jest.fn(async () => true);
  for (const f of [mockChoose, mockClear, mockSaid, mockPush]) f.mockClear();
});
afterEach(() => (cleanup(), act(shut)));

const show = async (page: React.JSX.Element, path: string, id = "") => {
  cleanup();
  [mockPath, mockId, mockK] = [path, id, id];
  render(
    <SafeAreaProvider>
      <ToastProvider>
        <SheetProvider>{page}</SheetProvider>
      </ToastProvider>
    </SafeAreaProvider>,
  );
  await act(async () => {});
};
const open = () => act(async () => void (await unlock(async () => true)));
const unfold = () => {
  screen.queryAllByRole("button", { expanded: false }).forEach((b) => fireEvent.click(b));
  screen.queryAllByTestId("more").forEach((b) => fireEvent.click(b));
};
// Everything a page puts on the screen or gives a reader: its text, and every label and value in its marks.
const given = () => [document.body.textContent!, ...[...document.body.querySelectorAll("*")].flatMap((e) => [...e.attributes].filter((a) => !/^(class|style|id|data-testid|d|points)$/.test(a.name)).map((a) => a.value))].join("\n");
const near = (s: string, what: RegExp) => s.match(new RegExp(`.{0,40}(?:${what.source}).{0,20}`, "i"))?.[0];
const has = (id: string) => screen.queryByTestId(id) !== null;
const text = (id: string) => screen.getByTestId(id).textContent!;

describe("Cain's questions while it is shut", () => {
  const PAGES_OF: [string, React.JSX.Element, string][] = [["/cain", <Cain key="c" />, "private-ask"], ["/needs-you", <NeedsYou key="n" />, "private-ask"], ["/question", <Question key="q" />, "private-ask"], ["/", <Today key="t" />, "need-ask-locked"]];
  // As a stranger would try it: a thing marked "all" with the same words and answers, the same question twice, one with no
  // item behind it, one the board has under another part, one only answered in Discord.
  const twins = [good, { ...good, link: `https://discord.com/channels/@me/100000000000000001/${card(9)}`, offer: { ...good.offer!, card: card(9) } }];
  const lone = { ...good, offer: undefined };
  const marked = { ...LIFE, things: all.filter((t) => t.shows === "all") }; // so what is found of a secret is a question's
  test("not one is read or answered, whatever stands on the list: only how many there are", async () => {
    mockLife = marked;
    for (const [waiting, state, line] of [
      [[good, ...bad, priv], "open", /^Cain has six questions/],
      [[good], "open", /^Cain has a question/],
      [[good], "off", /^Cain has a question/],
      [twins, "open", /^Cain has two questions/],
      [[lone], "open", /^Cain has a question/],
    ] as const) {
      [mockState, mockBoard, mockIds] = [state, boardOf([...waiting]), waiting.map(askId)];
      for (const [path, page, id] of PAGES_OF) {
        await show(page, path);
        unfold();
        expect(text(id)).toMatch(line);
        expect([path, near(given(), SECRET), document.body.innerHTML.includes(card(1))]).toEqual([path, undefined, false]);
        expect([path, screen.queryAllByRole("button").filter((b) => /choice|answer-clear/.test(b.dataset.testid ?? "")).length]).toEqual([path, 0]);
        // Today has the thing's own row, by the thing's own mark. No other page has any of its words.
        if (path !== "/") expect([path, near(given(), new RegExp(SEEN))]).toEqual([path, undefined]);
        else expect(screen.getAllByTestId(/^need-ask-/)).toHaveLength(1);
      }
    }
  });
  test("open, each is read and answered, the same on Today", async () => {
    await open();
    for (const [path, page] of PAGES_OF) {
      [mockBoard, mockIds] = [boardOf([bad[0]]), [askId(bad[0])]];
      mockChoose.mockClear();
      await show(page, path);
      unfold();
      expect([path, given().includes(bad[0].text)]).toEqual([path, true]);
      fireEvent.click(screen.getAllByRole("button").filter((b) => /-choice-0$/.test(b.dataset.testid ?? ""))[0]);
      expect([path, mockChoose.mock.calls]).toEqual([path, [[bad[0], 0]]]);
    }
  });
  test("a thing and a question in the same words are two rows, shut and open: neither takes the other's place", async () => {
    mockLife = { ...LIFE, things: [of("all-home-pick")] };
    mockBoard = boardOf([good]);
    for (const go of [null, open]) {
      await go?.();
      await show(<Today />, "/");
      expect([has("need-thing-all-home-pick"), screen.getAllByTestId(/^need-ask-[a-z0-9]+$/).length]).toEqual([true, 1]);
      expect(text("need-thing-all-home-pick")).toContain("tomorrow");
    }
  });
  test("a row's own buttons hold to that by themselves, whatever page draws them", async () => {
    for (const r of [good, ...bad, priv]) {
      await show(<RowAnswer row={r} now={mockNow} />, "/");
      expect(screen.queryAllByRole("button")).toHaveLength(0);
    }
    const all = <AnswerBlock rows={bad} results={[]} now={mockNow} clear />;
    await show(all, "/");
    expect(has("answer-clear")).toBe(false);
    await open();
    await show(all, "/");
    expect(has("answer-clear")).toBe(true);
  });
  test("Today counts them as the one line they are", async () => {
    [mockLife, mockBoard] = [{ ...LIFE, things: [] }, boardOf([good, ...bad])];
    await show(<Today />, "/");
    expect([screen.getAllByTestId(/^need-/).filter((e) => e.dataset.testid !== "needs-head").map((e) => e.dataset.testid), has("more")]).toEqual([["need-ask-locked"], false]);
    await open();
    await show(<Today />, "/");
    expect(has("more")).toBe(true);
  });
  test("a button left from while it was open does nothing, and no line clears one that can't be read", async () => {
    [mockLife, mockBoard] = [marked, boardOf(bad)];
    mockIds = bad.map(askId);
    for (const [path, page] of PAGES_OF) {
      await open();
      await show(page, path);
      unfold();
      const held = screen.getAllByRole("button").filter((b) => /-choice-\d$|^answer-clear-/.test(b.dataset.testid ?? ""));
      expect([path, held.length > 0]).toEqual([path, true]);
      // Shut, and tapped before the page is drawn again.
      act(() => (shut(), held.forEach((b) => b.click())));
      await act(async () => {});
      expect([path, mockChoose.mock.calls.length, mockClear.mock.calls.length]).toEqual([path, 0, 0]);
      expect([path, has("answer-clear"), near(given(), SECRET)]).toEqual([path, false, undefined]);
    }
  });
  test("an answer whose question has left says only how it went, in the page's own words, until it is open", async () => {
    const sent = (n: number, q: Row): Pending => ({ nonce: String(n).repeat(32), card: card(n), text: q.text, label: `Wide ${NUM}`, sent: mockNow.toISOString(), state: "sent" });
    mockLife = marked;
    mockBoard = { ...boardOf([]), answers: [{ nonce: "3".repeat(32), state: "refused", why: `Over ${NUM}, ${WORD}` }] };
    mockPending = [sent(1, good), sent(2, bad[0]), sent(3, good)];
    for (const [path, page] of [PAGES_OF[0], PAGES_OF[1], PAGES_OF[3]]) {
      await show(page, path);
      expect([path, ...[1, 2, 3].map((n) => text(`answered-${card(n)}`))]).toEqual([path, ...["Sent, waiting for home since 9:00 AM", "Sent, waiting for home since 9:00 AM", "It wasn't taken."].map((l) => `An answer of yours${l}`)]);
      expect([path, near(given(), SECRET)]).toEqual([path, undefined]);
      await open();
      expect([path, text(`answered-${card(2)}`).includes(NUM), text(`answered-${card(3)}`).includes(WORD)]).toEqual([path, true, true]);
      act(shut);
    }
  });
  test("how such an answer went is said whole, in the app's own words alone", async () => {
    const p = { nonce: "1".repeat(32), card: card(2), text: bad[0].text, label: `Wide ${NUM}`, sent: mockNow.toISOString(), state: "sent" } as const;
    const ago = (min: number) => new Date(mockNow.getTime() - min * 60_000).toISOString();
    const why = `Not for ${NUM} of ${WORD}`;
    mockLife = marked;
    for (const [over, state, line] of [
      [{}, "applied", "Done"],
      [{}, "refused", "It wasn't taken."],
      [{}, "expired", "It ran out of time."],
      [{ state: "sending" }, null, "Sent"],
      [{ sent: ago(4) }, null, "Home hasn't picked this up. Sent at 8:56 AM."],
      [{ sent: ago(16) }, null, "No word from home on it. Check Discord before you answer again."],
      [{ unconfirmed: true }, null, "Not confirmed yet. Checking with home."],
      [{ unconfirmed: true, sent: ago(4) }, null, "No word from home, so it may not have gone. You can answer again, but if it did go, home keeps that first answer."],
    ] as const) {
      mockPending = [{ ...p, ...over }];
      mockBoard = { ...boardOf([]), answers: state ? [{ nonce: p.nonce, state, why }] : [] };
      await show(<NeedsYou />, "/needs-you");
      expect(text(`answered-${card(2)}`)).toBe(`An answer of yours${line}`);
      expect(near(given(), SECRET)).toBeUndefined();
    }
    mockBoard = { ...boardOf([]), answers: [{ nonce: p.nonce, state: "refused", why }] };
    await show(<NeedsYou />, "/needs-you");
    await open();
    expect(text(`answered-${card(2)}`)).toContain(why);
  });
  test("where it can't be opened, the way to them is Discord, and what sets the device up is there", async () => {
    [mockProve, mockPhase, mockLife] = [null, "none", { ...LIFE, things: [] }];
    const link = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    const alone = row(7, `Ship ${WORD}?`, null); // no answers here: it is only in Discord
    const older = toBoard(makeFixture(mockNow)).items.filter((i) => i.move === "you").slice(0, 1).map((i) => ({ ...i, title: WORD }));
    const dm = "https://discord.com/channels/@me/100000000000000001";
    for (const [waiting, items, to] of [
      [[alone], [], alone.link],
      [bad, [], dm],
      [[alone], older, dm], // two of them, so not the one's own message
      [[], older, "https://discord.com/channels/@me"], // on the older list alone: no message of theirs is known
    ] as const) {
      [mockBoard, mockIds] = [boardOf([...waiting], [...items]), waiting.map(askId)];
      for (const [path, page] of PAGES_OF.filter((p) => p[0] !== "/question" || !items.length)) {
        await show(page, path);
        expect([path, has("answer-setup-go"), near(given(), SECRET)]).toEqual([path, path !== "/" || !items.length || !!waiting.length, undefined]);
        if (path === "/") continue; // its one row leads to the page that has the way
        link.mockClear();
        fireEvent.click(screen.getByTestId("locked-discord"));
        expect([path, link.mock.calls]).toEqual([path, [[to]]]);
      }
    }
    // One that doesn't open is said, with the way there to copy.
    link.mockRejectedValue(new Error("no"));
    mockBoard = boardOf(bad);
    await show(<NeedsYou />, "/needs-you");
    expect(has("locked-failed")).toBe(false);
    await act(async () => void fireEvent.click(screen.getByTestId("locked-discord")));
    expect(text("locked-failed")).toContain(dm);
    // With a passkey it is the lock's own button.
    [mockProve, mockPhase] = [jest.fn(async () => true), "ready"];
    await show(<NeedsYou />, "/needs-you");
    expect([has("unlock"), has("locked-discord"), has("answer-setup-go")]).toEqual([true, false, false]);
    link.mockRestore();
  });
  test("those that are only in Discord stay in the count, with the way to all of them", async () => {
    mockLife = { ...LIFE, things: [] };
    mockBoard = { ...boardOf([good, bad[0]]), waitingMore: 3 };
    await show(<Cain />, "/cain");
    expect(text("show-all")).toBe("Show all 53 more need you.");
    // One row on Today for all of them, and their own way once it is open.
    await show(<Today />, "/");
    expect([text("need-ask-locked"), has("more-discord")]).toEqual(["Cain has five questions", false]);
    await open();
    expect([has("need-ask-locked"), has("more-discord")]).toEqual([false, true]);
    act(shut);
    mockBoard = boardOf([good, bad[0]]);
    await show(<Cain />, "/cain");
    expect(has("show-all")).toBe(false);
  });
  test("what waits on the older list has no mark, so it is only counted", async () => {
    mockBoard = { ...boardOf([]), items: toBoard(makeFixture(mockNow)).items.filter((i) => i.move === "you").slice(0, 1).map((i) => ({ ...i, title: WORD, status: NUM, waits: WORD })) };
    for (const [path, page, id] of PAGES_OF.filter((p) => p[0] !== "/question" && p[0] !== "/")) {
      await show(page, path);
      expect([path, near(given(), SECRET)]).toEqual([path, undefined]);
      expect(text(id)).toMatch(/^Cain has a question/);
      await open();
      expect([path, SECRET.test(given())]).toEqual([path, true]);
      act(shut);
    }
  });
});
