# Design: clean reviews install themselves

Dec 19, 2026. One document, no code; third and last version, after two security review rounds (their
findings are closed in sections 1 to 3 and 5). The owner's decision that day ("Yes,
auto-install"): a change whose review ends with nothing serious installs itself without his Ship tap,
rolls back on its own on a failed health check, and he gets one line a day listing what installed. A
tap stays only where a change can send something outward, spend money, delete his data, or touch
another person's calendar. Evidence: his Ship tap was yes 75 of 75 times since Dec 1, about 99 taps in
30 days. Nothing else is loosened. The work ships on one last Ship tap.

## 0. What holds today (read from the code)

- `main` moves only when the link pushes it with its deploy key (`link/merge.ts` `land`), on his tap.
  The Ship run starts only with a token the link signed on that tap (`ship-token.ts`; key in
  `link/shipkey.ts`), checked by `hooks/remote-trigger.ts` and `link/ship-pass.ts`.
- GitHub never sees that token: no workflow checks it (the comment in `ship-token.ts` saying so is
  stale), and the rulesets know only the link's deploy key. So "Cain alone cannot ship" rests on two
  things on the Pi: the link's decision, and the split between root's files and Cain's user. Anything
  that weakens that split weakens the gate.
- The review service (`review/runner.ts`, root's) publishes one line per review to
  `/data/trust/reviewed.json`. But Cain's session writes the brief's topic, question and body, pastes
  the diff, lists the fixes a later round checks, and (since Cain 0.19.5) sorts the findings himself.
  Fine while his tap is the go; none of it may count without it.
- Keeper can roll an install back (`keeper/DOCS.md`), but no install uses it today: `KEEPER_WATCHES` in
  `link/ship-pass.ts` is empty. Harness has no health address or probe.

## 1. What replaces his tap: the link's auto-go

One command as today (`keeper.sh ship`); the link decides, in a new `link/autogo.ts`, between a normal
Ship card and an auto-go: a token of a new kind, `auto`, signed with the same Ship key, naming the
pull request, head and review. The hook, the Ship pass and Keeper accept `auto` by name. `land` and the
rulesets do not change.

The link signs only when all of this is true, each decided by something Cain's session cannot write:

| Condition | Who decides |
| --- | --- |
| A clean auto review of this exact head | The review service's `auto` block in `/data/trust/reviewed.json` (root's) |
| Checks passed on this head | The link, from GitHub (`merge.ts` `headChecks`, the Windows gate) |
| No tapped class (section 2) | The seats' answers in that block, and the installed link's own path rule against its own fetch |
| Rollback ready (section 3) | Keeper's armed read and its acceptance in the Ship pass |
| Not stopped, not paused, App not held, under the cap (section 5) | The link's own state |

All five are read again right before the push; a change in any ends it as a normal card.

**An auto review** is a mode of the review service, not a brief of Cain's:

- The seats get only the runner's own diff (fetched and made by the runner, whole), the runner's kept
  earlier findings, and a fixed prompt, as `review/cut.ts` already does. Cain's topic, question, body
  and fix list never reach them. Test `cain_text_never_reaches_auto_seat`.
- Every round reviews its whole round diff, not a list of fixes. Rounds join end to end from `main`
  to this head (or to a head the existing `onlyMain` check accepts).
- Clean means: both outside seats (OpenAI and Gemini) answered themselves in every round (the owner
  decided: one down means a card), no stand-in, no reject; nothing of any diff left out or hidden; the
  last round has no finding marked serious (unmarked counts as serious) and was sent every earlier
  serious finding whole.
- Asking again doesn't help. The runner records each reviewed diff's content id (`git patch-id`, the
  head's tree) and the files it touched. No auto-go while any review in 30 days, of the same content
  or of a diff touching any of the same files, on any pull request, holds a serious mark that this
  chain's last round wasn't sent. It only ever produces a card. The three-round cap stays.

Cain's sort can still hold a change; it can never clear a seat's serious mark for an auto-go. Every
auto-go is written to `/data/link/autogo.jsonl` before the push, or nothing lands.

## 2. The tapped classes

No word lists. Two layers; either one sends the change to a normal Ship card.

**The reviewers answer five fixed questions**, each `no`, `yes` or `unsure` with a line of why. Does
this change add or alter a path that: (a) sends anything outward, to any person or any new recipient,
host or service; (b) spends money or adds a paid call; (c) deletes or overwrites his data without a
way back; (d) writes to a calendar that isn't his own; (e) changes the format or content of anything
kept outside this App's own data, or that the older version cannot read (calendar event marks, the
record, `/share`, anything two Apps both read, a migration)? Any `yes`, `unsure` or missing answer,
from either seat, in any round of the chain, taps.

