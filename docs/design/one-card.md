# Fewer Ship taps without slower installs: one card for everything ready

Status: proposal for outside review, Dec 20, 2026. Replaces building
`auto-install.md` (kept beside it for comparison).

## The problem, as the owner put it

He wants fewer Ship taps. His worry: work already stalls, and anything that
makes him tap less often (a once-a-day tap) could mean even less gets done.

## What the numbers say

- **His tap is not the bottleneck.** He tapped Ship yes on 75 of 75 cards
  since Dec 1. The one card with a recorded show time got its tap a minute
  later; the record doesn't hold card times for the others.
- **Work waits before the card.** Over the last 60 merged pull requests,
  opening to landing took a median of 2.6 hours, 75th percentile 7.2 hours,
  and at most 165 hours. 20 pull requests are open now. In the private
  record, half of the 150 open items have had no step in 17 days.
- **Auto-install, made safe, saves little.** After three Claude rounds and
  one round by two outside seats, the safe scope was Harness logic, tests
  and docs only. Of the last 120 merged changes, at most 8 stayed inside
  that scope and 79 touched Cain. That is about 1 tap in 15, for six build
  parts.

## Proposal

### 1. One card for everything ready (fewer taps, no added wait)

- When a change is ready to install (review clean, checks green, hold
  passed for its Ship card), Cain puts up a Ship card **at once**, as today.
- Any other change that becomes ready while that card is open is **added
  to the same card**, which lists each change in one line of plain words
  and its App and version.
- One tap installs them in order, one at a time, each with the health check
  and rollback it has today. If one fails, it is rolled back and the rest
  wait; the card says which failed and what happens next.
- "Not now" keeps them all. A per-change "leave this one out" stays
  available on the card.
- Never batch by clock: no change waits for a time of day.
- Changes that conflict (same App version step, or the second needs
  main merged in) are ordered; the second's catch-up runs after the first
  lands and before its own install, not as a new card.

### 2. Time from ready to installed is measured and surfaced

- Each change records three times: pull request opened, ready for the card,
  installed.
- Any change open over 24 hours with no card, or any card open over 24
  hours, goes into his morning message's line with what it waits on, and
  the builder (laptop or Cain) fixes the cause in the same day.
- Each week's morning message carries the median and slowest ready-to-
  installed time, so the effect of this change is measured, not assumed.

### 3. Stall work continues (already built, with Cain for Ship)

The overdue count in every check-in and morning message, and gates that open
dependents only on the outcome they need. These are separate changes.

## Alternatives considered

| Option | Taps saved | Added wait | Build |
|---|---|---|---|
| Today: one card per change | 0 | 0 | none |
| One card for everything ready (this) | most when work lands together | none | small: Cain's card and Ship loop |
| Once-a-day tap | most | up to a day per change | small |
| Narrow auto-install (`auto-install.md` v4) | at most 1 in 15 | none | six parts, root-side machinery |

## Questions for the reviewers

1. Is this the best plan for fewer taps without more stalling, or is there
   a better one the table misses?
2. Does installing several changes on one tap open a safety hole the
   per-change card closes (a tap that approves something he did not see,
   a failure in one leaving another half-installed, a signed token covering
   more than its card showed)?
3. Do the numbers support the conclusion that the stall is upstream of the
   tap, and is the 24-hour surfacing enough to act on it?
