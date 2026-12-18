# Design: nothing stalls

Dec 18, 2026. One document, no code. It turns v12 principle 3 ("nothing is lost, shrunk or quietly
parked: every request has an owner, its full scope, a next step and a date") and the stop rule's
"overdue promise" into checks the record keeper runs, so a stall is caught by code, not by Dane.
Revised twice the same day, once after each of two outside review rounds (section 13).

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

## 1. Every open item holds commitments, not a date

- Each open item holds a list of **commitments**. A commitment is: what was promised (one step from
  the typed list in section 2), its **original due date**, who it waits on (section 3), and, once
  kept, the evidence.
- **What a date means.** A due date is the end of that day in the owner's time zone
  (America/New_York). Weekends count. Only the keeper turns it into "overdue"; nothing else computes it.
- The item's **Next by** is the earliest due date among its open commitments. It is derived and
  read-only: no `row` edit sets it.
- The keeper refuses a `row-add` without a first commitment, and refuses a `row` edit that would
  leave an open item with none.
- **A first date is bounded by kind.** A new commitment is due at most 7 days out for assistant work,
  14 days for a check on an outside party, and 7 days for a question waiting on the owner. The keeper
  refuses a later one; a longer piece of work is promised as its next step, not its finish.

## 2. A missed commitment stays missed until it is kept

- **A step is only one of a fixed typed list**, each with evidence the keeper can check itself:
  - an outcome recorded, with its source;
  - a message sent, with its id;
  - a gate closed (section 5);
  - an owner answer, from his own tap or reply.
  Cosmetic row edits (wording, tags, order, Next by text) and free-text notes never count.
- A commitment that passes its date is **overdue**, and stays overdue until the keeper sees its
  promised step done with that evidence, or the owner releases it by his own tap. Nothing else
  clears it: not a note, not a re-date, not a change of who it waits on, not closing the item
  without that evidence.
- **Re-dating creates a new commitment.** It never clears the missed one, which keeps its original
  date and its overdue age, and it never lifts the freeze (section 6). Re-dating before a date has
  passed doesn't move it either: the earlier commitment stands until it is kept or released.
- **Every re-date shows**, the first included: on the item's sheet with its reason and its date, and
  in the morning digest, which lists the day's re-dates in one line.
- No owner tap for a re-date: he must not become the list's maintainer. His tap is only for
  releasing a commitment he no longer wants.

## 3. Who it waits on, logged and enforced

- Each commitment waits on one of: the owner, the assistant, or a named third party.
- **Handing to a third party needs evidence of the request.** The keeper refuses a change of Waiting on
  to a third party without the id of the message that asked them (a sent message, section 2).
- **The chase date is the assistant's own commitment.** Handing an item to a third party creates a
  commitment waiting on the assistant: check on them by the chase date (at most 14 days, section 1).
  When it is missed it is overdue and counts toward the freeze like any other.
- **Missed commitments carry across a reassignment.** Changing Waiting on, to anyone, leaves every
  missed commitment on the item, overdue, with its original date.
- Third-party items stay visible on Home (a count of what waits on others, with the oldest chase date).
- A nudge sent in the owner's name still needs his approval, as every send does today. A nudge Cain
  sends as himself needs none.

## 4. Overdue is computed, and someone hears about it

- The **overdue count** is the number of open items with at least one overdue commitment. It is worked
  out by the keeper's code from the record alone, published in the snapshot beside the moving count,
  and shown on Home. Cain's words in a status line never change it.
- **A scheduled sweep in the keeper**, independent of the assistant, computes overdue at least hourly
  and stamps the computation time into the signed snapshot.
- The app flags a snapshot whose computation time is older than a set threshold as **stale**, so an
  old count is never shown as current.
- **A dead-man switch outside the house.** Each sweep that succeeds and also publishes a fresh signed
  snapshot pings the success URL of its own Healthchecks.io check: a dedicated check for the sweep, in
  the account Cain's DOCS already describe, not the App heartbeat (`heartbeat_url`) or the probe's
  (`probe_heartbeat_url`). When the success ping is missing past the check's window, Healthchecks
  pages the owner itself. No phone, App or assistant has to be alive for that page to reach him.

## 5. Gates open safely

- Each gate records its **actual outcome value** when it closes (done, cancelled, failed, decided yes,
  decided no, delivered, and so on). Each dependency records the **value it needs** from its gate.
- When `row-close` closes a gate, the keeper recomputes readiness only for open dependents still
  waiting on that gate, each against all of its gates and current records, not just this one:
  - any mismatch between the value a dependency needs and the gate's actual outcome (a cancelled or
    failed gate, a decision of no) moves the dependent to **Blocked**, with a note saying which gate
    and which value, never to ready;
  - a dependent whose gates are all met goes to **unblocked**, gets a new commitment for its next step
    (one grace day past the usual bound), and is collected into the next morning digest (one line for
    all of them, not an alert each);
  - a dependent already closed, cancelled or otherwise terminal is left as it is, and so is a block
    from any other gate or cause: opening one gate never clears another blocker.
