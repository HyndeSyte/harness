import { fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "fs";
import { join } from "path";
import { areaFromSegment, areaHref, areaTiles, areaView, everythingElse, isBlank, MAX_TILES, NO_AREA, UNASSIGNED } from "../src/areas";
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
    expect(view.groups).toEqual(["iris", "other", UNASSIGNED]);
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
    const none = screen.getByTestId("group-");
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

// The second outside review (round 2), fix by fix.
describe("round 2, fix 1: the name codec round-trips every name", () => {
  test("the tilde is always escaped, escapes are written upper-case and read in either case", () => {
    expect(areaHref("~")).toBe("/area/~007E");
    expect(areaHref("/")).toBe("/area/~002F");
    expect(areaHref("~002F")).toBe("/area/~007E002F");
    expect(areaHref("Project ~1")).toBe("/area/Project~0020~007E1");
    expect(areaHref("a~002fb")).toBe("/area/a~007E002fb");
    expect(areaFromSegment("~002f")).toBe("/");
    expect(areaFromSegment("~007e002F")).toBe("~002F");
    expect(areaFromSegment("a~002fb")).toBe("a/b");
    // UTF-16 code units, no normalization: a lone surrogate and both forms of é stay as they are.
    for (const name of ["\ud83d", "café", "café", "ﬁ", "KK"]) expect(areaFromSegment(areaHref(name).slice(6))).toBe(name);
    expect(areaHref("café")).not.toBe(areaHref("café"));
  });

  test("a snapshot holding /, ~002F, Project ~1 and a~002fb: each address opens only its own page", () => {
    const names = ["/", "~002F", "Project ~1", "a~002fb"];
    const s = snap(names.map((a, i) => thread(`T${i}`, { area: a })));
    names.forEach((name, i) => {
      const segment = areaHref(name).slice("/area/".length);
      const v = areaView(s, areaFromSegment(segment))!;
      expect(v.inMotion.map((t) => t.id)).toEqual([`T${i}`]);
      // The lower-case spelling of the same escapes opens the same page.
      expect(areaView(s, areaFromSegment(segment.replace(/~[0-9A-F]{4}/g, (e) => e.toLowerCase())))!.inMotion.map((t) => t.id)).toEqual([`T${i}`]);
    });
    // a~002fb typed into the address is the name a/b, which is no area here.
    expect(areaView(s, areaFromSegment("a~002fb"))).toBeNull();
  });
});

describe("round 2, fix 2: Map membership is the only lookup", () => {
  const odd = ["__proto__", "constructor", "toString"];

  test("absent: each is the no-area line", () => {
    const s = snap([thread("G1", { area: "garden" })]);
    for (const name of odd) {
      expect(areaView(s, name)).toBeNull();
      const { container, unmount } = render(<Surface loaded={ok(s)} now={now} talkUrl="x" view="area" area={name} />);
      expect(container.textContent).toContain("There is no area by that name.Home");
      unmount();
    }
    expect(areaTiles(s).map((t) => t.area)).toEqual(["garden"]);
  });

  test("present as real areas: each shows only its own items, on its page and its tile", () => {
    const list = [
      ...odd.flatMap((a, i) => [thread(`M${i}`, { area: a, title: `Moving ${i}` }), thread(`X${i}`, { area: a, phase: "next" }), thread(`L${i}`, { area: a, phase: "later" })]),
      thread("G1", { area: "garden" }),
    ];
    const s = snap(list);
    expect(areaTiles(s).map((t) => [t.area, t.line])).toEqual([
      ["__proto__", "Moving 0"],
      ["constructor", "Moving 1"],
      ["garden", "Title G1"],
      ["toString", "Moving 2"],
    ]);
    odd.forEach((name, i) => {
      const { unmount } = render(<Surface loaded={ok(s)} now={now} talkUrl="x" view="area" area={name} />);
      expect(screen.getByTestId("area-title").textContent).toBe(name.charAt(0).toUpperCase() + name.slice(1));
      expect(ids(screen.getByTestId("in-motion"))).toEqual([`M${i}`]);
      expect(ids(screen.getByTestId("next"))).toEqual([`X${i}`]);
      fireEvent.click(screen.getByTestId(`fold-${name}`));
      expect(ids(screen.getByTestId("later"))).toEqual([`L${i}`]);
      unmount();
    });
  });
});

describe("round 2, fix 3: the unassigned bucket has its own identity", () => {
  test("blank is exactly the empty string or whitespace only, the same on Home and on the route", () => {
    for (const a of ["", " ", "\t\n", "  "]) expect(isBlank(a)).toBe(true);
    for (const a of ["a", " a ", "No area", "~", "​"]) expect(isBlank(a)).toBe(false);
    const s = snap([thread("B1", { area: " " }), thread("Z1", { area: "​" })]);
    // A blank area is No area on Home and no page on the route; a zero-width space is a real area on both.
    expect(areaTiles(s).map((t) => t.area)).toEqual(["​", null]);
    for (const a of ["", " ", "\t"]) expect(areaView(s, a)).toBeNull();
    expect(areaView(s, "​")!.inMotion.map((t) => t.id)).toEqual(["Z1"]);
  });

  test("a real area named No area, past the nine, beside unassigned items: two groups, only the real one a link", () => {
    const tiled = ["apple", "banana", "cherry", "date", "elder", "fig", "grape", "honey", "iris"];
    const list = [
      ...tiled.flatMap((n) => [1, 2, 3].map((i) => thread(`${n}${i}`, { area: n, phase: "next" }))),
      thread("R1", { area: NO_AREA, phase: "next", title: "Real one" }),
      thread("R2", { area: NO_AREA, phase: "later" }),
      thread("U1", { area: "", phase: "next", title: "Loose one" }),
      thread("U2", { area: "   ", phase: "later" }),
    ];
    const s = snap(list);
    expect(areaTiles(s).map((t) => t.area)).toEqual([...tiled, null]);
    expect(everythingElse(s).groups).toEqual([NO_AREA, "other", UNASSIGNED]);
    expect(everythingElse(s).next.map((t) => t.id)).toEqual(["R1", "U1"]);
    expect(areaView(s, NO_AREA)!.next.map((t) => t.id)).toEqual(["R1"]);
    expect(areaView(s, NO_AREA)!.later.map((t) => t.id)).toEqual(["R2"]);
    const open = jest.fn();
    render(<Surface loaded={ok(s)} now={now} talkUrl="x" view="everything-else" onOpenArea={open} />);
    const next = screen.getByTestId("next");
    const real = within(next).getByTestId(`group-${NO_AREA}`);
    const none = within(next).getByTestId("group-");
    expect(ids(real)).toEqual(["R1"]);
    expect(ids(none)).toEqual(["U1"]);
    // The unassigned group's name is plain text: no link, no role.
    expect(within(none).queryByTestId("group-link")).toBeNull();
    expect(within(none).queryByRole("link")).toBeNull();
    expect(within(none).getByText(NO_AREA).closest("[role=link]")).toBeNull();
    fireEvent.click(within(real).getByTestId("group-link"));
    expect(open).toHaveBeenCalledWith("/area/No~0020area");
    // Later folds them apart too.
    fireEvent.click(screen.getByTestId(`fold-${NO_AREA}`));
    fireEvent.click(screen.getByTestId("fold-"));
    expect(ids(screen.getByTestId(`area-${NO_AREA}`))).toEqual(["R2"]);
    expect(ids(screen.getByTestId("area-"))).toEqual(["U2"]);
  });
});

describe("round 2, fix 4: no item hides because of an odd phase", () => {
  test("an absent or unknown phase, in either version, counts as In motion on Home, the tile and the page", () => {
    const base = { title: "T", who: "you", step: "S.", waits_for: null, outcome: "Done.", state: "moving", area: "garden" };
    const loaded = sanitize({
      made_at: "2026-11-18T10:00:00Z",
      threads: [
        { ...base, id: "U1", phase: "someday", title: "Unknown phase", last_moved: "2026-11-18T09:30:00Z" },
        { ...base, id: "U2", phase: 7, last_moved: "2026-11-18T09:20:00Z" },
        { ...base, id: "U3", phase: "In Motion", last_moved: "2026-11-18T09:10:00Z" },
        { ...base, id: "U4", last_moved: "2026-11-18T09:00:00Z" },
        { ...base, id: "N1", phase: "next", last_moved: "2026-11-18T08:00:00Z" },
      ],
    });
    expect(loaded.hidden).toBe(0);
    expect(loaded.threads.map((t) => t.id)).toEqual(["U1", "U2", "U3", "U4"]);
    expect(areaTiles(loaded).map((t) => [t.area, t.line, t.quiet])).toEqual([["garden", "Unknown phase", false]]);
    expect(areaView(loaded, "garden")!.inMotion.map((t) => t.id)).toEqual(["U1", "U2", "U3", "U4"]);
    const home = render(<Surface loaded={ok(loaded)} now={now} talkUrl="x" />);
    expect(ids(screen.getByTestId("in-motion"))).toEqual(["U1", "U2", "U3", "U4"]);
    home.unmount();
    render(<Surface loaded={ok(loaded)} now={now} talkUrl="x" view="area" area="garden" />);
    expect(ids(screen.getByTestId("in-motion"))).toEqual(["U1", "U2", "U3", "U4"]);
    expect(ids(screen.getByTestId("next"))).toEqual(["N1"]);
  });
});

describe("round 2, fix 5: Needs you keeps its tile", () => {
  test("ten or more areas: the smallest, holding the Needs you item, still has a tile", () => {
    const names = ["apple", "banana", "cherry", "date", "elder", "fig", "grape", "honey", "iris", "kiwi", "lime"];
    // Every area has three items, but zeta, whose one item is the Needs you item.
    const list = names.flatMap((n) => [1, 2, 3].map((i) => thread(`${n}${i}`, { area: n, phase: "next" })));
    const needsYou = [thread("Z1", { area: "zeta", state: "waiting on you", title: "Sign the lease" })];
    const tiles = areaTiles(snap(list), needsYou);
    expect(tiles.length).toBe(MAX_TILES + 1);
    // zeta keeps its tile; of the rest, the first eight by name keep theirs.
    expect(tiles.map((t) => t.area)).toEqual(["apple", "banana", "cherry", "date", "elder", "fig", "grape", "honey", "zeta", null]);
    expect(tiles[8].line).toBe("Sign the lease");
    expect(everythingElse(snap(list), needsYou).groups).toEqual(["iris", "kiwi", "lime", "other", UNASSIGNED]);
    // The same with the Needs you item also listed as a Later item of zeta's.
    const listed = areaTiles(snap([...list, { ...needsYou[0], phase: "later" }]), needsYou);
    expect(listed.map((t) => t.area)).toContain("zeta");
    render(<Surface loaded={ok(snap(list))} now={now} talkUrl="x" needsYou={needsYou} />);
    expect(screen.getByTestId("tile-zeta").getAttribute("aria-label")).toBe("Zeta. Sign the lease");
  });
});

describe("round 2, fix 6: hostile text stays literal everywhere it shows", () => {
  const H = '<img src=x onerror="globalThis.hit=1">';
  const T = "<script>globalThis.hit=1</script><b>x</b>";
  const noMarkup = (el: Element) => expect(el.querySelector("img, script, b")).toBeNull();

  test("as an area name, the tile line, an overflow group name and the page title", () => {
    const tiled = ["apple", "banana", "cherry", "date", "elder", "fig", "grape", "honey", "iris"];
    const overflow = `${H} past`;
    const list = [
      ...tiled.flatMap((n) => [thread(`${n}1`, { area: n }), thread(`${n}2`, { area: n })]),
      // The tile line is this title: the first in motion in the hostile area.
      thread("H1", { area: H, title: T, last_moved: "2026-11-18T11:00:00Z" }),
      thread("H2", { area: H }),
      thread("O1", { area: overflow, title: T }),
    ];
    // H ties the others at two items and sorts first by name, so it keeps a tile; iris goes past the nine.
    const s = snap(list);
    const tiles = areaTiles(s);
    expect(tiles.map((t) => t.area)).toContain(H);
    expect(tiles.find((t) => t.area === H)!.line).toBe(T);
    expect(everythingElse(s).groups).toContain(overflow);

    const home = render(<Surface loaded={ok(s)} now={now} talkUrl="x" />);
    const tile = [...document.querySelectorAll("[data-testid]")].find((e) => e.getAttribute("data-testid") === `tile-${H}`)!;
    expect(tile.textContent).toBe(H + T);
    expect(tile.getAttribute("aria-label")).toBe(`${H}. ${T}`);
    noMarkup(home.container);
    home.unmount();

    const rest = render(<Surface loaded={ok(s)} now={now} talkUrl="x" view="everything-else" />);
    const link = screen.getAllByTestId("group-link").find((l) => l.textContent === overflow);
    expect(link).toBeTruthy();
    noMarkup(rest.container);
    rest.unmount();

    const page = render(<Surface loaded={ok(s)} now={now} talkUrl="x" view="area" area={H} />);
    expect(screen.getByTestId("area-title").textContent).toBe(H);
    expect(page.container.textContent).toContain(T);
    noMarkup(page.container);
    expect((globalThis as { hit?: number }).hit).toBeUndefined();
  });
});
