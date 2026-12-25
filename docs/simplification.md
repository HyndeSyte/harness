# Simplification pass, part 1: what each part costs and earns

Measured on Dec 1, 2026 at `main` 74b0851. This is a list and a set of decisions. It changes no
code. Each cut or change below ships later as its own small pull request.

The owner's rule: measurement decides, both ways. Nothing stays just because it exists, and
nothing is replaced just because the replacement is newer. Three limits apply here:

- A cut never takes away something Dane gets today and hasn't given up. A part that looks worth
  cutting but gives him something he can see is marked "change", with a simpler way to give him the
  same thing.
- Safety checks (secret scans, privacy filters, approval gates and permission lists) are never cut.
  At most they are marked "change", with the simpler form named.
- Where a decision depends on something only the Pi or Dane knows, the row says so.

## How each count was made

The 30-day window is 2026-11-01T12:00Z to 2026-12-01, which holds 535 commits on `main` (merges
left out). Every tracked file is assigned to exactly one part, and none is left over. The full path
list for each part is in the rows below.

- **Lines of code** count every line, blank lines and comments included, in the part's tracked
  files. Data files (`.dat`, `.lock`, `.png`, `.txt` word lists) are counted separately as "data":
  ```
  git ls-files -- <part paths> | grep -vE '\.(dat|lock|png|txt)$' | xargs cat | wc -l
  ```
- **Lines of tests** use the same command over the part's test files. For Cain, each test file was
  assigned by the source files it imports. For Harness, by the module it tests.
- **Commits that changed its files** (code or tests):
  ```
  git log origin/main --no-merges --since=2026-11-01T12:00:00Z --format=%H -- <part paths> <test paths>
  ```
- **Commits that name it** (subject line only):
  ```
  git log origin/main --no-merges --since=2026-11-01T12:00:00Z --format='%H %s' | grep -iE '<part words>'
  ```
  The two lists are joined and duplicates removed (`sort -u`). Matching on names is rough: a word
  like "card" also catches commits about other cards. So the "files" number is the firm one, and the
  table shows both as `files / joined`.
- **CI runs and minutes**:
  ```
  gh api 'repos/HyndeSyte/harness/actions/workflows/<file>/runs?per_page=1&created=>=2026-11-01' --jq .total_count
  gh api repos/HyndeSyte/harness/actions/runs/<id>/jobs
  ```
  Job minutes are the median over the 40 newest `tests` runs since Nov 24 (`completed_at - started_at`).
- **Runtime** (processes, loops, intervals, model calls) is read from the code, with file and line.
  None of it is measured on the Pi, since this session can't reach it.

## Totals

| | Code | Tests | Data |
|---|---|---|---|
| All parts | 102,503 | 105,512 | 41,976 |

CI runs from Nov 1 to Dec 1: `tests` 1,570, `pr` 1,235, `surface` 836, `secrets-main` 9.

One `tests` run takes about 72 runner-minutes, which is the sum of the job medians: `pcjobs-windows`
30.8 (Windows), `bun` 20.8, `image-arm64` 11.2, `pytest` 8.6, and the other jobs under a minute each.

Commits whose subject says "round" or "review fix": 86 of 535.

## The parts

In every table, "Commits" is `files / joined` as defined above.

### Cain (cain/)

