# Design: one system document, with a recovery runbook first

Status: design only. Nothing here is built. This change touches this one file. The system document
(`docs/SYSTEM.md`), the manifests and the check script are later Builds, each on the owner's go
(section 5).

Why: the repository has notes for each part (`README.md`, `cain/DOCS.md`, `harness/DOCS.md`,
`keeper/DOCS.md`, `surface/README.md`, and `RELEASING.md` for build and ship) but no single
description of the whole system. A fresh session can't run or recover the system from the
repository alone. The adopted roadmap asks for a smaller-scope system document, a minimal recovery
runbook written first, and a CI check that keeps the document true.

## Review round 1: where each point is closed

| # | Point | Closed in |
|---|---|---|
| 1 | Whole-Pi loss: where backups live, a copy off the Pi, the restore path | 1.6 |
| 2 | Way A sticks: auto-update off, then way B; each App's loss and how to stop it first | 1.0 (way A), the "Before a restore" table in 1.1 to 1.4 |
| 3 | Way B's data rule; a joint restore names a matching pair | 1.0 (way B, joint restore) |
| 4 | Every step has an actor who can do it in that failure; container commands get a Cain-run form; dark paths marked | 0, 1.0 (actors, container commands), the "Goes dark when" column in 1.1 to 1.5 |
| 5 | Secrets stated, not ruled | 1.0 (secrets as they are), 1.7 |
| 6 | Missing rotation steps written in the first Build; the shared bot token | 1.7, 5 |
| 7 | An outside signal for the record keeper; a home for the exporter | 1.2, 1.5 |
| 8 | The check reads a declared manifest | 3 |
| 9 | Each step ends with the sign it worked; rehearsable steps marked | 0, every step in section 1 |

Paths are relative to the repository root. `opt/` means `cain/rootfs/opt/cain/`. `hz/` means
`harness/app/harness/`. `kp/` means `keeper/rootfs/opt/keeper/`.

## 0. Rules this design keeps

- No new paid service, account or key. No new tap, card or approval. No drill the owner runs.
  Where a step needs the owner, it is a step that already exists today (a restore on Home
  Assistant's backup page, a value pasted into an App's options, a Ship tap).
- Every step names who does it, chosen so that actor still works in that failure:
  - **auto**: a cloud session Cain starts, with only today's access (the Home Assistant
    connector, GitHub). Works while Cain's App is down only if the job was started before, or by
    the owner from the phone.
  - **Cain**: Cain's own session inside his App. Down whenever Cain's App is down.
  - **phone only**: only the owner, from the phone (the Home Assistant app, Healthchecks, Discord,
    a web page). Used where no session can reach what the step needs.
- Every step ends with **Worked when:** and the sign that shows it worked. A step the system can
  rehearse on a copy says **Rehearsable:** and how.
- No secret values in this document or the system document: key names and where they live only.
- No personal details. The owner is "the owner". Plain words, no em dashes.
- Left to other open design branches, referenced, not repeated: `claude/stop-signals-design`,
  `claude/cheap-watches-design`, `claude/outage-log-design`, `claude/injection-records-design`
  (its revoke-and-rotate runbook), `claude/tools-default-deny-design`,
  `claude/alarms-approvals-off-discord-design` (pull request 114).

## 1. The minimal recovery runbook

### 1.0 Read this first

The system is three Home Assistant Apps on one Pi, plus one part on Cloudflare:

| Part | Folder | Slug |
|---|---|---|
| Cain, the chief of staff, with the record keeper inside | `cain/` | `0fcc2575_cain` |
| Harness, the calendar specialist | `harness/` | `0fcc2575_harness` |
| Keeper, the keeper of installs | `keeper/` | `0fcc2575_keeper` |
| Surface, the read-only snapshot site | `surface/` | Cloudflare Worker `surface-snapshot`, Pages project `surface` |

Facts every recovery rests on:

- **What gets installed is `main`.** Home Assistant offers an update when `version` in an App's
  `config.yaml` changes on `main` (`RELEASING.md`, top).
- **Each App's state is its `/data`.** A Home Assistant backup of the App holds its `/data`, minus
  the patterns in that App's `backup_exclude` (its `config.yaml`).
- **The Ship job takes a backup before every install** (`RELEASING.md`, Ship step 4), named for
  that update.
- **Keeper rolls back no App today.** The link registers only the Apps in `KEEPER_WATCHES`, which
  is `WATCHED` minus Cain (`opt/link/ship-pass.ts`), and `WATCHED` holds only Cain. So every way
  back below is done by hand.
- **One installer at a time** (`RELEASING.md`, "If Home Assistant's connector lapses"): no restore
  or install while a Ship run is live or Keeper's log shows a live claim.

**Way A: restore the backup** (phone only: no session can restore a backup).

1. Before a restore: the App's "Before a restore" table (1.1 to 1.4) says what the restore loses
   and how to stop further loss first.
2. Settings, System, Backups, the backup named for that App's last update, restore that App only.
   Worked when: the App page shows the old version, started.
3. On the App page, check Auto update is off (the setup leaves it off: `cain/DOCS.md`, "Set up
   (once)"; `harness/DOCS.md`, first steps). Worked when: the switch shows off.
4. Home Assistant now offers the bad version again. Leave it. Way B follows at once, so `main`
   offers a good version above it. Worked when: the offered update is the reverted version.

**Way B: roll forward by a revert** (auto, then the existing Ship tap).

A Build session opens a pull request that reverts the bad change and steps the version up once more
(versions only go up: `.github/scripts/check_pr.py`). It keeps all data. The data rule:

- Revert only when the bad release changed no data format (no ledger schema step, no new shape of
  a stored file), or when the revert carries a step back for it.
- Otherwise use way A, then way B.

Worked when: the `pytest`, `bun` and `pr` checks pass, the owner taps Ship, and the App page shows
the new version started. Rehearsable: CI runs the reverted code on every pull request.

Way B needs Cain up to show the Ship card. While Cain can't stay up, way A on Cain comes first.

**A joint restore** (Cain and Harness updated in one Ship run): restore a matching pair, Cain's and
Harness's backups from that same Ship run. Each backup's detail on the backups page lists the App
version it holds; the pair must hold the two versions last installed together. Restore Cain's first.
Worked when: both App pages show those two versions, started, and Harness's next message reaches
Discord through Cain.

**Restart before restore.** Most stops clear with a restart: Settings, Apps, the App, Restart
(phone only). Worked when: the alarm clears within 5 minutes.

**Container commands.** A step that needs a command inside an App's container gets a Cain-run
form (`/opt/cain/keeper.sh ...`), so no SSH terminal is needed. Where Cain is the part that is down,
Cain is restored first. The forms are App code, built in their own Build (section 5); until then
the step's SSH App terminal form (phone) stays the fallback, named where it applies.

**What auto can reach.** No cloud session reaches Home Assistant's internal network, the Pi or
Cloudflare. A session reads Home Assistant through the claude.ai connector (App logs, App state,
update entities) and GitHub for this repository.

**Secrets as they are.** Two facts, recorded, not changed by this design:

- Cain's GitHub token, like every App option, is readable on Cain's App info page in Home
  Assistant (`ha_get_app`). Sessions are told never to read it (`RELEASING.md`, Ship step 4), but
  anyone who can open that page can. Moving the token off the info page is its own item.
- Every App backup carries that App's secrets: `/data/options.json` (every option, keys
  included), Harness's `/data/secrets.json`, Cain's `/data/link/discord.env`. A backup, and any
  copy of it off the Pi (1.6), is as secret as the keys it holds.

### 1.1 Cain

**How to tell it is down**