**A path rule always taps** (`link/tap-paths.ts`, checked with git on `main` to head, both ends of a
rename). It is inverted for all three Apps: everything under `cain/`, `keeper/` and `harness/` taps
unless it is on a fixed allow-list written in the installed `tap-paths.ts`, never computed from the
pull request. What that keeps on his tap, by name:

- Cain: the boundary between root and Cain's user (the run script, `c1/`, `as-cain`, `owned.ts`,
  `pinned.ts`, `capfiles.ts`, `review.sh`, `keeper.sh`, `probe/`, nginx, `owner-gate.sh`, `build.yaml`,
  `tools/`), the link, the hooks, the review service, the gate, `ship-token.ts`, `reviewed.ts`,
  `stop.ts`, `settings.json`, Cain's `CLAUDE.md`. All of `keeper/`.
- Harness: `harness/rootfs/` (its run script), whatever serves `/health` and the probe, `watch.py`,
  `vault.py` (keys), `handover.py` and `callbacks.py` (where his taps arrive), `engines.py` and every
  model, network, send, calendar-write and migration module (`net.py`, `imip.py`, `outbox.py`,
  `google_cal.py`, `caldav.py`, `sync_write.py`, `family_*.py`, `discord_*.py`, `drive.py`,
  `cain_relay.py`, `setup_web.py`, `migrate.py`, `schema.py`).
- Outside the Apps: `.github/`, `.claude/`, the root `CLAUDE.md`, `RELEASING.md`, `repository.yaml`,
  `.gitattributes`, `.gitmodules`, dependency manifests and lock files, this document, `tap-paths.ts`
  and its tests; any `config.yaml` or `Dockerfile` line other than the version step.

