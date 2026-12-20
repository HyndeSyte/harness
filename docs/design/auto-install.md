# Design: clean reviews install themselves

Dec 20, 2026. One document, no code; fourth version. Three review rounds found that the wide design
could not be closed cheaply, so this one cuts scope instead of adding machinery.

The owner's decision (Dec 19, "Yes, auto-install"): a change whose review ends with nothing serious
installs itself without his Ship tap, rolls back on its own on a failed health check, and he gets one
line a day listing what installed. A tap stays where a change can send something outward, spend money,
delete his data, or touch another person's calendar. Evidence: his Ship tap was yes 75 of 75 times
since Dec 1, about 99 taps in 30 days. The work ships on one last Ship tap.

**What goes alone at first, and nothing else:** Harness logic files that sit upstream of no protected
action, Harness tests, and documents. Cain, Keeper, the site and everything not on an explicit
allow-list keep his tap. That is narrower than the decision on purpose. Part 3 below measures how many
of his 75 taps this would have saved before the rest is built; widening is a later, tapped change.

## 0. What holds today (read from the code)

- `main` moves only when the link pushes it with its deploy key (`link/merge.ts` `land`), on his tap.
  The Ship run starts only with a token the link signed on that tap (`ship-token.ts`,
  `link/shipkey.ts`), checked by `hooks/remote-trigger.ts` and `link/ship-pass.ts`.
- GitHub never sees that token (the comment in `ship-token.ts` saying so is stale); the rulesets know
  only the link's deploy key. So "Cain alone cannot ship" rests on the link's decision and on the split
  between root's files and Cain's user on the Pi.
- The review service (`review/runner.ts`, root's) publishes one line per review to
  `/data/trust/reviewed.json`. Cain's session writes the brief, pastes the diff and sorts the findings.
  Fine while his tap is the go; none of it may count without it.
- Keeper can roll an install back (`keeper/DOCS.md`), but no install uses it today (`KEEPER_WATCHES`
  in `link/ship-pass.ts` is empty). Harness has no health address or probe.

## 1. What replaces his tap: the link's auto-go

One command as today (`keeper.sh ship`); the link decides, in a new `link/autogo.ts`, between a normal
Ship card and an auto-go. For a Harness install the auto-go is a token of a new kind, `auto`, signed
with the same Ship key, naming the pull request, head, version, build id and review; the hook, the Ship pass and
Keeper accept it by name. A change that installs nothing needs no token: the link lands it. `land` and
the rulesets do not change.

The link goes alone only when all of this is true, each decided by something Cain's session cannot
write, and all of it read again right before the push:

| Condition | Who decides |
| --- | --- |
| A clean auto review of exactly this head | The review service's `auto` block in `/data/trust/reviewed.json` (root's) |
| Checks passed on this head | The link, from GitHub (`merge.ts` `headChecks`, the Windows gate) |
| Every changed path is on the allow-list (section 2) | The installed link's own list, against its own fetch |
| No tapped class (section 2) | The seats' answers in the `auto` block |
| At most one App, Harness, and Keeper armed for it (section 3) | The link's path map; Keeper's armed read and acceptance |
| Not stopped, not paused, Harness not held, under the cap (section 5) | Keeper's copy and the link's, both |

**An auto review** is a mode of the review service, not a brief of Cain's:

- The seats get only the runner's own diff (fetched and made by the runner, whole), the runner's kept
  earlier findings, and a fixed prompt, as `review/cut.ts` already does. Cain's words never reach them.
- Every round's seats see the whole change, `main` to head, and answer for all of it. No round sees
  only its own part.
- The reviewed head is the pull request's head, exactly. A head that merges `main` after the review
  is a new head: it gets a new round if one of the three is left, otherwise a card. (Each landing moves
  `main`, so changes reviewed side by side will often fall to a card. Accepted.)
- Clean: both outside seats (OpenAI and Gemini) answered themselves in every round (one down means a
  card), no stand-in, no reject; nothing left out or hidden; the last round has no finding marked
  serious (unmarked counts as serious) and was sent every earlier serious finding whole.
