# Design: one system document, with a recovery runbook first

Status: design only; nothing here is built. The system document, the manifests and the check
script are later Builds, each on the owner's go (section 5).

Why: the repository has notes for each part but no single description of the whole system, so a
fresh session can't run or recover it from the repository alone. The adopted roadmap asks for a
smaller-scope system document, a minimal recovery runbook written first, and a CI check that keeps
the document true.

## Review round 2: where each point is closed

Round 1's table is in this file's history.

| # | Point | Closed in |
|---|---|---|
| 1 | Off-Pi backups encrypted, the key's place, a monthly check | 1.6 |
| 2 | No container commands; `key-confirm`'s actor | 0, 1.0, 1.3, 1.4 |
| 3 | The `Changes data format` line decides way B | 1.0 (way B), 5 |
| 4 | Way A in order; no card for the bad head; break glass | 1.0 (way A) |
| 5 | CI covers the repository; live facts read each morning | 1.0 (live facts), 3 |
| 6 | Rotation steps written; the shared bot token | 1.7 |
| 7 | Scheduled record heartbeat; site freshness; ping URL by name | 1.2, 1.5, 1.7 |
| 8 | Way A's loss stated; way B preferred on `no` | 1.0, 1.1 to 1.4 |
| 9 | One live detection path per failure, checked | 0, 1.4, 1.6, 3 |

Paths are relative to the repository root. `opt/` means `cain/rootfs/opt/cain/`. `hz/` means
`harness/app/harness/`. `kp/` means `keeper/rootfs/opt/keeper/`.

## 0. Rules this design keeps

- No new paid service, account or key. No new tap, card or approval. No drill the owner runs.
  A step that needs the owner is one that exists today (a restore, a pasted option, a Ship tap).
- Every step names who does it, chosen so that actor still works in that failure:
  - **auto**: a cloud session Cain starts, with today's access (the Home Assistant connector,
    GitHub). While Cain's App is down, only if started before or by the owner from the phone.
  - **Cain**: Cain's own session inside his App, and his existing root-side commands
    (`/opt/cain/keeper.sh ...`). Down whenever Cain's App is down.
  - **phone only**: only the owner, from the phone: the Home Assistant app's own pages,
    Healthchecks, Discord, a web page. Never an SSH terminal.
- Every step ends with **Worked when:** and the sign that shows it worked. A step the system can
  rehearse on a copy says **Rehearsable:** and how.
- Every failure keeps at least one live detection path: in its "How to tell" table, at least one
  row's "Goes dark when" is not that failure. The manifest test checks it (section 3).
- No secret values: key names and where they live only. No personal details. No em dashes.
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
- **Keeper rolls back no App today.** The link registers only `KEEPER_WATCHES`, `WATCHED` minus
  Cain (`opt/link/ship-pass.ts`), and `WATCHED` holds only Cain. Every way back is by hand.
- **One installer at a time** (`RELEASING.md`, "If Home Assistant's connector lapses"): no restore
  or install while a Ship run is live or Keeper's log shows a live claim.

**Way B: roll forward by a revert** (auto, then the existing Ship tap). It keeps all data, so it is
preferred whenever the bad release's data line says `no`.

A Build session opens a pull request that reverts the bad change and steps the version up once more
(versions only go up: `.github/scripts/check_pr.py`).

**The data line.** Every release's pull request carries the required line `Changes data format: yes`
or `Changes data format: no`, checked by CI. A change to a stored file's shape, a ledger schema, the
meaning of stored values or an invariant of stored data is `yes`. The runbook reads the bad
release's line: `no` means way B alone; `yes`, or no line (a release from before it), means way A.
This design only describes the line; the template and the check change in their own Build.

Worked when: the `pytest`, `bun` and `pr` checks pass, the owner taps Ship, and the App page shows
the new version started. Rehearsable: CI runs the reverted code on every pull request.

Way B needs Cain up to show the Ship card. While Cain can't stay up, way A on Cain comes first.