| Sign | Where | Who | Goes dark when |
|---|---|---|---|
| The `probe_heartbeat_url` check goes down: Cain's parts stopped (session, Discord plugin, tmux, the link's gateway) | Healthchecks, to the phone (`cain/DOCS.md`, "What 0.14.0 does: liveness alarms") | phone only | never: Healthchecks is off the Pi |
| The `heartbeat_url` check goes down, or gets a fail ping: the App or the Pi stopped | Healthchecks (`cain/DOCS.md`, "Security watch") | phone only | never: Healthchecks is off the Pi |
| An alarm push ("Cain is stopped", "Cain isn't answering", ...) and the same alarm in Discord from the bot | sent by Cain's App itself (`opt/notice.sh`, `opt/alert.sh`; `cain/DOCS.md`, "If Cain stops") | phone only | Cain's App stops: it dies with the App it reports on |
| Harness says Cain's App or its Discord link is down | Discord, from Harness (`hz/watch.py`) | phone only | Harness or Discord is down |
| Log lines: `Cain isn't started: <why>`, `Cain stopped with exit code N`, `[cain] link: Discord closed the connection` | Cain App, Log tab | auto, phone | Home Assistant or the Pi is down |
| The App state is not started | App page, update entity | auto, phone | Home Assistant or the Pi is down |

**Restore the last good release**

1. Restart (phone only). Worked when: the alarm clears and the `probe_heartbeat_url` check is up
   within 5 minutes.
2. If the restart doesn't clear it, or the stop came with an update: way A, then way B (1.0).
   With Harness updated in the same run, a joint restore.

**Before a restore**

| A restore loses | Stop further loss first |
|---|---|
| Cards, Ship pass records and transcripts since the backup (cards come again; the newest is the one to answer); record requests still in `/data/record-queue`; the deploy key and Ship key (never in a backup) | Take a partial backup of Cain as he is now (phone only: Backups, Create backup, Cain only; worked when: it is listed with the current time). Let the record queue empty first if Cain is up (Cain: `record.sh status <id>` shows each request applied). |

**Restore data from backup**

What `/data` holds, all in the backup unless marked: `/data/link` (cards, watch, requests,
landings, the bot token; not `deploy_key*`, `ship.key*`), `/data/trust` (Ship pass records, stop,
reviewed, Keeper enrollment), the record keeper's stores (1.2), `/data/cain` (Claude sign-in,
transcripts), `/data/work`, `/data/jobs`, `/data/pc-jobs*`, `/data/review-*`, `/data/codex`,
`/data/gate`, `/data/probe`, `/data/security`, `/data/keys.json`, `/data/c1`, `/data/options.json`.
The full list moves to Cain's manifest (section 3).

After the restore:

1. **New deploy key** (Cain finds it in the link's log; phone only adds it). GitHub, the
   repository's Settings, Deploy keys, add the new key with write access, delete the old one; never
   with `gh` or another OAuth app's token (`RELEASING.md`, "If the deploy key is remade, or GitHub
   loses it"). Worked when: the next Ship tap lands on `main`.
2. **New Ship key** (auto, then phone only). A Build writes the fingerprint from the link's log
   line `Ship key fingerprint: ...` into `cain/SHIP_KEY_FINGERPRINT`; once it lands, the owner pastes
   `Ship key (public): ...` into Keeper's `ship_public_key` option (`RELEASING.md`, "If the Ship key
   is remade"). Worked when: the link's log shows no refused Ship token. Keeper's `key-confirm`
   (1.4) waits, since Keeper watches nothing.
3. **Claude sign-in** if it lapsed (phone only, the panel). Worked when: the
   `probe_heartbeat_url` check is up.

### 1.2 The record keeper

`opt/record/main.ts`, run in a loop inside Cain's App (`cain/rootfs/etc/services.d/cain/run`). It
is the only writer of the private record repository (`RECORD_REMOTE`, branch `main`). The record on
GitHub is the authority; `/data/record` is at most a minute behind.

**How to tell it is down**

| Sign | Where | Who | Goes dark when |
|---|---|---|---|
| The record heartbeat check goes down (new, below) | Healthchecks | phone only | never: Healthchecks is off the Pi |
| No `Nightly record check` commit after 02:30 local time | the record repository on GitHub | auto (with read access to the record), phone | never: GitHub is off the Pi |
| `[record]` log lines: `no GitHub token in the add-on's options yet`, `push didn't land`, `gave up this round after three tries`, `cycle error` | Cain App, Log tab | auto, phone | Home Assistant or the Pi is down |
| `record.sh status <id>` stays `waiting` | Cain's session | Cain | Cain's App is down |

**The outside signal.** The record keeper pings a heartbeat check in the Healthchecks project
already in use, once after each push that lands. The nightly check pushes every day, so the check's
period is 1 day with a few hours' grace. Its ping address goes in a new Cain option,
`record_heartbeat_url`, like `heartbeat_url`; the owner pastes it, an existing kind of step. Built
in its own Build (section 5).

**Restore the last good release.** It ships inside Cain: 1.1.

**Before a restore**: as Cain (1.1). Anything already on GitHub is never lost.

**Restore data.** Nothing by hand:

- `/data/record` lost or stale: it clones again and resets to `origin/main` each round.
- `/data/record-holds.json` corrupt or old: set aside and rebuilt from the record's
  `state/holds.json` (`opt/record/main.ts`).
- Requests apply at most once (`log/requests/` in the record), so a queue from a backup is safe to
  send again.

Worked when: a new commit by the record keeper appears on the record repository and the heartbeat
check is up. Rehearsable: a test runs the keeper on a copy with `/data/record` removed.

**The usual fix**: an expired or revoked `github_token`. Its rotation steps are in 1.7.

### 1.3 Harness

**How to tell it is down**

| Sign | Where | Who | Goes dark when |
|---|---|---|---|
| "The calendar specialist (Harness) hasn't answered for ...", then at 30 minutes "Harness is still down" | Discord, from Cain's link (`opt/link/watch.ts`) | phone only | Cain's App or Discord is down |
| No morning digest | Discord | phone only | Discord is down |
| `Harness started without its records, so calendar work is off ...` | Discord, from Harness (`hz/__main__.py`) | phone only | Discord is down |
| Log lines: `the specialist couldn't start (...)`, `tick failed (<n> in a row)`, `Harness stopped with exit code N` | Harness App, Log tab | auto, phone | Home Assistant or the Pi is down |
| The App is stopped (after a non-zero exit it is not restarted in a loop) | App page | auto, phone | Home Assistant or the Pi is down |
| The status page says degraded, migration waiting, restore staged or fenced | Open Web UI on the App page (`hz/setup_web.py`) | phone only | Home Assistant or the Pi is down |

**Restore the last good release**

1. Restart (phone only). Worked when: Cain's link posts that Harness answers again, or the status
   page shows normal.
2. Way A, then way B (1.0). With Cain updated in the same run, a joint restore.

**Before a restore**

| A restore loses | Stop further loss first |
|---|---|
| Ledger rows since the backup: jobs, approvals, receipts, rules, key changes. Calendar writes already made stay on the calendars, but the ledger forgets them, so a card may come again | If the bad release is writing wrong calendar events, stop Harness first (phone only: App page, Stop; worked when: the page shows stopped). Then take a partial backup of Harness as it is now (phone only; worked when: it is listed with the current time). |

**Restore data from backup**

`/data` holds the ledger `harness.sqlite` (with `-wal`, `-shm`), the vault `secrets.json`,
`family.json`, `discord.json`, the tap journal, the ledger copies taken before each migration
(newest 3) and the migration's own files (`hz/migrate.py`). The full list moves to Harness's
manifest (section 3). Two restores, smallest first:

1. **The ledger alone, from a copy taken before a migration.** Cain runs
   `/opt/cain/keeper.sh fastpath migrate-restore <schema> <build>`, which posts a card; the owner's
   existing *Put them back* tap stages it, and Harness swaps it in at its next start
   (`harness/DOCS.md`, "At install: the rehearsal is self-serve, and a backup comes first").
   With Harness too degraded to post the card, a Cain-run form that stages the same restore
   (1.0, container commands); until it ships, the SSH App terminal (phone only):
   `sudo docker exec "$(sudo docker ps --format '{{.Names}}' | grep 0fcc2575_harness)" python3 -m harness.migrate /data/harness.sqlite --restore <schema> <build>`,
   then restart Harness. Worked when: the status page shows the schema of that copy and no
   restore staged. Rehearsable: `keeper.sh fastpath migrate-check` already runs a migration on a
   copy.
2. **The whole `/data`**: way A. Worked when: as way A.

### 1.4 Keeper

Keeper watches no App today (1.0), so a Keeper outage stops no install and loses no rollback.

**How to tell it is down**

| Sign | Where | Who | Goes dark when |
|---|---|---|---|
| The `hc_deadman` check goes down, or gets "Keeper's poll loop hasn't completed for N minutes" | Healthchecks (`keeper/DOCS.md`, "What you must set before it can arm") | phone only | never: Healthchecks is off the Pi |
| The `hc_done` check goes down | Healthchecks | phone only | never |
| Log lines: `a poll failed`, `THE POLL LOOP HASN'T COMPLETED FOR OVER 3 MINUTES`, `no Supervisor token` | Keeper App, Log tab | auto, phone | Home Assistant or the Pi is down |
| What Keeper itself watches | none | none | dark today: Keeper watches no App |

**Restore the last good release.** Never restore or install Keeper while its log shows an open
install.

1. Restart (phone only). Worked when: the `hc_done` check is up.
2. Way A, then way B (1.0).

**Before a restore**

| A restore loses | Stop further loss first |
|---|---|
| Attempts and spent tokens since the backup; `/data/hc-key*`, `/data/backup-keys/` and `/data/drill-spent/` (never in a backup), so every backup Keeper made before is unusable | Nothing is watched, so nothing more is lost while it waits. Take a partial backup first (phone only). |

**Restore data from backup.** `/data/state.json` is in the backup. Afterwards Keeper isn't armable
until its Healthchecks read-only key is entered (`hc-key`) and the Ship key confirmed
(`key-confirm`). Neither is needed for recovery while Keeper watches nothing, and both stay out of
this runbook: `key-confirm` is kept inside Keeper's container on purpose, so that nothing outside
it can change the key Keeper trusts (`keeper/DOCS.md`, "The claim record: the cancel, the lock,
the counter and re-enrollment (0.1.8)"). Whether to arm again is the owner's own later choice.
Worked when: the `hc_done` check is up.

### 1.5 Surface

Three parts (`surface/README.md`): the exporter (`surface/export/`), the Worker `surface-snapshot`
with one Durable Object, and the web app, Pages project `surface`. Both hostnames sit behind
Cloudflare Access. No workflow deploys anything.

**The exporter's home.** No App starts the exporter today; it runs by hand where its key is. Its
home is a feed inside Cain's App, once that ships (its own Build). Until then the system document
lists it as a declared part (section 3).

**How to tell it is down**

| Sign | Where | Who | Goes dark when |
|---|---|---|---|
| "No snapshot could be read.", "This snapshot could not be verified ..." or a stale banner (over 30 minutes) | the app on the phone | phone only | never: Cloudflare is off the Pi |
| `upload: 3 pushes in a row have failed ...` | the exporter's output | whoever runs it | the exporter isn't running |
| `SURFACE ALARM: ...` lines, 503 answers | Cloudflare, the Worker's logs | phone only | never |

**Restore the last good release** (phone only): Cloudflare's dashboard, Workers and Pages, the
deployment's Rollback, for the Worker and for the Pages project (`surface/README.md`, "Deploy").
Worked when: the app shows a snapshot with no error.

**Restore data.** The store holds one snapshot, no history and no backup: it is rebuilt from the
record by running the exporter again, a dry run then the existing approved `--put`
(`surface/README.md`, "Recovering a wedged store"). Worked when: the app shows a fresh snapshot.

### 1.6 Whole-Pi loss

**Where backups physically live.** On the Pi's own card or disk, in Home Assistant's backup folder,
beside everything they back up. Losing the card or disk loses every backup with it, unless a copy is
kept off the Pi.

**A copy off the Pi** (its own item, not this design's Build). Home Assistant can already keep each
backup in a second place at no cost: a network folder at home (Settings, System, Storage, Add
network storage, used for backups), or a free cloud-drive backup location if one is set up. Setting
one up is a one-time step in Home Assistant's settings. Worked when: the backups page lists that
location beside the Pi's own. The copy carries every secret its backups hold (1.0).

**The restore path.** Untested: none has been run (`keeper/DOCS.md`, "Restoring"). Marked untested
until the system rehearses it.

1. A new card or disk with Home Assistant OS on it, in the Pi (phone only, and hands on the Pi:
   the one step no session can do). Worked when: the Home Assistant app finds the new install.
2. On the new install's first page, in the phone's browser, choose restore from a backup and pick
   the newest full backup from the off-Pi location (phone only). Worked when: the three App pages
   show their versions, started.
3. Then as after a Cain restore (1.1, after the restore): new deploy key, new Ship key, Claude
   sign-in. Worked when: as there.

### 1.7 Keys: where each lives and where its rotation steps are

| Key | Lives in | Rotation steps |
|---|---|---|
| Cain `github_token` (record repository) | Cain's options | below (to be written into the system document) |
| Cain `pc_jobs_token` | Cain's options | below (to be written into the system document) |
| Discord bot token (Cain and Harness hold the same one) | Cain `/data/link/discord.env`; Harness `/data/secrets.json` | below (to be written into the system document) |
| Cain `gemini_api_key`, `perplexity_api_key`, `anthropic_api_key` | Cain's options | `opt/CLAUDE.md`, "Outside reviews" |
| Cain `heartbeat_url`, `probe_heartbeat_url` | Cain's options | `cain/DOCS.md`, "Security watch"; "What 0.14.0 does: liveness alarms" |
| Cain `notice_hook` | Cain's options; the automation's webhook id | `cain/DOCS.md`, "If Cain stops" |
| Cain `keeper_token` and Keeper `tokens` (one value) | both Apps' options | `cain/DOCS.md`, "What 0.19.0 does: working with the Keeper" |
| Deploy key | `/data/link/deploy_key`, never in a backup | `RELEASING.md`, "If the deploy key is remade, or GitHub loses it" |
| Ship key | `/data/link/ship.key`, never in a backup | `RELEASING.md`, "If the Ship key is remade" |
| Claude sign-in, ChatGPT sign-in | `/data/cain/.claude/`, `/data/codex` | `cain/DOCS.md`, "Set up (once)"; the panel's `/codex` page |
| Harness panel keys (`hz/vault.py`, `FIELDS`) | Harness `/data/secrets.json` | `harness/DOCS.md`, "Changing a key later" |
| Family push key | Home Assistant `secrets.yaml` (`harness_family_key`); Harness keeps its hash | `harness/DOCS.md`, "Family calendar (from Home Assistant)" |
| Keeper `hc_done`, `hc_deadman`, `hc_failed`; its read-only key `/data/hc-key` | Keeper's options; `/data/hc-key`, never in a backup | `keeper/DOCS.md`, "What you must set before it can arm" |
| Surface signing key, Worker settings, exporter environment, Cloudflare tokens | beside the exporter; Cloudflare Worker secrets; the operator's environment | `surface/README.md`, "The signature", "The Worker's settings", "Runbook (eighth round)" |

**The missing rotation steps.** A search of the per-App notes and `RELEASING.md` at this branch's
base finds no written rotation steps for `github_token`, `pc_jobs_token` or the Discord bot token
(Cain's security watch names only where each is set: `opt/security/core.ts`). The first Build
searches again, and writes these into the system document's runbook:

- **`github_token`** (phone only, then Cain): make a new fine-grained token for the record
  repository only, Contents read and write; paste it into Cain's `github_token` option; restart
  Cain; revoke the old token on GitHub. Cain records its expiry with
  `/opt/cain/keeper.sh key-expiry github_token <YYYY-MM-DD>`. Worked when: a new commit by the
  record keeper lands on the record repository.
- **`pc_jobs_token`** (phone only, then Cain): the same, for the PC job queue repository only
  (`cain/docs/pc-jobs.md`, setup step 3), into `pc_jobs_token`; then
  `keeper.sh key-expiry pc_jobs_token <YYYY-MM-DD>`. Worked when: the PC job keeper's log shows a
  round that fetched the queue.
- **The Discord bot token** (phone only). Both Apps hold the same token, and the link's signing and
  handover keys are derived from it, so both Apps change at once: reset the token on Discord's
  developer page; set it in Cain's Discord setup on his panel; paste it into Harness's panel and
  approve its existing key-change card; restart both. Until both hold the new token, Harness's
  messages to Cain fail. Worked when: Harness's next message reaches Discord through Cain, and
  the bot is online. The exposure, stated: one leak of this token, from either App or either App's
  backup, exposes both Apps' Discord identity and the keys derived from it.

Key ages for Cain's keys are tracked in `/data/keys.json` (`cain/DOCS.md`, "Security watch"). The
revoke-and-rotate runbook for a compromise is in `claude/injection-records-design`.

## 2. The outline of the system document

`docs/SYSTEM.md`, smaller scope. Each section is short, says what is true now, and points at the
per-App notes for detail. In order:

1. **Recovery runbook.** Section 1, moved in whole.
2. **The parts.** Three or four lines per part: what it does, its folder, its slug or host, and a
   link to its manifest (section 3), which holds its routes, keys, stores and outside parts.
3. **How the parts connect.** One table: from, to, address and port, what authenticates it, what
   travels.
4. **Backups and recovery.** What each `backup_exclude` leaves out and why, the backup before each
   install, where backups live (1.6), and a pointer to section 1.
5. **Trust boundaries.** Where a request crosses into more trust and what checks it: Cloudflare
   Access, Home Assistant's Ingress proxy, the internal App network and the per-route caller sets
   (`opt/link/auth.ts`), root's parts against Cain's own session, the GitHub rulesets on `main`.
6. **Who approves what.** Each approval that exists today, who gives it, where it is enforced.

Later work attaches here: threat model mapping as a column of the trust boundaries table; uptime
targets as a column of the parts section; fault drills the system runs on its own as a section after
recovery; the routes off Discord when `claude/alarms-approvals-off-discord-design` lands.

## 3. The CI check, reading a declared manifest

**The manifests.** Each part declares, in one machine-readable list, its routes, keys, stores and
outside parts: `docs/manifest/cain.yaml`, `harness.yaml`, `keeper.yaml`, `surface.yaml`. They live
under `docs/`, not in the App folders, so a manifest change steps no App version. Each entry has a
kind (`route`, `key`, `store`, `outside`), a name, and for a route its port and method. An item the
code can't show (the Cloudflare parts, the Healthchecks checks, the backups and their off-Pi copy,
the record repository, the PC worker, the cloud sessions, the exporter until it has its home) is an
entry with `declared: <reason>`.

**The check**, `.github/scripts/check_system_doc.py`, Python standard library plus PyYAML (already
in `.github/ci/requirements.txt`). It only reads files; it runs and imports nothing from the Apps.
It fails, naming each gap:

1. **Manifest against code, both ways**, where the code can be parsed: an item in the code with no
   manifest entry, and a manifest entry (not `declared`) that matches nothing in the code. What it
   parses:
   - routes: the route tables in `opt/link/http.ts` and `opt/link/main.ts`, `kp/server.ts`,
     `hz/handover.py` (`ROUTES`), `hz/family.py`, `hz/setup_web.py`, `surface/worker/src/worker.ts`
     (`ROUTES`), and `cain/rootfs/etc/nginx/nginx.conf`; and any file that starts a server with no
     rule fails ("a server starts in <file>: add a rule or a declared entry");
   - keys: each `password` or `password?` option in a `config.yaml`, Harness's `FIELDS` in
     `hz/vault.py`, the Worker's `Env`, the exporter's `PUT_ENV` and `PUT_HOST_ENV`;
   - stores: string literals starting `/data/`, cut to the first path segment, in TypeScript and
     shell under `cain/rootfs/` and `keeper/rootfs/`, and `os.path.join(data_dir, "<name>")` in
     Harness. A store whose name is built at run time is a `declared` entry.
2. **The config facts the runbook depends on**, each against the manifest that states it:
   Keeper's watch list (`WATCHED` and `KEEPER_WATCHES` in `opt/link/ship-pass.ts`, and the `watch`
   option in `keeper/config.yaml`), each App's `backup_exclude` patterns, and every option name the
   runbook cites, which must exist in that App's `config.yaml`.
3. **Every quoted heading** the system document cites in a per-App note exists in that file.
4. **Every `declared` entry has a reason.**

It runs in the existing required `pytest` job, by a new test `tests/test_system_doc.py` that runs
the script and asserts it passes, with small fixture cases (a route added, a key added, a stale
entry). No workflow file changes, no new check name. By hand:
`python .github/scripts/check_system_doc.py`, one line per gap, exit 1 on any. It doesn't judge
the prose, check a runbook step works, or call any service.

## 4. Where the document lives, and the per-App notes

- `docs/SYSTEM.md`, beside `docs/design/`, with the manifests in `docs/manifest/`. `README.md` and
  `CLAUDE.md` each get one line pointing at it, in the same Build.
- The system document owns what crosses parts: the runbook, the parts list, connections, backups,
  trust boundaries and approvals. The manifests own the inventory.
- Each App's notes own how that App behaves. `RELEASING.md` owns build, ship and the rules on
  `main`.
- Nothing said twice: a fact is given once and points at the heading that explains it, except a
  runbook command, which a fresh session needs in one place. When notes disagree, the code decides
  and both are fixed in the same Build.
- A Build that adds a route, key, store or part adds its manifest entry in the same pull request;
  the check makes that so.

## 5. How the work lands

Each a separate Build on the owner's go, in this order:

1. `docs/SYSTEM.md` with the recovery runbook (section 1), including the three rotation steps of
   1.7 after searching again that they are still missing, and the pointer lines in `README.md`
   and `CLAUDE.md`. No App version changes.
2. The rest of the outline (section 2) and the manifests.
3. The check script and its test, once the manifests are complete, so it is green from its first
   run.

Their own items, outside this design's Builds: the Cain-run forms for container commands (1.0);
the record heartbeat and its option (1.2); the exporter's feed inside Cain's App (1.5); the off-Pi
backup copy (1.6); moving the GitHub token off the info page (1.0). Also filed already, and not
part of this design: moving the record keeper's storage out of Cain's backup, and giving Keeper an
App to watch.

## 6. Open questions

1. **The deploy key from the phone.** `RELEASING.md` says a remade deploy key is added at the
   owner's PC. GitHub's web page works from the phone too, and this runbook says phone. Is the PC a
   deliberate rule?
2. **Keeper's `watch` option still names Cain** (`keeper/config.yaml`), while the link registers no
   App with it. The manifest states the watch list as the code has it; should the option change?
