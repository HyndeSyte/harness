import { fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "fs";
import { join } from "path";
import { areaFromSegment, areaHref, areaTiles, areaView, everythingElse, MAX_TILES } from "../src/areas";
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
    expect(tileIds()).toEqual(["garden", "harness", "surface", "everything-else"]);
    const text = document.body.textContent!;
    expect(text.indexOf("Next")).toBeLessThan(text.indexOf("In motion"));
    expect(text.indexOf("In motion")).toBeLessThan(text.indexOf("Your life"));
    expect(text.indexOf("Your life")).toBeLessThan(text.indexOf("Talk to Cain"));
    // The existing lists are where they were.
    expect(ids(screen.getByTestId("in-motion"))).toEqual(s.threads.map((t) => t.id));
    expect(screen.getByTestId("tile-everything-else").textContent).toContain("Everything else");
    fireEvent.click(screen.getByTestId("tile-garden"));
    expect(open).toHaveBeenCalledWith("/area/garden");
    fireEvent.click(screen.getByTestId("tile-everything-else"));
    expect(open).toHaveBeenLastCalledWith("/everything-else");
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
    expect(tiles.map((t) => t.area)).toEqual(["apple", "banana", "cherry", "date", "elder", "fig", "grape", "honey", "iris", null]);
    // A tie at the ninth place: the earlier name keeps the tile.
    const tie = areaTiles(snap([...list, thread("lime9", { area: "lime", phase: "next" })]));
    expect(tie.map((t) => t.area)).toEqual(["apple", "banana", "cherry", "date", "elder", "fig", "grape", "honey", "iris", null]);
    const more = areaTiles(snap([...list, ...["x1", "x2"].map((id) => thread(id, { area: "lime", phase: "next" }))]));
    // lime (4) takes a tile; of date and fig (3 each), date keeps the last one by name.
    expect(more.map((t) => t.area)).toEqual(["apple", "banana", "cherry", "date", "elder", "grape", "honey", "iris", "lime", null]);
    // The areas past the nine are in Everything else's line.
    expect(tiles[MAX_TILES].line).toBe("Title kiwi0");
    expect(tiles[MAX_TILES].quiet).toBe(false);
    // The place of a tile does not move when another area gains threads: still by name.
    render(<Surface loaded={ok(snap(list))} now={now} talkUrl="x" />);
    expect(tileIds()).toEqual(tiles.map((t) => t.area ?? "everything-else"));
  });

  test("an older snapshot (version 2, no phase): each item counts as In motion on the tile line", () => {
    const v2 = sanitize({
      made_at: "2026-11-18T10:00:00Z",
      threads: [
        { id: "P1", title: "Mend the fence", area: "garden", who: "you", step: "Buy posts.", waits_for: null, outcome: "Done.", last_moved: "2026-11-18T09:00:00Z", state: "moving" },
        { id: "P2", title: "Ask about the loan", area: "other", who: "the assistant", step: "Write.", waits_for: "the reply", outcome: "Done.", last_moved: "2026-11-17T09:00:00Z", state: "moving" },
      ],
    });
    render(<Surface loaded={ok(v2)} now={now} talkUrl="x" />);
    expect(tileIds()).toEqual(["garden", "everything-else"]);
    expect(screen.getByTestId("tile-garden").textContent).toContain("Mend the fence");
    expect(screen.getByTestId("tile-everything-else").textContent).toContain("Ask about the loan");
    // In motion, so awake: not dimmed.
    expect(areaTiles(v2).map((t) => t.quiet)).toEqual([false, false]);
    expect(screen.getByTestId("tile-garden").getAttribute("aria-label")).toBe("Garden. Mend the fence");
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
    expect(tiles).toEqual(["apple", "banana", "cherry", "date", "elder", "fig", "grape", "honey", "kiwi", null]);
    const view = everythingElse(snap(list));
    expect(view.groups).toEqual(["iris", "other", null]);
    render(<Surface loaded={ok(snap(list))} now={now} talkUrl="x" view="everything-else" />);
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

  test("an older snapshot (version 2, no phase): on the area page each item counts as In motion", () => {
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

describe("point 1: an exact, safe lookup", () => {
  const list = [thread("G1", { area: "garden" }), thread("G2", { area: "Garden ", phase: "next" })];

  test("an address matches only exactly: no case folding, no trimming", () => {
    expect(areaView(snap(list), "garden")!.inMotion.map((t) => t.id)).toEqual(["G1"]);
    expect(areaView(snap(list), "Garden ")!.next.map((t) => t.id)).toEqual(["G2"]);
    for (const name of ["Garden", "GARDEN", "garden ", " garden", "Garden"]) expect(areaView(snap(list), name)).toBeNull();
  });

  test("__proto__, constructor and the like are the no-area line", () => {
    for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "prototype", "__defineGetter__"]) {
      expect(areaView(snap(list), name)).toBeNull();
      const { container, unmount } = render(<Surface loaded={ok(snap(list))} now={now} talkUrl="x" view="area" area={name} />);
      expect(container.textContent).toContain("There is no area by that name.Home");
      expect(screen.queryByTestId("area-title")).toBeNull();
      unmount();
    }
  });

  test("an area really named __proto__ or constructor is found by its exact name only", () => {
    const odd = [thread("P1", { area: "__proto__" }), thread("C1", { area: "constructor" })];
    expect(areaView(snap(odd), "__proto__")!.inMotion.map((t) => t.id)).toEqual(["P1"]);
    expect(areaView(snap(odd), "constructor")!.inMotion.map((t) => t.id)).toEqual(["C1"]);
    expect(areaView(snap(odd), "toString")).toBeNull();
    expect(areaTiles(snap(odd)).map((t) => t.area)).toEqual(["__proto__", "constructor"]);
  });
});

describe("point 2: addresses", () => {
  test("each name is one path segment and decodes back exactly", () => {
    for (const name of ["a/b", "100%", "%41", "what?", "c#d", "a.b", ".", "..", "end ", "index", "a~b", "café", "😀", "\ud800"]) {
      const href = areaHref(name);
      expect(href).toMatch(/^\/area\/[A-Za-z0-9_~-]+$/);
      expect(areaFromSegment(href.slice("/area/".length))).toBe(name);
    }
    expect(areaHref("garden")).toBe("/area/garden");
  });

  test("anything else in the address is no name, never a throw", () => {
    for (const seg of ["", "~", "~1", "~00g1", "%E0%A4%A", "a%2Fb", "a/b", "a.b", "a b", undefined, null, 5, ["garden"]])
      expect(areaFromSegment(seg)).toBeNull();
  });
});

describe("point 3: the Everything else tile", () => {
  test("shows only when there are leftover areas or unassigned items", () => {
    const named = [thread("A1", { area: "apple" }), thread("B1", { area: "banana", phase: "next" })];
    expect(areaTiles(snap(named)).map((t) => t.area)).toEqual(["apple", "banana"]);
    for (const extra of [{ area: "other" }, { area: "" }, { area: "  " }]) {
      const tiles = areaTiles(snap([...named, thread("X1", { ...extra, phase: "later", title: "Loose end" })]));
      expect(tiles.map((t) => [t.area, t.href, t.line])).toEqual([
        ["apple", "/area/apple", "Title A1"],
        ["banana", "/area/banana", "Title B1"],
        [null, "/everything-else", "Loose end"],
      ]);
    }
    render(<Surface loaded={ok(snap(named))} now={now} talkUrl="x" />);
    expect(screen.queryByTestId("tile-everything-else")).toBeNull();
  });
});

describe("point 4: no item goes missing", () => {
  test("an item whose area is missing, blank or not a string is in Everything else's No area group", () => {
    const base = { title: "T", who: "you", step: "S.", waits_for: null, outcome: "Done.", last_moved: "2026-11-18T09:00:00Z", state: "moving", phase: "next" };
    const loaded = sanitize({
      made_at: "2026-11-18T10:00:00Z",
      threads: [
        { ...base, id: "G1", area: "garden" },
        { ...base, id: "N1", area: null },
        { ...base, id: "N2", area: 5 },
        { ...base, id: "N3" },
        { ...base, id: "N4", area: "" },
        { ...base, id: "N5", area: "   " },
        { ...base, id: "O1", area: "other" },
      ],
    });
    expect(loaded.hidden).toBe(0);
    expect(areaTiles(loaded).map((t) => t.area)).toEqual(["garden", null]);
    const view = everythingElse(loaded);
    expect(view.next.map((t) => t.id)).toEqual(["O1", "N1", "N2", "N3", "N4", "N5"]);
    render(<Surface loaded={ok(loaded)} now={now} talkUrl="x" view="everything-else" />);
    const none = screen.getByTestId("group-no-area");
    expect(none.textContent).toContain("No area");
    expect(ids(none)).toEqual(["N1", "N2", "N3", "N4", "N5"]);
    expect(ids(screen.getByTestId("group-other"))).toEqual(["O1"]);
    // No area has no page of its own, so its name is not a link.
    expect(within(none).queryByTestId("group-link")).toBeNull();
    expect(within(screen.getByTestId("group-other")).getByTestId("group-link")).toBeTruthy();
    // Areas made of nothing are no area: no page for them.
    for (const name of ["", "   "]) expect(areaView(loaded, name)).toBeNull();
  });
});

describe("point 6: Needs you keeps a tile awake", () => {
  test("an area whose only open items need the owner is not dimmed and its line names the first", () => {
    const list = [thread("L1", { area: "garden", phase: "later", title: "Prune" }), thread("B1", { area: "books", phase: "later", title: "Shelve" })];
    const needsYou = [
      thread("N1", { area: "garden", state: "waiting on you", title: "Choose a fence" }),
      thread("N2", { area: "garden", state: "waiting on you", title: "Sign the order" }),
      thread("N3", { area: "cycling", state: "waiting on you", title: "Pick a saddle" }),
    ];
    expect(areaTiles(snap(list), needsYou).map((t) => [t.area, t.line, t.quiet])).toEqual([
      ["books", "Shelve", true],
      ["cycling", "Pick a saddle", false],
      ["garden", "Choose a fence", false],
    ]);
    render(<Surface loaded={ok(snap(list))} now={now} talkUrl="x" needsYou={needsYou} />);
    const garden = screen.getByTestId("tile-garden");
    expect(garden.getAttribute("aria-label")).toBe("Garden. Choose a fence");
    expect(garden.textContent).not.toMatch(/\d/);
    expect(screen.getByTestId("tile-books").getAttribute("aria-label")).toBe("Books. Shelve. Quiet");
  });
});

describe("point 8: rendering stays text", () => {
  test("names and titles that look like markup are drawn as text, in text nodes and labels only", () => {
    const area = '<img src=x onerror="globalThis.hit=1">';
    const title = "<script>globalThis.hit=1</script><b>bold</b>";
    const list = [thread("M1", { area, title }), thread("M2", { area: "other", title })];
    const home = render(<Surface loaded={ok(snap(list))} now={now} talkUrl="x" />);
    const tile = screen.getByTestId(`tile-${area}`);
    expect(tile.getAttribute("aria-label")).toBe(`${area}. ${title}`);
    expect(tile.textContent).toBe(area + title);
    home.unmount();
    for (const page of [{ view: "area" as const, area }, { view: "everything-else" as const }]) {
      const { container, unmount } = render(<Surface loaded={ok(snap(list))} now={now} talkUrl="x" {...page} />);
      expect(container.querySelector("img, script, b")).toBeNull();
      expect(container.textContent).toContain(title);
      unmount();
    }
    const { container } = render(<Surface loaded={ok(snap(list))} now={now} talkUrl="x" view="area" area={area} />);
    expect(screen.getByTestId("area-title").textContent).toBe(area);
    expect(container.querySelector("img, script, b")).toBeNull();
    expect((globalThis as { hit?: number }).hit).toBeUndefined();
  });
});
