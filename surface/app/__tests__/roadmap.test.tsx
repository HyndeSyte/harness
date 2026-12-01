import { fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "fs";
import { join } from "path";
import { Surface } from "../src/components/Surface";
import { check, laterByArea, NEXT_ON_HOME, type Loaded, type Thread } from "../src/snapshot";

// The signed snapshot of the tests' fixture record, made and signed by the exporter (fixtures/make.ts).
const raw = JSON.parse(readFileSync(join(__dirname, "fixtures/snapshot.json"), "utf8"));
const pub = readFileSync(join(__dirname, "fixtures/snapshot.pub"), "utf8").trim();
const signed = check(raw, pub);
const now = new Date("2026-11-18T12:00:00Z");
const ids = (el: HTMLElement) => within(el).queryAllByTestId(/^row-/).map((r) => r.getAttribute("data-testid")!.slice(4));

const thread = (id: string, over: Partial<Thread>): Thread => ({
  id, title: `Title ${id}`, area: "other", who: "the assistant", step: `Step ${id}.`, waits_for: null,
  outcome: "Done.", last_moved: "2026-11-18T09:00:00Z", state: "moving", phase: "next", ...over,
});
const made = (threads: Thread[], next: Thread[], later: Thread[]): Loaded => ({
  ok: true,
  snapshot: { made_at: "2026-11-18T10:00:00Z", threads, next, later, hidden: 0 },
});

describe("from the signed fixture snapshot", () => {
  if (!signed.ok) throw new Error("the fixture snapshot did not verify");
  const s = signed.snapshot;

  test("Home: the state line, Next (the first few), In motion, the talk bar, and the Roadmap one tap away", () => {
    const go = jest.fn();
    render(<Surface loaded={signed} now={now} talkUrl="x" onNavigate={go} />);
    expect(screen.getByTestId("state-line")).toBeTruthy();
    expect(ids(screen.getByTestId("next"))).toEqual(s.next.slice(0, NEXT_ON_HOME).map((t) => t.id));
    expect(ids(screen.getByTestId("in-motion"))).toEqual(s.threads.map((t) => t.id));
    expect(screen.queryByTestId("later")).toBeNull();
    expect(screen.queryByTestId("needs-you")).toBeNull();
    expect(screen.getByText("Talk to Cain")).toBeTruthy();
    // Next comes before In motion.
    const text = document.body.textContent!;
    expect(text.indexOf("Next")).toBeLessThan(text.indexOf("In motion"));
    fireEvent.click(screen.getByTestId("to-roadmap"));
    expect(go).toHaveBeenCalledTimes(1);
  });

  test("the Roadmap: In motion, then Next, then Later folded by area, with Home one tap back", () => {
    const back = jest.fn();
    render(<Surface loaded={signed} now={now} talkUrl="x" view="roadmap" onNavigate={back} />);
    const motion = screen.getByTestId("in-motion");
    const next = screen.getByTestId("next");
    const later = screen.getByTestId("later");
    expect(ids(motion)).toEqual(s.threads.map((t) => t.id));
    expect(ids(next)).toEqual(s.next.map((t) => t.id));
    // In this order on the screen.
    const text = document.body.textContent!;
    expect(text.indexOf("In motion")).toBeLessThan(text.indexOf("Next"));
    expect(text.indexOf("Next")).toBeLessThan(text.indexOf("Later"));
    // Folded: each area's name and count, no rows until tapped.
    expect(ids(later)).toEqual([]);
    const groups = laterByArea(s.later);
    expect(groups.length).toBeGreaterThan(0);
    for (const g of groups) {
      const fold = screen.getByTestId(`fold-${g.area}`);
      expect(fold.getAttribute("aria-expanded")).toBe("false");
      expect(fold.textContent).toContain(`${g.threads.length}`);
      fireEvent.click(fold);
      expect(ids(screen.getByTestId(`area-${g.area}`))).toEqual(g.threads.map((t) => t.id));
    }
    expect(ids(later)).toEqual(groups.flatMap((g) => g.threads.map((t) => t.id)));
    fireEvent.click(screen.getByTestId("to-home"));
    expect(back).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("to-roadmap")).toBeNull();
  });

  test("every line shows when it last moved", () => {
    render(<Surface loaded={signed} now={now} talkUrl="x" view="roadmap" />);
    for (const g of laterByArea(s.later)) fireEvent.click(screen.getByTestId(`fold-${g.area}`));
    const rows = screen.getAllByTestId(/^row-/);
    expect(rows.length).toBe(s.threads.length + s.next.length + s.later.length);
    for (const r of rows) expect(r.textContent).toMatch(/moved /);
  });
});

