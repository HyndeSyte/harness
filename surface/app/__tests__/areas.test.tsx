import { fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "fs";
import { join } from "path";
import { areaTiles, areaView, MAX_TILES } from "../src/areas";
import { Surface } from "../src/components/Surface";
import { check, sanitize, type Loaded, type Snapshot, type Thread } from "../src/snapshot";

// The signed snapshot of the tests' fixture record (fixtures/make.ts): areas garden, harness, surface
// and other.
const raw = JSON.parse(readFileSync(join(__dirname, "fixtures/snapshot.json"), "utf8"));
const pub = readFileSync(join(__dirname, "fixtures/snapshot.pub"), "utf8").trim();
const signed = check(raw, pub);
const now = new Date("2026-11-18T12:00:00Z");
const ids = (el: HTMLElement) => within(el).queryAllByTestId(/^row-/).map((r) => r.getAttribute("data-testid")!.slice(4));
const tileIds = () => within(screen.getByTestId("tiles")).getAllByTestId(/^tile-/).map((t) => t.getAttribute("data-testid")!.slice(5));

const thread = (id: string, over: Partial<Thread>): Thread => ({
  id, title: `Title ${id}`, area: "other", who: "the assistant", step: `Step ${id}.`, waits_for: null,
  outcome: "Done.", last_moved: "2026-11-18T09:00:00Z", state: "moving", phase: "in motion", ...over,
});
// A snapshot from one list of threads, split by phase as the loader does (In motion newest first).
const snap = (list: Thread[], made_at = "2026-11-18T10:00:00Z"): Snapshot => ({
  made_at,
  threads: list.filter((t) => t.phase === "in motion").sort((a, b) => Date.parse(b.last_moved) - Date.parse(a.last_moved)),
  next: list.filter((t) => t.phase === "next"),
  later: list.filter((t) => t.phase === "later"),
  hidden: 0,
});
const ok = (s: Snapshot): Loaded => ({ ok: true, snapshot: s });

describe("Your life on Home", () => {
  if (!signed.ok) throw new Error("the fixture snapshot did not verify");
  const s = signed.snapshot;

  test("after Needs you, Next and In motion: a tile per area by name, Everything else last", () => {
    const open = jest.fn();
    render(<Surface loaded={signed} now={now} talkUrl="x" onOpenArea={open} />);
    expect(tileIds()).toEqual(["garden", "harness", "surface", "other"]);
    const text = document.body.textContent!;
    expect(text.indexOf("Next")).toBeLessThan(text.indexOf("In motion"));
    expect(text.indexOf("In motion")).toBeLessThan(text.indexOf("Your life"));
    expect(text.indexOf("Your life")).toBeLessThan(text.indexOf("Talk to Cain"));
    // The existing lists are where they were.
    expect(ids(screen.getByTestId("in-motion"))).toEqual(s.threads.map((t) => t.id));
    expect(screen.getByTestId("tile-other").textContent).toContain("Everything else");
    fireEvent.click(screen.getByTestId("tile-garden"));
    expect(open).toHaveBeenCalledWith("garden");
    fireEvent.click(screen.getByTestId("tile-other"));
    expect(open).toHaveBeenLastCalledWith("other");
  });

  test("each tile's line: the first in-motion title, else the first next, else the first later", () => {
    const list = [
      thread("A1", { area: "garden", phase: "later", title: "Prune the hedge" }),
      thread("A2", { area: "garden", phase: "next", title: "Order seeds" }),
      thread("B1", { area: "books", phase: "next", title: "Pick a novel" }),
      thread("B2", { area: "books", phase: "in motion", title: "Return the atlas", last_moved: "2026-11-18T08:00:00Z" }),
      thread("B3", { area: "books", phase: "in motion", title: "Shelve the poems", last_moved: "2026-11-18T09:30:00Z" }),
      thread("C1", { area: "cycling", phase: "later", title: "Fit new tyres" }),
    ];
    const tiles = areaTiles(snap(list));
    expect(tiles.map((t) => [t.area, t.name, t.line, t.quiet])).toEqual([
      ["books", "Books", "Shelve the poems", false],
      ["cycling", "Cycling", "Fit new tyres", true],
      ["garden", "Garden", "Order seeds", false],
      ["other", "Everything else", "Nothing open.", true],
    ]);
  });

  test("a tile with nothing in motion and nothing next is dimmed: muted grey and said to a screen reader, no count", () => {
    const list = [thread("A1", { area: "garden", phase: "later", title: "Prune" }), thread("B1", { area: "books", phase: "next", title: "Read" })];
    render(<Surface loaded={ok(snap(list))} now={now} talkUrl="x" />);
    const quiet = screen.getByTestId("tile-garden");
    const awake = screen.getByTestId("tile-books");
    expect(quiet.getAttribute("aria-label")).toBe("Garden. Prune. Quiet");
    expect(awake.getAttribute("aria-label")).toBe("Books. Read");
    const nameColor = (el: HTMLElement) => getComputedStyle(within(el).getByText(/^(Garden|Books)$/)).color;
    expect(nameColor(quiet)).not.toBe(nameColor(awake));
    for (const el of [quiet, awake]) expect(el.textContent).not.toMatch(/\d/);
    expect(screen.getByTestId("tile-garden").getAttribute("role")).toBe("link");
  });

  test("at most nine area tiles: the nine with the most threads (ties by name) keep theirs, sorted by name", () => {
    // Eleven areas, kiwi with one thread up to iris with ten; date and fig have three each.
    const names = ["kiwi", "lime", "fig", "date", "elder", "apple", "banana", "cherry", "grape", "honey", "iris"];
    const counts: Record<string, number> = { kiwi: 1, lime: 2, fig: 3, date: 3, elder: 4, apple: 5, banana: 6, cherry: 7, grape: 8, honey: 9, iris: 10 };
    const list = names.flatMap((n) => Array.from({ length: counts[n] }, (_, i) => thread(`${n}${i}`, { area: n, phase: "next" })));
    const tiles = areaTiles(snap(list));
    expect(tiles.length).toBe(MAX_TILES + 1);
    // kiwi (1) and lime (2) are out; date and fig tie at 3, both kept.
    expect(tiles.map((t) => t.area)).toEqual(["apple", "banana", "cherry", "date", "elder", "fig", "grape", "honey", "iris", "other"]);
    // A tie at the ninth place: the earlier name keeps the tile.
    const tie = areaTiles(snap([...list, thread("lime9", { area: "lime", phase: "next" })]));
    expect(tie.map((t) => t.area)).toEqual(["apple", "banana", "cherry", "date", "elder", "fig", "grape", "honey", "iris", "other"]);
    const more = areaTiles(snap([...list, ...["x1", "x2"].map((id) => thread(id, { area: "lime", phase: "next" }))]));
    // lime (4) takes a tile; of date and fig (3 each), date keeps the last one by name.
    expect(more.map((t) => t.area)).toEqual(["apple", "banana", "cherry", "date", "elder", "grape", "honey", "iris", "lime", "other"]);
    // The areas past the nine are in Everything else's line.
    expect(tiles[MAX_TILES].line).toBe("Title kiwi0");
    expect(tiles[MAX_TILES].quiet).toBe(false);
    // The place of a tile does not move when another area gains threads: still by name.
    render(<Surface loaded={ok(snap(list))} now={now} talkUrl="x" />);
    expect(tileIds()).toEqual(tiles.map((t) => t.area));
  });

  test("an older snapshot (version 2, no phase) draws its tiles from In motion", () => {
    const v2 = sanitize({
      made_at: "2026-11-18T10:00:00Z",
      threads: [
        { id: "P1", title: "Mend the fence", area: "garden", who: "you", step: "Buy posts.", waits_for: null, outcome: "Done.", last_moved: "2026-11-18T09:00:00Z", state: "moving" },
        { id: "P2", title: "Ask about the loan", area: "other", who: "the assistant", step: "Write.", waits_for: "the reply", outcome: "Done.", last_moved: "2026-11-17T09:00:00Z", state: "moving" },
      ],
    });
    render(<Surface loaded={ok(v2)} now={now} talkUrl="x" />);
    expect(tileIds()).toEqual(["garden", "other"]);
    expect(screen.getByTestId("tile-garden").textContent).toContain("Mend the fence");
    expect(screen.getByTestId("tile-other").textContent).toContain("Ask about the loan");
  });
});

describe("an area's page", () => {
  if (!signed.ok) throw new Error("the fixture snapshot did not verify");
  const s = signed.snapshot;

  test("the skeleton: the state line and its control, Needs you, the area's In motion, Next and Later, the talk bar", () => {
    const back = jest.fn();
    const needsYou = [thread("N1", { area: "garden", state: "waiting on you" }), thread("N2", { area: "books", state: "waiting on you" })];
    render(<Surface loaded={signed} now={now} talkUrl="x" view="area" area="garden" navLabel="Back" onNavigate={back} needsYou={needsYou} />);
    expect(screen.getByTestId("area-title").textContent).toBe("Garden");
    expect(screen.getByTestId("state-line")).toBeTruthy();
    // The control sits where it does on Home and the Roadmap.
    const control = screen.getByTestId("to-back");
    expect(control.textContent).toBe("Back");
    expect(control.parentElement).toBe(screen.getByTestId("state-line").parentElement!.parentElement);
    // Needs you holds only this area's.
    expect(ids(screen.getByTestId("needs-you"))).toEqual(["N1"]);
    // Garden has nothing in motion, one Next and one Later.
    expect(screen.getByTestId("in-motion").textContent).toContain("Nothing open.");
    expect(ids(screen.getByTestId("next"))).toEqual(s.next.filter((t) => t.area === "garden").map((t) => t.id));
    expect(ids(screen.getByTestId("later"))).toEqual([]);
    fireEvent.click(screen.getByTestId("fold-garden"));
    expect(ids(screen.getByTestId("later"))).toEqual(s.later.filter((t) => t.area === "garden").map((t) => t.id));
    expect(screen.queryByTestId("your-life")).toBeNull();
    expect(screen.queryByTestId("not-shown")).toBeNull();
    expect(screen.getByText("Talk to Cain")).toBeTruthy();
    const text = document.body.textContent!;
    expect(text.indexOf("Needs you")).toBeLessThan(text.indexOf("In motion"));
    expect(text.indexOf("In motion")).toBeLessThan(text.indexOf("Next"));
    expect(text.indexOf("Next")).toBeLessThan(text.indexOf("Later"));
    for (const r of screen.getAllByTestId(/^row-/)) expect(r.textContent).toMatch(/moved /);
    fireEvent.click(control);
    expect(back).toHaveBeenCalledTimes(1);
  });

  test("In motion newest move first, Next and Later in the record's order, each line with its age and what it waits for", () => {
    const list = [
      thread("M1", { area: "garden", last_moved: "2026-11-18T07:00:00Z" }),
      thread("M2", { area: "garden", last_moved: "2026-11-18T11:00:00Z", waits_for: "The frost" }),
      thread("M3", { area: "books", last_moved: "2026-11-18T11:30:00Z" }),
      thread("X3", { area: "garden", phase: "next" }),
      thread("X1", { area: "garden", phase: "next" }),
      thread("X2", { area: "books", phase: "next" }),
      thread("L2", { area: "garden", phase: "later", last_moved: "2026-10-01T00:00:00Z" }),
      thread("L1", { area: "garden", phase: "later" }),
    ];
    render(<Surface loaded={ok(snap(list))} now={now} talkUrl="x" view="area" area="garden" />);
    expect(ids(screen.getByTestId("in-motion"))).toEqual(["M2", "M1"]);
    expect(ids(screen.getByTestId("next"))).toEqual(["X3", "X1"]);
    fireEvent.click(screen.getByTestId("fold-garden"));
    expect(ids(screen.getByTestId("later"))).toEqual(["L2", "L1"]);
    expect(screen.getByTestId("row-M2").textContent).toContain("Waits for the frost");
    expect(screen.getByTestId("row-L2").textContent).toContain("moved six weeks ago");
  });

  test("Everything else: other and the areas past the nine, each list grouped by its own area name", () => {
    const names = ["apple", "banana", "cherry", "date", "elder", "fig", "grape", "honey", "iris", "kiwi"];
    const list = [
      ...names.map((n, i) => thread(`T${i}`, { area: n, phase: "next" })),
      thread("I0", { area: "apple" }),
      thread("O1", { area: "other", last_moved: "2026-11-18T11:00:00Z" }),
      thread("O2", { area: "other", phase: "later" }),
      thread("K1", { area: "kiwi", phase: "later" }),
    ];
    // apple and kiwi have two threads, the rest one each: of those, iris is last by name and has no tile.
    const tiles = areaTiles(snap(list)).map((t) => t.area);
    expect(tiles).toEqual(["apple", "banana", "cherry", "date", "elder", "fig", "grape", "honey", "kiwi", "other"]);
    const view = areaView(snap(list), "other")!;
    expect(view.groups).toEqual(["iris", "other"]);
    render(<Surface loaded={ok(snap(list))} now={now} talkUrl="x" view="area" area="other" />);
    expect(screen.getByTestId("area-title").textContent).toBe("Everything else");
    expect(ids(screen.getByTestId("in-motion"))).toEqual(["O1"]);
    expect(ids(screen.getByTestId("next"))).toEqual(["T8"]);
    expect(within(screen.getByTestId("next")).getByTestId("group-iris").textContent).toContain("Iris");
    fireEvent.click(screen.getByTestId("fold-other"));
    expect(ids(screen.getByTestId("later"))).toEqual(["O2"]);
    expect(screen.queryByTestId("row-K1")).toBeNull();
    // An area past the nine also opens on its own page by name.
    expect(areaView(snap(list), "iris")!.next.map((t) => t.id)).toEqual(["T8"]);
  });

  test("an unknown or empty name is one plain line and the way Home; the name is never drawn", () => {
    const fresh = new Date("2026-11-18T10:05:00Z");
    for (const name of ["", "lawn", "<b>Garden</b>", "Garden", undefined, ["garden"]]) {
      const home = jest.fn();
      const { container, unmount } = render(<Surface loaded={signed} now={fresh} talkUrl="x" view="area" area={name} onHome={home} />);
      expect(container.textContent).toBe("There is no area by that name.Home");
      fireEvent.click(screen.getByTestId("go-home"));
      expect(home).toHaveBeenCalledTimes(1);
      unmount();
    }
  });

  test("an older snapshot (version 2, no phase): the area's threads are all in motion", () => {
    const v2 = sanitize({
      made_at: "2026-11-18T10:00:00Z",
      threads: [{ id: "P1", title: "Mend the fence", area: "garden", who: "you", step: "Buy posts.", waits_for: null, outcome: "Done.", last_moved: "2026-11-18T09:00:00Z", state: "moving" }],
    });
    render(<Surface loaded={ok(v2)} now={now} talkUrl="x" view="area" area="garden" />);
    expect(ids(screen.getByTestId("in-motion"))).toEqual(["P1"]);
    expect(screen.queryByTestId("next")).toBeNull();
    expect(screen.queryByTestId("later")).toBeNull();
  });

  test("sign-in, offline and an unreadable snapshot work as on Home", () => {
    const reload = jest.fn();
    const signin = render(<Surface loaded={{ ok: false, reason: "signin" }} now={now} talkUrl="x" view="area" area="garden" onReload={reload} />);
    expect(signin.container.textContent).toBe("Sign in again");
    fireEvent.click(screen.getByText("Sign in again"));
    expect(reload).toHaveBeenCalledTimes(1);
    signin.unmount();
    const retry = jest.fn();
    const offline = render(<Surface loaded={{ ok: false, reason: "offline" }} now={now} talkUrl="x" view="area" area="garden" onRetry={retry} />);
    expect(offline.container.textContent).toBe("Offline.Retry");
    fireEvent.click(screen.getByText("Retry"));
    expect(retry).toHaveBeenCalledTimes(1);
    offline.unmount();
    const held = render(
      <Surface loaded={{ ok: false, reason: "unreadable", snapshotAt: "2026-11-18T08:00:00Z" }} now={now} talkUrl="x" view="area" area="garden" />,
    );
    expect(screen.getByTestId("stale-banner")).toBeTruthy();
    held.unmount();
  });

  test("the stale banner shows on the area page, and on the unknown area's line, with Check again", () => {
    const refresh = jest.fn();
    const old = ok(snap([thread("P1", { area: "garden" })], "2026-11-18T09:00:00Z"));
    const { unmount } = render(<Surface loaded={old} now={now} talkUrl="x" view="area" area="garden" onRefresh={refresh} />);
    expect(screen.getByTestId("stale-banner").textContent).toContain("3 hours ago");
    fireEvent.click(screen.getByTestId("check-again"));
    expect(refresh).toHaveBeenCalledTimes(1);
    unmount();
    render(<Surface loaded={old} now={now} talkUrl="x" view="area" area="lawn" />);
    expect(screen.getByTestId("stale-banner")).toBeTruthy();
    expect(screen.getByTestId("notice").textContent).toBe("There is no area by that name.");
  });
});
