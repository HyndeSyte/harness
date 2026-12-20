// Golden case: an item waiting on someone outside is surfaced when its date passes.
//
// What went wrong once: an item's next step read "watch the mail", with no date. Ten days went by, more mail came
// in on it and was filed, and nothing said the item had stalled. This replays those ten days on the record keeper
// itself (the real keeper rounds on a scratch record, cain/tests/rig.ts), with the commitments and the overdue count
// from Cain 0.31.0. It is a guard on that behaviour: before 0.31.0 the record held no dates and no count at all.
//
// It holds what the record can hold today: the item carries a date from the day it starts waiting, the count the
// check-in reads names it from the day after that date, and nothing but his own tap clears it (not a note, not an
// edit of the row, not a new date, not Cain's word). The message he then gets is a later part of the design and is
// not checked here. The step between, the check-in putting the overdue item in front of Cain, is a known gap held by a
// strict xfail in tests/test_golden_stalled_checkin.py (checkin.sh is driven from Python's stand-in tmux there): today
// the check-in doesn't read the count. All names are invented.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { COMMITMENTS_PATH, PENDING_PATH, nextBy, parseCommitments, parseRequest, rowHash } from "../rootfs/opt/cain/record/core.ts";
import { cycle, overdueLines } from "../rootfs/opt/cain/record/main.ts";
import { rig } from "./rig.ts";
import { writeFileSync } from "node:fs";

const ROW = "| P60 | Supplier: new delivery times | Cain | Watch the supplier's mail for a changed schedule | | New times agreed | Dec 9 |";
const OPEN = [
  "# Pending", "", "## Open", "",
  "| ID | Item | Who | Next step | Waits for | Done when | Since |",
  "|---|---|---|---|---|---|---|",
  ROW,
  "", "## Done", "", "| Item | Date |", "|---|---|", "| P06 An older item | Nov 10 |", "",
].join("\n");
// 10 AM in his time zone on a day of December 2026.
const day = (d: number) => new Date(`2026-12-${String(d).padStart(2, "0")}T15:00:00Z`);
const STEP = { type: "outcome-recorded", text: "hear back from the supplier about new times" };
const ASK = "1312345678901234567";

describe("golden: an item waiting on someone outside is surfaced when its date passes", () => {
  test("a wait with no date is refused: there is no open-ended watching", () => {
    const req = (op: Record<string, unknown>) => parseRequest(JSON.stringify({ id: "golden-wait", from: "cain", kind: "change", summary: "s", ops: [op] }));
    expect(req({ op: "commit", item: "P60", step: STEP, waits: "assistant" }).error).toBeTruthy();
    expect(req({ op: "commit", item: "P60", step: STEP, waits: "assistant", due: "" }).error).toBeTruthy();
    expect(req({ op: "commit", item: "P60", step: STEP, waits: "assistant", due: "2026-12-12" }).error).toBeFalsy();
  });

  test("ten days with no word from him: counted from the day after its date, and only his tap clears it", () => {
    const r = rig({ [PENDING_PATH]: OPEN });
    const round = (d: number) => { r.running(day(d)); expect(cycle(r.cfg).ok).toBe(true); return r.kept().overdue; };
    const store = () => parseCommitments(r.upstream(COMMITMENTS_PATH))!;
    const lines = () => overdueLines(r.cfg.holds!, r.cfg.dir, "origin/main", r.cfg.now!(), "America/New_York");

    // Day 0, Dec 9: the item starts waiting, and carries a date from that day.
    r.at(day(9));
    r.cain({ id: "golden-commit", ops: [{ op: "commit", item: "P60", step: STEP, due: "2026-12-12", waits: "assistant" }] });
    expect(round(9)).toMatchObject({ count: 0 });
    expect(r.states("golden-commit")).toEqual(["done"]);
    expect(nextBy(store(), "P60")).toBe("2026-12-12");

    // Through the end of its date nothing is overdue.
    for (const d of [10, 11, 12]) expect(round(d)).toMatchObject({ count: 0 });

    // The day after: the count the check-in reads names it.
    expect(round(13)).toMatchObject({ count: 1, list: [{ id: "K1", item: "P60", due: "2026-12-12", days: 1 }] });

    // Day 6: more mail came in on it, and a note is filed. The item hasn't moved.
    r.cain({ id: "golden-note", ops: [{ op: "note", item: "P60", text: "another notice came in from the supplier" }] });
    expect(round(15)).toMatchObject({ count: 1 });
    expect(r.states("golden-note")).toEqual(["done"]);

    // Its row rewritten doesn't move it either.
    r.cain({ id: "golden-row", ops: [{ op: "row", item: "P60", base: rowHash(ROW), set: { "Next step": "Still watching the supplier's mail" } }] });
    expect(round(16)).toMatchObject({ count: 1 });
    expect(r.states("golden-row")).toEqual(["done"]);

    // Day 9: Cain's own word that it is handled keeps nothing. No tap of his is on the link's record.
    const linkFile = join(r.root, "link-state.json");
    writeFileSync(linkFile, JSON.stringify({ messages: {} }));
    r.cfg.link = linkFile;
    r.cain({ id: "golden-word", ops: [{ op: "keep", item: "P60", commitment: "K1", evidence: { type: "owner-tap", message: ASK } }] });
    expect(round(18)).toMatchObject({ count: 1 });
    expect(r.states("golden-word").at(-1)).not.toBe("done");

    // A new date is a new promise: the missed one stays missed.
    r.cain({ id: "golden-redate", ops: [{ op: "commit", item: "P60", step: STEP, due: "2026-12-22", waits: "assistant", redates: "K1", reason: "the supplier hasn't answered" }] });
    expect(round(18)).toMatchObject({ count: 1 });
    expect(r.states("golden-redate")).toEqual(["done"]);
    expect(store().list.map((c) => [c.id, c.state])).toEqual([["K1", "outstanding"], ["K2", "outstanding"]]);

    // Day 10, Dec 19: still counted, a week over, and `record.sh overdue` says which item and since when.
    expect(round(19)).toMatchObject({ count: 1, list: [{ id: "K1", item: "P60", days: 7 }] });
    expect(lines()).toEqual({ code: 0, text: "overdue: 1\nK1 P60 due 2026-12-12, 7 days over (assistant): hear back from the supplier about new times" });

    // His Done tap on an ask about that promise, as the link recorded it, is what clears it. Kept late.
    writeFileSync(linkFile, JSON.stringify({ messages: { [ASK]: { kind: "ask", item: "P60", question: "K1", outcome: "answered", label: "Done",
      posted: day(19).getTime() - 600_000, buttons: false, digest: "d", until: 0, q: { q: "?", options: ["Done", "Not yet"], used: true } } } }));
    r.cain({ id: "golden-tap", ops: [{ op: "keep", item: "P60", commitment: "K1", evidence: { type: "owner-tap", message: ASK } }] });
    expect(round(19)).toMatchObject({ count: 0 });
    expect(r.states("golden-tap")).toEqual(["done"]);
    expect(store().list[0]).toMatchObject({ state: "kept", kept: { late: true } });
  }, 120_000);
});
