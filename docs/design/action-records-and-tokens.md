# Design: action records and approval tokens spent once

Status: design only. Nothing here is built. Each part in section 7 is its own Build later, on the
owner's go. This is the second version of the records part of pull request 136, which also covered
the untrusted-text reader and the build supply chain; those are later items (section 6).

Each claim is marked **Live** (true of the code on `main` today, read from it) or **New** (what this
design adds). Paths: `opt/` is `cain/rootfs/opt/cain/`, `hz/` is `harness/app/harness/`. "The
assistant" is Cain's own Claude session and the calendar specialist's model. "Root" is code the
assistant can't write: Cain's link (`opt/link/`, root), and the specialist's own code and ledger (its
own App's container).

## Where each serious point is closed

| Point from the last review of pull request 136 | Closed in |
|---|---|
| The order the ledger is written around the provider commit was not exact | 2 |
| The Build hook bound only a branch and label: no commit, no expiry, no proof of an owner tap | 3.2, 4 |
| Real key rotation needs every verifier's acknowledgement | 6 (a stated limit, with the rule for a leaked key) |

## 1. Request ids: made by root, never by the assistant

One rule: an id is made where the action is accepted, by root code, and handed out. The assistant may
quote one, never make one. A call from the assistant that carries a field named `request` or a value
shaped like a Build token is refused (**New**, a test for each route below).

| Action | Made by, where | Kept in | Passed on |
|---|---|---|---|
| Calendar change | **Live**: the specialist, as the job id (`uuid4`, `hz/ledger.py`) when it takes his message or Cain's handover; the proposal id and the card's approval nonce (`hz/approvals.py`) follow from it | its ledger: `jobs`, `proposals.job_id`, `approvals`, `calendar_changes.job_id`, `receipts` | **Live**: the card's button binds the nonce to the proposal. **New**: the handover answer carries the job id as `request`, read only, so Cain can quote it |
| Ship | **Live**: the card is a Discord message; the token's pass id is the SHA-256 of the token (`opt/link/ship-pass.ts`). **New**: the link makes `rq-<26 base32>` when `keeper.sh ship` posts the card | **New**: on the card's state, the landing line in `/data/link/landings.jsonl`, the pass entry in `/data/trust/ship-passes.json`, and the action record (1.1) | the Ship token itself is unchanged (no new field, so no verifier changes); the pass id ties it to the `rq` |
| Build start | **Live**: none. **New**: the link makes the `rq` when it records the start (section 4) | `/data/trust/build-passes.json` and the action record | in the hook's answer and the Build session's job text (the `Request:` line the link writes, below) |

### 1.1 The action record (New)

One file per month, `/data/link/actions/<YYYY-MM>.jsonl`, written only by the link with `appendSynced`
(`opt/link/auth.ts`), in root's folder that Cain's user can't write. One line per step:
`{v:1, rq, at, step, by, what}`, where `step` is `asked`, `tapped`, `spent`, `refused`, `landed`,
`started` or `gap`, `by` is one fixed word (`start-tap`, `owner-words`, `follow-on`, `laptop`,
`unrecorded`, `ship-tap`), and `what` holds ids, hashes and counts, never free text. Calendar changes
are not copied here: the specialist's ledger is their record (section 2), so nothing on the calendar
path ever writes to the link.

## 2. The specialist's ledger around the provider call

Almost all of this is **Live** in `hz/calendar_change.py`; the order below is what the code does,
step by step. The ledger is SQLite in the specialist's `/data`, written only by the specialist's code.

| Step | What is written, in one transaction | A crash right after it leaves | At restart |
|---|---|---|---|
| A. Take the request | `updates` row and `jobs` row (`INSERT OR IGNORE`) | a job with no proposal | a message delivered twice is ignored |
| B. Propose | `proposals` row (params, their hash, expiry) and its card in `outbox` | a card waiting | the card goes out; an unanswered one expires |
| C. His tap | the approval nonce consumed only if it isn't, and the proposal set `approved` | approved, nothing sent | `reconcile_after_restart`: refused as interrupted, then run again by itself once (`runner.RETRYABLE`); he sees "The harness restarted before it did that, so nothing changed." |
| D. Claim | proposal `executing` only if still approved; `calendar_changes` row `sending` with `planning` | a pending row with no write planned | `_orphan_unplanned`: nothing was written, marked interrupted, run again by itself |
| E. Each write | `_attempt`: the step `trying`, with the entry, the event's version as read, a fencing token and the send time, before the provider call | a pending row whose write may or may not have landed | `_fail_orphans`: the row goes to `settling`; nothing is sent again blind |
| F. Provider answers | the step `landed` (or the error) | landed steps, row still `sending` | as E |
| G. Settle | a read back by event id: `done`, `absent`, `unverified`, or `landed_late` when an answer came after its change lapsed | a settled row | nothing to do |