describe("the Roadmap's parts", () => {
  test("Next keeps the record's order and says what each waits for; Home shows only the first few", () => {
    const next = ["P5", "P2", "P9", "P1"].map((id) => thread(id, { waits_for: id === "P2" ? "The registrar's notice" : null }));
    const { unmount } = render(<Surface loaded={made([], next, [])} now={now} talkUrl="x" view="roadmap" />);
    expect(ids(screen.getByTestId("next"))).toEqual(["P5", "P2", "P9", "P1"]);
    expect(screen.getByTestId("row-P2").textContent).toContain("Waits for the registrar's notice");
    unmount();
    render(<Surface loaded={made([], next, [])} now={now} talkUrl="x" />);
    expect(ids(screen.getByTestId("next"))).toEqual(["P5", "P2", "P9"]);
  });

  test("Later is grouped by area, areas in the record's order and other last, each with its age", () => {
    const later = [
      thread("P1", { phase: "later", area: "other", last_moved: "2026-10-01T00:00:00Z" }),
      thread("P2", { phase: "later", area: "garden", last_moved: "2026-11-01T00:00:00Z" }),
      thread("P3", { phase: "later", area: "surface" }),
      thread("P4", { phase: "later", area: "garden" }),
    ];
    expect(laterByArea(later).map((g) => [g.area, g.threads.map((t) => t.id)])).toEqual([
      ["garden", ["P2", "P4"]],
      ["surface", ["P3"]],
      ["other", ["P1"]],
    ]);
    render(<Surface loaded={made([], [], later)} now={now} talkUrl="x" view="roadmap" />);
    expect(screen.getByTestId("fold-garden").textContent).toBe("Garden2 · Show");
    fireEvent.click(screen.getByTestId("fold-garden"));
    expect(screen.getByTestId("fold-garden").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("row-P2").textContent).toContain("moved over two weeks ago");
    fireEvent.click(screen.getByTestId("fold-other"));
    expect(screen.getByTestId("row-P1").textContent).toContain("moved six weeks ago");
    // Folding again hides the rows.
    fireEvent.click(screen.getByTestId("fold-garden"));
    expect(screen.queryByTestId("row-P2")).toBeNull();
  });

  test("an older snapshot with no phases still draws In motion, and no Next or Later", () => {
    const old = made([thread("P1", { phase: "in motion" })], [], []);
    render(<Surface loaded={old} now={now} talkUrl="x" view="roadmap" />);
    expect(ids(screen.getByTestId("in-motion"))).toEqual(["P1"]);
    expect(screen.queryByTestId("next")).toBeNull();
    expect(screen.queryByTestId("later")).toBeNull();
  });

  test("the control is in the same place on both screens: beside the state line", () => {
    for (const view of ["home", "roadmap"] as const) {
      const { unmount } = render(<Surface loaded={made([], [], [])} now={now} talkUrl="x" view={view} />);
      const control = screen.getByTestId(view === "home" ? "to-roadmap" : "to-home");
      expect(control.parentElement).toBe(screen.getByTestId("state-line").parentElement!.parentElement);
      unmount();
    }
  });
});
