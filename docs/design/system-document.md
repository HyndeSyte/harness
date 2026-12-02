# Design: one system document, with a recovery runbook first

Status: design only. Nothing here is built. This change adds this one file. The system document
(`docs/SYSTEM.md`) and its check script are later Builds, each on the owner's go (section 5).

Why: the repository has notes for each part (`README.md`, `cain/DOCS.md`, `harness/DOCS.md`,
`keeper/DOCS.md`, `surface/README.md`, and `RELEASING.md` for build and ship) but no single
description of the whole system. A fresh session can't run or recover the system from the
repository alone: the facts are there, but spread over about 600 KB of per-App notes, some only in
code comments. The adopted roadmap asks for a smaller-scope system document, a minimal recovery
runbook written first, and a CI check that keeps the document true.

This design has five parts, in the order the job asked for them:

1. The minimal recovery runbook, written out in full (section 1). It is the first deliverable: the
   first Build copies it into `docs/SYSTEM.md` as that document's first section.
2. The outline of the system document (section 2).
3. The CI check (section 3).
4. Where the document lives and how the per-App notes relate to it (section 4).
5. Open questions (section 6).

Paths are relative to the repository root. `opt/` means `cain/rootfs/opt/cain/`. `hz/` means
`harness/app/harness/`. `kp/` means `keeper/rootfs/opt/keeper/`.

## 0. Rules this design keeps

- No new paid service, account or key. The runbook uses only what exists: Home Assistant's own
  backups, the Healthchecks checks already set up, Discord, GitHub and Cloudflare's dashboard.
- No new approval, tap or card for the owner. Where a step needs the owner, it is a step that
  already exists today (a restore from Home Assistant's backup page, a key pasted into an App's
  options, a Ship tap), named with where it is already documented.
