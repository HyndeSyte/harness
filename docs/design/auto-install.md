# Design: clean reviews install themselves

Dec 19, 2026. One document, no code. The owner's decision that day ("Yes, auto-install"): a change
whose review ends with nothing serious installs itself without his Ship tap, rolls back on its own on a
failed health check, and he gets one line a day listing what installed. A Ship tap stays only where a
change can send something outward (mail, messages, posts to people), spend money, delete his data, or
touch another person's calendar. Evidence: his Ship tap was yes 75 of 75 times since Dec 1, about 99
taps in 30 days. Nothing else is loosened. The work below ships on one last Ship tap.

## 0. What holds today (read from the code)

- `main` moves only when the link pushes it with its deploy key (`link/merge.ts` `land`), and the link
  does that only on his tap. The Ship run starts only with a token the link signed on that tap
  (`ship-token.ts`, kind `ship`; key in the link's folder, `link/shipkey.ts`), checked by
  `hooks/remote-trigger.ts` and `link/ship-pass.ts`. Two GitHub rulesets refuse every other update.
- The review service (`review/runner.ts`, root's) publishes one line per review to
  `/data/trust/reviewed.json` (`reviewed.ts`). But for a pull request the diff in the brief is pasted by
  Cain's session (`review.sh diff`), and since Cain 0.19.5 the link does not count the seats' findings:
  Cain's own sort decides whether a card is shown. Both are fine while his tap is the go. Neither is
  fine once it is not.
- Automatic rollback exists in Keeper (`keeper/DOCS.md`: 15 minutes of checks, then a restore of the
  App-only backup) but no install uses it today: `KEEPER_WATCHES` in `link/ship-pass.ts` is the watch
  list minus Cain, which is empty. Cain and Keeper install by Home Assistant's update with a backup and
  roll back by hand; Harness has no health address or probe.

## 1. What replaces his tap: the link's auto-go

One command as today (`keeper.sh ship`). Cain's session cannot choose the path: the link decides, in a
new `link/autogo.ts`, between a normal Ship card and an auto-go. An auto-go is a token of a new kind,
`auto`, signed with the same Ship key, naming the repository, pull request, head and the review id.
The hook, the Ship pass and Keeper accept kind `auto` by name; nothing else changes in how a run
starts or how `land` pushes. The rulesets do not change.

The link signs it only when every line below is true, and each is decided by something Cain's session
cannot write:

| Condition | Who decides | Why Cain's session can't forge it |
| --- | --- | --- |
| The review of this exact head is clean | The review service's own record: a new `auto` block on the entry in `/data/trust/reviewed.json` | Only root writes `/data/trust` |
| The reviewers read the real code | The runner fetches and diffs base to head itself (as `review/cut.ts` already does), whole. Cain's pasted diff never counts for an auto-go | The diff no longer passes through his session |
| Checks passed on this head | The link reads GitHub (`merge.ts` `headChecks`, the Windows gate), as for a card and a landing | Same code as today |
| Not a tapped class (section 2) | The seats' answers in that record, plus the link's own path list against its own fetch | The list is the installed link's copy, never the pull request's |
| Rollback is ready (section 3) | Keeper's armed read and its acceptance in the Ship pass | Keeper's service, Keeper's key |
| Not stopped, switch on, under the cap (section 5) | The link's state in `/data/trust` and `/data/link` | Root's |

"Clean" is exact: both outside seats (OpenAI and Gemini) answered themselves, no stand-in; neither
rejects; no finding is marked serious and an unmarked one counts as serious; nothing of the diff was
left out or hidden (a partial diff is never clean); and the rounds join end to end, each round's diff
starting where the last ended, from `main` to this head. A head that only merges `main` into the
reviewed head still counts, by the existing `onlyMain` check.

This is stricter than today's card on purpose. Cain's sort ("this finding isn't caused by this
change") can still hold a change, and can still lead to a normal Ship card, but it can never clear a
seat's serious mark for an auto-go. So "Cain alone cannot ship" holds: his session writes the code and
asks; outside models, GitHub and the link decide.

Every auto-go is written to `/data/link/autogo.jsonl` (root's) before the push. If it can't be
written, nothing lands.

## 2. The tapped classes

No word lists. Two layers, either one sends the change to a normal Ship card:

**The reviewers answer it.** Each seat's verdict gains four fixed answers, each `no`, `yes` or
`unsure` with one line of why: does this change add or alter a path that (a) sends anything to a
person other than the owner, (b) spends money or adds a paid call, (c) deletes or overwrites his data
without a way back, (d) writes to a calendar that isn't his own. Any `yes`, any `unsure`, or a missing
answer from either seat taps. A fix-only round answers for its own diff; the join rule in section 1
means the answers together cover the whole change.

**A fixed list always taps** (`link/tap-paths.ts`, checked by the link with git on `main` to head,
both ends of a rename):

- the gate itself: `cain/rootfs/opt/cain/link/`, `ship-token.ts`, `hooks/`, `reviewed.ts`, `stop.ts`,
  `review/`, `gate/`, `settings.json`, `cain/SHIP_KEY_FINGERPRINT`, the PC worker's guard;
- GitHub's side: `.github/`, `repository.yaml`, `RELEASING.md`, this document;
- all of `keeper/` (it is the rollback, and nothing watches it);
- any `config.yaml` or `Dockerfile` line other than the version step;
- Harness's senders and writers for other people: `imip.py`, `outbox.py`, `family_*.py`,
  `google_cal.py`, `caldav.py`, `calendar_change.py`, `discord_api.py`, `net.py`.

The Harness part of the list is kept true by a test, not by hand: any Harness module that imports one
of the send or write modules must be on the list, or CI fails (`test_tap_paths_cover_writers`). There
is no payment code today; a new module that calls a paid service is the reviewers' question (b).

## 3. Health check and rollback, App by App

Rule: an App auto-installs only after its automatic rollback has rolled back for real on the device
in a drill. Until then its changes show a normal Ship card.

| App | Today | Missing | Failed means |
| --- | --- | --- | --- |
| Harness | Backup, then update; rollback by hand | Not on Keeper's watch list; no `/health`, no probe | Keeper's existing rules: state error, not started twice, liveness failing three times, probe FAIL, or no PASS at 15 minutes |
| Cain | Same, since Keeper's cold backup of Cain restarted the link that waited for it | A Ship pass that survives the link's restart (kept on disk, resumed at start) | The same rules; plus, for an auto-install only, chat connected just before the install and down for most of the watch |
| Keeper | Backup, then update; never watched | Nothing proposed | Always his tap |
| Site | Uploaded by hand from a `main` commit | Nothing proposed | Out of scope: the upload stays his separate yes |

A clean change that installs nothing (docs, tests, `surface/` source) lands in `main` by auto-go;
nothing runs differently until an install or his site upload.

After a rollback, `main` still holds the bad commit. So a rollback, a give-up or an unresolved install
turns auto-install off for that App: its next change, the fix included, shows a Ship card, and a
tapped install that passes turns it back on. A head that rolled back never auto-installs again.

## 4. The one daily line

The link writes it, from `autogo.jsonl` only, as the last line of his morning message:
"Installed by themselves yesterday: Harness 0.28.9 (a Family copy follows a move); Cain 0.32.5 (...)."
The words in brackets are Cain's one line for that change, through the same gate as a Ship card's.
Nothing installed, no line. A rollback is said the same day, at once, as a plain notice from the link:
"Harness 0.28.9 failed its check after installing and was put back to 0.28.8. Nothing for you to do;
the next Harness change will ask for your tap." It is repeated on the next morning's line.

## 5. Limits, the switch, and failing closed

- **Five auto-installs a day** (his time zone), **one at a time**: the next waits for the last one's
  15 minutes to pass. Over the cap, a normal Ship card is shown, not a queue.
- **A switch he taps**: "Pause auto-install" sits on the daily line and on every rollback notice. Its
  state is the link's, in `/data/trust`. Anyone can turn it off (Cain may ask the link to); only his
  tap turns it on, like Turn back on. Stop covers auto-go as it covers everything else.
- **Fail closed.** If the review record is missing, unreadable or has no `auto` block, GitHub doesn't
  answer within the existing wait, Keeper isn't armed or doesn't answer, the log can't be written, or
  anything comes back in an unexpected shape: a normal Ship card, with one added line, "Shown for your
  tap because <plain reason>". Never an auto-go on a guess.

## 6. Migration and tests

Four stacked pull requests, each sized for one outside review, installed by one card and one tap.
Auto-go starts off for every App and turns on per App from Keeper's own drill record.

1. **The review record** (`review/`, `reviewed.ts`): the runner fetches the diff, the four answers, the
   `auto` block. Tests: `runner_fetched_diff_only`, `partial_diff_never_clean`,
   `stand_in_never_clean`, `unmarked_finding_is_serious`, `unsure_class_taps`,
   `rounds_join_end_to_end`.
2. **The decision** (`link/autogo.ts`, `link/tap-paths.ts`, token kind `auto`): Tests:
   `entry_without_auto_block_cards`, `head_moved_cards`, `checks_red_or_unread_card`,
   `tap_path_touched_cards` (one row per list entry), `rename_into_tap_path_cards`,
   `stopped_never_auto`, `cap_reached_cards`, `switch_on_needs_his_tap`,
   `auto_token_refused_by_old_kind_check`, `test_tap_paths_cover_writers`; and a replay,
   `autogo_replay`, of the decision over the 75 changes he tapped since Dec 1, its result in the pull
   request: how many would have gone alone, each one read for a wrong yes.
3. **Rollback** (`keeper/`, `harness/`, `link/ship-pass.ts`): Harness's `/health` and probe, Harness on
   the watch list, the pass that survives the link's restart, kind `auto` in Keeper. Tests:
   `harness_install_registered`, `pass_resumes_after_restart`, `chat_down_rule_auto_only`; drills on the
   device: `drill_harness_rolls_back`, `drill_cain_rolls_back`.
4. **The line and the limits** (`link/core.ts`, Cain's `CLAUDE.md`, `RELEASING.md`): the daily line, the
   rollback notice, the switch, the App hold. Tests: `daily_line_from_log_only`,
   `rollback_said_same_day`, `rollback_turns_app_auto_off`; and one first use from empty: a no-op
   Harness patch through the whole path on the device, real review service and real Keeper together.

## 7. What this exposes, in plain words

A change can now reach your Pi without you seeing it first, on the word of two outside reviewers who
read the real code and a green test run. If both miss a fault, it runs until the 15 minute check
catches it or you notice; a fault that shows later than that is still rolled back by hand, and a
rollback loses the few minutes of data the App wrote in between. Anything that could mail or message
people, spend money, delete your data or touch someone else's calendar, and anything that changes
these rules themselves, still waits for your tap.

## Open questions

1. Both outside reviewers must answer for an auto-go (one down means a card). Right, or is one enough?
2. Cain's own rules file is not on the always-tap list; the reviewers' four answers judge it. Add it?
3. Should a Cain auto-install roll back when chat drops for most of the watch (section 3)? Today a
   chat outage never rolls Cain back.
4. Five a day, over it a card. Right number?
5. Is Keeper armed on the device today, and can the two drills run without him at the device?
6. A clean automatic rollback: keep Keeper's phone page, or only the same-day line?
