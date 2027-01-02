# Privacy inventory

What personal data each part of this repository holds, where, for how long, why, and what removes
it. Written from the code as of Cain 0.35.54 and Harness 0.29.23 (December 2026). "No expiry found" means no code was found
that deletes or ages the item out. "Unknown" means the code doesn't settle it; nothing here is a guess.

Kinds of personal data: calendar event titles, places (names, street addresses, map points), people's
names, mail content (sender, subject, body), the owner's messages, and tokens and keys.

Retention outside this repository is unknown for every part: the Supervisor's and the host's App
logs, Home Assistant backups (each App's `/data` travels in them, but for what its `config.yaml` `backup_exclude` leaves out: for Cain since 0.35.6 the keys, the surface feed's copies of the record, the link's git copy and tool caches; nightly and encrypted, kept in OneDrive
and Home Assistant's cloud copy, `RECOVERY.md`; how many are kept: unknown), and what Anthropic, OpenAI, Google,
Discord, Cloudflare, GitHub and the map services keep.

## Open findings for the next change

The Harness App (`harness/`) writes event titles, mail subjects and Family event titles to its log.
This change leaves `harness/` alone (another change holds that code). Each line, under
`harness/app/harness/`:

| File and line | Log line | What it carries |
|---|---|---|
| `calendar_change.py:6634` | `read back of %s (%s): %s` | The first 40 characters of the title of every event on the days read back after a change or undo, twice per change |
| `mail_dates.py:1626` | `mail date: %s %s (from %s), already found` | The day, the mail date's title (up to 60 characters taken from the mail) and the mail's subject |
| `mail_dates.py:1629` | `mail date: %s %s (from %s)` | The same |
| `mail_dates.py:1690` | `mail date waiting: %s %s` | The day and the mail date's title |
| `mail_dates.py:2224` | `mail date for %s: %s %s, asked` | The calendar, the day and the mail date's title |
| `mail_dates.py:2198` | `mail date for Family: %s %s, already on %s, no card` (since Harness 0.28.10) | The day, the mail date's title and the calendar it is already on |
| `meaning.py:1206` | `%s` (built at `meaning.py:945`, `meaning shadow diff: ... for <event>`) | A Family event's title (up to 40 characters), only while `meaning_shadow` is on, at most 20 lines a score |
| `meaning_live.py:545` | `no block for %s on %s: %s` | A Family event's title, its day and time |
| `family_gmail.py:2537` | `family to gmail: no drive blocks for %s on %s (%s)` | The title of his own Gmail appointment or of a Family event |
| `school_dates.py:894` | `mail not said to him: %s, from %s: %s` (since Harness 0.29.22) | The reason, the sender's domain and a school email's subject, cut to 80 characters; "(subject withheld)" for private or named mail |

Lighter ones that name an appointment's kind (PT, Dentist, Doctor, Vet and the like) with a date:
`family_copy.py:734`, `family_copy.py:792`, `family_copy.py:811`. One variant of `family_gmail.py:2732`
names the Google service account's address (`family_gmail.py:2720`).

Unknown: these log raw exception text, which is scrubbed of secrets but not of titles, and whether a
title can reach them wasn't proved: `__main__.py:269`, `__main__.py:323`, `__main__.py:423`,
`controller.py:331`, `controller.py:735`, `controller.py:3181`, `callbacks.py:199`, `callbacks.py:205`, `outbox.py:1145`.

The Ship run reads the Harness App's log (RELEASING.md, Ship step 5), so these lines can reach a cloud
session's transcript.

Kept with no expiry found: the card text for a change he typed on his site (ledger meta `site_change:<card id>`,
`site_change.py:147`, since Harness 0.29.12) holds the card's lines, which can name an event, its place and times.

## Cain (`cain/`)

### Logs

Cain's App log is stdout, kept by the Supervisor (retention unknown). Since 0.35.54 it carries ids,
kinds, counts and times, never an event title, a place, a person's name or a message's words. The
Discord plugin's stderr lines are logged by length and error code only (`opt/cain/logsafe.ts`), the
surface feed (since 0.21.0) logs counts and fixed reasons, and
the record keeper logs a request's id, sender and state without its reason. `cain/tests/privacy-logs.test.ts`
drives those paths with invented names and titles and fails if any reaches the log.

### Stored under the App's data (`/data`)

| Data | Where | For how long, and what removes it | Why |
|---|---|---|---|
| Everything said in his session: his messages, mail and calendar reads, tool results | Claude Code transcripts under `/data/cain/.claude/projects` | Claude Code's own cleanup; the App doesn't set `cleanupPeriodDays`, so Claude Code's default applies (30 days at the time of writing) | Cain's working memory; the link reads them for the gate replay and his replies |
| Excerpts (up to 60 characters) of messages the gate flagged | `/data/gate/report.jsonl` and `.1` | At most 30 days (`GATE_KEEP_DAYS`, `gate/log.ts`, swept hourly by the link), and about 1 MB a file | Audit of the message gate |
| Gate replay report: hit excerpts | `/data/gate/replay.json` | Deleted 30 days after its last write (since 0.35.54) | Cain files it in the record |
| Status of Cain's record requests: summary and reason | `/data/record-outcomes/*.json` | 30 days (`OUTCOME_KEEP_DAYS`, `record/main.ts`, since 0.35.54) | `record.sh status` |
| Requests waiting for the record keeper | `/data/record-queue` | Removed once applied | One writer for the record |
| The record keeper's state: holds, and the overdue count with the oldest overdue promises' words and, since Cain 0.35.4, who each waits on and when they replied | `/data/record-holds.json` | Rewritten each round with the current count and list; the words are the record's own | `record.sh overdue` and the check-in |
| Copy of the owner's record repository | `/data/record` | Mirrors the repository (its own retention is the repository's) | Cain reads it |
| Relayed lines for Cain: taps, page notes in his words, card lines | `/data/relay.queue` (and `.work`) | Each line leaves once it is typed into his session | How the App speaks to him |
| Relayed lines that couldn't be read | `/data/relay.bad`, `/data/relay.bad.named` | `.bad` is named at the next check-in; `.named` keeps the newest 500 and is deleted once nothing was added for 30 days (since 0.35.54) | Nothing relayed is lost silently |
| Long lines typed as files | `/data/work/from-app` | 7 days (`checkin.sh`) | Typing limit |
| Check-in marks | `/data/checkins` | 7 days | One check-in per slot |
| Files sent to him in Discord | the plugin's inbox under `/data/discord` | 7 days, and oldest first past 200 MB (`discord/upkeep.ts`) | `download_attachment` |
| Discord ids: owner, DM channel, bot | `/data/discord/access.json`, `/data/link/state.json` | No expiry found | Only his DM is answered |
| Cards and messages the link posted: digests of message text, and the words of Cain's open questions and their options, the calendar specialist's cards and asks held back until an earlier one closes | `/data/link/state.json` and its second copy `state.json.2` (root's), `/data/trust/cards.json` (cards view) | Remembered messages until their `until`; a held ask leaves once it is asked; finished cards leave the view after 2 days (`link/core.ts` `CARDS_KEEP_MS`) | Buttons, taps, Stop, and since Cain 0.27.0 the site's live Needs you |
| The calendar specialist's signed operations and the link's answers | `/data/link/requests.json` | 8 days (`link/auth.ts` `KEEP_MS`) | Each operation handled once |
| Devices the owner added to answer from his site: each device's name (like "Safari on iPhone") and public key (since Cain 0.28.0) | `/data/link/devices.json` (root's alone) | Until his Remove it tap; a device unused for 120 days is dropped | Checks each answer from the site |
| What the site may answer: open cards' buttons, the last 50 answers' outcomes with a short fixed reason, device names, the device waiting to be added and its six digit code (since Cain 0.28.0) | `/data/link/site.json` (root's alone); `site-state.json` holds only read positions, `site-key` a key | The last 50 outcomes; open cards until they close; the waiting device until added or its card closes after 30 minutes | Answering from the site |
| The conversation with Cain from the owner's site, in plain text, with each entry's form sealed for his devices (since Cain 0.28.10). Since Cain 0.35.25 it also holds the calendar App's open cards he can answer there: the card's lines, which can name an event, its place and times, and its answers; the lines are dropped from an entry once the card is answered or closed, and the entry keeps the card's first line as its text | `/data/link/talk.json` (root, 0600) | The last 200 entries (`KEPT_MAX`, since Cain 0.35.5; before, 40), each until 30 days after Cain's session had it (`THREAD_KEEP_MS`); one still waiting on Cain or an answer is kept until it is settled, so it can go past both; the ids of his site messages 35 days (`SAID_KEEP_MS`). His site is shown at most 40 and 128 KB | Shows the thread on his site |
| A message from his site waiting for Cain's session (since Cain 0.28.10) | `/data/site-talk/in/<tag>.json` (root, 0600) | Waits with no expiry until Cain's session has it; then renamed `.got` by the broker and removed by the link (since Cain 0.30.0) | Hands the message to Cain |
| Cards greyed for a planned restart, no personal text: each card's button ids, a hash of its buttons, when and why (since Cain 0.35.1) | `/data/link/paused.json` | Until the card's buttons are put back after the restart; one that can't be is dropped after 30 minutes and he is told | Taps aren't lost while Cain restarts |
| His calendar for his site, sealed by the link (since Cain 0.35.21): the days ahead are kept in memory only, never on disk or in a log; on disk only the device ids it was sealed for and the last parcel's number and time | `/data/link/calendar-for.json` | Rewritten at each upload | The next parcel goes past the last one after a restart |
| Files Cain attaches to a Discord reply, whatever they hold | `/run/cain-outbox/<reply>/` (root:discord 0750; `/run/cain/outbox` before Cain 0.35.2), in memory | Until the reply is sent, then the folder is removed (`discord/broker.ts` fileOutbox); gone at any restart | Lets the Discord server read the files it sends |
| Landings, Ship gate records | `/data/link/landings.jsonl`, `/data/work/ship-gate-*` | No expiry found (no personal text: pull request numbers and shas) | Shipping |
| Review briefs (topic, question, body; since Cain 0.22.0 a pull request's code diff too, filtered by the same private-terms check) | `/data/review-queue` | No expiry found. Each brief passed the private-terms check before it was kept | Outside reviews. Since Cain 0.35.40, with `openrouter_api_key` set (off by default), a trial reviewer is also sent a pull request's public diff as GitHub shows it to anyone, never the brief, with private-term lines left out, only to OpenRouter hosts that promise to keep nothing and train on nothing; its findings go in the review's own file |
| Cut check working copy: two heads of a pull request's code, fetched from GitHub (since Cain 0.26.0) | a temporary folder under `/data/review-cut` | Removed when the check ends (`review/cut.ts`); a folder left by a crash or a failed removal: no cleanup found (unknown) | The cut check's diff |
| Review round grants, with the owner's own words asking for more rounds (since Cain 0.30.3; a Discord ask cut at 300 characters, or a laptop quote of Cain's) | `/data/review-grants.json` (root:cain 0640) | No expiry found | Counting review rounds |
| Private terms: family names, employer, health words | `/data/review-private-terms.txt` | Kept on purpose, maintained by Cain | The review privacy backstop |
| Review guard refusals | `/data/review-guard.log` | No expiry found (labels and counts) | Usage guard |
| Meanings and place book sent markers | `/data/meanings.sent`, `/data/places.sent` | Overwritten (hashes only) | Send on change |
| PC job queue copy: site, start address, his quoted reuse answer | `/data/pc-jobs-queue`, `/data/pc-jobs-outcomes` | No expiry found (git history of the queue repository) | PC jobs |
| Spent reuse taps | `/data/pc-jobs-reuse-used.jsonl` | No expiry found (append only) | One tap, one job |
| Store price reads | `/data/work/link-hosts.txt` and the store list | No expiry found (hosts, no personal text) | Store prices |
| Copy of the record for the surface feed (since Cain 0.21.0): the open list, notes and holds | `/data/surface-feed/mirror` and `/data/surface-feed/run/record` (root's) | Mirrors the record repository; the run copy is made again for each upload. Both left out of backups since Cain 0.35.6 | Fills his site after each change |
| Private terms for the surface feed's filter, and terms Cain proposes | `/data/surface-policy`, `/data/surface-feed/run/policy`, `/data/cain/surface/pending-terms.txt` | Kept on purpose (terms are only ever added); pending terms leave once taken | Keeps names and private words off his site |
| The feed's list of what it left out: words of rows held by the filter, including held Discord questions since Cain 0.27.0 | `/data/surface-feed/left-out.txt` (root's alone) | Overwritten at each upload; no expiry found | Shows the owner what stayed off his site |
| The feed's dry-run report of left-out words | `/data/surface-feed/key/report.txt` | Deleted right after each check reads it | The check before an upload |
| The feed's state: for each row held back at his approval, digests of its words (no text), at most the newest 32 a row, and the dry run his card waits on (since Cain 0.35.7) | `/data/surface-feed/state.json`, `/data/surface-feed/pending` (root's) | A row's digests go when the row closes in the record; the pending name goes when its run is turned on or replaced | Lets a held row up only with words never held back |
| Errors from his session's start | `/data/session.log` | No expiry found. Holds Claude Code's stderr; whether it can carry personal text is unknown | Why a session ended |
| Cloud job markers | `/data/jobs/<session>` (`build | <title>`) | Deleted when Cain settles the job | 15-minute job check |