- No drill or test the owner runs. The runbook never asks the owner to test anything. Where an
  existing document asks for a drill after a restore (Keeper's phone test and its drills), the
  runbook says the system keeps working without it and leaves it out (section 1.4).
- Every runbook step says who can do it: **auto** (an automated session: Cain, or a cloud
  session Cain starts, with only the access it has today) or **phone** (the owner, from the phone:
  the Home Assistant app, the Healthchecks app or mail, Discord, or a web page in the phone's
  browser).
- No secrets in this document or the system document: key names and where they live, never a
  value.
- No personal details about the owner or family. The owner is "the owner".
- Plain words, no em dashes.
- Left to the other open design branches, referenced, not repeated:
  - `claude/stop-signals-design` (`docs/design/stop-signals.md`): how a stop is detected and
    reaches the phone.
  - `claude/cheap-watches-design` (`docs/design/cheap-watches.md`): network, disk and backup-age
    watches.
  - `claude/outage-log-design` (`docs/design/outage-log.md`): the incident log and its numbers.
  - `claude/injection-records-design` (`docs/design/injection-and-action-records.md`): untrusted
    text, action records, the pinned supply chain and its revoke-and-rotate runbook.
  - `claude/tools-default-deny-design` (`docs/design/tools-default-deny.md`): Cain's session tools.
  - `claude/alarms-approvals-off-discord-design` (`docs/design/alarms-approvals-off-discord.md`,
    pull request 114): the alarm and approval route off Discord.

## 1. The minimal recovery runbook

### 1.0 Read this first

The system is three Home Assistant Apps on one Pi, plus one part on Cloudflare:

| Part | Folder | Slug | Container name (resolve at run time) |
|---|---|---|---|
| Cain, the chief of staff, with the record keeper inside | `cain/` | `0fcc2575_cain` | `docker ps --format '{{.Names}}' \| grep 0fcc2575_cain` |
| Harness, the calendar specialist | `harness/` | `0fcc2575_harness` | `docker ps --format '{{.Names}}' \| grep 0fcc2575_harness` |
| Keeper, the keeper of installs | `keeper/` | `0fcc2575_keeper` | `docker ps --format '{{.Names}}' \| grep 0fcc2575_keeper` |
| Surface, the read-only snapshot site | `surface/` | (Cloudflare Worker `surface-snapshot`, Pages project `surface`) | none |

Facts every recovery rests on:

- **What gets installed is `main`.** Home Assistant offers an update when `version` in an App's
  `config.yaml` changes on `main` (`RELEASING.md`, top). Nothing in this runbook changes `main`.
- **Each App's state is its `/data`**, and a Home Assistant backup of the App holds its `/data`,
  minus the patterns in that App's `backup_exclude` (each `config.yaml`). Every App has
  `backup: cold`: it stops for a moment while it is backed up.
- **The Ship job takes a backup before every install** (`RELEASING.md`, Ship step 4: Cain's
  install is Home Assistant's update with `backup: true`; every other App the same way). So the
  backup from just before the last install always exists, named for that update.
- **Keeper rolls back no App today.** The link registers only the Apps in `KEEPER_WATCHES`, which
  is `WATCHED` minus Cain (`opt/link/ship-pass.ts`, lines 72 to 76), and `WATCHED` holds only Cain.
  So every way back below is the Home Assistant backup, restored by hand. Keeper's own automatic
  rollback (`keeper/DOCS.md`, "What it does") applies again only once an App is added to `WATCHED`.
- **Two ways back from a bad release**, for every App:
  - **A. Restore the backup** (phone): Home Assistant app, Settings, System, Backups, the backup
    named for that App's last update, restore that App only (a partial restore). Fast. Loses what
    the App wrote after the backup (section 1.6 says what that means for each App).
  - **B. Roll forward by a revert** (auto, then the existing Ship tap): a Build session opens a
    pull request that reverts the bad change and steps the version up once more (versions only go
    up: `.github/scripts/check_pr.py`). Keeps all data. Needs CI and the owner's usual Ship tap,
    which already exists. Use B when the data written since the update matters, or when the old
    version can't read the new data.
- **Restart before restore.** Most stops clear with a restart: Home Assistant app, Settings, Apps,
  the App, Restart (phone). Cain's alarms say when a restart is the fix (`cain/DOCS.md`, "If Cain
  stops", its paragraph "The way back").
- **One installer at a time** (`RELEASING.md`, "If Home Assistant's connector lapses", last
  paragraph): no restore or install while a Ship run is live or Keeper's log shows a live claim.
- **What an automated session can reach.** A cloud session can't reach Home Assistant's internal
  network (ports 8096 to 8100), the Pi or Cloudflare. It can read Home Assistant through the
  claude.ai connector (App logs, App state, update entities), GitHub for this repository, and the
  record repository when its job grants it. It must never read Cain's App info (`ha_get_app`): it
  holds Cain's GitHub token (`RELEASING.md`, Ship step 4). Cain's own session runs as Cain inside his
  App and reaches what `opt/CLAUDE.md` allows.
- **What the phone can reach.** The Home Assistant app (App pages, their Log tab, Open Web UI,
  backups, App options, and the Terminal of the SSH App for a container command), the
  Healthchecks app or mail, Discord, and any web page (GitHub, Cloudflare).
- **Container commands** go through the SSH App as user `hassio`, with `sudo` (`RELEASING.md`,
  "Pi access"). From the phone that is the SSH App's own terminal page in the Home Assistant app.

### 1.1 Cain

**How to tell it is down**

| Sign | Where | Who |
|---|---|---|
| The `probe_heartbeat_url` check goes down: Cain's parts stopped running (session, Discord plugin, tmux, the link's gateway), even with the App up | Healthchecks page to the phone (`cain/DOCS.md`, "What 0.14.0 does: liveness alarms") | phone |
| The `heartbeat_url` check goes down, or gets `<url>/fail` with "stopped on an error": the App or the Pi stopped | Healthchecks page (`cain/DOCS.md`, "Security watch"; `cain/rootfs/etc/services.d/cain/finish`) | phone |
| An alarm push titled "Cain is stopped", "Cain isn't answering", "Cain's App keeps restarting" and the like, tagged `cain_app_<group>` | The "Cain App alarms" automation, through `notice_hook` (`opt/notice.sh`; `cain/DOCS.md`, "If Cain stops") | phone |
| The same alarm as a Discord message from the bot, sent by root without Claude | `opt/alert.sh` | phone |
| Harness says Cain's App or its Discord link is down | Discord, from Harness (`hz/watch.py`; `harness/DOCS.md`, "If Cain stops") | phone |
| App log lines: `Cain isn't started: <why>`, `Cain still isn't started`, `Cain's session ended at once`, `Cain stopped with exit code N`, `[cain] link: Discord closed the connection` | Cain App, Log tab (`cain/rootfs/etc/services.d/cain/run`; `opt/link/main.ts`) | auto (connector), phone |
| The App state is not started | App page or its update entity | auto (connector), phone |

The Supervisor's watchdog restarts the App when `GET /health` on 8098 fails
(`cain/config.yaml`, `watchdog`), but only while the App page's Watchdog switch is on
(`cain/DOCS.md`, "The Watchdog switch"). `GET /ready` on 8098 answers 503 while Discord's gateway
isn't connected; only Keeper reads it, as a report.

**Restore the last good release**

1. Restart first (phone): Settings, Apps, Cain, Restart. Wait 5 minutes for the alarm to clear.
2. If the alarm says a restart won't clear it, or the stop came with an update: way A (phone).
   Restore Cain's backup from just before the update, then Harness's from the same minutes, in
   that order (`RELEASING.md`, "The way back from the move to Cain's own user (Cain 0.12.0, Harness 0.24.0)"; `cain/DOCS.md`,
   "If Cain stops", its paragraph "The way back"). Either order is safe: cards wait, none is lost.
3. Or way B (auto, then the Ship tap): a Build reverts the change. Note: while Cain can't stay up
   he can't show a Ship card; then way A is the only path that needs no laptop
   (`RELEASING.md`, "Break glass (the link can't ship)", first use).

**Restore data from backup**

What `/data` holds (all of it in the backup unless marked):

| Store | What | After a restore |
|---|---|---|
| `/data/link` | the link: `state.json` (cards), `watch.json`, `requests.json`, `landings.jsonl`, `repo.git`, `discord.env` (the bot token) | `deploy_key*`, `ship.key*`, `keeper-drill-spent*` are not in the backup: the link makes a new deploy key and a new Ship key on its first start (below) |
| `/data/trust` | Ship pass records, `stop.json`, `cards.json`, `reviewed.json`, `keeper-enrollment.json` | `keeper-drill.json*`, `keeper-drill-mark*` are not in the backup |
| `/data/record`, `/data/record-queue`, `/data/record-outcomes`, `/data/record-holds.json` | the record keeper (section 1.2) | rebuilt from GitHub |
| `/data/cain` | Cain's home: the Claude sign-in, transcripts | sign in again on the panel if it lapsed |
| `/data/work` | Cain's work folder, ship-gate records | see `RELEASING.md`, the ship-gate rounds |
| `/data/jobs`, `/data/pc-jobs*` | cloud job markers, the PC job queue clone | rebuilt |
| `/data/review-*`, `/data/codex` | the review runner's queues, caps, spend and its ChatGPT sign-in | caps restart from the backup's counts |
| `/data/gate`, `/data/probe`, `/data/security`, `/data/keys.json`, `/data/c1` | send gate, probe counts, heartbeat, key ages, the own-user switch state | as backed up |
| `/data/options.json` | every option, the keys included | in the backup: a Cain backup is as secret as his keys |

The restore (phone): Settings, System, Backups, Cain's backup, restore Cain only. Then:

1. **New deploy key** (auto finds it, phone fixes it). The link logs the new public half and tells
   Cain; until GitHub has it no Ship tap lands. Fix: GitHub, the repository's Settings, Deploy
   keys, add the new key with write access, delete the old one; never add it with `gh` or another
   OAuth app's token (`RELEASING.md`, "If the deploy key is remade, or GitHub loses it").
   `RELEASING.md` says this is done at the owner's PC; the web page works from the phone too
   (open question 6).
2. **New Ship key** (auto, then phone). Old Ship tokens stop counting. A Build writes the new
   fingerprint from the link's log line `Ship key fingerprint: ...` into
   `cain/SHIP_KEY_FINGERPRINT`, on the owner's word; once it lands, the owner pastes the line
   `Ship key (public): ...` into Keeper's `ship_public_key` option and confirms it with
   `key-confirm` (section 1.4, step 3) (`RELEASING.md`, "If the Ship key is remade"). Until then
   only Ship runs that install a watched App are refused, and none is watched today.
3. **Harness may send its old key** after Harness is restored alone; the link answers it 503 and
   tells Cain, who shows a new Ship card for the pull request that last updated Harness
   (`RELEASING.md`, "The way back from the move to Cain's own user (Cain 0.12.0, Harness 0.24.0)").

### 1.2 The record keeper

The record keeper is `opt/record/main.ts` (logic `opt/record/core.ts`), run inside Cain's App in
a loop (`while true; do bun record/main.ts; sleep 10; done`, `cain/rootfs/etc/services.d/cain/run`).
It is the only writer of the private record repository (`RECORD_REMOTE`, default
`https://github.com/HyndeSyte/org.git`, branch `main`). Cain's client is `opt/record.sh`; laptop
tools are `cain/tools/record-*.ts`. The record itself, on GitHub, is the authority; the copy in
`/data/record` is at most a minute behind.

**How to tell it is down**

| Sign | Where | Who |
|---|---|---|
| No new commit by the record keeper on the record repository; no `Nightly record check: N to look at` commit after 02:30 local time | GitHub (`opt/record/main.ts`, the nightly check writes `state/record-check.md`) | auto (with read access to the record), phone |
| `[record]` log lines: `no GitHub token in the add-on's options yet`, `stopped this round, nothing let go`, `push didn't land`, `gave up this round after three tries`, `cycle error` | Cain App, Log tab | auto (connector), phone |
| `record.sh status <id>` stays `waiting`; files pile up in `/data/record-queue` | Cain's session | auto (Cain) |
| A Ship run refused with "The record keeper's holds can't be read" | `opt/hooks/remote-trigger.ts` | auto |

It has no heartbeat or alarm of its own (open question 3).

**Restore the last good release.** It ships inside Cain: section 1.1.

**Restore data.** Nothing to restore by hand:

- `/data/record` lost or stale: it clones again and resets to `origin/main` each round.
- `/data/record-holds.json` corrupt: renamed to `.bad-<time>` and rebuilt from the record's
  `state/holds.json`; an older one from a backup falls back the same way (`opt/record/main.ts`,
  lines 212 to 226; `cain/DOCS.md`, "Who holds what: `state/holds.json`").
- Requests apply at most once (the `log/requests/` book in the record), so a queue restored from a
  backup is safe to send again.
- The record repository itself is on GitHub. Its history is its backup.

**The usual fix** (phone): the `github_token` option of the Cain App expired or was revoked. Make a
new fine-grained token for the record repository only, Contents read and write, paste it into
Cain's options, restart Cain. Then Cain records its expiry with
`/opt/cain/keeper.sh key-expiry github_token <YYYY-MM-DD>` (auto; `cain/DOCS.md`,
"Security watch").

### 1.3 Harness

**How to tell it is down**

| Sign | Where | Who |
|---|---|---|
| Discord message from Cain's App: "The calendar specialist (Harness) hasn't answered for ...", then at 30 minutes "Harness is still down. Restarting it should bring it back: Settings > Apps > Harness > Restart." | `opt/link/watch.ts`; `cain/DOCS.md`, "If the calendar specialist stops" | phone |
| No morning digest, or the log line `digest posted without Cain's morning message` | Discord; Harness log (`hz/controller.py`) | phone, auto |
| `Harness started without its records, so calendar work is off until it starts normally: <why>` | Discord, from Harness (`hz/__main__.py`) | phone |
| Log lines: `the specialist couldn't start (...)`, `tick failed (<n> in a row)`, `handover: can't listen`, `Harness stopped with exit code N` | Harness App, Log tab (`hz/__main__.py`; `harness/rootfs/etc/services.d/harness/finish`) | auto (connector), phone |
| The App is stopped: after a non-zero exit it halts and is not restarted in a loop | App page | auto (connector), phone |
| The status page says degraded, migration waiting, restore staged or fenced | Open Web UI on the App page (`hz/setup_web.py`) | phone |

Its health answer, `GET /health` on 8098, needs the handover key and is only on the internal
network; Cain's link reads it every minute.

**Restore the last good release**

1. Restart (phone): Settings, Apps, Harness, Restart.
2. Way A (phone): restore Harness's backup from just before the update. When Cain was updated in
   the same Ship run, restore Cain's first (section 1.1).
3. Way B (auto, then the Ship tap): a Build reverts the change.

**Restore data from backup**

| Store | What |
|---|---|
| `/data/harness.sqlite` (with `-wal`, `-shm`) | the ledger: jobs, outbox, receipts, approvals, rules, spend, every calendar write (`hz/ledger.py`) |
| `/data/secrets.json` | the vault: every key entered on the panel, the owner, a pending key change (`hz/vault.py`) |
| `/data/family.json` | the last Family push and the hash of its pinned key (`hz/family.py`) |
| `/data/discord.json` | the bot's owner, the DM, the watch on Cain (`hz/discord_keeper.py`) |
| `/data/harness.sqlite.taps.jsonl` | the tap journal (`hz/handover.py`) |
| `/data/harness-before-s<schema>-<build>-<time>.sqlite` | ledger copies taken before each migration, newest 3 kept (`hz/migrate.py`) |
| `/data/harness.lock`, `harness.sqlite.restore*`, `.swap.json`, `harness-replaced-*`, `harness-set-aside-*` | the migration's own files beside the ledger (`hz/migrate.py`) |
| `/data/options.json`, `/data/mail_skip.json` | read only |

Two restores, smallest first:

1. **The ledger alone, from a copy taken before a migration** (auto, then an existing tap). Cain
   runs `/opt/cain/keeper.sh fastpath migrate-restore <schema> <build>`, which posts a card; the
   owner's existing *Put them back* tap stages it, and Harness swaps it in at its next start
   (`harness/DOCS.md`, "At install: the rehearsal is self-serve, and a backup comes first"). With
   Harness degraded and no card possible, the same restore from the SSH App's terminal (phone):
   `sudo docker exec "$(sudo docker ps --format '{{.Names}}' | grep 0fcc2575_harness)" python3 -m harness.migrate /data/harness.sqlite --restore <schema> <build>`,
   then restart Harness.
2. **The whole `/data`** (phone): way A. The whole backup holds the ledger, keys and owner
   (`harness/DOCS.md`, "Backups"). What was done after the backup is gone; a card sent after it may
   come again, and the newest card is the one to answer (`cain/DOCS.md`, "If Cain stops", its paragraph "The way back").

### 1.4 Keeper

Today Keeper watches no install (section 1.0), so a Keeper outage stops no install and loses no
rollback. It still matters for any App later added to `WATCHED`.

**How to tell it is down**

| Sign | Where | Who |
|---|---|---|
| The `hc_deadman` check goes down: the process or container is dead | Healthchecks page (`keeper/DOCS.md`, "What you must set before it can arm") | phone |
| The `hc_deadman` check gets a fail ping "Keeper's poll loop hasn't completed for N minutes" | Healthchecks page | phone |
| The `hc_done` check goes down: the poll loop stopped | Healthchecks page | phone |
| Log lines: `a poll failed`, `THE POLL LOOP HASN'T COMPLETED FOR OVER 3 MINUTES`, `no Supervisor token` | Keeper App, Log tab (`kp/main.ts`) | auto (connector), phone |
| A Ship card says the keeper isn't armed or didn't answer | Cain's link (`opt/link/cap.ts`, `keeperArmed`) | phone |

The Supervisor's watchdog restarts it when TCP 8097 stops accepting (`keeper/config.yaml`).
A page on an `hc_failed` check is about an install, not Keeper's own health.

**Restore the last good release.** Keeper isn't gated by itself; its install takes a backup first
like any other (`keeper/DOCS.md`, "Keeper's own install and updates (0.1.5)"). Never restore or install it
while its log shows an open or unresolved install.

1. Restart (phone).
2. Way A (phone): restore Keeper's backup from just before its update.
3. Way B (auto, then the Ship tap).

**Restore data from backup.** `/data/state.json` (attempts, spent tokens, the pinned Ship key, the
enrollment counter, drill records) is in the backup. Left out, by `backup_exclude`:
`/data/hc-key*` (the Healthchecks read-only key), `/data/backup-keys/` (the password of each backup
Keeper made) and `/data/drill-spent/`. After a restore (phone, from the SSH App's terminal; the
codes are in Keeper's log; `K` stands for
`sudo docker exec -i "$(sudo docker ps --format '{{.Names}}' | grep 0fcc2575_keeper)" bun /opt/keeper/main.ts`):

1. `K hc-key <code>`, the project's read-only Healthchecks key on standard input
   (`keeper/DOCS.md`, "What you must set before it can arm", item 2). Until then Keeper isn't
   armable.
2. `K accept-limits <code>`, only if the log asks for it.
3. `K key-code`, then `K key-confirm <fingerprint> <code>`, the fingerprint checked against
   `cain/SHIP_KEY_FINGERPRINT` (`keeper/DOCS.md`, "The claim record: the cancel, the lock, the
   counter and re-enrollment (0.1.8)"). Cain's link refuses an older Keeper state until then, and Keeper
   logs `enrollment counter behind the link: re-enroll with key-confirm`.

Every backup Keeper kept before the restore is unusable (its password was left out); Home
Assistant's own pre-install backup is the way back by hand (`keeper/DOCS.md`, "Restoring").

Left out on purpose: a restore drops Keeper's phone test, missed-heartbeat drill and install
drills, and `keeper/DOCS.md` asks for them again before arming. This runbook doesn't. Without them
Keeper still watches and rolls back registered installs; only arming ("Ship it with that risk")
stays refused. Whether to arm again is the owner's own later choice, outside recovery.

### 1.5 Surface

The surface is three parts (`surface/README.md`, top): the exporter (`surface/export/`, run by
hand where its key is), the Worker `surface-snapshot` with one SQLite-backed Durable Object
(`surface/worker/`), and the web app, a Pages project `surface` (`surface/app/`). Both hostnames
sit behind Cloudflare Access. No workflow deploys anything (`surface/no-deploy.test.ts`).

**How to tell it is down**

| Sign | Where | Who |
|---|---|---|
| The app says "No snapshot could be read.", "This snapshot could not be verified, so nothing is shown." or "This account is not allowed to read the snapshot." | the app on the phone (`surface/app/src/components/Surface.tsx`) | phone |
| A stale banner: the snapshot is over 30 minutes old | the app (`surface/app/src/time.ts`) | phone |
| The exporter prints `upload: 3 pushes in a row have failed ...: nothing is reaching the surface` | the exporter's output (`surface/export/index.ts`) | whoever runs it |
| `SURFACE ALARM: ...` lines, or 503 answers naming a blank setting or an unreadable store | Cloudflare, the Worker's logs | phone (dashboard) |
| `SURFACE_BUILD_ID="$SHA" bun surface/check-live.ts` fails | needs the Cloudflare read token and the owner's Access token (`surface/README.md`, "After a deploy: the live check") | the operator, not auto today |

**Restore the last good release** (phone): Cloudflare's dashboard, Workers and Pages, the
deployment's Rollback, for the Worker and for the Pages project (`surface/README.md`, "Deploy";
`surface/check-live.ts`, its `ROLLBACK` line). A redeploy of a known-good commit is the manual
deploy in `surface/README.md`, "Deploy by hand, from main", with a `git checkout <sha>` after the
clone; it needs the Cloudflare deploy token, which no automated session holds.

**Restore data.** The store holds one snapshot and no history, and has no backup: it is rebuilt
from the record. Run the exporter again: a dry run, then the existing approved `--put`
(`surface/README.md`, "The signature" and "Recovering a wedged store"). A store that won't take a
new snapshot (unreadable, or dated ahead) is cleared by the owner's reset (DELETE `/snapshot`
with `X-Surface-Reset`) or by a pull request that changes `STORE_NAME` in
`surface/worker/wrangler.toml` to the next name, then a Worker deploy (`surface/README.md`,
"Runbook (eighth round)"). Until the next upload the app shows no snapshot; nothing else is lost.