- Asking again doesn't help. The runner records each reviewed diff's content id and the code files it
  touched (release bookkeeping, the version step and CHANGELOG, doesn't count). No auto-go while any
  review in 30 days of the same content, or touching any of the same code files, on any pull request,
  holds a serious mark this chain's last round wasn't sent. It only ever produces a card.

Cain's sort can still hold a change; it can never clear a seat's serious mark for an auto-go.

## 2. The tapped classes

Two layers; either one sends the change to a normal Ship card.

**The path rule: the whole repository taps unless a path is on the allow-list.** The list is fixed text
in the installed `link/tap-paths.ts`, never computed from the pull request; both ends of a rename are
checked; a new or unknown path anywhere taps. On it:

- named Harness logic files under `harness/app/harness/`;
- `harness/tests/` (except the tests of this rule) and `harness/CHANGELOG.md`;
- the one version line of `harness/config.yaml` and the one version label of `harness/Dockerfile`;
- `docs/`, except this document.

Nothing in `cain/`, `keeper/`, `surface/`, `.github/`, `.claude/` or the repository's root is on it.
The `pr` check already refuses a change to an App's shipped files without its version step, so allowed
code cannot land unversioned and sit in `main` uninstalled.

**A Harness logic file may be on the list only while one test proves three things about it**
(`test_allow_list_is_pure`, a required check, itself on his tap):

1. *What it may import is itself a list*: named pure standard modules (dates, text, json, typing,
   dataclasses and the like) and other allow-listed files. Anything else fails: every network, mail,
   process, file, database and third-party module, without having to be named.
2. It uses no `eval`, `exec`, `compile`, `__import__`, `importlib`, attribute lookup on a module, or
   `open`.
3. *It is upstream of no protected action*: no module that sends to other people, writes a calendar,
   deletes, migrates, holds keys, takes his taps, calls a model or serves `/health` or the probe
   imports it, directly or through others. So logic that picks a recipient, a calendar target or what
   to delete is on his tap, whatever it looks like.

What is left is honest and small: wording, rendering and parsing that only shapes what he is shown.

**The reviewers answer five fixed questions**, each `no`, `yes` or `unsure`: does this change add or
alter a path that (a) sends anything outward, to any person or new recipient, host or service; (b)
spends money or adds a paid call; (c) deletes or overwrites his data without a way back; (d) writes to
a calendar that isn't his own; (e) changes the format or content of anything kept outside Harness's
own data, or that the older version cannot read? Any `yes`, `unsure` or missing answer, from either
seat, in any round, taps.

## 3. Health check and rollback

| App | Auto-installs? | Rollback |
| --- | --- | --- |
| Harness | Yes, once Keeper watches it and a drill has rolled it back for real on the device | Keeper, below |
| Cain | No: always his tap | As today, by hand from Home Assistant's backup |
| Keeper | No: always his tap | As today |
| Site | No: the upload stays his separate yes | None |

An auto-go touches Harness alone or no App. A change touching two Apps, or Cain or Keeper at all, taps.

**A pass must name the build.** Harness's `/health` and probe report its version and build id
(`buildid.py`, a hash of the App's shipped files). The link computes the same id from the head and
puts it in the auto token. Keeper counts a PASS only when both equal what the token names; the old version still answering proves nothing
(`probe_pass_on_old_build_fails`). The probe is bound to Keeper's armed record by hash (`PROBE_FILES`
in `link/ship-pass.ts`): changing it disarms Keeper for Harness until the drill is run again.

**Failed** means Keeper's existing rules: state error, not started twice, liveness failing three
times, probe FAIL, or no PASS for that build at 15 minutes.

**A rollback is automatic only when it loses nothing of his.** A restore puts Harness's data back to
the backup, so anything he did since would be gone. `/health` reports the time of the last owner
action or durable write from Harness's ledger. Keeper reads it from the old version just before the
install and from the new one on every poll. It restores by itself only when every reading is older
than its backup and no poll is missing while the App was started. Otherwise it does not restore:
Harness is held, and he gets one card through Cain, "Harness 0.28.9 failed its check. Put it back to
0.28.8? That would lose what was done since <time>." with Put back and Leave it. Keeper's phone page
goes with it.

**State a restore can't erase.** Keeper never restores Cain in this design, but he can, by hand. So
the auto state does not live in Cain's data: the pause, the hold, the day's count and the spent auto
tokens are Keeper's, and the link asks Keeper before every auto-go and again before the push; no
answer means a card. Stop: the link writes each Stop to Keeper before it tells him "stopped", and
retries until confirmed; an auto-go needs both copies to say running. The link sends Keeper a rising
number each minute; at start, a stored number below Keeper's means the link was rewound, and it starts
stopped and paused. If Keeper doesn't answer, if both were rewound together (the link's last-seen time
is more than ten minutes old), or if `main` holds a commit the link has no record of, auto-go starts
paused and only his tap resumes it. Tapped Ship tokens are as today.

**After a rollback `main` still holds the bad version**, and Home Assistant offers it again. Harness
is held until a tapped install passes; the same head never goes alone again; Cain at once builds the
revert under a higher version and shows its Ship card. The Ship run refuses when the App's own
auto-update is on; an install from Home Assistant's page is seen by Keeper as unregistered and paged.

Keeper stays armed only while its 14-day phone test is current. If it lapses, everything falls to
cards, so Cain reminds him in the morning message before it is due.

## 4. The one daily line

The link keeps `/data/link/autogo.jsonl`: an entry when it starts an auto-go (counted toward the cap)
and a closing entry: landed, installed, push failed, rolled back, held. The daily line is built only
from landed and installed entries, as the last line of his morning message: "Went in by themselves
yesterday: Harness 0.28.9 (first line of its CHANGELOG entry, 3 files); 1 document." The words come
from the reviewed diff's CHANGELOG entry and the runner's file count, not from Cain. Nothing went in,
no line. A push that failed is said as that.

