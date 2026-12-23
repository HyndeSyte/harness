# A project turn

One real step on the project the check-in named, written down. Never his go on anything.

## The file: `projects/<name>/project.md` in the record

```
---
id: <name>
row: P00
goal: "his words, as he said them"
goal_said: 2026-01-05
standards: his limits and answers, each with its date
next_step: one thing that can be done without him
next_by: 2026-01-09
waits_on: nothing
sources: what it rests on, each with its date
last_turn: 2026-01-06
---
## Turns (newest first)
- 2026-01-06 | the step | what came of it | where the proof is
```

- `goal` is never reworded: a changed goal is added with its date.
- `next_step` is one step. "Look into X, then ask him" is two.
- `next_by` is the soonest day it can be done: tomorrow when nothing is in the way, the day to look again for a wait.
- `waits_on` is `nothing`, or a real person or event and since when.
- Finished or dropped by his word: add `done: <date>` and close its row.

## The turn
1. Read the file, the row, its notes, state/decisions.md and his words since `last_turn`. If it waits on someone,
   look for their answer. Look for what a turn cut short left (an ask, a request), so nothing is done twice.
2. Check the step against today. If it is done, overtaken or wrong, putting that right is this turn's step. Look in
   his mail, calendar and Notion before you write that something doesn't exist.
3. Do one step you can finish now: research with sources, a comparison, a draft, a split into parts, or one question.
   - Nothing leaves the house: no message to anyone but him, no purchase, booking, sign-up, form, calendar or mail
     change. Prepare it; the ask that already exists for it is the next step. No work or question for his family.
   - No web search or address holds a name, place, school, health or family fact of his. Search the general thing.
   - Research for a choice ends as one page beside the file: the question, one pick and why by his standards, two or
     three options with cost, what isn't known, dated sources, guesses marked. A fresh agent tries to break the pick first.
4. Ask him only if the check-in's line allows it, only what the record, his mail and his calendar can't answer, and
   only with `keeper.sh ask` and its buttons, right after `bun /opt/cain/projects.ts ask` answers `ok` (it keeps
   today's mark, so a second question can't follow). Any other answer, or none: no question. Then put the question
   in the row's Next step for a morning's asks, and set `next_by` to the day after.
5. Just before the write, run `bun /opt/cain/projects.ts check <name>`. Anything but `ok <row>` (the row closed,
   parked or held by someone else meanwhile): write nothing, and stop. Otherwise write it all in one record request: the file (a turn line, `next_step`, `next_by`, `waits_on`, `last_turn` today),
   the row's Next step, and its state/surface.md line, whose Status says what moved in plain words, with no "Overdue
   since". Nothing moved until the request's status is done.
6. No Discord message for a turn that only moved.

If the step can't be done here, that is the result: write what stopped it and a dated next step that can be done.
A line that says "Projects: no step now" or "Projects paused" authorises nothing: no step, no file repair, no Status edit.

## Starting a file
Pick an item that is a goal of his with more than one step left, not a chore. Quote his own words for it with their
date (or say it is the row's wording), write the file and take its first step. If none is such a goal, do nothing.