### 1.6 Keys: where each lives and where its rotation steps are

| Key | Lives in | Rotation steps |
|---|---|---|
| Cain `github_token` (record repository) | Cain's options | none written yet (open question 2); section 1.2 gives the steps |
| Cain `pc_jobs_token` | Cain's options | none written yet (open question 2) |
| Cain `gemini_api_key`, `perplexity_api_key`, `anthropic_api_key` | Cain's options, handed only to the review runner | `opt/CLAUDE.md`, "Outside reviews": a new key in the App's options |
| Cain `heartbeat_url` | Cain's options | `cain/DOCS.md`, "Security watch" |
| Cain `probe_heartbeat_url` | Cain's options | `cain/DOCS.md`, "What 0.14.0 does: liveness alarms" |
| Cain `notice_hook` | Cain's options; the automation's webhook id | `cain/DOCS.md`, "If Cain stops" |
| Cain `keeper_token` and Keeper `tokens` (one value, both sides) | both Apps' options | `cain/DOCS.md`, "What 0.19.0 does: working with the Keeper"; `keeper/DOCS.md`, "What you must set before it can arm", item 4 |
| Discord bot token (Cain and Harness hold the same one; the link's signing and handover keys are derived from it) | Cain `/data/link/discord.env`; Harness `/data/secrets.json` | none written as one procedure (open question 2): paste it on both panels, Harness's change confirmed on its card |
| Deploy key | `/data/link/deploy_key`, never in a backup | `RELEASING.md`, "If the deploy key is remade, or GitHub loses it" |
| Ship key | `/data/link/ship.key`, never in a backup; fingerprint in `cain/SHIP_KEY_FINGERPRINT` | `RELEASING.md`, "If the Ship key is remade" |
| Claude sign-in, ChatGPT sign-in | `/data/cain/.claude/`, `/data/codex` | `cain/DOCS.md`, "Set up (once)"; the panel's `/codex` page |
| Harness panel keys: `anthropic_api_key`, `openai_api_key`, `calendar_feeds`, `family_apple_id`, `family_app_password`, `family_calendar_url`, `google_service_key`, `gmail_app_password` | Harness `/data/secrets.json` | `harness/DOCS.md`, "Changing a key later", "When something it works from stops", "Calendar", "Adding to the Family calendar", "Copies from your Gmail calendar" |
| Family push key | Home Assistant `secrets.yaml` as `harness_family_key`; Harness keeps only its hash | `harness/DOCS.md`, "Family calendar (from Home Assistant)" |
| Keeper `hc_done`, `hc_deadman`, `hc_failed` | Keeper's options | `keeper/DOCS.md`, "What you must set before it can arm", item 3 |
| Keeper's Healthchecks read-only key | `/data/hc-key`, never in a backup | `keeper/DOCS.md`, "What you must set before it can arm", item 2; `RELEASING.md`, "The Keeper's setup", step 1a |
| Keeper backup passwords | `/data/backup-keys/`, one per backup, never in a backup | none: each dies with its backup (`keeper/DOCS.md`, "Keeper's backups are protected (0.1.12)") |
| Surface signing key | `surface.key` beside the exporter, never committed; public half in `surface/public-keys.txt` | `surface/README.md`, "The signature" (Key lists) and "Runbook (eighth round)" (Key compromise) |
| Surface Worker settings: `SNAPSHOT_PUBLIC_KEYS`, `ACCESS_TEAM_DOMAIN`, `APP_ACCESS_AUD`, `INGEST_ACCESS_AUD`, `OWNER_EMAIL`, `PUBLISHER_CLIENT_ID`, `PUBLISHER_TOKEN`, `PUBLISHER_TOKEN_PREVIOUS`, `EXPORTER_ROTATION` | Cloudflare Worker secrets | `surface/README.md`, "The Worker's settings" (publisher token rotation) |
| Surface exporter environment: `SURFACE_ACCESS_CLIENT_ID`, `SURFACE_ACCESS_CLIENT_SECRET`, `SURFACE_PUBLISHER_TOKEN` | where the exporter runs | `surface/README.md`, "Runbook (eighth round)", Key compromise step 5 |
| Cloudflare API tokens `surface deploy`, `surface check` | the operator's own environment | `surface/README.md`, "One-time setup (the owner or Cain, once)" |

Key ages for Cain's keys are tracked in `/data/keys.json` by `opt/security/` and set with
`/opt/cain/keeper.sh key-expiry <name> <date>` (`cain/DOCS.md`, "Security watch"). The
revoke-and-rotate runbook for a compromise is in `claude/injection-records-design`, section 4; the
system document will point at it once it lands, not repeat it.

## 2. The outline of the system document

`docs/SYSTEM.md`, smaller scope. Each section is short, says what is true now, and points at the
per-App notes for detail (section 4). Sections, in order:

1. **Recovery runbook.** Section 1 above, moved in whole. First, because it is what a fresh
   session needs first.
2. **The parts.** One short section per component the check discovers (section 3.1): what it does,
   in three or four lines, its folder, its slug or host, and its tables (section 3.2): routes it
   serves, keys it holds, data it keeps. Components: Cain's App and its long-running parts (the
   link, the record keeper, the review runner, the PC job keeper, the probe, the security watch,
   the Discord broker), Harness, Keeper, the surface's exporter, Worker and app, and the parts off
   the Pi that the code names: the PC worker on the owner's Windows PC
   (`opt/pcjobs/worker.ts`, `cain/docs/pc-jobs.md`) and the cloud Build and Ship sessions
   (`RELEASING.md`).
