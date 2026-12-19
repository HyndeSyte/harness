# Design: nothing stalls

Dec 18, 2026. One document, no code. It turns v12 principle 3 ("nothing is lost, shrunk or quietly
parked: every request has an owner, its full scope, a next step and a date") and the stop rule's
"overdue promise" into checks the record keeper runs, so a stall is caught by code, not by Dane.
This is the second version: the first was revised twice the same day after two outside review rounds
and held after a third; this one answers the findings of the third to sixth rounds (section 13).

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
  the typed list in section 2), its **original due date**, who it waits on and its enforcement class
  (section 3), and, once kept, the evidence.
- A commitment is **outstanding** until it is kept with evidence or released by the owner's tap. An
  overdue commitment is still outstanding.
- **What a date means.** A due date is the end of that day in the owner's time zone
  (America/New_York). Weekends count. Only the keeper turns it into "overdue"; nothing else computes it.
- The item's **Next by** is the earliest due date among its outstanding commitments. It is derived and
  read-only: no `row` edit sets it.
- **Always an outstanding commitment.** Every open item always holds at least one outstanding
  commitment with a date. The keeper refuses a `row-add` without a first commitment, and refuses any
  edit that would leave an open item with none. Keeping the item's last outstanding commitment is
  accepted only in the same edit that names the next commitment (its step and date) or closes the item
  (section 2). The owner's release tap in the digest carries its disposition: release and close, or
  release and let the assistant name the next commitment, which itself becomes an assistant commitment
  due within 24 hours. His tap is never refused by this check.
- **A first date is bounded by kind.** A new commitment is due at most 7 days out for assistant work,
  14 days for a check on an outside party, and 7 days for a question waiting on the owner. The keeper
  refuses a later one; a longer piece of work is promised as its next step, not its finish.

## 2. A missed commitment stays missed until it is kept

- **A step is only one of a fixed typed list**, and each type names how the keeper checks it itself,
  without trusting the assistant's word:
  - **a gate closed**: the record itself (the gate's close and its outcome value, section 5);
  - **an owner answer**: the link's own record of his tap or his message, not the assistant's account
    of it;
  - **a message sent**: the link's or the mail log's own record of the one message tied to that
    commitment, to that party, after the commitment was made. Its id is the one recorded on the
    commitment when the owner approved it, or a sent message's id accepted only through the mail log's
    own recorded link from the draft he approved to that sent message. Any other message, a later one
    to the same party included, does not count;
  - **an outcome recorded**: one of three things, and nothing else:
    - an inbound mail or message from the party (who counts as the party: section 3), logged by the
      link or mail log on arrival, in the thread of the commitment's tied message or not, kept only by his "this is the answer" tap on that
      message: no reply keeps a commitment or ends a dependency by itself. The digest lists every such reply in its reply list
      (section 9 ranks and batches it), and the commitment stays outstanding (and overdue once its date
      has passed) until he taps it as the answer (or releases it);
    - a calendar event that the calendar log records as created or changed after the commitment was
      made, whose id is named on the commitment or is an id he approved at the calendar-write tap, and
      whose logged change matches the promised change (the new time, or the removal). Any other
      calendar evidence counts only on his tap;
    - the owner's tap.
  **An outcome the assistant authored never counts**: no message, document, record file or free text
  it wrote, and no calendar change outside the calendar rule above. The keeper decides the match by
  these id, thread and log rules alone; anything else counts only on the owner's tap. Cosmetic row
  edits (wording, tags, order, Next by text) and free-text notes never count.
- **A step also refreshes the item's plain line.** The owner's site shows each open item with a
  plain-language line (Status, Waits, Done) from `state/surface.md`, beside "Last moved" taken from
  the item's recorded steps. Today a note alone can show an item as "Moving now" while its plain line
  stays weeks old (on Dec 19 three items showed as moving with lines still promising dates that had
  passed). So a counted step on an item also rewrites that item's plain line, in the same record
  change. The keeper marks a line **not fresh**, from the record itself and never the assistant's word,
  when it was written before the item's latest counted step or latest commitment change (new, kept,
  missed, re-dated), when a forward-looking field (Waits, or the next date in Status) names a date that
  has passed, or when a rewrite left its text unchanged (a change of only whitespace or punctuation
  counts as unchanged). Where it can, it also checks the line's factual fields (dates, who it waits on,
  what is done) against the item's current commitments; a mismatch is not fresh, and a line it can't
  check keeps an "unchecked" mark, counted as its own sub-count beside stale lines; an unchecked line
  whose item has had no counted step since the line's previous rewrite also counts in stale lines. The site shows a not-fresh row so ("This line is out of date"). The keeper never
  refuses or delays a counted step for a missing rewrite; it only marks the line, and after an owner tap
  or a gate close it waits one hour before marking. **Stale lines**, the number of open items whose
  line is not fresh, is its own measure (sections 9, 10), apart from the overdue count, and never
  touches the freeze.