**Way A: restore the backup** (phone only: no session can restore a backup). Way A always loses
every write the App made after the backup; each App's "Before a restore" table (1.1 to 1.4) says
what that is. In this order:

1. On the App page, turn Auto update off, noting whether it was on. Worked when: the switch shows
   off.
2. Stop further loss, as the App's "Before a restore" table says.
3. Settings, System, Backups, the backup named for that App's last update, restore that App only.
   Worked when: the App page shows the old version, started.
4. Land the revert by way B. Until it installs, Home Assistant offers the bad version again: leave
   it. Cain shows no Ship card for the bad head (a head in `main` that never installed is otherwise
   carded again, Cain 0.20.2 in `RELEASING.md`). Worked when: `main` holds the revert.
5. Install the revert (the Ship run of step 4 does it). Worked when: the App page shows the revert's
   version, started.
6. Turn Auto update back on only if it was on at step 1. Worked when: the switch shows as it was.

When no session can land a revert (Cain is down and way A on Cain did not bring him up), there is no
phone-only way. The one way is the existing break glass, a laptop session at the owner's PC on the
owner's OK (`RELEASING.md`, "Break glass (the link can't ship)").

**A joint restore** (Cain and Harness updated in one Ship run): restore Cain's and Harness's backups
from that Ship run, a pair holding the two versions last installed together (each backup's detail
lists its version). Cain's first. Worked when: both App pages show those two versions, started, and
Harness's next message reaches Discord through Cain. Taking the two backups together is P221's,
not this design's.

**Restart before restore** (phone only): Settings, Apps, the App, Restart. Worked when: the alarm
clears within 5 minutes.

**No container commands.** Steps use only Home Assistant's own App controls (Start, Stop, Restart,
Auto update, Log, Backups, options, Open Web UI) and Cain's existing root-side commands. Where
neither reaches, the step is phone only, through the Home Assistant app's own pages.

**What auto can reach.** Home Assistant through the claude.ai connector (App logs, App state, update
entities) and GitHub for this repository; never Home Assistant's internal network, the Pi or
Cloudflare.

**Live facts, checked live.** The CI check (section 3) covers the repository only. The facts this
runbook rests on that live in Home Assistant are read by Cain's morning check through his
read-only Home Assistant connector: each App's Auto update, Keeper's `watch` option, the backup
exclusions as Home Assistant has them, and the off-Pi backup schedule (1.6). A fact that differs
from this document, or can't be read, is a line in the morning message.

**Secrets as they are.** Two facts, recorded, not changed by this design:

- Cain's GitHub token, like every App option, is readable on Cain's App info page in Home
  Assistant (`ha_get_app`). Sessions are told never to read it (`RELEASING.md`, Ship step 4), but
  anyone who can open that page can. It is item P143; this document only records it.
- Every App backup carries that App's secrets: `/data/options.json` (every option, keys
  included), Harness's `/data/secrets.json`, Cain's `/data/link/discord.env`. A backup is as secret
  as the keys it holds, so only encrypted backups leave the Pi (1.6).

### 1.1 Cain

**How to tell it is down**

| Sign | Where | Who | Goes dark when |
|---|---|---|---|
| The `probe_heartbeat_url` check goes down: Cain's parts stopped (session, Discord plugin, tmux, the link's gateway) | Healthchecks, to the phone (`cain/DOCS.md`, "What 0.14.0 does: liveness alarms") | phone only | never: Healthchecks is off the Pi |
| The `heartbeat_url` check goes down, or gets a fail ping: the App or the Pi stopped | Healthchecks (`cain/DOCS.md`, "Security watch") | phone only | never: Healthchecks is off the Pi |
| An alarm push ("Cain is stopped", ...), and the same in Discord | Cain's App itself (`opt/notice.sh`, `opt/alert.sh`; `cain/DOCS.md`, "If Cain stops") | phone only | Cain's App stops |
| Harness says Cain's App or its Discord link is down | Discord, from Harness (`hz/watch.py`) | phone only | Harness or Discord is down |
| Log lines (`Cain isn't started: <why>`, `Cain stopped with exit code N`, `[cain] link: Discord closed the connection`), or the App not started | Cain App, Log tab and App page | auto, phone | Home Assistant or the Pi is down |