A rollback is said the same day, at once, by the link, and again the next morning: "Harness 0.28.9
failed its check and was put back to 0.28.8. Nothing of yours was lost. The next Harness change will
ask for your tap." The card above replaces it when something would be lost; gave up or unresolved
says "putting it back did not finish, Harness may be down", with Keeper's phone page.

## 5. Limits, the switch, and failing closed

- **Five auto-goes a day** (his time zone), counting every one; **one at a time**, the next after the
  last one's 15 minutes. Over the cap: a normal Ship card.
- **Pause** sits on the daily line and every rollback notice. Anyone can pause; only his tap resumes.
  Stop covers auto-go as it covers everything.
- **Fail closed.** No `auto` block, an unreadable record, GitHub or Keeper not answering, Keeper not
  armed, a log that can't be written, any answer in an unexpected shape: a normal Ship card with one
  added line, "Shown for your tap because <plain reason>".

## 6. Migration and tests

Six stacked pull requests, each sized for one outside review, one install card, one tap. Auto-go
starts off and turns on from Keeper's own drill record.

1. **The auto review** (`review/`, `reviewed.ts`). Tests: `cain_text_never_reaches_auto_seat`,
   `runner_fetched_diff_only`, `every_round_sees_main_to_head`, `merge_after_review_is_new_head`,
   `partial_diff_never_clean`, `stand_in_never_clean`, `one_seat_down_cards`,
   `unmarked_finding_is_serious`, `any_round_class_answer_taps`,
   `same_content_new_pull_request_refused`, `same_code_files_unsent_serious_cards`,
   `bookkeeping_files_dont_count`.
2. **The decision** (`link/autogo.ts`, `link/tap-paths.ts`, kind `auto`). Tests:
   `entry_without_auto_block_cards`, `head_moved_cards`, `checks_red_or_unread_card`,
   `unknown_root_path_cards`, `cain_keeper_surface_always_card`, `two_apps_card`,
   `rename_into_or_out_of_list_cards`, `allow_list_is_installed_copy`, `test_allow_list_is_pure`
   (unlisted import fails; `os.system`, `asyncio`, `ssl`, `open` fail; a file a sender or calendar
   writer imports fails), `rechecked_before_push`, `stopped_never_auto`, `cap_counts_every_auto_go`,
   `resume_needs_his_tap`.
3. **The replay** (a tool and its result, no shipped code): `autogo_replay` over the 75 changes he
   tapped since Dec 1: how many would have gone alone, each read for a wrong yes. If it is few, stop
   here and bring him the number.
4. **Harness under Keeper** (`harness/`, `link/ship-pass.ts`): `/health` with version, build id and
   last write, the probe and its hash binding, the watch. Tests: `harness_install_registered`,
   `probe_pass_on_old_build_fails`, `probe_change_disarms`; drill `drill_harness_rolls_back`.
5. **Keeper's side** (`keeper/`, `link/core.ts`): kind `auto`, the auto state, the Stop copy, the
   no-loss rule. Tests: `keeper_accepts_auto_kind`, `auto_token_replay_after_restore_refused`,
   `stop_unconfirmed_then_restore_stays_stopped`, `rewound_link_starts_stopped`,
   `both_rewound_starts_paused`, `write_since_backup_cards_not_restores`,
   `missing_poll_cards_not_restores`.
6. **The line and the limits** (`link/core.ts`, Cain's `CLAUDE.md`, `RELEASING.md`). Tests:
   `daily_line_only_from_closed_entries`, `daily_words_from_changelog_not_cain`,
   `rollback_said_same_day`, `rollback_holds_harness`, `phone_test_reminder_before_lapse`; and one
   first use from empty: a wording-only Harness patch through the whole path on the device, real
   review service and real Keeper together.

## 7. What this exposes, in plain words

A small kind of change, wording and display logic in Harness, tests and documents, can reach your Pi
without you seeing it first, on the word of two outside reviewers who read the real code and a green
test run. Text inside the code can itself try to talk the reviewers round; the allow-list is the
backstop, and it is why the kind is small. If both reviewers miss a fault, it runs until the 15 minute
check catches it or you notice; a later fault is put back by hand. Everything in Cain, Keeper and the
site, anything that could send outward, spend money, delete your data or touch someone else's
calendar, and anything near these rules, still waits for your tap.

## Decided, not open

Both outside reviewers in every round, one down means a card. Harness first. Five auto-goes a day,
counting every one. A chat outage never rolls Cain back (Cain is not auto-installed here at all).

## Still open

1. Is Keeper armed on the device today, and can the drill run without him there? Read at build time.
2. The replay's number (part 3) decides whether parts 4 to 6 are worth building as scoped.