- A commitment that passes its date is **overdue**, and stays overdue until the keeper sees its
  promised step done with that evidence, or the owner releases it by his own tap. Nothing else
  clears it: not a note, not a re-date, not a change of who it waits on, not closing the item.
- **Closing never drops a missed commitment.** The keeper closes an item only when every outstanding
  commitment on it is kept with evidence or released by the owner's tap. That holds for every close:
  a plain close, a gate's close (section 5), a folded follow-up (section 7) and a triage close
  (section 8). A missed commitment on an item that was closed before this rule (or by any path that
  bypassed it) stays in the overdue count until it is kept or released.
- **An item the owner asked for closes only on his tap**, on every path, migration included; keeping
  every recorded commitment does not by itself close it. The keeper sets that flag from the link's
  record of his originating message; the assistant can never clear it. Migration doesn't reopen past
  closes. Close taps waiting on him come as one batched digest line: he reviews the listed items and
  approves the batch in one action, excluding any item by itself; an excluded item stays open. That
  one action counts as one of the day's 3 taps (section 9), whatever the batch's size and however many
  he excludes. Every close, by any path, is listed in the next digest.
- **Re-dating creates a new commitment.** It never clears the missed one, which keeps its original
  date and its overdue age, and it never lifts the freeze (section 6). Re-dating before a date has
  passed doesn't move it either: the earlier commitment stands until it is kept or released.
- **Every re-date shows**, the first included: on the item's sheet with its reason and its date, and
  in the morning digest, which lists the day's re-dates in one line.
- No owner tap for a re-date: he must not become the list's maintainer. His tap is only for
  releasing a commitment he no longer wants.

## 3. Who it waits on, logged and enforced

- Each commitment waits on one of: the owner, the assistant, or a named third party.
- **Who counts as the party.** One rule, used everywhere this design says "from the party": an
  inbound message counts as from the party if it is in the request's thread, whoever sent it (a
  colleague, a ticket system address), or if it comes from one of the party's known addresses or its
  domain, in the thread or not. The known addresses and domain are recorded on the dependency when it
  is created, and a new sender at the party is added to them when it answers. Every in-thread reply,
  from any sender, is listed as a reply to that request, with its "this is the answer" tap (section 9).
- **Its enforcement class is fixed when it is made.** A commitment made waiting on the owner or on the
  assistant is in that class for good; one made waiting on a third party is in the third-party class.
  Changing Waiting on later never changes the class of a commitment already made, so reassigning an
  item to a third party never lifts the freeze (section 6) for a commitment already missed.