**Restore the last good release**

1. Restart (phone only). Worked when: the `probe_heartbeat_url` check is up within 5 minutes.
2. If that doesn't clear it, or the stop came with an update: way B if the data line says
   `no`, else way A (1.0). With Harness updated in the same run, a joint restore.

**Before a restore**

| Way A always loses every write after the backup | Stop further loss first |
|---|---|
| Cards, Ship pass records and transcripts (cards come again; the newest is the one to answer); record requests still in `/data/record-queue`; the deploy key and Ship key (never in a backup) | If Cain is up, let the record queue empty (Cain: `record.sh status <id>` shows each applied). Take a partial backup of Cain now (phone only: Backups, Create backup, Cain only; worked when: listed with the current time). |

**Restore data from backup**

All of `/data` is in the backup but `/data/link/deploy_key*` and `/data/link/ship.key*`. The list
of stores is Cain's manifest (section 3).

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

`opt/record/main.ts`, in a loop inside Cain's App, the only writer of the private record repository
(`RECORD_REMOTE`, branch `main`). The record on GitHub is the authority.

**How to tell it is down**

| Sign | Where | Who | Goes dark when |
|---|---|---|---|
| The record heartbeat check goes down (below) | Healthchecks | phone only | never: Healthchecks is off the Pi |
| No `Nightly record check` commit after 02:30 local time | the record repository on GitHub | auto (with read access to the record), phone | never: GitHub is off the Pi |
| `[record]` log lines: `no GitHub token in the add-on's options yet`, `push didn't land`, `gave up this round after three tries`, `cycle error` | Cain App, Log tab | auto, phone | Home Assistant or the Pi is down |
| `record.sh status <id>` stays `waiting` | Cain's session | Cain | Cain's App is down |

**The heartbeat, on a schedule.** The record keeper pings a heartbeat check in the Healthchecks
project already in use once an hour, after a round that ended without error, whether or not it
pushed, so an idle record is not a failure (period 1 hour, grace 2 hours). Its ping address is a new
Cain option, `record_heartbeat_url` (1.7, by name only), pasted by the owner. Its own Build.

**Restore the last good release.** It ships inside Cain: 1.1.

**Before a restore**: as Cain (1.1). Anything already on GitHub is never lost.

**Restore data.** Nothing by hand:

`/data/record` is cloned again and reset to `origin/main` each round; a corrupt
`/data/record-holds.json` is rebuilt from the record's `state/holds.json`; requests apply at most
once (`log/requests/`), so a queue from a backup is safe to send again.

Worked when: a new commit by the record keeper appears on the record repository and the heartbeat
check is up. Rehearsable: a test runs the keeper on a copy with `/data/record` removed.

**The usual fix**: an expired or revoked `github_token`. Its rotation steps are in 1.7.

### 1.3 Harness

**How to tell it is down**

| Sign | Where | Who | Goes dark when |
|---|---|---|---|
| "The calendar specialist (Harness) hasn't answered for ...", then at 30 minutes "Harness is still down" | Discord, from Cain's link (`opt/link/watch.ts`) | phone only | Cain's App or Discord is down |
| No morning digest, or `Harness started without its records, so calendar work is off ...` (`hz/__main__.py`) | Discord, from Harness | phone only | Discord is down |
| Log lines (`the specialist couldn't start (...)`, `tick failed (<n> in a row)`, `Harness stopped with exit code N`), or the App stopped | Harness App, Log tab and App page | auto, phone | Home Assistant or the Pi is down |
| The status page says degraded, migration waiting, restore staged or fenced | Open Web UI on the App page (`hz/setup_web.py`) | phone only | Home Assistant or the Pi is down |

