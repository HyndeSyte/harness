# Design: nothing stalls

Dec 18, 2026. One document, no code. It turns v12 principle 3 ("nothing is lost, shrunk or quietly
parked: every request has an owner, its full scope, a next step and a date") and the stop rule's
"overdue promise" into checks the record keeper runs, so a stall is caught by code, not by Dane.

## 0. What happened (the shown cause)

On Dec 18 the owner said he could not prove what was with Cain and did not believe the site's in-motion
count. Measured from the record that day:

- 145 open items; 10 had any recorded step in 72 hours, 35 in seven days.
- The app drew every item not waiting on him as "in motion" (queued and parked included) and said
  "Cain has it in hand" (fixed separately: pull request 246, moving needs a step in three days).
- About 40 items still said "waits for" an item that had already closed. Nothing told anyone the gate
  had opened.
- 19 items named a date that had passed with no outcome, some of them in the owner's life rather than
  the harness, where the cost of waiting was real.
- Cain's working time went to his own fixes, each of which filed more follow-up items (one fix's
  review files the next item, whose review files the next).

Principle 3 and the stop rule were already the standard. Nothing measured them ("outcome numbers today
are mostly hand counts", v12). This design adds the measurement and makes it act.

## 1. Every open item carries a "next by" date

- The open table gains one column, **Next by**: the day the next step is due.
- The keeper refuses a `row-add` without it, and a `row` edit that clears it. A `note` that records a
  step may move it forward (the request carries the new date); a note that records no step cannot.
- Existing items get a date in one migration pass: the Waits date where the row names one, else
  today plus 3 days, so the backlog surfaces in a bounded queue rather than all at once.

## 2. Overdue is computed, not judged

An item is **overdue** when today is past its Next by. The count is worked out by the keeper's code from
the record alone, published in the snapshot beside the moving count, and shown on Home. Cain's words in
a status line never change it.

## 3. A closed gate opens its waiters the same day

When `row-close` closes an item, the keeper finds every open item whose Waits for or Next step names that
code, writes a note on each ("its gate P__ closed today"), and sets its Next by to tomorrow if later.
The roughly 40 items that sat behind closed gates would each have surfaced the day their gate closed.

## 4. Life before the harness (the stop rule, applied)

While any item outside Dry dock is overdue, Cain starts no new Build of his own fixes. Under way work
finishes; installs and his taps are untouched. Each morning Cain takes the three oldest overdue items
and, for each, does one of: takes the step, closes it with evidence, re-dates it with the reason, or
puts one question to the owner (one decision per message, answerable by phone). This is principle 2
("useful things land") ahead of the harness's own polish.

## 5. Follow-ups fold, they don't multiply

A review's follow-ups go into one open item per App (its "follow-ups" item), not a new item per
review round. Its Next by is set like any other.

## 6. Proof the owner can read

- Home: how many moving, how many overdue, how many waiting on him.
- Each item's sheet: last moved, next by.
- The morning check-in's first line: yesterday's overdue count and today's, so a rising count is seen.

## 7. Against the standards

| Standard (v12) | How this meets it |
|---|---|
| Principle 1, takes load off him | Nothing new to tap; asks stay one decision per message, by phone. |
| Principle 2, useful things land | Section 4 puts overdue life items ahead of Cain's own fixes. |
| Principle 3, nothing quietly parked; every request has a date | Sections 1 to 3. |
| Principle 4, does not fail silently | A stall becomes a number on Home and in the check-in (2, 6). |
| Stop rule, overdue promise | Section 4 is that rule, enforced in code. |
| Continuous improvement, fix a shown cause and check its effect | Section 0 is the cause; the overdue count over the next two weeks is the check. |
| Guardrail 7, nothing changes what judges it | The count lives in the keeper and exporter code, which change only through review and his Ship tap. Limit, stated: Cain could still pad notes to reset "moving". Overdue (section 2) cannot be reset by a note without a recorded step and a new date, and every re-date carries its reason in the record, where the weekly review reads it. |
| Guardrails 1 to 3, 5, 8 | Unchanged: no installs, sends, spending or calendar writes without his tap. |

## 8. Not in this design

No new service, account or key. No owner drills. No change to how asks reach him. The record keeper
code and the exporter change in Builds after this design's review.