- **No outside message without the owner's approval.** Every message to a third party, in any name
  (his or the assistant's), needs the owner's existing approval tap before it goes. An unapproved
  nudge is never sent.
- **Handing to a third party needs evidence of the request.** The keeper refuses a change of Waiting on
  to a third party without the id of the approved message that asked them, checked as a message sent
  (section 2): the link's or mail log's own record of that id, to that party.
- **The chase is the assistant's own commitment.** Handing an item to a third party creates a
  commitment waiting on the assistant (assistant class): by the chase date (at most 14 days, section
  1), ask the owner to approve a nudge to that party, or record the party's reply. It is met when its
  ask is sent to him or queued visibly in the digest (section 9), checked from the link's own record.
  A missed chase is overdue and counts toward the freeze like any other assistant commitment.
- **Approval is not the chase.** The approval request is tracked on its own; a pending one is reused,
  never duplicated. On his approval the keeper, in the same change, creates a bounded assistant
  commitment, due the next day, to send exactly the approved nudge, settled only by that send's
  evidence (its id, section 2), his "this is the answer" tap on a listed reply from the party, or his release. An
  approval binds to the current dependency and request version; both are rechecked before that send
  commitment is created and again immediately before sending.
- **Every unacknowledged message from the party holds the nudge.** Three taps acknowledge messages,
  and each names the signed snapshot it was made against and is checked against it: an approval tap,
  a "send anyway" tap, and a "seen" tap (section 9). An approval or "send anyway" tap carries, in the
  tap itself, the ids of the party's messages individually shown to him in it; a "seen" tap carries
  its explicit excluded ids. An id enters the keeper's cumulative set per request version, the
  **acknowledged set** (an exact set of ids, never a cutoff), only if it was individually rendered to
  him in that snapshot, outside any collapsed block. The approval screen shows, expanded beside the
  nudge, every message from the party since the request that would otherwise sit in a collapsed
  block, so approving acknowledges them too. The keeper checks the tap against that snapshot's
  rendered reply list for the request version. On any mismatch it acts on nothing from the tap: it
  keeps the tap pending (an approval stays a pending approval) and re-presents it against the current
  snapshot, with a visible reason; a tap is never silently discarded. The pre-send recheck holds the
  nudge on any message from the party logged since the request that is not in that set, whatever its
  id order, and so on every such message while the set is empty. No automatic classification, of any
  strength, lets a message skip the hold: classification only decides where a message is shown,
  collapsed or not (section 9). The only way a sender's mail stops holding nudges is the owner's own
  choice "treat this sender as automatic" (reversible, never asked of him, offered on the group's
  line). It covers that one sender address within that party, and only its mail logged after he marks
  it, and the group's line says so; a message from that sender that is in the request's thread, or
  that carries Auto-Submitted no, still holds. "Mark as human" undoes it and re-runs the pre-send
  recheck for any pending nudge to that party. A message in the set never holds the nudge again.
- **The recheck and the send are one bounded step.** The step reads the latest logged id among the
  party's messages only, checks every message from the party up to it against the acknowledged set,
  and sends only if that id is still the party's latest at the send. The final comparison and the send
  are one call, with no other I/O between them. Otherwise it retries, at most three times; on the cap
  it marks the send held, with the visible reason "the party's mail kept arriving during the send".
  After sending, if any message from the party with an arrival time before the send was not in the
  acknowledged set (one logged late, or arriving inside that call), the sent nudge is flagged in its
  request's group as "sent as a reply arrived", and that message reaches the reply list once logged.
- **One ask per held request.** On a hold the keeper marks the send commitment held and shows one
  decision in the request's group (never collapsed, section 9): every message that triggered the hold
  together, each individually shown, with the held nudge beside it. That decision replaces every
  individual ask or batched "seen" action for its triggering messages: those messages leave other asks, and
  the daily budget is charged once. He either taps "this is the answer" on one of its messages, which
  settles the send commitment and ends the dependency, or taps "send anyway", which acknowledges the
  individually shown ids (adds them to the acknowledged set as above) and runs the bounded step now.
  If that step holds again, the hold is shown as a fresh decision with the new triggering messages,
  under the same rules. Once a held decision resolves, its messages stay in the reply list as
  information and keep their "this is the answer" tap; they are not asked again and not charged.
- **A held send waits on him.** Every hold waits on the owner, a hold after "send anyway" included:
  while held, the send commitment is excluded from the assistant's overdue count (section 4) and from
  the stop rule (section 6), and shown on its own line, with its age, on Home and in the digest. A
  "send anyway" tap runs the bounded step at once; if it holds again, that is a fresh decision (above)
  and the commitment keeps waiting on him.
- **No reply ends anything by itself.** Every inbound reply from the party, logged by the link or mail
  log on arrival, in the thread of the outstanding request's message or not, is listed in the digest's
  reply list (section 9) and ends nothing: the chase stays outstanding (and overdue once its
  date has passed) until he taps it as the answer. It keeps the chase, ends the dependency or
  invalidates pending approval requests for that dependency only on his per-message "this is the
  answer" tap (or his release tap); nothing else invalidates them.
- **A dated chase exists exactly while the outside dependency is outstanding.** The dependency ends
  only on his "this is the answer" tap on a listed reply (which keeps the chase) or his release tap; otherwise the chase stays outstanding. Each chase has its own timestamped
  check of the pending request and any reply, run and recorded by the keeper from the link and mail
  logs, never reported by the assistant, and each kept chase names the next, at most 14 days out. When the dependency
  ends, the next real commitment replaces the chase in the same edit, or the item closes. The keeper
  enforces this after every transition, release and migration included. After two consecutive chases
  with no approval or reply, one consolidated "stuck on a third party" line in the digest asks him to
  keep waiting, release or close, and repeats at most weekly until he answers. Advancing a chase
  through that line is a re-date under section 2: it creates the next chase commitment without a new
  approval request and never clears a missed one. Missed chases stay overdue until he answers that
  line, which releases them (keep waiting also names the next chase), or until one is kept with
  evidence.
- **Missed commitments carry across a reassignment.** Changing Waiting on, to anyone, leaves every
  missed commitment on the item, overdue, with its original date and its class.
- Third-party items stay visible on Home (a count of what waits on others, with the oldest chase date).

## 4. Overdue is computed, and someone hears about it

- The **overdue count** is the number of overdue commitments, not of open items: an item with two
  missed commitments counts two, and a missed commitment counts whether its item is open or closed,
  until it is kept or released (section 2). It is worked out by the keeper's code from the record
  alone, published in the snapshot beside the moving count, and shown on Home. Cain's words in a
  status line never change it. A held send (section 3) is not in it: it waits on the owner.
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
- A gate closes under the same rule as any item: every outstanding commitment on it kept with evidence
  or released by the owner's tap (section 2). A cancelled or failed outcome is no exception.
- When `row-close` closes a gate, the keeper recomputes readiness only for open dependents still
  waiting on that gate, each against all of its gates and current records, not just this one:
  - any mismatch between the value a dependency needs and the gate's actual outcome (a cancelled or
    failed gate, a decision of no) moves the dependent to **Blocked**, with a note saying which gate
    and which value, never to ready; it keeps its outstanding commitments;
  - a dependent whose gates are all met goes to **unblocked**, gets a new commitment for its next step
    (one grace day past the usual bound), and is collected into the next morning digest (one line for
    all of them, not an alert each);
  - a dependent already closed, cancelled or otherwise terminal is left as it is, and so is a block
    from any other gate or cause: opening one gate never clears another blocker.