**Restore the last good release**

1. Restart (phone only). Worked when: Cain's link posts that Harness answers again, or the status
   page shows normal.
2. Way B if the data line says `no`, else way A (1.0). With Cain updated in the same run, a joint
   restore.

**Before a restore**

| Way A always loses every write after the backup | Stop further loss first |
|---|---|
| Ledger rows: jobs, approvals, receipts, rules, key changes. Calendar writes already made stay on the calendars, but the ledger forgets them, so a card may come again | If it is writing wrong calendar events, stop Harness (phone only: App page, Stop; worked when: shown stopped). Take a partial backup of Harness now (phone only; worked when: listed with the current time). |

**Restore data from backup**

`/data` holds the ledger `harness.sqlite`, the vault `secrets.json`, the ledger copies taken before
each migration (newest 3) and more, listed in Harness's manifest (section 3). Two restores,
smallest first:

1. **The ledger alone, from a copy taken before a migration.** Cain runs
   `/opt/cain/keeper.sh fastpath migrate-restore <schema> <build>`, which posts a card; the owner's
   existing *Put them back* tap stages it, and Harness swaps it in at its next start
   (`harness/DOCS.md`, "At install: the rehearsal is self-serve, and a backup comes first").
   Worked when: the status page shows the schema of that copy and no restore staged.
   Rehearsable: `keeper.sh fastpath migrate-check` already runs a migration on a copy. With
   Harness too degraded to post the card, no App control or root-side command reaches the ledger:
   use restore 2.
2. **The whole `/data`**: way A. Worked when: as way A.

### 1.4 Keeper

Keeper watches no App today (1.0), so a Keeper outage stops no install and loses no rollback.

**How to tell it is down**

| Sign | Where | Who | Goes dark when |
|---|---|---|---|
| The `hc_deadman` or `hc_done` check goes down, or "Keeper's poll loop hasn't completed for N minutes" | Healthchecks (`keeper/DOCS.md`, "What you must set before it can arm") | phone only | never: Healthchecks is off the Pi |
| Log lines: `a poll failed`, `THE POLL LOOP HASN'T COMPLETED FOR OVER 3 MINUTES`, `no Supervisor token` | Keeper App, Log tab | auto, phone | Home Assistant or the Pi is down |

**Restore the last good release.** Never restore or install Keeper while its log shows an open
install.

1. Restart (phone only). Worked when: the `hc_done` check is up.
2. Way B if the data line says `no`, else way A (1.0).

**Before a restore**

| Way A always loses every write after the backup | Stop further loss first |
|---|---|
| Attempts and spent tokens; `/data/hc-key*`, `/data/backup-keys/` and `/data/drill-spent/` (never in a backup), so every backup Keeper made before is unusable | Nothing is watched, so nothing more is lost while it waits. Take a partial backup first (phone only). |

**Restore data from backup.** `/data/state.json` is in the backup. Afterwards Keeper isn't armable
until its Healthchecks read-only key is entered (`hc-key`) and the Ship key confirmed
(`key-confirm`). Worked when: the `hc_done` check is up.