### Tokens and keys

| Secret | Where | For how long |
|---|---|---|
| GitHub token, review API keys, PC jobs token, heartbeat URLs, keeper token, notice hook id | `/data/options.json` (Supervisor) | Until changed in the App's options |
| Discord bot token | `/data/link/discord.env`, `/data/.claude/channels/discord/.env` | Until changed |
| Surface feed signing key | `/data/surface-feed/key` (root's) | Until rotated (DOCS, The surface feed) |
| Deploy key, Ship key | `/data/link/deploy_key*`, `/data/link/ship.key*`, left out of backups (`config.yaml` `backup_exclude`) | Until remade |
| ChatGPT sign-in for the review seat | `/data/codex` | Until signed out or expired |
| The Pi's inbox key for site messages (since Cain 0.28.10) | `/data/link/talk-key` (root, 0600) | Made once, kept | Opens the owner's sealed messages |
| The nightly stall check's key, no personal text (since Cain 0.35.0) | `/data/record-stall.key` (root, 0600), and the record repository's `STALL_CHECK_KEY` Actions secret that the owner sets | Made once, kept; made again only if the file isn't a key | Proves a stall check change came from that check |
| Cain's Claude sign-in | `/data/cain/.claude/.credentials.json` (cain:cain 0600; since 0.27.2 each start logs only its two expiry times, never a token) | Until signed out or its renewal runs out |

## Harness (`harness/`)

Its log is stdout through one handler (`__main__.py:53-59`) at INFO, passed through a secret scrubber
(`scrub.py:308-314`, `net.py:68-79`) that does not remove titles, places or names (see the open
findings above). Its store is `/data/harness.sqlite` (schema `ledger.py:36-460`), with no general pruning. Since Harness 0.29.6 it also hands Cain's link the next 42 days of his Gmail and Family calendars (titles, times, places, the drives that name them, and since Harness 0.29.9 the dates it wrote from his mail and the hours he has the kids) every 15 minutes, on the Pi's own App network (`site_days.py`); it keeps no copy and logs only counts, and Cain holds them in memory only.

| Data | Where | For how long, and what removes it | Why |
|---|---|---|---|
| His Discord messages | `job_text.text` (`ledger.py:118-121`) | No expiry found | Every request ends in a receipt |
| A request's series end cut to one day (since Harness 0.29.19): the calendar, the event's title and its dates | Ledger meta `job_series_from:<request>` (`runner.py`, `calendar_change.py`) | Removed when the request is handed over again or no longer cut to a day; otherwise no expiry found, as the request's other rows | So the one day is still found as a day of the series |
| One calendar sync (since Harness 0.27.3, its store only, not used yet): each event as read (`sync_source.raw`), the blocks it makes with title, start and end (`sync_owned`), and its journal of writes with before and after (`sync_journal`) | `sync_source`, `sync_owned`, `sync_journal` (`ledger.py:394-459`, `sync_store.py`) | A read event's row goes when it leaves its calendar or the calendar is dropped; blocks and the journal: no expiry found | Keeping one calendar in step |
| The mail trial (since Harness 0.28.7, off until the `mail_judge` option is on): for each new inbox email, the sender (up to 200 characters), the day and the first 600 characters of its text go to Claude (the subject doesn't) | Kept: `mail_calls` (a hash of the Message-ID, the call and its score) and `mail_pending` (where the email is in the mailbox, when judged, its kind, whether answered or starred) (`ledger.py:222-234`) | `mail_pending` rows deleted when the call is scored, about three days on; `mail_calls`: no expiry found. The sender, subject and text are not kept or logged | Judging what mail needs him |
| The words check (since Harness 0.29.11): before a change from his words runs with no card, his words for that request, his own messages sent after them (at most a few, none with a file, a forward or what looks like a secret) and the change's lines (calendar, title, day and times, and the event found) go to Anthropic | Kept: counts of each outcome by month (meta `words_match:<month>`), no text (`words_match.py`) | No expiry found for the counts; the text is not kept or logged | A no-card change runs only if it is what he asked for |
| The devices that may change his calendar from his site (since Harness 0.29.10): each device's key, its state, the message asking him about it, that message's words and when it was asked | Ledger meta `site_device:<id>` (`site_words.py`) | No expiry found: a removed device's row stays so its key can't be taken | Only his own devices' words count |
| A tap on his site (since Harness 0.29.11): the device, its label, the kind of thing, its id, his answer, a hash of what was shown, and what came of it | Ledger meta `site_tap:<device>:<id>`, with `site_tap_copy:<hash>` (`site_taps.py`) | Deleted 2 days after it is settled (`KEEP`); one still being taken stays until it is settled | So a tap is never done twice, and one already taken is never told it wasn't |
| Harness's own line about a tap, for his DM | Ledger meta `site_tap_line:<device>:<id>` (`site_taps.py`) | Deleted once Discord takes it, or when the tap is settled with nothing done | So the line goes out once |
| A card for a change he typed on his site (since Harness 0.29.12): the card's lines as sent, which can hold an event's title, place and times | Ledger meta `site_change:<card id>` (`site_change.py`) | No expiry found | So his tap is checked against exactly what his page showed |
| His Yes, Maybe or No to an invitation, tapped on his site (since Harness 0.29.12): the answer, when, how it went, and hashes for the event and its organizer | Ledger meta `invite:<event>` (`invites.py`), and an `invite` ledger event with its state | The meta row is deleted 1 day after the answer settles (`KEEP`); the ledger event is kept as the ledger's other events are | So his page shows how the answer went, and an older tap can't undo a newer one. Once its live test passes (since Harness 0.29.15, off with `invitations: off`), his answer is emailed by Google to whoever invited him. The test keeps only marks of his two addresses made with a secret key (ledger meta `invite_test`, `invite_alone`), never the addresses, and deletes its test meeting |
| The signature lines a school sender always has (since Harness 0.29.18), so they stop making cards: salted hashes of each line and of the sender, with the earliest email's send time and a hash of its words | Ledger meta `mail_signatures` (`signatures.py`), the salt beside them | 180 days after the line last came (`KEEP`), at most 40 senders and 40 lines each; older ones go at the next read | Only lines in a signature's shape are learned, never the body's words |
| School emails not yet said to him, or kept to the log only: the sender, the subject and the days it writes | Ledger meta `mail_unread` (`school_dates.py`), and a `mail_unread_quiet` ledger event with the reason, the sender's domain and the email's id | Each entry goes once it is said in the day's message, or once it is logged; the ledger event is kept as its other events are | So mail that may change his plans is told once |
| Card and message text (titles, times, places) | `outbound.text`, `outbox.text` (`ledger.py:69-94`) | No expiry found; an unsent card is marked dead after 7 days, text kept | Delivery and retry |
| The outward record (since Harness 0.29.0): for each message to him and each calendar write or delete, a random id, a time and an outcome, never text or an address | `/data/outward.jsonl` (`outward.py`) | A line with an outcome: 400 days, dropped at a start; a line with no outcome yet: never dropped | Never sending a message twice after the store is set back |
| The last digest (today's titles) | meta `last_digest_text` | Overwritten daily | Status page |
| Proposed changes: titles, locations, times | `proposals.params_json`, `calendar_changes.undo_json`, and since Harness 0.26.3 `calendar_changes.settle_json` (the plan of a change's writes; its steps can carry the event entries written) | No expiry found | Approval, Undo, read back |
| Snapshot of each card's event: title, location, attendee addresses and replies, organizer | meta `calendar_change_bound:<id>` | No expiry found | Refuse a stale write |
| Removed events' titles | `calendar_removed.title` | Deleted on undo or restore; otherwise no expiry found | Undo |
| Family copies (his first name and a kind word) | `family_copies` | No expiry found; holds 3 hours | Family copies in step |
| Gmail drive blocks, with street address | `family_gmail` | No expiry found | Which blocks Harness wrote |
| Mail dates and mail subjects | `mail_dates`, `events` (`mail_passed`, `mail_date_real`, `mail_date_unconfirmed`; since Harness 0.28.10 `mail_date_known`, the day and the calendar the date is already on), meta `mail_skipped` (newest 20) | Found or skipped rows deleted when the rules change; the rest no expiry found | Dates found in his mail |
| What Family events mean, with a name taken from the title | `meaning_examples`, `meaning_questions`, `meaning_receipts`, `meaning_event_answers` | Receipts dropped at start, answers replaced on each send from Cain, the rest no expiry found | Drive and kids blocks |
| Place book and place asks | `places`, `place_asks` | `places` replaced on each import; asks no expiry found | Drive times |
| Map lookups (points, minutes) | meta `drive_*` keyed by hash | No expiry found (dry run keys deleted) | One lookup per address |
| Drive cards | `drive_cards` | Dry rows deleted; otherwise no expiry found | Undo |
| Anonymised calendar samples | `/data/drive_samples/*.ics` | At most 3 per kind, 14 days | Test fixtures |
| Family push: today's and tomorrow's titles | `/data/family.json` | Overwritten each push; stale after 2 hours | Digest |
| Tap journal | `harness.sqlite.taps.jsonl` | Compacted once settled | Crash-safe taps |
| Ledger copies | `harness-before-s*.sqlite` (newest 3 plus one per schema), `harness-replaced-*.sqlite` (latest kept), set-aside folders (unknown) | As listed | Rollback |
| Options: his first name, home and school addresses, block titles, and since Harness 0.29.4 `school_senders` (the email addresses of the schools and teachers whose dates go on Family with no tap) | `/data/options.json` | Until changed | Configuration |
| Secrets: bot token, model keys, calendar feed URLs, Family account, Google key, Gmail password, work mirror | `/data/secrets.json` (0600, `vault.py`) | Until replaced or reset | Calendar access |

Sent outside: his messages and calendar context, mail bodies (up to 60 KB) and Family details to
Anthropic and OpenAI (`engines.py`); writes to Google Calendar and iCloud; Gmail read over IMAP; street
addresses and place names to nominatim.openstreetmap.org and router.project-osrm.org (`drive.py`); cards
to Discord through Cain's link.

## Keeper (`keeper/`)

Holds no calendar titles, places, mail or messages: it reads App and backup information only. Its
backups of watched Apps hold their whole `/data` (tokens included), encrypted, deleted 48 hours after a
claim ends, at most 2 kept (`core.ts:249-252`). Its state is `/data/state.json` (attempts kept with no
expiry found; spent tokens and drill nonces capped at 500). Secrets: the Healthchecks read-only key in
`/data/hc-key` (0600, left out of backups), per-backup passwords deleted with their backup, the
Supervisor token dropped from the environment at start. Since Keeper 0.3.0 its install watch keeps, in that state until Healthchecks takes them, the messages it owes the owner's phone about a Harness version (the version and what it saw, no personal text), and the `harness_alert` option holds that check's ping URL. Its log carries App slugs, versions and backup
names, and one-time codes (valid 24 hours) in plain text by design.

## Surface (`surface/`)

An exporter reads Cain's record (`state/PENDING.md`, holds, notes) and sends a signed snapshot to a
Cloudflare Worker, shown by a phone app. People's names are replaced ("you", "someone"), rows marked
`#private` are never exported, and a gate blocks name-like words (`surface/README.md`). Only the latest
snapshot is kept, in a Durable Object, until replaced or deleted by the owner. Since Cain 0.27.0 the
snapshot also carries what waits on the owner's tap in Discord: each open question's words (only when the
filter passes them whole, since Cain 0.27.6 with names on the names lists replaced by "someone", else a generic line), when it was asked and a link to the message; a row leaves
at the next upload after an answer or expiry. Since Cain 0.28.0 a question also carries its buttons (only when the filter passes their labels),
recent answers' outcomes and the names of the owner's devices. The owner's signed answers and new devices wait in
the Worker for the Pi to read: at most 200, each kept 7 days at most (since Cain 0.28.5 the same queue also takes the owner's
messages to Cain from the site, sealed for the Pi's inbox key, `shared/talk.ts`); since Cain 0.28.6 the exporter can also put the conversation in the
snapshot, sealed so only the Pi and his devices can read it, its oldest entries dropped past 256 KB (the link writes it
since Cain 0.28.10, once his site offers talking); the site keeps sent answers, and the messages to Cain sent from that device (at most 100, each
about 8 days, `surface/app/src/outbox.ts`), in the browser's localStorage, and the device key in IndexedDB (no expiry found for the answers or the key). The phone also keeps the last snapshot it read, as shown (the questions' words, buttons, answers' outcomes and device names), in the browser's storage (`cain-app-cache`, `surface/app/src/data.ts`), at most 7 days, so the site opens with no signal; signing out doesn't remove it. Its service worker (`surface/app/public/sw.js`) keeps only the app's own build files, never a data address, and drops them at sign-out. The Worker's outage count (`surface/worker/src/outages.ts`) stores nothing: it reads the watching service's record and keeps the count in memory 5 minutes. Since Cain 0.35.19 the Worker also keeps his calendar's days ahead as one parcel sealed for each of his devices (`surface/worker/src/calendar.ts`), in the same Durable Object, replaced whole at each upload and left by the snapshot's reset; whoever runs the host sees only when it was sealed and made, its size in 8 KB steps and the device ids it is sealed for, and a removed device is refused it and its page wipes the copy it keeps. The app's `/days` page keeps that parcel still sealed in its saved cache and opens it in memory only, with the device's own key; the highest parcel number it opened is kept apart. A copy made more than 3 days ago by the device's clock is taken out of that cache as the app reads it (`surface/app/src/sealed-keep.ts`), and a device the Worker refuses wipes its copy at once; while the app stays shut the copy stays there, sealed. Since Cain 0.35.27 the same road can carry a second sealed parcel, the mail he owes an answer to (`surface/shared/mail.ts`, kept as `parcel:mail`, padded to 24 KB so its size says nothing): for each matter the sender's name, the newest email's subject as the sender wrote it (which can hold an amount, a case number or a health word), one line of what to do, days, fixed words and a key minted at home; never an address, an email's text or an attachment. The `/owed` page keeps it by the calendar's rules above (3 days, wiped when the device is refused). Nothing sends a list yet, so today it holds nothing. Since Cain 0.35.43 a third sealed parcel, his open things (`surface/shared/life.ts`, kept as `parcel:life`, padded to 192 KB so neither words nor count show), carries what he or Cain has open, read each minute from the record's `state/life.json` (`cain/rootfs/opt/cain/link/life.ts`); its text can hold money and days, but no link, email address or record id, and a street address is left out by whoever writes it. It goes up when the file changes and at least hourly, nothing goes until that file exists, the phone keeps it by the calendar's rules (3 days, wiped when the device is refused), and the App's log names a field and a place, never the words. Since Cain 0.35.48 a thing shows its own words on the locked page only when whoever wrote it marked it so, and the mark comes off when its words change. Since Cain 0.35.49 the road can also carry a fourth sealed parcel, the house's readings (`surface/shared/house.ts`, at `/readings`, padded to 192 KB): each room's temperature and humidity, each heating or cooling unit and each measuring plug, two days by the quarter hour and five weeks by the day, no door, lock, motion, presence, camera or light; since Cain 0.35.50 Home Assistant can post them to Cain's link (`cain/rootfs/opt/cain/link/house-in.ts`), which only listens and refuses those kinds; nothing comes until Home Assistant is set to send. No reading is saved at home: the link keeps the record's list of readings (the record's `state/house.json`, copied to `/data/link/house-list.json`, room and device names) and when the home was last heard from (`/data/link/house-heard`), and its log has counts and fixed words only. Alerts and reminders (on main after Cain 0.35.29; off until the Worker's sending key is set, `surface/worker/src/alerts.ts`, `remind.ts`): the same Durable Object keeps at most 10 push addresses, each with its device's name, and the ids of the questions seen, never in a snapshot or a log. A push carries no words. A device the push service drops (404 or 410) goes, and its name is kept as one whose alerts stopped for 30 days; deleting the sending key has Cain's next upload delete every push address and the question ids, keeping only how many devices were on. Reminders hand the Worker only pairs of minutes (when to alert, when the event starts), no name or place; since Cain 0.35.30 Cain's link sends them with the `reminders` option on `dry` (it ships off), and its log has counts only: they are dropped after use unless `REMIND_HOLD` is on, when up to 400 pairs for 7 days ahead are kept and replaced at each upload; since Cain 0.35.52, once he turns reminders on, the phone's alert shows the event's name and place, read from its own sealed copy of the calendar, on a locked screen too unless the device is set to hide it, while the Worker still gets minutes only; the pairs already fired are kept two days, and since Cain 0.35.31 so are the pairs no phone has confirmed showing (minutes only, read by Cain's App at GET `/alerts/shown`). On the exporting machine:
the name and term lists, the dry run report of private words (0600), the signed bytes and upload state,
with no expiry found; the signing key. The app stores nothing else. Since Cain 0.35.17 the exporter can also sign a version 8 snapshot with what is put off (`state/later.md` titles, through the same privacy filter, at most 300) and the overdue promises' item codes and days. Since Cain 0.35.18 it goes up once his page reads version 8 (the Worker keeps only the newest version a page said it reads, `page:reads`), the Roadmap and Overdue pages show it, and the phone's saved view above holds it too. Logs carry statuses and alarm lines
only. Cloudflare Access sign-in logs (his email): retention unknown.

## Home alerts (`home-assistant/alerts/`)

Home Assistant settings, not an App. They push to the owner's phone when Cain, Harness or Keeper has stopped, the disk is
filling or backups are behind, and once when it is over: App names, a disk percentage and times, no personal text. They
keep only toggles of what was told, in Home Assistant's own state; failed sends are error lines in Home Assistant's log.

## Cloud jobs

- Build and Ship sessions (claude.ai): reach GitHub and, for Ship, Home Assistant. Job texts are written
  without family details (Cain's rules). A Ship run reads App logs, so whatever an App logs can reach
  its transcript (see the open findings). Transcript retention: unknown. A Ship run's backups hold the
  Apps' `/data`; their retention is Home Assistant's.
- PC jobs (on his PC): the queue repository holds sites, start addresses, his quoted reuse answers and
  typed result facts (masked), with no expiry found in git. The PC keeps `worker.log`, `last-run.json`
  (codes only), `diagnostics.log` (off by default) and `nav-decisions.jsonl` (allowed addresses in
  full), with no rotation found; session transcripts are deleted after each session
  (`cain/docs/pc-jobs.md`).
- GitHub Actions: no repository secrets and no personal data; the secret scan redacts what it finds.