- An item waiting on a gate or Blocked still holds an outstanding commitment with a date (section 1).
- **Closing the same item twice is a no-op.**
- **Undoing a close** recomputes against current records. It reverses only those effects of that close
  that nothing has changed since; a dependent that was changed after the close (stepped, re-dated,
  re-gated, closed) is flagged on its sheet and in the digest, never overwritten.

## 6. Life before the harness (the stop rule, applied)

**The freeze.** While any overdue commitment of the owner or assistant class (section 3, fixed when it
was made) sits outside Dry dock, Cain starts no new Build of his own fixes. A held send (section 3)
waits on the owner and never counts toward it. Installs and his taps are
untouched. Reassigning the item, closing it by any path that bypassed section 2, or re-dating never
lifts it.

**Life work first, every day.** Each morning Cain takes the three oldest overdue commitments and, for
each, does one of:

- takes its promised step, with evidence (section 2);
- closes its item, with every outstanding commitment on it kept with evidence or released (section 2);
- puts one question to the owner (one decision per message, answerable by phone; it counts toward
  the noise budget, section 9).

Re-dating is still allowed, but it is not a way out: the missed commitment stays counted (section 2).
The routine rotates past a commitment already waiting on an owner answer until that question's next
check is due, so the same three can't hold the morning while he hasn't answered. A discretionary Build
(one with no exemption below), even one already under way, continues that day only after the
morning's life steps are taken. This is principle 2 ("useful things land") ahead of the harness's own
polish.