`key-confirm`'s actor is phone only, through the Home Assistant app's own pages, and none reaches
it: Keeper has no page, and on purpose nothing outside its container can change the key it trusts
(`keeper/DOCS.md`, "The claim record: the cancel, the lock, the counter and re-enrollment
(0.1.8)"). So it is not a recovery step: while Keeper watches nothing none needs it, and arming
Keeper again is the owner's later choice.

### 1.5 Surface

Three parts (`surface/README.md`): the exporter (`surface/export/`), the Worker `surface-snapshot`,
and the web app, Pages project `surface`, both behind Cloudflare Access. No workflow deploys
anything. The exporter runs by hand where its key is; its home is a feed inside Cain's App, once
that ships (its own Build), and until then a declared part (section 3).

**How to tell it is down**

| Sign | Where | Who | Goes dark when |
|---|---|---|---|
| "No snapshot could be read.", "This snapshot could not be verified ..." or a stale banner (over 30 minutes) | the app on the phone | phone only | never: Cloudflare is off the Pi |
| `upload: 3 pushes in a row have failed ...` | the exporter's output | whoever runs it | the exporter isn't running |
| `SURFACE ALARM: ...` lines, 503 answers | Cloudflare, the Worker's logs | phone only | never |

**Freshness, a separate check** from the record heartbeat (1.2): the snapshot's age against the
record's last change. Stale only when the record has a commit after the snapshot's `revision`
commit and that commit is over 30 minutes old, so an idle record is never stale. The exporter's
feed runs it (it holds both); stale is a line in the morning message. Until the feed ships, the
app's existing banner stands.

**Restore the last good release** (phone only): Cloudflare's dashboard, Workers and Pages, Rollback,
for the Worker and the Pages project (`surface/README.md`, "Deploy"). Worked when: the app shows a
snapshot with no error.

**Restore data.** The store holds one snapshot, no history and no backup: it is rebuilt from the
record by running the exporter again, a dry run then the existing approved `--put`
(`surface/README.md`, "Recovering a wedged store"). Worked when: the app shows a fresh snapshot.

### 1.6 Whole-Pi loss

**How to tell.** Cain's `heartbeat_url` check and Keeper's `hc_deadman` check both go down
(Healthchecks, phone only; never dark: Healthchecks is off the Pi).

**Where backups live.** On the Pi's own card or disk, beside everything they back up, and in one
copy off the Pi (its own item, not this design's Build). Only Home Assistant's encrypted backups
leave the Pi: the copy is a backup location Home Assistant itself writes, at no cost (a network
folder at home, or a free cloud-drive location if one is set up), with Home Assistant's
backup encryption on. Its key, the emergency kit Home Assistant gives when backups are set up, lives
off the Pi and outside any App: kept by the owner, never in an App's options, an App's `/data` or
this repository. Without it no off-Pi copy opens. Worked when: the backups page lists that location
beside the Pi's own, with the newest backup there marked encrypted.

**The monthly check.** Once a month Cain's morning check lists, through his read-only connector,
the newest off-Pi backup's contents: each of the three Apps present, its size, its date within the
off-Pi schedule. It opens nothing, and speaks in the morning message only if it fails (an
unreadable listing fails).

**The restore path.** Untested: none has been run (`keeper/DOCS.md`, "Restoring").

1. A new card or disk with Home Assistant OS on it, in the Pi (phone only, and hands on the Pi:
   the one step no session can do). Worked when: the Home Assistant app finds the new install.
2. On the new install's first page, in the phone's browser, choose restore from a backup, pick the
   newest full backup from the off-Pi location and enter the emergency kit's key (phone only).
   Worked when: the three App pages show their versions, started.
3. Then as after a Cain restore (1.1, after the restore): new deploy key, new Ship key, Claude
   sign-in. Worked when: as there.

### 1.7 Keys: where each lives and how each is rotated

| Key | Lives in | Rotation steps |
|---|---|---|
| Cain `github_token` (record repository) | Cain's options | below |
| Cain `pc_jobs_token` | Cain's options | below |
| Discord bot token (Cain and Harness hold the same one) | Cain `/data/link/discord.env`; Harness `/data/secrets.json` | below |
| Cain `gemini_api_key`, `perplexity_api_key`, `anthropic_api_key` | Cain's options | `opt/CLAUDE.md`, "Outside reviews" |
| Cain `heartbeat_url`, `probe_heartbeat_url` | Cain's options | `cain/DOCS.md`, "Security watch"; "What 0.14.0 does: liveness alarms" |
| Cain `record_heartbeat_url` (new, 1.2) | Cain's options | as `heartbeat_url` |
| Cain `notice_hook` | Cain's options; the automation's webhook id | `cain/DOCS.md`, "If Cain stops" |
| Cain `keeper_token` and Keeper `tokens` (one value) | both Apps' options | `cain/DOCS.md`, "What 0.19.0 does: working with the Keeper" |
| Deploy key | `/data/link/deploy_key`, never in a backup | `RELEASING.md`, "If the deploy key is remade, or GitHub loses it" |
| Ship key | `/data/link/ship.key`, never in a backup | `RELEASING.md`, "If the Ship key is remade" |
| Claude sign-in, ChatGPT sign-in | `/data/cain/.claude/`, `/data/codex` | `cain/DOCS.md`, "Set up (once)"; the panel's `/codex` page |
| Harness panel keys (`hz/vault.py`, `FIELDS`) | Harness `/data/secrets.json` | `harness/DOCS.md`, "Changing a key later" |
| Family push key | Home Assistant `secrets.yaml` (`harness_family_key`); Harness keeps its hash | `harness/DOCS.md`, "Family calendar (from Home Assistant)" |
| Keeper `hc_done`, `hc_deadman`, `hc_failed`; its read-only key `/data/hc-key` | Keeper's options; `/data/hc-key`, never in a backup | `keeper/DOCS.md`, "What you must set before it can arm" |
| Backup encryption key (the emergency kit) | with the owner, off the Pi, outside any App (1.6) | Home Assistant's backup settings |
| Surface signing key, Worker settings, Cloudflare tokens | beside the exporter; Worker secrets; the operator's environment | `surface/README.md`, "The signature", "The Worker's settings", "Runbook (eighth round)" |

**The three rotation steps** no note had, each done by the owner from the phone.

- **`github_token`** (phone only, then Cain): on GitHub, a new fine-grained token for the record
  repository only, Contents read and write; paste it into Cain's `github_token` option; restart
  Cain; revoke the old token. Cain runs `/opt/cain/keeper.sh key-expiry github_token <YYYY-MM-DD>`.
  Worked when: a new commit by the record keeper lands on the record repository.
- **`pc_jobs_token`** (phone only, then Cain): the same, for the PC job queue repository only
  (`cain/docs/pc-jobs.md`, setup step 3), into `pc_jobs_token`; then
  `keeper.sh key-expiry pc_jobs_token <YYYY-MM-DD>`. Worked when: the PC job keeper's log shows a
  round that fetched the queue.
- **The Discord bot token** (phone only). Cain's link holds the bot's only gateway connection;
  Harness has none of its own and makes REST calls with the same token (`hz/discord_keeper.py`).
  The link's signing and handover keys are derived from the token, so both Apps change at once:
  reset the token on Discord's developer page; set it on Cain's panel (`/discord:configure`,
  `cain/DOCS.md`, "Set up (once)"); paste it into Harness's panel and approve its existing
  key-change card; restart both. Until both hold it, Harness's messages to Cain fail. Worked when:
  Harness's next message reaches Discord through Cain, and the bot is online. The shared blast
  radius: one leak of this token, from either App or either App's backup, exposes both Apps'
  Discord identity and the keys derived from it.

Key ages: `/data/keys.json` (`cain/DOCS.md`, "Security watch"). Revoke-and-rotate after a
compromise: `claude/injection-records-design`.

## 2. The outline of the system document

`docs/SYSTEM.md`, smaller scope: short sections, what is true now, pointers to the per-App notes.

1. **Recovery runbook.** Section 1, moved in whole.
2. **The parts.** A few lines each: what it does, folder, slug or host, and its manifest (section 3).
3. **How the parts connect.** One table: from, to, address and port, what authenticates it, what
   travels.
4. **Backups.** What each `backup_exclude` leaves out and why, the backup before each install,
   where backups live (1.6).
5. **Trust boundaries.** Where a request crosses into more trust and what checks it: Cloudflare
   Access, Home Assistant's Ingress proxy, the per-route caller sets (`opt/link/auth.ts`), root's
   parts against Cain's own session, the GitHub rulesets on `main`.
6. **Who approves what.** Each approval that exists today, who gives it, where it is enforced.

Later work attaches here, not in this design: threat model mapping, uptime targets, fault drills the
system runs, and the routes off Discord (`claude/alarms-approvals-off-discord-design`).

## 3. The CI check, reading a declared manifest

**The manifests.** One machine-readable list per part, `docs/manifest/cain.yaml`, `harness.yaml`,
`keeper.yaml`, `surface.yaml` (under `docs/`, so a change steps no App version). Each entry has a
kind (`route`, `key`, `store`, `outside`, `failure`), a name, and for a
route its port and method; a `failure` lists its detection paths, each with what it goes dark with.
An item the code can't show (the Cloudflare parts, the Healthchecks checks, the backups and their
off-Pi copy, the record repository, the PC worker, the cloud sessions, the exporter until it has
its home) is an entry with `declared: <reason>`.

**The check**, `.github/scripts/check_system_doc.py`, Python standard library plus PyYAML (already
in `.github/ci/requirements.txt`). It covers the repository only, and its first output line says so
(Home Assistant's facts are read live: 1.0). It only reads files, running and importing nothing
from the Apps. It fails, naming each gap:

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
2. **The repository's config facts the runbook depends on**, each against the manifest that states
   it: Keeper's watch list in code (`WATCHED` and `KEEPER_WATCHES` in `opt/link/ship-pass.ts`, and
   the `watch` option's default in `keeper/config.yaml`), each App's `backup_exclude` patterns, and
   every option name the runbook cites, which must exist in that App's `config.yaml`.
3. **Every quoted heading** the system document cites in a per-App note exists in that file.
4. **Every `declared` entry has a reason.**
5. **Every `failure` keeps one live detection path**: at least one path that doesn't go dark with
   that failure.

It runs in the existing required `pytest` job, by a new test `tests/test_system_doc.py` with small
fixture cases (a route added, a key added, a stale entry, a failure with every path dark). No
workflow change, no new check name. By hand: `python .github/scripts/check_system_doc.py`, one line
per gap, exit 1 on any. It doesn't judge the prose, run a runbook step, or call any service.

## 4. Where the document lives, and the per-App notes

- `docs/SYSTEM.md`; `README.md` and `CLAUDE.md` each get one line pointing at it.
- The system document owns what crosses parts; the manifests own the inventory; each App's notes
  own how that App behaves; `RELEASING.md` owns build, ship and the rules on `main`.
- A fact is given once, pointing at the heading that explains it, except a runbook command. When
  notes disagree, the code decides and both are fixed in the same Build. A Build that adds a route,
  key, store or part adds its manifest entry in the same pull request.

## 5. How the work lands

Each a separate Build on the owner's go, in this order:

1. `docs/SYSTEM.md` with the recovery runbook (section 1, the rotation steps of 1.7 included), and
   the pointer lines in `README.md` and `CLAUDE.md`. No App version changes.
2. The rest of the outline (section 2) and the manifests.
3. The check script and its test, once the manifests are complete, so it is green from its first
   run.

Their own items: the `Changes data format` line in the template and the `pr` check (1.0); in Cain's
instructions, the live facts, the monthly off-Pi check and no Ship card for a bad head (1.0, 1.6);
the record heartbeat (1.2); the exporter's feed with the freshness check (1.5); the encrypted off-Pi
location (1.6); P143; P221. Filed already and not part of this design: moving the record keeper's
storage out of Cain's backup, and giving Keeper an App to watch.

## 6. Open questions

1. **The deploy key from the phone.** `RELEASING.md` says a remade deploy key is added at the
   owner's PC. GitHub's web page works from the phone too, and this runbook says phone. Is the PC a
   deliberate rule?
2. **Keeper's `watch` option still names Cain** (`keeper/config.yaml`), while the link registers no
   App with it. The manifest states the watch list as the code has it; should the option change?