The allow-list holds tests (not this rule's own), CHANGELOGs, the version step, and logic files. A
file may be on it only while a test proves, following imports all the way: in Cain, that no root-run
entry point (the link, the runner, the probe, the run script) reaches it; in Harness, that it reaches
no boundary file above and uses no `urllib`, `smtplib`, `socket`, `http.client`, `subprocess` or
dynamic import (`test_tap_paths_cover_writers`, one row per boundary file). Plainly: most of Cain's
code and Harness's edges still ask for his tap; what goes alone is logic, tests, docs and site source.

**The health check can't be softened alone.** Harness's probe is bound to Keeper's armed record by its
hash, as Cain's is (`PROBE_FILES` in `link/ship-pass.ts`): a change to it disarms Keeper for Harness
and falls to a card until the drill is run again.

## 3. Health check and rollback, App by App

Rule: an App auto-installs only after its automatic rollback has rolled back for real on the device in
a drill. Harness is built first (the owner decided); Cain's half follows. Keeper stays armed only while
its 14-day phone test is current: if it lapses, auto-install falls to cards, so Cain reminds him in
the morning message before it is due, not after.

| App | Today | Missing | Failed means |
| --- | --- | --- | --- |
| Harness | Backup, update; rollback by hand | Keeper's watch; `/health`; a probe | Keeper's rules: state error, not started twice, liveness failing three times, probe FAIL, no PASS at 15 minutes |
| Cain | Same (Keeper's cold backup restarted the link that waited) | A Ship pass kept on disk and resumed after the link restarts | The same rules. A chat outage never rolls Cain back, as today (the owner decided) |
| Keeper | Backup, update; never watched | Nothing proposed | Always his tap |
| Site | Uploaded by hand from `main` | Nothing proposed | Out of scope: the upload stays his separate yes |

**What a restore cannot undo.** A restore puts back one App's own data and nothing else. Question (e)
and the path rule keep changes that write elsewhere on his tap; a change that installs nothing has no
rollback at all, which is why the files that steer sessions are on the path rule. The rollback notice
says what was not put back.

**A restore of Cain erases the link's own state** made after the backup: his Stop, the pause, the cap
count, the App hold, `autogo.jsonl`, spent tokens. So: the link mirrors every Stop and Turn back on to
Keeper as it happens (a failed write is retried; while one is unconfirmed, a restore starts stopped),
and Keeper keeps every auto install it accepted. After any restore of Cain (the link asks Keeper at
start), the link starts paused with the day's cap counted as used, takes Stop from Keeper's copy (no
answer means stopped), rebuilds the hold and the log from Keeper's record, and only his tap resumes.
The link also notices its own state rewound some other way (a full Home Assistant restore: its newest
log entry is older than Keeper's newest record, or than `main`'s newest auto landing) and starts paused.

**After a rollback `main` still holds the bad version**, and Home Assistant offers it again. The App
is held: no auto-go for it, the fix included, until a tapped install passes. The same head never goes
alone again. Cain at once builds the revert (the old code under a higher version) and shows its Ship
card, so the offer is replaced. The Ship run already refuses when the App's own auto-update is on; an
install made from Home Assistant's page is seen by Keeper as unregistered and paged.

## 4. The one daily line

The link writes it, from `autogo.jsonl` only, as the last line of his morning message: "Went in by
themselves yesterday: Harness 0.28.9 (a Family copy follows a move); a site source change." The words
in brackets are Cain's one line, through the same gate as a Ship card's. Nothing went in, no line.

A rollback is said the same day, at once, by the link, and again on the next morning's line:

- rolled back: "Harness 0.28.9 failed its check and was put back to 0.28.8. Not put back: anything it
  changed outside its own data. The next Harness change will ask for your tap."
- gave up or unresolved: "Harness 0.28.9 failed its check and putting it back did not finish. Harness
  may be down. Cain is on it." Keeper's phone page stays for these two, as today.

## 5. Limits, the switch, and failing closed

- **Five auto-goes a day** (his time zone; the owner decided), counting every one, installs or not; **one at a time**, the
  next after the last one's 15 minutes. Over the cap: a normal Ship card, not a queue.
- **Pause** sits on the daily line and every rollback notice. Anyone can pause; only his tap resumes.
  Stop covers auto-go as it covers everything.
- **Fail closed.** No `auto` block, an unreadable record, GitHub or Keeper not answering, Keeper not
  armed, a log that can't be written, any answer in an unexpected shape: a normal Ship card with one
  added line, "Shown for your tap because <plain reason>".

## 6. Migration and tests

Seven stacked pull requests, each sized for one outside review, one install card, one tap. Auto-go
starts off for every App and turns on per App from Keeper's own drill record.

1. **The auto review** (`review/`, `reviewed.ts`). Tests: `cain_text_never_reaches_auto_seat`,
   `runner_fetched_diff_only`, `round_reviews_whole_diff`, `partial_diff_never_clean`,
   `stand_in_never_clean`, `one_seat_down_cards`, `unmarked_finding_is_serious`,
   `any_round_class_answer_taps`, `rounds_join_end_to_end`, `same_content_new_pull_request_refused`,
   `same_files_unsent_serious_cards`.
2. **The decision** (`link/autogo.ts`, `link/tap-paths.ts`, kind `auto`). Tests:
   `entry_without_auto_block_cards`, `head_moved_cards`, `checks_red_or_unread_card`,
   `off_allow_list_cards` (a row per App), `named_path_cards` (a row per boundary file),
   `allow_list_is_installed_copy`, `root_entry_point_reaches_file_fails`,
   `rename_into_tap_path_cards`, `rechecked_before_push`, `stopped_never_auto`,
   `cap_counts_every_auto_go`, `resume_needs_his_tap`, `test_tap_paths_cover_writers`.
3. **The replay** (a tool and its result, no shipped code): `autogo_replay` over the 75 changes he
   tapped since Dec 1: how many would have gone alone, each read for a wrong yes.
4. **Harness under Keeper, and the Stop mirror** (`harness/`, `link/ship-pass.ts`, `link/core.ts`):
   `/health`, the probe and its hash binding, the watch, the mirror and the rewound-state check. Tests:
   `harness_install_registered`, `probe_change_disarms`, `stop_survives_restore`,
   `mirror_unconfirmed_starts_stopped`, `rewound_state_starts_paused`; drill
   `drill_harness_rolls_back`.
5. **Keeper's side** (`keeper/`): kind `auto` and the record of auto installs. Tests:
   `keeper_accepts_auto_kind`, `restore_starts_paused`, `hold_rebuilt_from_keeper`.
6. **The line and the limits** (`link/core.ts`, Cain's `CLAUDE.md`, `RELEASING.md`). Tests:
   `daily_line_from_log_only`, `rollback_said_same_day`, `gave_up_has_own_text`,
   `rollback_holds_app`, `phone_test_reminder_before_lapse`; and one first use from empty: a no-op
   Harness logic patch through the whole path on the device, real review service and real Keeper.
7. **Cain's pass survives a restart** (`link/ship-pass.ts`), after Harness is live. Tests:
   `pass_resumes_after_restart`; drill `drill_cain_rolls_back`.

## 7. What this exposes, in plain words

A change can reach your Pi without you seeing it first, on the word of two outside reviewers who read
the real code and a green test run. Text inside the code can itself try to talk the reviewers round;
the path rule and the five questions are the backstop, not a proof. If both reviewers miss a fault, it runs until the 15
minute check catches it or you notice; a later fault is rolled back by hand, a rollback loses the few
minutes the App wrote in between, and it cannot undo what the change did outside that App. Anything
that could send outward, spend money, delete your data or touch someone else's calendar, and anything
near these rules, still waits for your tap.

## Decided, not open

Both outside reviewers in every round, one down means a card. Harness first. Five auto-goes a day,
counting every one. A chat outage never rolls Cain back.

## Still open

1. Is Keeper armed on the device today, and can the drills run without him at the device? Read at
   build time; it changes no rule here.