**Reconciling a pending row (Live).** A `trying` or `settling` step is read on the calendar by its
event id about 30 seconds and 2 minutes after the write, then once after a longer window; after a
restart, its first read comes a minute after its send time, so a late landing shows first. The read is compared with the entry sent and the version it was sent over (`_seen_as`): the
change there is `landed`; the old version there is `absent`, and a retry writes only over that very
version; anything else is someone else's change and is not written over. "Not found" only after the
longer window, and a later sighting brings "Done after all".

**Nothing else on the path (Live).** A calendar write waits on no store but the ledger: not the link,
the action record, a token store or Discord. Cards and receipts go out later through the outbox.

**Who writes what.** Only the specialist's code writes the ledger (**Live**). The model reads messages
and fills a proposal's parameters, which are checked against the effect's schema and hashed before a
card (**Live**); no route takes a row state or a job id from outside, so the assistant can't edit a
settled row. **New**: a test that every handover and fastpath route refuses a `request`, `job_id` or
`state` field, and one that a settled row's state never changes by any route.

**New in this part:** a check that every other writer to a calendar (Family adds, mail dates, drive
blocks, Undo) uses the same pending row before the call. Where one doesn't, it gets it. This was not
read here line by line (section 7).

## 3. Ship and Build tokens

### 3.1 Ship token (mostly Live)

**Live**: his Ship tap makes `ship1.<payload>.<signature>` (`opt/ship-token.ts`), signed by the link's
Ship key, bound to the repository, the pull request, its full 40 hex head commit and an expiry 2 hours
on. The hook checks it and that the job names that one pull request and head; the link spends it in
`/data/trust/ship-passes.json` (root's, written whole with `writeSynced`: temp file, fsync, rename,
folder fsync). The link is one process, and its read, check and write of the entry run with no await
between them, so two asks at once spend it once. A tap from before his last Stop doesn't count.

**New**: the `rq` on the pass entry (section 1), and the lost-record rule below.

### 3.2 Build token (New)

The Start ask stays the same card with the same buttons. Only the order changes: Cain writes the job
text before the ask, not after the tap.

1. Cain runs `keeper.sh ask ... "Build job: <title>. <line>" "Start" "Not now" --build <file>`. The
   link reads the job text, checks its `Branch: claude/<slug>` line, reads the base commit from GitHub
   (main's head for a new branch, the branch's head for fixes to it), makes the `rq`, adds two lines
   of its own (`Base: <full sha>`, `Request: <rq>`), stores the text's SHA-256, and answers with the
   final text. GitHub not answering refuses the ask; Cain tries later.
2. His Start tap: the link makes a token, `build1.<22 random base64url>`, stores only its SHA-256 with
   `{rq, item, card, job digest, branch, base, exp: tap + 2 hours, state: issued}`, and relays the
   token to Cain with the tap line. No key signs it: only the link's store makes it worth anything.