| Part | What it does for Dane | Code / tests (files) | Commits | Runtime | What it earns | Overlap | Decision |
|---|---|---|---|---|---|---|---|
| Session supervisor (`rootfs/etc/services.d/cain/run`, `finish`) | Keeps Cain's Claude Code session running and starts every background service. | 1,175 (2) / 2,548 (9) | 87 / 87 | 1 foreground loop every 10 s (`run:935-1075`). Starts 12 background loops (Scheduled jobs, below). Restart backoff 10 s to 600 s. Self-restart through the Supervisor. | Cain answers in Discord, and alarms fire when he can't. | Its channel watchdog does work also done by `probe/`, `watch.sh`, `unstick.sh` and the Keeper. Its fail ping in `finish` overlaps the security and probe heartbeats. | **Change.** Remove the old-mode branches, which have been dormant since the Nov 19 switch to his own user (`run:100-115,177-219,227-240,267-274,328-341,504-514,966-994`). Remove the drill-only diagnostics (`run:123-150,298-326,475-483,947-952`). The numbers: the most-changed runtime file after `CLAUDE.md`, with roughly a third of its lines on paths that no longer run. |
| Panel (`services.d/terminal`, `nginx.conf`, `index.html`, `terminal-attach.sh`) | The Cain page in Home Assistant: live terminal, sign-in button, typing box. | 229 (5) / 0 | 20 / 26 | nginx and ttyd. The page polls every 2 s while open. | Dane signs Cain in and types to him from it. | nginx `/health` and `/ready` duplicate the link's own `/health`. `/ready` exists only for the Keeper. | **Keep.** Small and visible. Drop the `old)` branch of `terminal-attach.sh` with the old-mode change, and `/ready` with the Keeper change. |
| Instructions and permissions (`opt/cain/CLAUDE.md`, `settings.json`, `pinned.ts`) | Cain's working manual and his managed permission list. | 1,222 (3) / 232 (1) | 118 / 118 | Read at each session start. 1 live hook (RemoteTrigger) and the status line. | Everything Cain does. | `legacy/CLAUDE.md` repeats most of it. | **Change** `CLAUDE.md` only: move round-by-round history out, so Cain reads the current rules and not how they got there. The most-changed file in the App (118 commits). `settings.json` stays exactly as it is (a permission list). |
| Old session files (`opt/cain/legacy/`) | Cain's pre-0.12 manual and settings, pinned for the old root mode. | 689 (2) / 0 | 3 / 5 | Used only by `c1/lock.sh old`, which runs only on a wiped `/data`. | None found since Nov 19. | Duplicates `CLAUDE.md` and `settings.json`. | **Change** (it holds a permission list). Retire it together with the old mode. A wiped `/data` then starts straight in his own user, and the live permission list stays `settings.json`. |
| Own-user switch (`c1/`, `as-cain`, `owner-gate.sh`, `owned.ts`) | Runs Cain as his own user. Checks at each start that his files and keys are locked down. | 1,432 (13) / 1,654 (9), plus 3 fixtures | 46 / 57 | Lock, verify and check at each start. The check runs 5 times per session, then every 10 min while held. | The breach check and the panel lock (safety). | | **Change.** Keep `lock.sh run/managed/data/verify`, `check.sh/ts`, `as-cain`, `owner-gate.sh` and `owned.ts`. Cut what only made the switch: `cutover.sh` (306), `smoke.sh` and `smoke-server.ts`, `seed-loaded.sh`, the `fresh/switching` states, the journal tools, `tests/image/c1.sh`, `test_c1_transition.py` and its 0.23.0 fixtures. Nothing replaces them: the switch is done. |
| Link: cards, taps, HTTP, auth (`link/core,main,http,auth,publish,spawn,github`) | Every button and card Dane taps in Discord. Ship cards. The morning message with Stop. | 5,714 (8) / 3,817 (10) | 105 / 151 | 1 process, restarted 5 s after it exits. Discord gateway. Sweep every 60 s. Each Ship card's pull request is re-read every 5 min. Deploy-key check daily. Asks the Keeper every 60 s (`main.ts:358-376`). | All his taps. | | **Keep.** Remove the 60 s Keeper polling and the Keeper cards with the Keeper change. |
| Link: landing (`link/merge.ts`) | Lands a pull request on `main` on his Ship tap. | 1,051 (1) / 1,664 (2) | 25 / 26 | Runs per tap, for up to 2 h. | Ship. | `check_pr.py` and the ruleset also check that the branch is up to date. Each guards a different step. | **Keep** (approval gate). |
| Link: Ship gate for the Windows job (`link/shipgate.ts`, `keeper.sh ship-gate`) | Refuses a Ship card unless every Windows `pcjobs-windows` run on that head passed. It exists because that job isn't a required check. | 1,171 (1) / 1,760 (2) | 23 / 27 | On demand. `--watch` reads every 10 min for up to 2 h. | Nothing he sees. It only refuses. | Does the same job as a required check in the "Checks and history" ruleset. | **Change** (approval gate). Simpler form: Dane adds `pcjobs-windows` to the ruleset's required checks once (admin). Then `merge.ts` reads it like `pytest`, `bun` and `pr`, and the lock, generation, quarantine and recovery machinery goes, along with about 140 lines of `RELEASING.md` (lines 75-212). Twelve rounds of fixes in 30 days for a gate on a job that isn't required. |
| Link: Ship pass (`link/ship-pass.ts`, `shipkey.ts`, `ship-token.ts`) | Signs his Ship tap into a 2-hour token, and registers installs with the Keeper. | 705 (3) / 1,513 (4) | 19 / 24 | Polls the Keeper every 5 s for up to 5 min per App, but only for Apps in `KEEPER_WATCHES`, which is empty (`ship-pass.ts:72-76`). | The token is live. Registration does nothing. | | **Change** (approval gate). Keep the token. Remove Keeper registration and claims with the Keeper change. |
| Link: Keeper drills (`link/drill.ts`) | Arms a rollback drill of a Cain install. | 502 (1) / 583 (2) | 5 / 7 | Up to 90 s of retries at a start that has a drill mark. | None. Drills target Cain installs, which the Keeper hasn't watched since Cain 0.19.4. | Keeper drills. | **Cut.** Nothing is needed: it only drills a watch that watches nothing. |
| Link: model-use caps (`link/cap.ts`, `capfiles.ts`, `other-cap.ts`, `plan-usage.ts`, `statusline.ts`, and `guard.ts`) | Stops reviews and "other" cloud runs when plan use or spend is near the limit, and asks him before shipping past the review-round cap. | 785 (5) + 200 (`guard.ts`) / 1,640 (4) | 17 / 20 | No loop. Checked each review tick and each link sweep. | The "Hold it / Ship it with that risk" card. The "week N% used" line on the panel. | Four files decide overlapping limits. | **Change.** One usage check in one file, keeping the decision card and the same limits. |
| Link: keys, rotation, health gate, watch (`link/deploykey,rotation,health-gate,watch`) | Deploy key for landing. A one-time Healthchecks-key rotation card. `/ready` for the Keeper. The watch on Harness. | 367 (4) / 570 (3) | 11 / 24 | Watch every 60 s. `/ready` mark every 30 s. | "Calendar specialist down / back" notices. | `watch.ts` mirrors Harness `watch.py`. Each tells him about the other side, so both stay. | **Change.** Keep `deploykey.ts` and `watch.ts`. Cut `rotation.ts` (a one-time attestation for Keeper 0.1.9) and `health-gate.ts` with the Keeper change. |
| Discord broker (`discord/`) | The one path from Cain to the bot, with the gate on every send. | 1,184 (10) / 635 (4) | 21 / 31 | Broker restarted 2 s after it exits. Probe every 5 s, spool every 30 s. Upkeep sweep daily. | Every message Cain sends him. | | **Keep.** |
| Send gate and hooks (`gate/`, `hooks/discord-read,send,sent`) | Checks what a message to Dane may say: no em dash, no machine text, no record codes, links defanged. | 1,970 (11) / 1,939 (6) | 39 / 69 | No loop. Runs on every send. | Clean messages (privacy filter). | The gate runs at 4 entry points. The three `hooks/discord-*` are wired only in `legacy/settings.json`. | **Change** (privacy filter). One entry point, the broker's `gate-call`, with the hook wrappers reduced to the library parts the broker and spool import. The rules themselves are unchanged. |
| RemoteTrigger hook (`hooks/remote-trigger.ts`) | Lets a Build or Ship run start only on his Ship token, holds and budget. | 292 (1) / 136 (1) | 15 / 15 | 10 s budget per call. | Nothing runs without his tap (approval gate). | | **Keep.** Remove the claim-deadline checks with the Keeper change. |
| PC jobs (`pcjobs/`, `pcjobs.sh`, `docs/pc-worker`, `docs/pc-jobs.md`) | Read-only browser chores on Dane's PC, attended runs only. | 12,859 (14) / 10,821 (4); data 16,711 (Public Suffix List) | 66 / 66 | Pi queue loop polls every 2 s, with a GitHub round every 60 s. The worker runs on the PC (`worker.ts`, 7,346 lines). One Claude-in-Chrome session per job. CI: `pcjobs-windows` takes 30.8 min of every `tests` run. | PC notices and "Use it" taps. How often jobs run isn't visible from this repo (the queue is in `pc-jobs`). | Same git-queue design as `record/`. | **Change.** This is the largest part and the largest CI cost. Run `pcjobs-windows` only on pull requests that touch `pcjobs/` or the guard files, with `check_pr.py` and the link reading "not run, untouched" as a pass. That saves about 31 runner-minutes on most pull requests. Then count completed jobs in `pc-jobs` over 30 days. If there are none, ask Dane whether he gives it up. The guard (a permission list) stays. |
| Liveness probe (`probe/`) | Alarms when Cain stops hearing him. | 1,372 (4) / 1,602 (1) | 15 / 26 | Every 300 s. Hands Cain a fixed line every hour: up to 24 Cain turns a day. Heartbeat ping. | Stop, restart and unseen alarms. | The supervisor's watchdog, `watch.sh`, `unstick.sh`, the security heartbeat, the Keeper and `finish` all watch liveness. | **Change.** One liveness watcher: the probe absorbs `watch.sh` (106) and the channel watchdog's alarms, and sends the only outside heartbeat. Same alarms, fewer loops. |
| Record keeper (`record/`, `record.sh`) | The only writer of Dane's record repo: notes, holds, requests. | 1,418 (3) / 1,548 (6) | 9 / 35 | Polls every 2 s, with a GitHub round every 60 s. Nightly check at 02:30. | His notes always land. Laptop sessions coordinate through it. | | **Keep.** |
| Outside review (`review/`, `review.sh`, `reviewed.ts`) | Outside-model reviews, and the Reviewed line on Ship cards. | 2,710 (15) / 1,834 (3) | 36 / 42 | Tick every 15 s. Nightly seat check at 03:00 (up to 4 paid calls a day). | The Reviewed line, grant cards, spend lines. | | **Keep.** |
| Security watch (`security/`, `alert.sh`) | Outside heartbeat, key ages, spend jumps. | 484 (3) / 1,074 (3) | 8 / 11 | Pings every 5 min. | Check-in lines, and a page when the heartbeat stops. | The probe heartbeat, the `finish` fail ping and the Keeper's Healthchecks pings: up to 4 outside heartbeats. | **Change** (safety). Keep the key and spend lines. Send one heartbeat, from the probe (row above). |
| Store prices (`store/`) | Reads a shop's catalog price when Dane asks. | 698 (2) / 703 (9) | 3 / 12 | No loop. At most 30 reads per store per day. | A price in Cain's answer. | | **Keep.** Cheap and visible. |
| Shell upkeep (`checkin.sh`, `notice.sh`, `unstick.sh`, `watch.sh`, `typing.sh`, `prompt-state.sh`, `session.sh`, `stop.ts`, `handover.sh`, `signin-url.sh`) | Check-ins, alarms, clearing stuck screens, Stop. | 1,614 (10) / 451 (2) | 64 / 93 | `checkin.sh` every 5 s: 3 check-ins a day, plus a nudge every 15 min while cloud jobs are open (up to 96 a day). `notice.sh tick` every 10 min, plus a daily Home Assistant readback (1 Cain turn). `unstick.sh` and `watch.sh` every 10 s. | Morning update, alarms, Stop. | `watch.sh` and `unstick.sh` overlap the probe. | **Change.** Fold `watch.sh` into the probe (row above). Drop `notice.sh`'s `proven/hooked` switch states. Cut `handover.sh`, an alias "kept for older rules" that no current file calls. Keep the rest. |
| `keeper.sh` (Cain's command line) | Cain's commands to Harness and to the link. | 408 (1) / 591 (3) | 38 / 47 | No loop. | Everything Cain does through the link. | | **Keep.** Remove the `ship-gate` subcommands with the Ship gate change. |
| Laptop tools (`cain/tools/`, `docs/connector-check.md`) | Record tools and a pre-push guard for laptop sessions, the connector check, guard hashes. | 1,082 (11) / 476 (3) | 19 / 19 | Per push and per session. Not in the App. | Laptop sessions can't push a branch they don't hold (safety). | | **Keep.** |
| Cain docs (`DOCS.md`, `CHANGELOG.md`, `docs/self-restart-followup.md`) | What Dane reads in Home Assistant. | 1,958 (3) / 0 | 181 / 191 | | Reference. | Long "What 0.x does" history sections. | **Change** `DOCS.md`: describe the current state, and point to the CHANGELOG for history. The CHANGELOG stays as it is. |
| Cain image (`Dockerfile`, `build.yaml`, `config.yaml`, `SHIP_KEY_FINGERPRINT`) | Builds and configures the App. | 258 (5) / 0 | 94 / 106 | | The App. | | **Keep.** |

### Harness (harness/)

| Part | What it does for Dane | Code / tests (files) | Commits | Runtime | What it earns | Overlap | Decision |
|---|---|---|---|---|---|---|---|
| Core (`__main__`, `controller`, `runner`, `ledger`, `engines`, `schema`, `prompts`, `render`, `policy`, `config`, `buildid`, `integrity`, `effects`, `canonical`, `provenance`, `chat`) | Turns his calendar requests into receipts, cards and changes, kept in one ledger. | 8,967 (17) / 6,800 (15) | 222 / 224 | 1 main loop, ticking every 3 s (0.3 s when busy). A pool of 3 workers plus 1 for meaning. 1 Claude call per request handed over. Daily canary at 06:40 (1 Claude and 1 GPT call). | Every calendar answer. | `integrity` and `buildid` both hash the shipped code. | **Keep.** |
| Cards and rules (`approvals`, `choices`, `callbacks`, `commands`, `rules`) | Only his own tap on the exact card approves anything. `/stop`, `/status`, `/undo`. | 1,211 (5) / 1,277 (3) | 41 / 43 | Each tick. | Approval gate. | Cain's Stop. Both are visible on purpose. | **Keep.** |
| Chat path (`discord_api`, `discord_chat`, `discord_keeper`, `cain_relay`, `outbox`, `watch`) | Gets every card to him through Cain's link. Tells him when Cain is down. | 1,213 (6) / 4,091 (17) | 37 / 44 | Link health every 60 s. Outbox each tick. | Cards, and "Cain is down / back". | `watch.py` mirrors `link/watch.ts`, one for each direction. | **Keep.** Merge the 13 `test_outbox_round19..31.py` files into per-behaviour files (cut list item 2). |
| Handover (`handover.py`) | Takes the requests Cain hands over, and his taps. | 1,137 (1) / 16,347 (40) | 57 / 59 | HTTP server on port 8098. | Every request that goes through Cain. | | **Change** (tests only). Turn 40 files named for review rounds (`test_handover_round2..31*`, `test_records_only_round*`) into files named for the behaviour they check. Same assertions. 14 lines of test for every line of code. |
| Calendar reads and digest (`calendar_feed`, `ical`, `google_cal`, `inputs`, `digest`, `daily`) | Reads his Google calendars and writes the 07:00 digest. | 3,003 (6) / 2,269 (4) | 34 / 41 | Feed read every 30 min. Digest at 07:00, sent directly at 07:40 if Cain hasn't posted it. Input check every quarter hour. No model calls. | The morning digest and outage alerts. | Cain folds the digest into his morning message. | **Keep.** |
| Family calendar (`family`, `family_add`, `caldav`, `family_rules`) | Shows Family in the digest. Adds and undoes events on it when he asks. | 2,750 (4) / 5,145 (6) | 83 / 90 | Push listener on port 8100. Each tick. Hourly bake-in check. | Adds with receipt and Undo. | Family is read two ways: the push for the digest, CalDAV for writes. | **Keep.** |
| Family and Gmail (`family_copy`, `family_gmail`) | Copies his Gmail events to Family. Puts Busy blocks and school runs on Gmail. | 3,972 (2) / 4,723 (8) | 52 / 63 | After each feed read. At most 12 and 100 writes a day. No model calls. | Blocks and school runs (Dane's Nov 28 rule). | `meaning_live` replaces its title rules when on. | **Keep.** |
| Dates from mail (`mail_dates`, `ics_edit`) | Finds dates in his Gmail and puts them on his calendar or offers them for Family. | 2,014 (2) / 1,582 (7) | 27 / 29 | IMAP every 5 min. Up to 10 Claude calls per read, for new mail only. No daily call cap. It reads and calls the model whenever the Gmail password is set, even with `mail_dates` off (`mail_dates.py:753-764`). | Written dates with Undo, Add to Family cards. | | **Change.** With `mail_dates` off, make no model calls. Check first what the shadow run shows on the settings page, and keep that if Dane uses it. Spending on a mode that writes nothing is the cost. |
| Calendar changes (`calendar_change`) | Moves, adds or removes events when he asks, with a receipt and Undo. | 8,544 (1) / 2,087 (1) | 49 / 49 | Each tick. A "day came back" check every 30 min. A smoke test after each install. | Changes he asks for (`calendar_changes` option). | Shares Family writes with `family_add`. | **Keep.** The largest single module. Whether the option is on is a Pi fact. |
| Meaning (`meaning`, `meaning_live`) | Asks Claude what a Family event means for him, and blocks his Gmail when it ties him up. | 2,067 (2) / 4,374 (2) | 39 / 42 | Up to 60 calls a day, $3 a month cap. Questions daily from 07:00. Off by default. | Busy blocks and questions (live). Shadow shows nothing in chat. | Replaces `family_rules` and the `family_to_gmail`/`family_school` options when live. | **Keep**, until the Pi's options are read. If both `meaning_shadow` and `meaning_live` are off there, ask Dane whether he gives it up. |
| Work-hours mirror (`workmirror`, `mirror_shadow`) | Nothing now: "the work holds script does it" (`__main__.py:169`). | 839 (2) / 1,413 (4) | 2 / 2 | None. | None found. A dead `work_mirror` field remains on the settings page. | The external work holds script. | **Cut.** Move `read_days` into `calendar_feed`. Remove `MirrorConfig`, the vault field, the locked `work_mirror_copy` effect and the dead branches (`controller.py:462,3740`). Nothing replaces them. Retired in the CHANGELOG and changed twice in 30 days. |
| Drive times (`drive`, `drive_cards`, `places`) | Fits drive times around school runs and his appointments. Asks where unknown places are. | 1,247 (3) / 2,381 (7) | 18 / 25 | Within the Family-to-Gmail run. At most 10 map requests per read. | Drive blocks, "Where is X?" cards. Own-appointment drives are a dry run by default. | | **Keep.** |
| Settings page and keys (`setup_web`, `vault`, `net`, `scrub`, `ingress_filter`) | The settings page where keys are entered and kept out of logs. | 1,359 (5) / 372 (4) | 27 / 29 | Ingress server on port 8099. | Setup (safety). | `scrub` wraps `net`'s redaction list. | **Keep.** |
| Migrations (`migrate.py`) | Backs up the ledger before each new build, and restores it. | 3,054 (1) / 422 (5) | 26 / 33 | Heartbeat every 60 s. Install step on every new build. | Restore and backup cards. | | **Change.** Remove the one-off `handover_sweep` step (0.24.0) once the Pi is past 0.24.0, which `config.yaml` 0.24.6 suggests. Keep backup and restore. |
| Image and docs (`Dockerfile`, `config.yaml`, `rootfs/`, `DOCS.md`, `CHANGELOG.md`, `README.md`) | Builds the App. What Dane reads. | 2,495 (8) / 0 | 119 / 120 | | | | **Change** `DOCS.md` (1,630 lines): describe the current state. Keep the rest. |

### Keeper (keeper/)

> Update after the snapshot: Keeper 0.2.0 and 0.3.0 (Dec 22 to 23) gave Keeper a new job. It now reads Harness's own report and, once `harness_alert` is set, tells Dane's phone when a new Harness version does not come up working. That is something he can see, so the Keeper rows below and cut item 1 must be measured again before anything is retired. At most the old watch, rollback, drill and registration path is a candidate; the new Harness alert is not.

| Part | What it does for Dane | Code / tests (files) | Commits | Runtime | What it earns | Overlap | Decision |
|---|---|---|---|---|---|---|---|
| Watch, rollback, registration, arming (`core`, `main`, `server`, `supervisor`, `services.d`) | Was meant to check each install of a watched App for 15 min and roll it back if bad. | 4,123 (6) / 4,437 (2) | 25 / 33 | 1 process. Supervisor poll every 30 s. Heartbeat and dead-man every 60 s. Healthchecks pings every 5 min. | None found. It watches no App: `WATCHED` holds only Cain, and `KEEPER_WATCHES` is `WATCHED` minus Cain (`cain/.../link/ship-pass.ts:72-76`). It has never armed (`drill_followups_open: true`, `config.yaml:86`), and 15 device checks are still owed (DOCS:1104). | Home Assistant's update with `backup: true`, which already installs Cain (RELEASING 4b). Cain's probe and security heartbeats. | **Change** (a safety net, even though dormant). Simpler form: every App installs by Home Assistant's update with `backup: true`, plus Ship step 5's version and log check, as Cain does now. Then retire the Keeper App and its glue in Cain: `ship-pass` registration, `drill.ts`, `rotation.ts`, `health-gate.ts`, the Keeper polling, and the Keeper sections of RELEASING. Dane uninstalls the App, once. |
| Backup scan (`scan.ts`) | Proves the Keeper's own backups leave its keys out. | 770 (1) / 1,569 (4) | 10 / 26 | On demand, as a child process (up to 7 min, 384 MB). | None found: device runs still owed. | | **Change** (secret check). Goes with the Keeper. Without the Keeper, there are no Keeper keys to scan for. |
| Image and docs (`Dockerfile`, `build.yaml`, `config.yaml`, `DOCS.md`, `CHANGELOG.md`) | Builds the App. | 1,587 (6) / 0 | 24 / 26 | CI: 2 image jobs per `tests` run. | | | Goes with the Keeper change. |

### Surface (surface/)

The Surface isn't deployed yet: `public-keys.txt` holds only comments, and the Worker routes point at
`*.invalid`. So Dane gets nothing from it today. He hasn't given it up either: it is waiting on his
manual deploy.

| Part | What it does for Dane | Code / tests (files) | Commits | Runtime | What it earns | Overlap | Decision |
|---|---|---|---|---|---|---|---|
| Exporter (`export/`, `shared/`, `check-*.ts`, `dev.ts`) | Turns his record into a cleaned, signed snapshot. | 3,878 (13) / 3,503 (20); data 20,650 (name lists) | 16 / 16 | Manual command only. | None yet. | Its gates run in both `tests.yml` `bun` and `surface.yml`. | **Keep** (privacy filter). Drop the duplicate gate step from `tests.yml` `bun` (cut list item 7). |
| Worker (`worker/`) | Stores and serves the snapshot behind Cloudflare Access. | 995 (6) / 3,102 (5) | 17 / 17 | Not deployed. | None yet. | | **Keep**, pending Dane's deploy. If he drops the Surface, cut all three parts together. |
| App (`app/`) | The page that shows "In motion" from the snapshot. | 831 (25) / 980 (9); data 4,200 | 12 / 13 | Not deployed. | None yet. | | **Keep**, as for the Worker. |
| README | Deploy runbook. | 1,185 (1) / 0 | 15 / 18 | | | | **Keep.** |

### CI and repository (.github/, repo root)

| Part | What it does for Dane | Code / tests (files) | Commits | Runtime | What it earns | Overlap | Decision |
|---|---|---|---|---|---|---|---|
| `tests.yml` | Runs the tests on every pull request, and weekly on Mondays at 06:17 UTC. | 256 (2) / 219 (2) | 19 / 28 | 1,570 runs in 30 days. About 72 runner-minutes per run across 9 jobs. | Nothing ships broken (approval gate). | `secrets` vs `secrets-main.yml`. `bun`'s Surface gates vs `surface.yml`. | **Change.** Scope `pcjobs-windows` (Cain PC jobs row). Drop the `c1.sh` switch test from `bun` and `image-arm64` with the old-mode cut. Promote `audit` to required, as RELEASING planned for Nov 25: 40 of 40 runs passed since Nov 24. |
| `pr.yml`, `check_pr.py`, template | Checks every pull request's description, version bumps and required jobs. | 583 (3) / 628 (1) | 8 / 11 | 1,235 runs, under a minute each. | Approval gate. | Landing (`merge.ts`) re-checks the branch is up to date. | **Keep.** It doesn't cover `keeper/` (`APPS = ("harness","cain")`), which becomes moot with the Keeper change. |
| `secrets-main.yml`, `.gitleaksignore` | Scans `main`'s whole history on each landing. | 107 (2) / 0 | 16 / 22 | 9 runs. | Secret scan. | Copies the steps of `tests.yml` `secrets`. | **Keep** (secret scan). Small, and its push trigger is the only one on `main`. |
| `surface.yml` | Tests the Surface. | 105 (1) / 0 | 10 / 10 | 836 runs (3 jobs) on every pull request and every push to `main`. | Surface checks (not required). | | **Change.** Run only when `surface/` or the workflow changes: 836 runs against 16 commits that touched `surface/`. |
| Audit gate (`audit_gate.py`, `audit-requirements.txt`, `dependabot.yml`) | Fails CI on a high-severity dependency with a fix. Weekly dependency updates. | 125 (3) / 0; data 410 | 2 / 2 | 0.4 min per run. | Safety check. | | **Keep.** |
| Repository level (`README.md`, `RELEASING.md`, `CLAUDE.md`, `repository.yaml`, `.claude/settings.json`, `.gitignore`) | The rules every session works by. | 737 (6) / 0 | 69 / 71 | | | | **Change** `RELEASING.md` (642 lines): it shrinks with the Ship gate and Keeper changes. `.claude/settings.json` stays as it is. |

## Scheduled jobs

Line counts belong to the owning part above. This table lists each thing that repeats on its own.

| App | Job | Interval | Model or paid calls | Decision |
|---|---|---|---|---|
| Cain | Session loop: `unstick.sh`, `watch.sh`, channel watchdog | 10 s | | Change: fold `watch.sh` and the watchdog alarms into the probe. |
| Cain | Check-ins (`checkin.sh`) | 5 s poll. Check-ins at 07:10, 12:30 and 17:30. Cloud-job nudge every 15 min while jobs are open. | 3 Cain turns a day, plus up to 96 nudges | Keep. |
| Cain | Probe (`probe/main.ts loop`) | 300 s. Fixed line hourly. | Up to 24 Cain turns a day | Change: one watcher. Its hourly line is the check that Cain hears; keep it. |
| Cain | Security watch | 5 min ping | | Change: one heartbeat. |
| Cain | Notice tick (`notice.sh`) | 10 min. Home Assistant readback daily. | 1 Cain turn a day | Keep. Drop the old-mode states. |
| Cain | Link sweep, Keeper polling, quiet flush, Harness watch | 60 s each. Ship pull request re-read every 5 min. Deploy key daily. | | Keep. Remove the Keeper polling. |
| Cain | Link gateway state and `/ready` mark | 30 s | | Change: `/ready` goes with the Keeper. |
| Cain | Health log housekeeping (`run:326`) | 60 s | | Cut with the drill diagnostics. |
| Cain | Record keeper | 2 s poll, 60 s GitHub, 02:30 nightly | A relay only when the nightly check finds something | Keep. |
| Cain | PC job keeper (Pi side) | 2 s poll, 60 s GitHub | Per job, on the PC | Change (see PC jobs). |
| Cain | Review runner | 15 s. Seat check at 03:00. | Up to 4 paid calls a day | Keep. |
| Cain | Discord broker and upkeep | 5 s probe, 30 s spool, daily sweep | | Keep. |
| Cain | Panel status | 2 s | | Keep. |
| Harness | Controller tick | 3 s (0.3 s when busy) | | Keep. |
| Harness | Calendar feed read | 30 min | | Keep. |
| Harness | Canary | 06:40 daily | 1 Claude and 1 GPT call a day | Keep. |
| Harness | Digest | 07:00, sent directly at 07:40 | | Keep. |
| Harness | Mail read (`mail_dates`) | 5 min. Hourly "again" pass when writes are on. | Up to 10 per read, no daily cap | Change: no model calls while `mail_dates` is off. |
| Harness | Meaning | After each feed read. Questions from 07:00. | Up to 60 a day, when on | Keep. |
| Harness | Calendar change checks | 30 min. Re-reads every 1 min, then 15 min, then hourly. | | Keep. |
| Harness | Link health and peer watch | 60 s | | Keep. |
| Harness | Migration heartbeat | 60 s | | Keep. |
| Keeper | Supervisor poll, heartbeat, dead-man, Healthchecks pings, daily cleanup | 30 s, 60 s, 60 s, 5 min, 24 h | | Change: retire with the Keeper. |
| CI | `tests` weekly | Mondays 06:17 UTC | | Keep. |
| CI | Dependabot | Weekly | | Keep. |

## The cuts and changes, in order (largest saving first)

Each item is its own small pull request. Sizes are rough and count lines removed.

1. **Retire the Keeper's old install path (change; re-measure first, see the note under Keeper).** At the snapshot it watched nothing. About 22 files and roughly 13,000
   lines: `keeper/` (6,480 code, 6,006 tests), plus `drill.ts`, `rotation.ts`, `health-gate.ts`,
   Keeper registration in `ship-pass.ts`, the claim checks in `remote-trigger.ts`, the Keeper polling
   in `link/main.ts`, the Keeper image jobs in `tests.yml`, and the Keeper sections of RELEASING.
   It also removes 1 process and 4 timers on the Pi, and 2 CI jobs. Needs Dane: uninstall the Keeper
   App, and agree that Home Assistant's backup-first update replaces it. Best done as two pull
   requests: Cain's side first, then the `keeper/` folder.
2. **Name the round-numbered tests by what they check (change, tests only).** 66 Python files and
   2 Cain files named for review rounds, about 22,000 lines. Merging them into per-behaviour files
   should drop duplicated setup, about a third (roughly 7,000 lines), with no assertion lost. One pull
   request per area: handover, outbox, set-aside and records-only, mail skip.
3. **Scope the Windows job and simplify the Ship gate (change, approval gate).** Dane adds
   `pcjobs-windows` to the "Checks and history" ruleset (admin, once). Then `shipgate.ts` (1,171) and
   its tests (1,760) collapse into `merge.ts`'s ordinary check reading. `keeper.sh ship-gate` and
   about 140 lines of RELEASING go too. The job runs only when `pcjobs/` or the guard files change,
   saving about 31 runner-minutes on most `tests` runs. Touches about 6 files, removes roughly 3,200
   lines.
4. **Finish the own-user switch (change).** Cut `cutover.sh`, `smoke.sh`, `smoke-server.ts`,
   `seed-loaded.sh`, the journal tools, `legacy/` (689), the old-mode branches of `run` (about 300)
   and `terminal-attach.sh`, `c1-smoke.test.ts`, `tests/image/c1.sh`, `test_c1_transition.py` and
   its 3 fixtures. Keep the per-start lock and check. About 15 files, roughly 2,800 lines, and one
   CI image test.
5. **Remove the work-hours mirror leftovers (cut).** `workmirror.py`, `mirror_shadow.py`, 4 test
   files, the vault field, the locked effect and the dead branches. About 8 files, roughly 2,300
   lines.
6. **One liveness watcher, one outside heartbeat (change).** The probe absorbs `watch.sh` and the
   channel watchdog's alarms. The security watch and `finish` stop sending their own heartbeats. About
   5 files, roughly 500 lines, and 2 to 3 fewer loops. Dane may need to retire one Healthchecks check.
7. **Run `surface.yml` only for Surface changes, and drop the duplicate Surface step in `bun`
   (change).** 2 files, about 10 lines. Saves most of about 840 workflow runs a month.
8. **One send-gate entry point (change, privacy filter).** Reduce `hooks/discord-read,send,sent` to
   the library parts the broker uses. Remove the old-mode self-test path. About 4 files, roughly
   300 lines. The rules are unchanged.
9. **One usage check (change).** Merge `guard.ts`, `other-cap.ts`, `capfiles.ts`, `plan-usage.ts`
   and `cap.ts`'s limit checks into one file, keeping the decision card and the same limits. About
   6 files, roughly 400 lines.
10. **No model calls while `mail_dates` is off (change).** 1 to 2 files, about 30 lines. Saves up to
    10 Claude calls per 5-minute read on a mode that writes nothing. Check the shadow output on the
    settings page first.
11. **Drop `migrate.py`'s `handover_sweep` (change).** Only once the Pi is confirmed past 0.24.0.
    1 to 2 files, roughly 200 lines.
12. **Shorten `CLAUDE.md`, Cain's `DOCS.md` and Harness's `DOCS.md` to the current state
    (change).** 3 files, roughly 1,500 lines, each in its own pull request. Changelogs untouched.
13. **Promote `audit` to a required check (change).** 1 line in `check_pr.py`'s list, plus Dane adds
    it to the ruleset (admin, once). 40 of 40 runs have passed since Nov 24.
14. **Cut `handover.sh` (cut).** 1 file, 3 lines. Nothing current calls it.
15. **PC jobs: measure use, then decide.** Count completed jobs in `pc-jobs` over 30 days. If there
    are none, ask Dane whether he gives it up. That would be about 40,000 lines including tests and
    the Public Suffix List. Until then, nothing beyond item 3.

## What this can't see

- The Pi: which options are on (`calendar_changes`, `meaning_*`, `mail_dates`), and whether PC jobs,
  store prices or drives are used. Decisions that depend on these say so.
- Runtime numbers come from the code, not from measuring the Pi.
- CI minutes come from 40 recent runs, not all 1,570.