- **Closing the same item twice is a no-op.**
- **Undoing a close** recomputes against current records. It reverses only those effects of that close
  that nothing has changed since; a dependent that was changed after the close (stepped, re-dated,
  re-gated, closed) is flagged on its sheet and in the digest, never overwritten.

## 6. Life before the harness (the stop rule, applied)

**The freeze.** While any owner or assistant commitment outside Dry dock is overdue, Cain starts no
new Build of his own fixes. Installs and his taps are untouched.

**Life work first, every day.** Each morning Cain takes the three oldest overdue items and, for each,
does one of:

- takes its promised step, with evidence (section 2);
- closes it with that evidence;
- puts one question to the owner (one decision per message, answerable by phone; it counts toward
  the noise budget, section 9).

Re-dating is still allowed, but it is not a way out: the missed commitment stays counted (section 2).
The routine rotates past an item already waiting on an owner answer until that question's next check
is due, so the same three can't hold the morning while he hasn't answered. A discretionary Build
(one with no exemption below), even one already under way, continues that day only after the
morning's life steps are taken. This is principle 2 ("useful things land") ahead of the harness's own
polish.

**Fixed exemptions the keeper can verify.** A Build may start during the freeze only for:

- data loss or corruption, security or secret exposure, or a broken writer, keeper, alarm or calendar
  path: the claim names a failure the keeper can check (a failed check, an error in the log, an
  alarm that fired);
- a repair to unblock a named overdue item: only if that item's Next step named the repair before
  the claim was made;
- a fix to the stall machinery: only changes to the files that implement this design.

One exemption Build at a time. The keeper checks each claim at Build admission and logs it on the item
with its evidence. Each claim is the first line of the next digest, where the owner can revoke it.
Where the keeper can't verify a claim, the owner's tap is needed before the Build starts. If the
keeper itself is broken and can't admit its own repair, the existing break-glass path applies
(RELEASING.md, "Break glass": a laptop session at his PC, on his OK).

Existing approvals are unchanged.

## 7. Follow-ups fold for display only

- Serious findings stay their own items.
- Other follow-ups from a review show under one "follow-ups" item per App, but each folded finding
  keeps a stable id, its source link, and its own commitments, original dates, re-date history,
  evidence and disposition. Everything in sections 1 to 3 applies to it as to any item.
- The parent's Next by and status are derived from its children and read-only. It closes only when
  every finding is resolved, or dropped on the owner's word.

## 8. Migration writes only what was reviewed

- **Dry run first**, against a pinned record revision, shown as one diff before anything is written.
- **The write is atomic and checked.** It applies only if the record still matches the pinned
  revision. On any mismatch nothing is written: the diff is regenerated, the rows that changed are
  reconciled and shown again, and only then is it committed.
- Existing fields are kept verbatim; new fields are only added. Each item's existing date becomes its
  first commitment, with that date as the original.
- The 19 missed dates keep their original dates and count as missed.
- The roughly 40 closed-gate items are each reconciled by the gate's actual outcome (section 5);
  ambiguous ones are flagged, not guessed.
- **Monitoring and the overdue count start at migration**, for every item.
- Items already stale are **listed by id in one triage batch**: close, re-gate or re-date. The
  assistant works it first and brings the owner one digest holding only his decisions.
- **Triage is bounded.** Deferred enforcement (the freeze, section 6) covers only the listed legacy
  rows, and for at most 7 days after migration. Then it applies whether or not triage is done, and the
  digest lists any owner decisions still open.
- **Triage can't close quietly.** In triage the assistant closes an item only with the evidence
  section 2 requires. Every triage close, re-gate and re-date is listed in the owner's digest. An item
  the owner asked for closes only on his word.