3. Cain runs Build with the final text exactly, plus `Build token: build1....`.
4. The hook runs every check it has today, then last asks the link (`POST /build-pass`, Cain's key).
   The link refuses unless the token's entry is `issued`, unexpired, issued after the store's `since`
   (3.3), and the text's digest and branch match; then it sets `spent` and writes the store before
   answering `ok` with the `rq`. A run the usage guard holds never spends its token.
5. The Build session starts from `Base:` exactly: a new branch from that commit; for fixes, it stops
   and reports if the branch's head isn't that commit. (A change to RELEASING.md's Build section,
   part 4.)

What the tap proves, honestly: he tapped Start on a card whose words Cain wrote, and the run is the
exact text Cain registered for that card. He doesn't read the job text; the Ship tap, after an outside
review, is still what lets anything reach `main`.

### 3.3 Second, expired and lost spends

| Case | What happens | What the owner sees |
|---|---|---|
| Second spend, Ship (**Live**) | refused: "that Ship token already started a Ship run" | nothing new; a new Ship card only if the install must run again |
| Second spend, Build | refused, the first run goes on | nothing |
| Expired, Ship (**Live**) | refused by the hook and the link | a new Ship card for the same pull request and head |
| Expired, Build | refused | the same Start ask again, at the next morning check-in |
| Store unreadable (Ship **Live**, Build new) | every spend refused | Cain's one line that the job waits; told once (5) |
| Store missing | **New** rule. Today a missing Ship pass file reads as empty, so a token under 2 hours old could start a second run. Each store holds `since`, the time it was made; a missing store is made again with `since` = now, and every token issued before `since` is refused | a new Ship card, or the Start ask again, for anything not yet started |

## 4. The Build hook and who started a Build

**What today's hook checks (Live, `opt/hooks/remote-trigger.ts`)**: not stopped; the body is only
`text` and `label`; one label; the holds file reads; no branch someone else holds; no pull request
link; at least one `Branch: claude/<slug>` line, each in a hold of Cain's; the usage guard for `other`
work (the link decides it); and a core, commitment or necessary-fix start is posted to the link, whose
answer never holds the run. It checks no tap, no commit and no expiry.

**New**: every Build job carries exactly one of three lines, and the link records the start in the
same action record, marked by who started it.

| Start | Line in the job | Check | If the link can't be asked |
|---|---|---|---|
| Cain, after his Start tap | `Build token: build1....` | the token spent (3.2) | refused: the job waits |
| His words in Discord (today's rule: work he asks for, Cain takes and does) | `Asked: <his Discord message id>` | the link reads that message: it must be his, in his DM. It never judges what it means | starts, as today; recorded late as `unrecorded` (below) |
| A follow-on of an earlier start: the one retry, review fixes, the catch-up of RELEASING Build step 10 | `Follows: <rq>` | that `rq` is a spent start-tap or owner-words start on the same branch and item | refused: the job waits |
| A laptop session's own Build | none: it never goes through Cain's hook | none, unchanged | not applicable |

The laptop's starts, and any start the link didn't see, are recorded when Cain asks for that branch's
Ship card: the link finds no start for the branch and writes one line, `by: laptop` when the record
keeper's holds show the item came from a laptop session, else `by: unrecorded`, which counts as a gap
(section 5). No path that today's rules allow gains a tap, a card or a block.

## 5. Failures

One rule: **a token spend is a gate; a record line is never a gate.** Calendar writes, school-run and
drive blocks and mail dates touch neither (section 2). Each failure below is told to the owner once,
through `notice.sh` (a new `record` group: Discord once and one push to his iPhone, not repeated daily),
and cleared after a clean day.

| Part failing | What happens | What the owner sees |
|---|---|---|
| Action record write fails, or the disk is full | the action goes on; the link counts the miss in memory and writes one `gap` line at its next good write | once: records are missing since a time |
| Build pass store can't be read or written | token and follow-on starts refused; starts on his words go on | once; Cain's one line that the job waits |
| Ship pass store can't be read or written (**Live** refusal) | no Ship run starts | once; Cain's line, then a new Ship card |
| The link is down | token Builds and Ship runs refused (Ship **Live**); words starts go on, recorded late | Cain's one line if a job waits |
| GitHub doesn't answer at a Start ask | the ask is refused, Cain tries later | nothing |
| Discord can't be read for an `Asked:` check | starts; recorded with `what: unchecked` | nothing |
| The specialist's ledger can't be written (**Live**) | no write is sent without its pending row; its /health says storage | today's storage line from Cain |
| `notice.sh` fails | the count stays; sent at the next tick | once, late |

## 6. Out of this document

- The untrusted-text reader, the egress allow list, and build attestation with the supply chain: each
  is its own later item. Also left alone: the tools allow list (pull request 118), the outage log and
  uptime targets.
- **Key rotation, a stated limit.** A real rotation needs every verifier (the hook, the link, the
  Keeper, GitHub's ship check on `main`) to accept the new key before the old one is dropped, and this
  design builds no such acknowledgement. The smallest honest rule for a leaked Ship key: the owner taps
  Stop, which already refuses every Ship token signed before it (**Live**), and Stop stays on until the
  remake in RELEASING.md "If the Ship key is remade" is done everywhere. Build tokens use no key: a
  leaked one starts at most one run of exactly its job text before its expiry.

## 7. Build parts, in order

Each part is one Build, with tests in CI. Nothing here needs the owner to run a drill.

1. **Ids and the action record** (Cain). `rq` minting in the link, `actions/<month>.jsonl`, the `rq`
   on Ship cards, landings and pass entries, refusal of `request` fields from Cain. Tests: ids are
   unique and only the link makes them; a call carrying one is refused; a failed append counts and
   later writes one `gap` line, and the action still runs. Not verified: real disk-full behaviour on
   the Pi.
2. **Lost spend record** (Cain). `since` in the Ship pass store. Tests: a deleted store refuses a
   token signed before it was made again, and takes a new one; an unreadable store refuses. Not
   verified: none beyond CI.
3. **Specialist** (Harness). Job id in the handover answer; tests that no route takes `request`,
   `job_id` or `state`; a crash at each of steps C to F (Live, but the test set is to cover each by
   name); every other calendar writer checked for the pending row first. Not verified: the real
   providers' behaviour on a lost answer, beyond today's smoke run.
4. **Build token and start lines** (Cain, and RELEASING.md's Build section for `Base:`). Tests: a run
   with no line, a wrong digest, a wrong branch, an expired token, a second spend and two spends at
   once (exactly one wins) are refused; a guard hold doesn't spend; an `Asked:` id that isn't his DM
   is refused; a `Follows:` of another branch is refused; a words start goes on with the link down.
   Not verified: the cloud routine starting from `Base:` until a real Build runs.

**Open questions**

1. Should follow-ons per start be capped (for example three, like review rounds), given a follow-on's
   text is not the tapped text?
2. Is 2 hours right for a Build token when the usage guard can hold `other` work longer?
3. Can `notice.sh` send a group once without its daily repeat, or does it need a small change?
4. No new paid service, account or key is needed by any part above.