**Fixed exemptions, bound to evidence and scope.** A Build may start during the freeze only for:

- data loss or corruption, security or secret exposure, or a broken writer, keeper, alarm or calendar
  path;
- a repair to unblock a named overdue item;
- a fix to the stall machinery.

Every exemption claim is made on an item and names two things:

- **a named failure, linked**: a named check that failed or an alarm that fired, recorded in the
  keeper's own records before the claim (not an arbitrary log line, nor the assistant's description).
  The item must be created from that failure and linked to it by the failure's id; a claim on an item
  that predates the failure is refused. Emergency classes are a fixed list of named alarms or checks
  marked emergency in the keeper itself; a claim never asserts the class. An emergency claim creates a
  new item linked to that alarm's id, as above, and shows first in the digest as its own emergency
  line;
- **the files the Build may touch**, shown beside the failure in the digest. For the stall-machinery
  exemption these are only files that implement this design. Files outside the component the failing
  check covers need his tap, and the failing check's own definition, fixtures, thresholds and CI config
  are never among them unless he taps. For an alarm-based claim the same holds for the alarm's own
  definition and thresholds: never among the named files without his tap.

Every claim rests on either a failing check or an alarm, and the two take separate paths. On both, the
keeper refuses the claim if the item's Next step was edited in the 24 hours before it (creation from the
linked failure doesn't count), so the item can't be reworded to fit; and at Ship the Build's diff is
checked against the named files, and an outside review reads it against the recorded failure and
rejects any change unrelated to it, inside the named files too.

- **A failing-check claim.** At Build admission the keeper re-runs the failing check and refuses the
  claim if it passes, so a failure that cleared by itself can't justify one. At Ship the gate is that
  the failing check runs as recorded at claim time, pinned to its version from before the Build, and
  passes on the new head. The Ship record shows "failed at admission, passes on the new head".
- **An alarm claim.** No re-run and no automatic path. At admission the keeper records the alarm's
  current state and its last firing time and shows them beside the request for his tap; it refuses the
  claim automatically if the alarm has been clear longer than its own clear window, unless he taps to
  override. An alarm with no defined clear window always needs his override tap at admission. At Ship
  the named-files diff check and the outside review still apply; his Ship tap replaces only the pass
  condition, and the alarm's current state and last firing time are shown beside that tap too. The
  Ship record shows his two taps against the alarm claim.

A claim that fails its path is refused as an exemption Build. Anything the keeper can't link or bound
(a failure it can't find, an item not linked by its id, a scope it can't establish from the failure)
needs the owner's tap before the Build starts.

One exemption Build at a time. The keeper checks each claim at Build admission and logs it on the item
with its evidence and its named files. Each claim is the first line of the next digest, where the owner
can revoke it. If the keeper itself is broken and can't admit its own repair, the existing break-glass
path applies (RELEASING.md, "Break glass": a laptop session at his PC, on his OK).

Existing approvals are unchanged.

## 7. Follow-ups fold for display only

- Serious findings stay their own items.
- Other follow-ups from a review show under one "follow-ups" item per App, but each folded finding
  keeps a stable id, its source link, and its own commitments, original dates, enforcement classes,
  re-date history, evidence and disposition. Everything in sections 1 to 3 applies to it as to any
  item.