3. **How the parts connect.** One table, one row per connection: from, to, address and port, what
   authenticates it, what travels. For example Harness to the link at `0fcc2575-cain:8097`,
   signed with a key derived from the bot token (`hz/cain_relay.py`); the link to Harness's
   `/health` at `0fcc2575-harness:8098`; the link to Keeper at `keeper_url`; Home Assistant to
   Harness's `POST /family` on 8100; the record keeper to GitHub; the exporter to the Worker. A
   diagram only if it adds what the table can't.
4. **Where data flows and is kept.** Every store from the tables in one list, with which part
   writes it, which reads it, whether a backup holds it and where its restore step is. Stores off
   the Pi too: the record repository, the PC job queue repository, the Durable Object, GitHub.
5. **Trust boundaries.** Where a request crosses from less trusted to more trusted, and what checks
   it there: Cloudflare Access in front of the surface; Home Assistant's Ingress proxy
   (`172.30.32.2`) and the owner-only panels; the internal App network (`172.30.32.0/23`) and the
   per-route caller sets (`opt/link/auth.ts`); root's parts against Cain's own session (Cain's own
   user, `cain/DOCS.md`, "Cain's own user (since 0.12.0)"); models that hold no key (`README.md`, Invariants);
   the GitHub rulesets on `main` (`RELEASING.md`). Threat model mapping attaches here later
   (section 2.1).
