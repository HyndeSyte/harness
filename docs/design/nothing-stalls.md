# Design: nothing stalls

Dec 18, 2026. One document, no code. It turns v12 principle 3 ("nothing is lost, shrunk or quietly
parked: every request has an owner, its full scope, a next step and a date") and the stop rule's
"overdue promise" into checks the record keeper runs, so a stall is caught by code, not by Dane.
Revised the same day to adopt an outside review (section 13).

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
- **What the date means.** Next by is the end of that day in the owner's time zone
  (America/New_York). Weekends count. Only the keeper turns it into "overdue"; nothing else computes it.
- The keeper refuses a `row-add` without it, and a `row` edit that clears it.

## 2. Re-dating can't erase a stall

- The keeper keeps each item's **original Next by** beside the current one, every re-date with its
  reason, and a **re-date count**.
- Overdue age counts from the original date, not the latest one.
- A **step** is a typed state change with evidence: an outcome recorded, a message sent, a gate
  closed, a row change. A free-text note alone is never a step, and only a step may move Next by.
- An item's second re-date shows on its sheet and in the morning check-in's overdue line. Every later
  slip stays visible on the same item; it doesn't reset.
- No owner tap for a routine re-date: he must not become the list's maintainer.

## 3. Who it waits on

- Each item has a **Waiting on**: owner, assistant, or a named third party.
- Only owner and assistant items count toward overdue enforcement and the freeze (section 6).
- A third-party item carries a **chase date** instead; when it passes, the assistant's step is to
  nudge that party.

## 4. Overdue is computed, and someone hears about it

- An item is **overdue** when the end of its Next by day (section 1) has passed. The count is worked
  out by the keeper's code from the record alone, published in the snapshot beside the moving count,
  and shown on Home. Cain's words in a status line never change it.
- **A scheduled sweep in the keeper**, independent of the assistant, computes overdue at least hourly
  and stamps the computation time into the signed snapshot.
- The app flags a snapshot whose computation time is older than a set threshold as **stale**, so an
  old count is never shown as current.
- If the sweep hasn't run in its window, the Cain App's own alarm path tells the owner: it pings the
  outside heartbeat's failure address (`heartbeat_url`, the Healthchecks.io check in Cain's DOCS),
  which pages him without going through Cain.

## 5. Gates open safely

- Each dependency records the **outcome it needs** from its gate (done, decided, delivered, and so on).
- When `row-close` closes an item, the keeper recomputes readiness for each dependent against all of
  its gates, not just this one:
  - a gate closed as cancelled or failed moves the dependent to **Blocked** with a note saying which
    gate and why, never to ready;
  - a dependent whose gates are all met goes to **unblocked**, gets a fresh Next by with one grace
    day, and is collected into the next morning digest (one line for all of them, not an alert each).
- Closing the same item twice is a no-op. Undoing a close reverts its cascade in the same commit.

## 6. Life before the harness (the stop rule, applied)

While any owner or assistant item outside Dry dock is overdue, Cain starts no new Build of his own
fixes. Under way work finishes; installs and his taps are untouched. Each morning Cain takes the three
oldest overdue items and, for each, does one of: takes a step, closes it with evidence, re-dates it
with the reason, or puts one question to the owner (one decision per message, answerable by phone).
This is principle 2 ("useful things land") ahead of the harness's own polish.

**Fixed exemptions, not judgment.** A Build may start during the freeze only for:

- confirmed data loss or corruption;
- security or secret exposure;
- a broken writer, keeper, alarm or calendar path;
- a repair needed to unblock a named overdue item;
- a fix to the stall machinery itself.

The keeper checks the exemption at Build admission. Each claim is logged on the item with its evidence
and shown to the owner, who can revoke it. Existing approvals are unchanged.

## 7. Follow-ups fold for display only

- Serious findings stay their own items.
- Other follow-ups from a review show under one "follow-ups" item per App, but each keeps a stable id
  per finding, its source link and its own disposition.
- The parent's Next by is the earliest open entry's. It closes only when every entry is resolved, or
  dropped on the owner's word.

## 8. Migration preserves commitments

- **Dry run first**, against a pinned record revision, shown as one diff before anything is written.
- Existing fields are kept verbatim; new fields are only added.
- The 19 missed dates keep their original dates and count as missed.
- The roughly 40 closed-gate items are each reconciled by the gate's actual outcome (section 5);
  ambiguous ones are flagged, not guessed.
- Items already stale go into **one triage batch**: close, re-gate or date. The assistant works it
  first and brings the owner one digest holding only his decisions.
- Overdue enforcement and the freeze (section 6) start after triage, not at migration.

## 9. Proof the owner can read, without the noise

- Home: how many moving, how many overdue, how many waiting on him, and a stale flag (section 4).
- Each item's sheet: last step, next by, original next by and re-date count once it has slipped twice.
- **One morning digest** plus urgent exceptions. Its first line: yesterday's overdue count and today's,
  so a rising count is seen. No more than a set number of taps asked of him a day.

## 10. Measures

Weekly, from the record:

- share of items with a real step (section 2) in 72 hours; baseline 10 of 145 on Dec 18;
- re-dates;
- overdue count;
- oldest unresolved item's age;
- completed outcomes.

The rules here are reviewed after two weeks against that baseline.

## 11. Against the standards

| Standard (v12) | How this meets it |
|---|---|
| Principle 1, takes load off him | No tap for routine re-dates; one morning digest plus urgent exceptions, with a cap on taps a day; triage and unblocked items reach him as one digest each (5, 8, 9). |
| Principle 2, useful things land | Section 6 puts overdue life items ahead of Cain's own fixes, with fixed exemptions only. |
| Principle 3, nothing quietly parked; every request has a date | Sections 1 to 3 and 5; migration keeps every existing commitment and missed date (8). |
| Principle 4, does not fail silently | A stall is a number on Home and in the digest; the keeper's own sweep runs without Cain, a stale snapshot is flagged, and a missed sweep pages him through the outside heartbeat (4, 9). |
| Stop rule, overdue promise | Section 6 is that rule, enforced in code at Build admission. |
| Continuous improvement, fix a shown cause and check its effect | Section 0 is the cause; section 10's weekly measures against the Dec 18 baseline are the check, reviewed after two weeks. |
| Guardrail 7, nothing changes what judges it | The count and the sweep live in keeper and exporter code, which change only through review and his Ship tap. A note can't reset anything: only a typed step moves a date, overdue age counts from the original date, and repeated re-dates stay visible on the item (2). Exemption claims are logged with evidence and revocable by him (6). |
| Guardrails 1 to 3, 5, 8 | Unchanged: no installs, sends, spending or calendar writes without his tap. |

## 12. Not in this design

No new service, account or key (the alarm uses the existing outside heartbeat). No owner drills. No
change to how asks reach him. The record keeper code and the exporter change in Builds after this
design's review.

## 13. Reviewed

One outside round on Dec 18, three reviewers, advisory. The reviewers read a summary of the design,
not this file itself. This revision adopts their points: re-dates can't erase a stall, gates open
safely, someone hears about it, migration preserves commitments, fixed freeze exemptions, follow-ups
fold for display only, who it waits on, a noise budget with measures, and what the date means.