- The parent's Next by and status are derived from its children and read-only. It closes only when
  every finding is resolved, or dropped on the owner's word, with every outstanding commitment kept
  or released (section 2).

## 8. Migration writes only what was reviewed

- **Dry run first**, against a pinned record revision, shown as one diff before anything is written.
- **The write is atomic and checked.** It applies only if the record still matches the pinned
  revision. On any mismatch nothing is written: the diff is regenerated, the rows that changed are
  reconciled and shown again, and only then is it committed.
- Existing fields are kept verbatim; new fields are only added. Each item's existing date becomes its
  first commitment, with that date as the original, and its class is set from who the item waited on
  at migration. An open item with no date gets a first commitment within the bounds of section 1, and
  is listed in triage.
- The 19 missed dates keep their original dates and count as missed.
- **Closed items keep their missed dates.** A closed item whose date passed with no recorded outcome
  gets that date as a migrated commitment, missed. These go in the triage list under the 7-day
  deferral, and one batched release tap in the digest clears those he lets go, outside the 3-tap cap.
- The roughly 40 closed-gate items are each reconciled by the gate's actual outcome (section 5);
  ambiguous ones are flagged, not guessed.
- **Monitoring and the overdue count start at migration**, for every item.
- Items already stale are **listed by id in one triage batch**: close, re-gate or re-date. The
  assistant works it first and brings the owner one digest holding only his decisions.
- **Triage is bounded.** Deferred enforcement (the freeze, section 6) covers only the listed legacy
  rows, and for at most 7 days after migration. Then it applies whether or not triage is done, and the
  digest lists any owner decisions still open.
- **Triage can't close quietly.** In triage the assistant closes an item only under section 2's close
  rule, so an item the owner asked for closes only on his tap. Every triage close, re-gate and re-date
  is listed in the owner's digest.

## 9. Proof the owner can read, without the noise

- Home: how many moving, how many overdue commitments, how many waiting on him, how many waiting on
  others, stale lines (section 2), and a stale flag (section 4).
- Each item's sheet: last step with its evidence, its commitments (kept, outstanding and missed, each
  with its class), and every re-date with its reason.
- **One morning digest.** First, any emergency claim on its own line, then any other exemption
  claims, with their evidence and named files (section 6). Then yesterday's overdue count and today's,
  so a rising count is seen, stale and unchecked lines, the day's re-dates and closes, the batched close
  taps (section 2), held sends with their ages (section 3), the reply list (below; sections 2, 3), and
  the "stuck on a third party" line (section 3).
- **The reply list.** His tap stays the only thing that ends anything (sections 2, 3), but the list is
  ranked and batched, grouped by outstanding request; who counts as the party is section 3's rule.
  Within a request's group, replies in the request's thread, from any sender, come first, each asking
  for his "this is the answer" tap. After them come off-thread human messages from a party with that
  outstanding request: each one that references the request asks for its own "this is the answer" tap;
  those that don't share one batched "seen" action per request group, from which he can exclude any
  message. "Seen" does not end the dependency. It names its signed snapshot and carries its explicit
  excluded ids; the keeper validates it against that snapshot (section 3) and acknowledges exactly the
  batch's individually rendered ids minus the exclusions; excluded messages still hold. Ending a
  dependency needs a per-message "this is the answer" tap, which each of those messages still offers. A held nudge
  is one decision in its group, all its triggering messages together, and it replaces every individual
  ask or batched "seen" action for them (section 3).