6. **Who approves what.** One table: each approval that exists today, who gives it, where it is
   enforced in code. The Ship tap and its token (`opt/link/core.ts`, `opt/link/merge.ts`); Harness
   cards for calendar writes, rules and key changes (`hz/approvals.py`, `hz/choices.py`); the
   exporter's approved put; the owner's go for break glass (`RELEASING.md`). No new approval is
   added by writing it down.
7. **Backups and recovery.** What Home Assistant backs up, what each `backup_exclude` leaves out
   and why, the backup taken before each install, and a pointer to section 1. Backup age watching
   attaches from `claude/cheap-watches-design`.
8. **Inventory ignore list.** The check's ignore list (section 3.4).

### 2.1 Where later work attaches

Out of this first version, with the place each will go:

- **Threat model mapping**: a column added to the trust boundaries table (section 5 of
  `docs/SYSTEM.md`), naming the threat each check answers; inputs from
  `claude/injection-records-design` (untrusted text, action records) and
  `claude/tools-default-deny-design` (Cain's session tools).
- **Uptime targets**: a column in the parts section, filled from the numbers
  `claude/outage-log-design` defines.
- **Fault drills**: a section after recovery, once `claude/stop-signals-design` and
  `claude/cheap-watches-design` say which deliberate tests the system runs on its own. Owner-run
  drills stay out.
- **Alarm and approval routes off Discord**: the connections and approvals tables change when
  `claude/alarms-approvals-off-discord-design` lands.

## 3. The CI check

A plain script, `.github/scripts/check_system_doc.py`: Python standard library plus PyYAML, which
CI already installs (`.github/ci/requirements.txt`). It reads the repository and `docs/SYSTEM.md`
and fails, naming each gap, when a component, HTTP route, key name or data store exists in the code
without its row in the document. It also fails on a document row that matches nothing in the code
any more, so the document can't keep a part that is gone. Nothing is run or imported from the
Apps; it only reads files.

### 3.1 How each of the four is discovered

**Components**

- Each App: a folder at the root with a `config.yaml` holding a `slug:` (today `cain`, `harness`,
  `keeper`). The component id is the folder name.
- Each long-running part inside an App: a folder under `cain/rootfs/opt/cain/` holding a
  `main.ts` or `*-main.ts` (today `discord`, `link`, `pcjobs`, `probe`, `record`, `review`,
  `security`). Id: `cain/<folder>`.
- Each surface part: `surface/export`, `surface/worker`, `surface/app` (each a folder under
  `surface/` with its own `index.ts`, `wrangler.toml` or `package.json`). Id: the path.
- A component the code can't show (the PC worker, the cloud sessions) is written into the document
  by hand; the check doesn't ask for it, and doesn't fail on it, as long as its heading carries
  `(declared)`.

**HTTP routes**, by a small table of rules in the script, one per kind of route source:

| Source | What the rule reads |
|---|---|
| `cain/rootfs/etc/nginx/nginx.conf` | each `listen <port>` and the `location` lines under it |
| `opt/link/http.ts`, `opt/link/main.ts` | `req.method === "<M>" && url.pathname === "<path>"`, `url.pathname === "/health"`, and each `case "<path>":` inside the POST `switch (url.pathname)`; port from `RELAY_PORT ?? 8097` |
| `kp/server.ts` | `req.method === "<M>" && url.pathname === "<path>"`; the paths in `export const LOCAL = new Set([...])` (loopback 8096, POST); the `/attempt/<id>` regex's suffix group `(\/claim\|\/cancel\|\/drill-mark)` expanded |
| `hz/handover.py` | the `ROUTES = (...)` tuple (POST) and `self.path != "/health"` (GET), port `PORT = 8098` |
| `hz/family.py` | `PATH = "..."` with `FAMILY_PORT` (POST) |
| `hz/setup_web.py` | the index (`path not in ("", "index.html")`, GET) and each `def _post_<action>` (POST `<action>`), port 8099 |
| `surface/worker/src/worker.ts` | the `export const ROUTES` object: host role, path, methods |

A guard keeps the table whole: any file in `cain/`, `harness/`, `keeper/` or `surface/` (tests
excluded) that starts a server (`Bun.serve(`, `createServer(`, `HTTPServer(`,
`ThreadingHTTPServer(`, or a `listen` line in an nginx file) and has no rule fails the check with
"a server starts in <file>: add a rule or an ignore line". Today that catches
`opt/review/main.ts` (the ChatGPT sign-in page behind the panel's `/codex`, routes in
`opt/review/signin.ts`), `opt/discord/broker-main.ts` (a unix socket, not HTTP) and
`opt/pcjobs/worker.ts` (a loopback page on the PC). The first Build decides each: a rule, or an
ignore line with its reason.

**Key names**

- Each `config.yaml` schema entry whose type is `password` or `password?` (Cain's
  `github_token`, `gemini_api_key`, ..., Keeper's `tokens`, `hc_done`, ...).
- Harness's panel keys: the `FIELDS = (...)` tuple in `hz/vault.py`.
- Keys the code makes and keeps out of backups: each `backup_exclude` pattern in a `config.yaml`
  (`link/deploy_key*`, `link/ship.key*`, `hc-key*`, `backup-keys`, ...). One row may cover several
  patterns of one key.
- The surface Worker's settings: the fields of `export interface Env` in
  `surface/worker/src/worker.ts`, except bindings (`STORE`).
- The exporter's environment: the names in `PUT_ENV` and `PUT_HOST_ENV` in
  `surface/export/index.ts`.

A non-secret option (a cap, a switch, an address) is not a key and isn't asked for.

**Data stores**

- In TypeScript and shell under `cain/rootfs/` and `keeper/rootfs/`: every string literal starting
  `/data/`, cut to its first path segment (`"/data/link/state.json"` counts as `/data/link`), and
  every template literal `${DATA}/<name>` where `DATA` is the file's own `/data` base
  (`kp/main.ts`, line 33), with a constant name resolved when it is defined in the same file.
- In Python under `harness/`: every `os.path.join(data_dir, "<name>")` with a literal name, plus
  the constant names beside the ledger in `hz/migrate.py` (`LOCK_NAME`, the `harness-before-`,
  `harness-replaced-` and `harness-set-aside-` patterns), which the document lists as patterns.
- The surface's Durable Object: the `[[durable_objects.bindings]]` in
  `surface/worker/wrangler.toml`.
- A store off the Pi that the code names by URL (the record repository, the PC job queue
  repository) is declared by hand, like a declared component.

### 3.2 How the document is read

The check reads tables, not prose, so the prose stays free:

- A component's section starts with a heading and, on the next line, `Component: \`<id>\``.
- Under it, any of three tables, known by their first header cell:
  - `| Listener | Method | Path | Who may call |`, one row per route, `Listener` as `<port>`,
    `loopback <port>`, `unix <socket>` or `<host role>`;
  - `| Key | Kind | Lives in | Rotation |`;
  - `| Store | What | In backup | Restore |`.
- A row matches by its first cells (component, listener, method, path; or component, key; or
  component, store). Backticks are ignored. A store row may be a pattern with `*`.

### 3.3 False positives

`docs/SYSTEM.md` ends with `## Inventory ignore list`. Each line is
`- <kind> <component> <name>: <reason>`, with `kind` one of `component`, `route`, `key`, `store`,
`server`. The check fails on a line with no reason, and on a line that matches nothing in the
code (a stale ignore). Expected first entries: test fixtures, temporary files a store writes
beside itself (`*.tmp`), and `/data/options.json`, which the Supervisor writes for every App (one
row in the backups section instead of one per App).

### 3.4 Where it runs

In the existing required `pytest` job of `.github/workflows/tests.yml`, by a new test,
`tests/test_system_doc.py`, that runs the script and asserts it passes. No workflow file changes,
no new job, no new check name for the rulesets, and every pull request runs it. The script also
runs by hand: `python .github/scripts/check_system_doc.py`, printing one line per gap and exiting
1 on any. The test file also carries small fixture cases (a route added, a key added, a stale
ignore) so a broken rule fails CI too.

What it doesn't do: it doesn't judge the prose, check a runbook step works, or call any service.

### 3.5 Kept simple

No new service, dependency, account or workflow. The rules table is the one place to teach the
check a new kind of route source. Heading links into the per-App notes (`cain/DOCS.md`,
"Security watch") are checked too: each quoted heading must exist in the file named, so a rename
in a DOCS file fails until the system document follows.

## 4. Where the document lives, and the per-App notes

- **`docs/SYSTEM.md`**, beside `docs/design/`. `README.md` gets one line pointing at it, and
  `CLAUDE.md` one line ("Read docs/SYSTEM.md for the whole system; RELEASING.md for build and
  ship"), in the same Build.
- **The system document owns what crosses Apps**: the parts list, connections, data stores, trust
  boundaries, approvals, backups and the recovery runbook, and the inventory tables the check
  reads.
- **Each App's notes own how that App behaves**: what the owner sees, its options, its feature
  rounds and their reasons (`cain/DOCS.md`, `harness/DOCS.md`, `keeper/DOCS.md`,
  `surface/README.md`). `RELEASING.md` owns build, ship and the rules on `main`.
- **Nothing said twice.** The system document gives a fact once, in one line, and points at the
  heading that explains it. Where a runbook step needs a command, the command is in the runbook
  (a fresh session needs it in one place) and the DOCS heading is cited for the why. When a DOCS
  file and the system document disagree, the code decides and both are fixed in the same Build.
- **Changes travel together.** A Build that adds a route, key, store or part adds its row in the
  same pull request; the check makes that so. The same Build updates the App's own notes as it
  does today.

## 5. How the work lands

Each a separate Build on the owner's go, in this order:

1. `docs/SYSTEM.md` with the recovery runbook (section 1) only, and the pointer lines in
   `README.md` and `CLAUDE.md`. No App version changes (no App folder is touched).
2. The rest of the outline (section 2) with the inventory tables.
3. The check script, its test, and the ignore list, landing once the tables are complete so it is
   green from its first run.

## 6. Open questions

1. **Phone access to a container command.** The runbook uses the SSH App's terminal page from the
   phone for Keeper's re-entry commands and Harness's degraded ledger restore. Is that the
   intended phone path, or should those commands get a Cain-run form (like
   `keeper.sh fastpath migrate-restore`) so no terminal is needed?
2. **Missing rotation steps.** No written procedure exists for Cain's `github_token`,
   `pc_jobs_token`, or the Discord bot token (held by both Cain and Harness, with the link's keys
   derived from it). Should the first Build write them into the system document's runbook, or
   into `cain/DOCS.md`?
3. **The record keeper has no outside signal.** A stalled record keeper shows only in Cain's log
   and in missing commits. `claude/stop-signals-design` covers stuck jobs; should it also cover
   the record keeper, or is the missing nightly commit enough?
4. **Keeper's `watch` option still names Cain** (`keeper/config.yaml`), while the link registers
   no App with it (section 1.0). Should the system document record Keeper as idle until an App is
   added to `WATCHED`, and should that option change?
5. **Where the surface exporter runs.** `surface/README.md` says the exporter, its key and its
   upload records are on the Pi, but no App starts it. The system document needs one place for it:
   a declared component until the record keeper runs it.
6. **The deploy key from the phone.** `RELEASING.md` says a remade deploy key is added at the
   owner's PC. GitHub's web page works from the phone too. Can the runbook say phone, or is the PC
   a deliberate rule?
7. **A whole-Pi restore** is untested (`keeper/DOCS.md`, "Restoring"). The runbook covers one App
   at a time. A section for losing the Pi waits on that being tried by the system, not the owner.
8. **Python data discovery** reads only literal names joined to `data_dir`. A store whose name is
   built at run time would be missed. Is a short list of such names in the script acceptable, or
   should Harness keep its store names in one module the check reads?