## 9. Proof the owner can read, without the noise

- Home: how many moving, how many overdue, how many waiting on him, how many waiting on others, and a
  stale flag (section 4).
- Each item's sheet: last step with its evidence, its commitments (kept, open and missed), and every
  re-date with its reason.
- **One morning digest.** Its first line: any exemption claims (section 6). Then yesterday's overdue
  count and today's, so a rising count is seen, and the day's re-dates in one line.
- **The noise budget.** At most 3 taps asked of him a day, plus urgent exceptions: a deadline inside
  48 hours, money, safety, or something broken now. Asks over the cap queue visibly in the next
  digest, with a count. An unchanged question is never asked again before its next check.

## 10. Measures

Weekly, from the record:

- share of items with a real step (section 2) in 72 hours; baseline 10 of 145 on Dec 18;
- re-dates, and missed commitments still open;
- overdue count;
- oldest unresolved missed commitment's age;
- completed outcomes;
- taps asked of him, repeated questions and urgent exceptions, against the cap of 3 a day (section 9).

The rules here are reviewed after two weeks against that baseline.

## 11. Against the standards

| Standard (v12) | How this meets it |
|---|---|
| Principle 1, takes load off him | No tap for a re-date; at most 3 taps a day plus named urgent exceptions, with asks over the cap queued visibly and no unchanged question repeated; triage and unblocked items reach him as one digest each (5, 8, 9). |
| Principle 2, useful things land | Section 6 puts overdue life items ahead of Cain's own fixes each morning, before any discretionary Build continues, with exemptions the keeper can verify. First dates are bounded by kind (1). |
| Principle 3, nothing quietly parked; every request has a date | Every item holds commitments; a missed one stays missed until kept with evidence or released by him; handing off needs a sent request and leaves a chase commitment; migration keeps every existing commitment and missed date (1 to 3, 5, 8). |
| Principle 4, does not fail silently | A stall is a number on Home and in the digest; the keeper's own sweep runs without Cain, a stale snapshot is flagged, and a dedicated outside check pages him when the sweep's success ping stops, with nothing in the house alive (4, 9). |
| Stop rule, overdue promise | Section 6 is that rule, enforced in code at Build admission; a re-date never lifts it (2). |
| Continuous improvement, fix a shown cause and check its effect | Section 0 is the cause; section 10's weekly measures against the Dec 18 baseline are the check, reviewed after two weeks. |
| Guardrail 7, nothing changes what judges it | The count and the sweep live in keeper and exporter code, which change only through review and his Ship tap. Only a typed step with checkable evidence keeps a commitment; notes, cosmetic edits, re-dates and reassignment clear nothing (2, 3). Exemptions name a failure the keeper checks, or need his tap first; the stall-machinery exemption covers only this design's files (6). Migration writes only the reviewed diff (8). |
| Guardrails 1 to 3, 5, 8 | Unchanged: no installs, sends, spending or calendar writes without his tap; a nudge in his name still needs his approval (3). |

## 12. Not in this design

No new service, account or key. The dead-man switch is one more check in the existing Healthchecks.io
account, with its own ping URL; the owner makes that check once, when the Build that adds it ships. No
owner drills. No change to how asks reach him beyond the cap (9). The record keeper code and the
exporter change in Builds after this design's review.

## 13. Reviewed

Two outside rounds on Dec 18, advisory.

- **Round 1**, three reviewers, read a summary of the design, not this file. The first revision adopted
  their points: re-dates can't erase a stall, gates open safely, someone hears about it, migration
  preserves commitments, fixed freeze exemptions, follow-ups fold for display only, who it waits on, a
  noise budget with measures, and what the date means.
- **Round 2** read this file. This revision adopts its points: commitments instead of dates, so a
  missed one stays missed until kept or released (1, 2); Waiting on logged and enforced, with the chase
  date as the assistant's own commitment (3); a real dead-man switch on its own outside check (4);
  gates recomputed precisely, with undo that never overwrites later changes (5); exemptions the keeper
  can verify, one at a time, with break glass named (6); follow-ups tracked per finding (7); a
  migration that writes only what was reviewed, and a triage bounded to 7 days that can't close
  quietly (8); attention bounded by first-date limits, life work first and rotation (1, 6); and a
  stated noise budget with its measures (9, 10).