- **Automatic mail is shown apart and still holds.** Classification only decides where a message is
  shown. A message with Auto-Submitted auto-replied or auto-generated, or with a weaker marker (a
  Precedence, List-Id or List-Unsubscribe header, a no-reply or bulk sender, an out-of-office text
  pattern), goes in one collapsed group per request, "automatic replies, no action unless you open it";
  it asks no tap of its own and does not count against the 3 a day. Conflicting evidence
  (Auto-Submitted values that disagree, or Auto-Submitted no beside a weaker marker) keeps the message
  visible as human mail. Collapsed or not, every unacknowledged message from the party holds an
  approved nudge, and a hold shows its triggering messages individually in that request's one decision
  (section 3). Each request group's line shows the count of automatic messages from that party, outside
  the collapsed block, and offers his own choice "treat this sender as automatic", reversible and never
  asked of him, after which that one sender address's mail at that party, logged after the mark, stops
  holding nudges, except a message in the request's thread or one carrying Auto-Submitted no, which
  still holds; the line says so (section 3). "Mark as human" undoes it, keeps
  the sender's later mail out of the collapsed group and re-runs the pre-send recheck for any pending
  nudge to that party (section 3).
- **The noise budget.** At most 3 taps asked of him a day, plus urgent exceptions: a deadline inside
  48 hours, money, safety, or something broken now. Asks over the cap queue visibly in the next
  digest, with a count. An unchanged question is never asked again before its next check. Approval
  asks for outside nudges (section 3) count toward it, and each held request counts once, however many
  messages triggered it, and each request group's batched "seen" action is one ask. The batched
  close line (section 2) is one ask:
  approving it, with any exclusions, counts as one tap toward the 3. The migration release batch
  (section 8) is outside the cap.

## 10. Measures

Weekly, from the record:

- share of items with a real step (section 2) in 72 hours; baseline 10 of 145 on Dec 18;
- re-dates, and missed commitments still outstanding;
- overdue count (commitments), and stale lines (section 2);
- oldest unresolved missed commitment's age;
- completed outcomes;
- taps asked of him, repeated questions and urgent exceptions, against the cap of 3 a day (section 9).

The rules here are reviewed after two weeks against that baseline.

## 11. Against the standards

| Standard (v12) | How this meets it |
|---|---|
| Principle 1, takes load off him | No tap for a re-date; at most 3 taps a day plus named urgent exceptions, with asks over the cap queued visibly and no unchanged question repeated; triage and unblocked items reach him as one digest each (5, 8, 9). |
| Principle 2, useful things land | Section 6 puts overdue life commitments ahead of Cain's own fixes each morning, before any discretionary Build continues, with exemptions bound to keeper-checked evidence and named files. First dates are bounded by kind (1). |
| Principle 3, nothing quietly parked; every request has a date | Every open item always holds an outstanding commitment with a date; keeping the last one names the next or closes the item; a missed one stays missed until kept with evidence or released by him, closing included; a third-party wait always has a next chase; migration keeps every existing commitment and missed date (1 to 3, 5, 8). |
| Principle 4, does not fail silently | A stall is a number of overdue commitments on Home and in the digest; the keeper's own sweep runs without Cain, a stale snapshot is flagged, a plain line out of date with the item's steps, commitments or dates is shown as not fresh and counted in stale lines, and a dedicated outside check pages him when the sweep's success ping stops, with nothing in the house alive (2, 4, 9). |
| Stop rule, overdue promise | Section 6 is that rule, enforced in code at Build admission; a re-date, a reassignment or a close never lifts it, since a commitment's class is fixed when made (2, 3). |
| Continuous improvement, fix a shown cause and check its effect | Section 0 is the cause; section 10's weekly measures against the Dec 18 baseline are the check, reviewed after two weeks. |
| Guardrail 7, nothing changes what judges it | The count and the sweep live in keeper and exporter code, which change only through review and his Ship tap. Only a typed step whose evidence the keeper checks in its own or the link's records, matched to the promise and, for an outcome, not written by the assistant, keeps a commitment; notes, cosmetic edits, re-dates, reassignment and closing clear nothing (2, 3). An exemption is linked by id to a named failure recorded before it, names the files it may touch (never the failing check's own definition, nor an alarm's definition), is refused after a fresh Next step change, and at Ship its diff is held to those files and reviewed against the failure. A failing-check claim is refused when the check already passes at admission, and ships only when that check, pinned to its pre-Build version, passes on the new head. An alarm claim has no re-run: admission records and shows the alarm's state and last firing beside his tap and refuses one clear longer than its own clear window unless he overrides, an alarm with no defined clear window always needs his override, and his Ship tap, with the alarm's state and last firing shown beside it, replaces only the pass condition, both taps on the Ship record. Anything unverifiable needs his tap first (6). Migration writes only the reviewed diff (8). |
| Guardrails 1 to 3, 5, 8 | Unchanged: no installs, sends, spending or calendar writes without his tap; every outside nudge, in any name, needs his approval, and an unapproved one is never sent (3). |

## 12. Not in this design

No new service, account or key. The dead-man switch is one more check in the existing Healthchecks.io
account, with its own ping URL; the owner makes that check once, when the Build that adds it ships. No
owner drills. No change to how asks reach him beyond the cap (9). The record keeper code and the
exporter change in Builds after this design's review.

## 13. Reviewed

Three outside rounds on pull request 247, Dec 18, advisory; it was held after the third. This second
version answers the six findings the third left.
The owner asked for more review rounds on Dec 19, and this version adds the line-freshness rule (2).
A fourth round on Dec 19 left six serious findings; the owner asked for more rounds until no holes;
this version answers them. A fifth round on Dec 19 left five serious findings; this version answers
them. A sixth round on Dec 19 left four serious findings; this version answers them. Rounds seven and
eight on Dec 19 led to removing the automatic reply and alarm paths and to this version. A ninth round
on Dec 19 left one serious finding; this version answers it. A tenth round on Dec 19 left two serious
findings; this version answers them. An eleventh round on Dec 19 left two serious findings; this version
answers them. The twelfth round on Dec 19 left no serious finding from the review service, and an
independent reviewer's open finding on who counts as the party is answered here (3, 9).

- **Round 1**, three reviewers, read a summary of the design, not this file. The first revision adopted
  their points: re-dates can't erase a stall, gates open safely, someone hears about it, migration
  preserves commitments, fixed freeze exemptions, follow-ups fold for display only, who it waits on, a
  noise budget with measures, and what the date means.
- **Round 2** read this file. The second revision adopted its points: commitments instead of dates, so
  a missed one stays missed until kept or released (1, 2); Waiting on logged and enforced, with the
  chase date as the assistant's own commitment (3); a real dead-man switch on its own outside check
  (4); gates recomputed precisely, with undo that never overwrites later changes (5); exemptions the
  keeper can verify, one at a time, with break glass named (6); follow-ups tracked per finding (7); a
  migration that writes only what was reviewed, and a triage bounded to 7 days that can't close
  quietly (8); attention bounded by first-date limits, life work first and rotation (1, 6); and a
  stated noise budget with its measures (9, 10).
- **Round 3** read the second revision and left six findings. This version answers them:
  1. No outside message without the owner's approval: every outside nudge, in any name, needs his
     approval tap; the chase commitment is met by asking for it on time, and an unapproved nudge is
     never sent (3, 9, 11).
  2. A missed commitment never drops out by closing: a close needs every outstanding commitment kept
     with evidence or released by his tap, and the overdue count counts commitments, not open items
     (2, 4, 5, 7, 8).
  3. Freeze eligibility sticks: a commitment's enforcement class is fixed when it is made, and
     reassigning to a third party never lifts the freeze for one already missed (3, 6).
  4. Always an outstanding commitment: every open item holds one with a date, keeping the last one
     names the next or closes the item, and a third-party wait gets a new chase each time one is kept
     (1, 3, 5).
  5. Exemptions bound to evidence and scope: each claim names a keeper-checked failure recorded before
     it and the files the Build may touch; it is refused after a Next step change in the prior 24 hours
     or when the failure is older than the item; the diff is held to those files at Ship; anything
     unverifiable needs his tap first (6).
  6. Evidence the keeper verifies itself: each step type names its check (the record, the link's own
     record of his tap or message, the link's or mail log's record of that id to that party after the
     commitment, a document or message the keeper can open), and a step it can't check does not
     count (2).
