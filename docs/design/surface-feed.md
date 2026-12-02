# Design: your site fills itself, second version

Status: written for one outside design review, before any code. Since then `main` has gained Cain
0.21.0, a build of the site feed. This document is the design as written and doesn't describe that
build; where they differ (the build has a fourth option, `surface_access_expires`), the build's own
docs (`cain/DOCS.md`) say what runs.

The owner's site (`surface/`) is live code, but nothing fills it. Pull request 130 had Cain's App
upload a fresh signed snapshot of the open list after each change, with no approval per upload (the
owner's decision, kept here). Its last outside review held it on six points. This second version
closes them with a different design: a fresh key that only root makes, a rotation the App proves
against the live store before its first upload, root's own clone of the record from GitHub, and
alarms through root's existing notice path.

Words used here: **root** is the App's root processes. **The assistant** is Cain's session, which
runs as the user `cain` and owns `/data/cain` and `/data/work` (**the assistant's tree**). **The
uploader** is the system user `surface` (from pull request 130's `as-surface`), which runs the
exporter. **The store** is the Worker's Durable Object. **The feed** is the new root loop.

## Which section closes each point of the last review

| The review's point | Closed in |
| --- | --- |
| The old signing key and three tokens, once readable by the assistant, not proven revoked before uploads start | 1. Key and rotation |
| Root deleting key files inside the assistant's folders: a symlink and race target | 2. Nothing in the assistant's tree |
| How the assistant's repository becomes root's clone source was unstated | 3. Root's own clone |
| The alarm path not shown independent of the assistant, or marked sent only on delivery | 4. Alarms |
| The enable flag not tied to a reviewed filter policy; a dry run could pass on an empty snapshot | 5. Dry run and enable |
| Rows left out and an empty list raised no notice | 6. Jumps and an empty list |

## Paths

| Path | Owner, mode | Holds |
| --- | --- | --- |
| `/data/surface-feed` | root:root 0711 | the feed's state; only `status.txt` is readable by others |
| `/data/surface-feed/status.txt` | root:root 0644 | one status line, counts only |
| `/data/surface-feed/state.json`, `rotation.json`, `dry-run/`, `left-out.txt`, `enabled` | root:root 0600 (dirs 0700) | state, the rotation proof, dry run reports, the words of rows left out, the enable line |
| `/data/surface-feed/old/` | root:root 0700 | the captured old key and old token values (section 1) |
| `/data/surface-feed/mirror` | root:root 0700 | root's clone of the record (section 3) |
| `/data/surface-feed/key` | surface:surface 0700 | the fresh signing key, `surface.key` 0600, and the exporter's `surface.last-upload.json` |
| `/data/surface-feed/run` | root:surface 0750 | the pinned copy of the record for one run, remade each run |
| `/data/surface-policy` | root:surface 0750, files 0640 | the owner's `private-terms.txt` and `exporter.json`, and `added-terms.txt` |
| `/data/cain/surface/pending-terms.txt` | the assistant's own file | terms the assistant proposes (section 7) |

Root writes nothing under `/data/cain` or `/data/work`, and makes nothing there.

## 1. Key and rotation

**The fresh key.** At the feed's first start, root runs the pinned exporter's `--keygen` as the
uploader into `/data/surface-feed/key` (surface:surface 0700). No folder the assistant can read ever
holds it: `/data/surface-feed` is 0711, so the assistant can't list it, and the key folder is the
uploader's alone. The feed writes the key's public entry (`<key id>:<base64>`, not a secret) to the
App's log and to `status.txt`. A key is never made again while one is there; a missing key after the
first start is an alarm (`surface-off`), never a silent new key.

**The three tokens.** The owner sets them once, in Home Assistant, Settings, Apps, Cain,
Configuration, as the options `surface_access_client_id`, `surface_access_client_secret` (a new
Cloudflare Access service token, `surface feed`) and `surface_publisher_token` (a new random value,
the Worker's `PUBLISHER_TOKEN`). These are the only new options. Root reads them from
`/data/options.json` with `jq`, once per attempt, only when `lstat` shows a regular file, root:root
0600 (the mode `c1/lock.sh` sets today; otherwise the feed waits and its status says why). They go to
the uploader on stdin, which puts them only in the exporter's own environment (where the exporter
reads them today). Never in an argument, a long-lived environment, a log or a status line.

**Capture of the old material.** The old key is the one listed active in `surface/public-keys.txt` on
`main` when this is built (today one entry, id `6cb795b5feece885`); its private half was at
`/data/cain/surface/key/surface.key`. The old tokens are the values the assistant could read (where:
open question 1). At first start the feed reads each named path **as the assistant's user** (`setpriv`
to `cain`, no privileges, no links followed, 64 KB cap), so a link there reaches nothing the assistant
couldn't already read, and copies the bytes into `/data/surface-feed/old/` (0600). It checks the key's
id equals the listed id. Root never reads those paths as root.

**Phase A: the old material is genuine.** Before the owner rotates anything, the feed sends one probe
PUT with the old key and the three old tokens: a well-formed snapshot with no threads, dated 25 hours
ago. While the old set is live, the Worker passes Access, the client id, the publisher header and the
signature, then answers 400 "made_at is more than 24 hours old". That answer, and only it, proves all
four captured values are the live ones. Nothing is stored: the Worker refuses an old `made_at` before
the store is asked. Phase A runs at first start and hourly until it passes; the result goes in
`rotation.json`.

**Phase B: the rotation is proven.** Once the three options are set and each differs from its old
value, the feed sends four probes, each the same harmless 25-hour-old snapshot:

| Probe | Key | Access id and secret | Publisher token | Must answer |
| --- | --- | --- | --- | --- |
| B0 | new | new | new | 400 "more than 24 hours old" (the new set works) |
| B1 | old | new | new | 403 "signature does not verify under an active key" |
| B2 | new | old | new | a refusal before the Worker's publisher check: any 3xx (never followed), or 401 or 403 |
| B3 | new | new | old | 403 "the publisher header is missing or wrong" |

All four as stated is a pass. A 400 "more than 24 hours old" on B1, B2 or B3 is a fail (that old item
still works). A 5xx, a timeout or a network error is unknown and retried. Phase B runs hourly until it
passes, and again whenever the three options or the key change; a fail for 24 hours after the options
are set raises `surface-rotation` (section 4). `rotation.json` keeps both phases' answers (status,
the Worker's message, time) and the new key id; no upload runs unless it records a Phase B pass for the
current key and the current options. A Phase A that never passed blocks Phase B: a rotation proven
against values not shown genuine proves nothing.

**The public key reaches the lists.** Actor, the assistant: once `status.txt` shows the new entry and
"old material: checked live", he starts a Build job (the existing Build flow) whose pull request adds
the entry to `surface/public-keys.txt` and marks `6cb795b5feece885` `:retired`. The owner's Ship tap
lands it. Actor, the owner, at his laptop, from that `main`: the README's Deploy by hand, which pipes
the file to the Worker (`bun surface/check-keys.ts --line --require-active | wrangler secret put
SNAPSHOT_PUBLIC_KEYS`) and builds the app from the same file (`wrangler pages deploy`). Both commands
exist today.

## 2. Nothing in the assistant's tree

Root deletes nothing and writes nothing under `/data/cain` or `/data/work`. The old key file stays
where it is: once the Worker and the app list it `:retired`, anything it signs is refused (Phase B,
probe B1), so deleting it adds nothing. Root's only contact with the assistant's tree is reading as
the assistant's own user: the capture above and his proposed terms (section 7).

## 3. Root's own clone

- **Source:** `https://github.com/HyndeSyte/org.git`, the record keeper's remote, never `/data/record`
  or any folder another user can write.
- **Credential:** the App's existing `github_token` option, the one the record keeper uses, used read
  only: the feed only clones and fetches, never pushes. The token itself can write the record; a
  separate read-only token would be a new credential (open question 2).
- **Where and who writes:** `/data/surface-feed/mirror`, root:root 0700. Only the feed writes it. Each
  run, the feed copies the fetched commit into `/data/surface-feed/run` (root:surface 0750) with `git
  clone --no-local` from the mirror (both root's) for the uploader to read.
- **Fetched safely:** every root git call runs with `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`,
  `HOME` an empty root folder, `-c core.hooksPath=/dev/null -c core.fsmonitor=false -c
  protocol.allow=never -c protocol.https.allow=always`, the token through a `GIT_ASKPASS` script made
  fresh in `/run/cain/root-tmp` (the record keeper's pattern), never in the URL or a log.
  `remote.origin.pushurl` is set to an invalid value, so a push can't reach GitHub even by mistake.
- **From a change to the record to the clone:** the record keeper commits and pushes, and confirms the
  push on GitHub (as today). The feed fetches `main` every 60 seconds, and an upload is due when
  `git diff --name-only <last uploaded commit> origin/main` in the mirror names `state/PENDING.md`,
  `state/holds.json` or anything under `state/notes/`. So a change reaches the clone within about a
  minute of GitHub having it, and a change pushed by anyone else reaches it the same way.

## 4. Alarms

Through `notice.sh`, root's existing path, which sends with root's copy of the bot token
(`alert.sh`) and to the Home Assistant webhook (`notice_hook`), never through the assistant's
session. Nothing new: one more group in its tables, `surface`, with the kinds `surface-off`,
`surface-retries`, `surface-stale`, `surface-dropped`, `surface-empty` and `surface-rotation`, and one
more, `surfacedry`, for the dry run line (section 5).

- **Sent only on delivery:** `notice.sh` marks Discord sent only when `alert.sh` exits 0 (both curls
  with `-f`, so only a 2xx) and Home Assistant only when its post returns a 2xx. Its tick, every 10
  minutes, retries what isn't marked, until it is.
- **Episode-once:** a kind raised again while raised sends nothing new. The `surface` group takes the
  rule `self-off` has today: Home Assistant again only when the hook changes, not daily.
- **Cleared by the next good upload:** `notice.sh clear surface`, which takes the phone's notification
  down (retried until it is).
- On the phone, the Home Assistant automation pushes to the owner's iPhone only, tagged by group, no
  persistent notification (DOCS, If Cain stops).

## 5. Dry run and enable

**The policy digest.** The exporter's policy digest today covers its code trees, the config bytes and
the terms bytes. The enable flag binds the **owner digest**: the same digest computed over the owner's
`private-terms.txt` and `exporter.json` and the pinned exporter copy, without `added-terms.txt`
(additions only tighten, section 7).

**The dry run.** The pinned exporter's unattended `--check` mode (from pull request 130): the whole
gate, the rows left out, signing, and the upload's local checks, on root's run copy, stopping before
the network. The feed runs one whenever the owner digest has no dry run yet, and after a hold for a
jump (section 6). Its report is root's (`dry-run/<id>.txt`, 0600); the id is the first 16 hex digits
of the report's SHA-256.

**One line to the owner,** by `notice.sh` (kind `surface-dryrun`, group `surfacedry`, a newer line
replacing the last), with counts and nothing else:

`Site dry run 3f1c9a2b7d40e815: 42 rows in, 3 left out for a private term, 2 for an unknown word, 37 rows up. To turn uploads on: echo 3f1c9a2b7d40e815 | sudo docker exec -i <container> sh -c 'cat > /data/surface-feed/enabled'`

Rows in always equal rows left out plus rows up; any other sum fails the run.

**It fails** when rows in are 0, rows up are 0, the snapshot is empty, any check fails, or an input
changed while read. A failed line names the reason and carries no command.

**The enable flag** is `/data/surface-feed/enabled`, root's, holding one dry run id. Uploads run only
while it names a dry run that passed and whose owner digest equals the current one. A changed owner
file, or a new pinned exporter after an update, changes the digest: uploads stop, a new dry run runs,
and its new line goes out. The flag is written only by the owner, as root, at the Pi; the assistant
can't write it (the folder is root's).

## 6. Jumps and an empty list

At each run, with L the rows left out now and B the rows left out at the last good upload (or at the
dry run the flag names, before the first upload):

- **A jump:** L is at least B + 5 and at least 2 x B. The feed uploads nothing, raises
  `surface-dropped`, and runs a new dry run whose line goes out. The hold ends when a later run is back
  under the rule, or when the owner writes the new dry run's id into the flag.
- **Empty:** rows in or rows up are 0. The feed uploads nothing and raises `surface-empty`.

In both, the store keeps the last good snapshot, and the site keeps showing it with its time.

## 7. The privacy filter

- The owner's `private-terms.txt` and `exporter.json` are root's (root:surface 0640): the uploader reads
  them, the assistant can't read or write them. Setting them up and loosening them are the owner's, at
  the Pi.
- The assistant can only tighten: he appends a term to `/data/cain/surface/pending-terms.txt`. The feed
  reads that file as the assistant's user, and root appends each new line to
  `/data/surface-policy/added-terms.txt`, additions only, never removing. The terms the exporter runs
  with are the owner's file followed by the added terms. A line asking to remove a term, or to add an
  allow word, a name or an area, is ignored and its line number logged.
- Unattended, a row with a word outside the vocabulary (or a capitalised word off the allow list) is
  left out, never uploaded. The words of rows left out go to `left-out.txt` (root:root 0600), never
  where the assistant can read. Everyone else, the assistant and the alarms included, gets counts only.
- A filter matches words; it can't catch meaning. The owner has accepted that.

## 8. Carried over from pull request 130, as they were

- **The kernel lock:** one run at a time, by `flock(2)` on the run lock (through `bun:ffi`), released by
  the kernel when its holder dies.
- **Retrying a refusal:** a deterministic refusal is tried again only when the owner digest changes or
  once a day, never because the record got a new commit or a rerun was asked.
- **The pinned exporter copy:** the exporter runs from the copy vendored into the image
  (`/opt/cain/surface`, by `cain/tools/vendor-surface.sh`), root's and read only, never from a checkout.

## A run, in order

1. Take the lock. Read the options and `rotation.json`; without a Phase B pass for this key and these
   options, stop (status says which).
2. Fetch the mirror; if nothing due, stop. Merge proposed terms. Compute the owner digest.
3. Check the flag names a passed dry run for this digest; if not, run the dry run, send its line, stop.
4. Copy the commit into the run folder. Run the exporter as the uploader with `--unattended --put`
   (tokens on stdin). The exporter signs, checks, and uploads only whole.
5. Apply section 6 before the upload. On a 200, record the commit, clear `surface`, write status.

## 9. Failures

| What fails | What happens | What the owner sees |
| --- | --- | --- |
| An option missing or `options.json` not root 0600 | No probe, no upload | Nothing until set; status says which |
| Phase A never passes | No Phase B, no upload | Status only; the assistant raises it in his own words (open question 1) |
| Phase B fails 24 hours after the options are set | No upload | `surface-rotation`, once |
| GitHub fetch fails | Retried each minute; no upload | `surface-stale` after 24 hours with a change waiting |
| Owner files missing, unreadable, or the dry run fails | No upload | The failed dry run line |
| Rows left out jump, or the list is empty | No upload; last good stays | `surface-dropped` or `surface-empty`, once |
| Upload: 5xx, timeout, network | Retried at the next change or minute; 3 tries | `surface-retries` after 3 |
| Upload: a 409 or a 403 refusal | No retry until the digest changes or a day passes | `surface-off` |
| Key missing after first start | No upload, no new key | `surface-off` |
| `notice.sh` can't reach Discord or Home Assistant | Kept and retried every 10 minutes | The alarm, once it goes through |
| The assistant's session is down | Nothing changes: the feed and `notice.sh` are root's | Alarms as above |
| The App is off | Nothing uploads | The site's time stops moving |

The site never shows a partial snapshot: the exporter uploads one signed document, the store writes
it whole in one step under its lock, and the app draws only a snapshot that verifies. It always shows
the time of the last good upload ("As of", the snapshot's `made_at`, `surface/app/src/time.ts`). An
open list truly emptied keeps showing its last rows with that time, and `surface-empty` says why.

## The owner's steps at setup, once

1. After the install, once the assistant says the old material checked live: in Cloudflare, Zero
   Trust, Access, Service credentials, create the service token `surface feed`; in Applications,
   `surface ingest`, policy `exporter`, include only `surface feed`; delete `surface exporter`.
2. At the laptop: a new publisher token, `openssl rand -base64 48`.
3. Home Assistant, Settings, Apps, Cain, Configuration: the three options, then Save.
4. At the laptop, from `main` once the key list change has landed (Deploy by hand, in
   `surface/README.md`): `wrangler secret put PUBLISHER_CLIENT_ID` (the new Client ID),
   `wrangler secret put PUBLISHER_TOKEN`, `wrangler secret delete PUBLISHER_TOKEN_PREVIOUS`,
   `echo none | wrangler secret put EXPORTER_ROTATION`, the key list pipe, `wrangler pages deploy`,
   then the live check.
5. At the Pi over SSH, as root: the real terms file and config
   (`sudo docker exec -i <container> sh -c 'cat > /data/surface-policy/private-terms.txt' < private-terms.txt`,
   the same for `exporter.json`).
6. When the dry run line reaches the phone: run the command it carries.

## 10. Build parts, in order

Each part is its own pull request with its tests, CI green, before the next.

1. **`notice.sh`: the two groups.** Tests: each kind's title and text; once per episode; Home
   Assistant not repeated daily; sent marked only on a 2xx (a stub server answering 500, then 200);
   clear takes the notification down; no text names a row or a word.
2. **Key, capture and rotation proof** (`feed/rotation.ts`). Tests: the key is made once, as the
   uploader, in a 0700 folder, never again; the capture reads as the assistant's user and refuses a
   link, an oversize file and a key whose id isn't the listed one; Phase A and B against the real
   Worker code (`worker.test.ts` harness) and in the workerd suite.
   **The deliberate rotation test, run by the system:** the workerd suite runs the four probes against
   the real Worker twice. Rotated (new key active, old `:retired`, new client id and token, no
   previous token): pass, and nothing stored. Not rotated, once per item (old key still active; old
   client id; old token as `PUBLISHER_TOKEN_PREVIOUS` within its window): fail, naming that probe. On
   the Pi, the same probes are what the feed runs before its first upload; the owner runs nothing.
3. **Root's clone** (`feed/mirror.ts`). Tests: a source with planted hooks, `core.fsmonitor`,
   `core.hooksPath` and a planted `HOME/.gitconfig`: none runs or is read; no push reaches the remote;
   the token appears in no argument, log or file but the askpass script; a change under `state/`
   makes an upload due, a change elsewhere doesn't.
4. **Filter, dry run and enable** (`feed/policy.ts`). Tests: the assistant's proposals only add; a
   removal line is ignored; the owner digest leaves out added terms; the line's sums; empty and zero
   rows fail; an enable naming a failed run, another digest or garbage is refused; a changed owner file
   stops uploads and sends a new line; no word or row reaches any file the assistant can read.
5. **The feed loop** (`feed/main.ts`, the run script's subshell, `surface-feed.sh status`). Tests: the
   lock (a holder killed with SIGKILL frees it); the refusal retry rule through many commits; the
   jump rule at its edges (B = 0, L = 4 and 5; B = 6, L = 11 and 12); empty holds; each failure row
   above; no root write under the assistant's tree (a test walks it before and after).
6. **DOCS, CHANGELOG, the in-image scenario:** `options.json` root 0600 and unreadable by `cain`; the
   key folder unreadable by `cain`; a planted link at the old key path reaches nothing more.

## Not verified by this design

- How Cloudflare Access answers a deleted service token on the live ingest host (the probe accepts any
  refusal before the Worker; a 200 from Access itself would read as unknown).
- Where the old token values are (open question 1); and that nothing outside them was ever readable.
- That the Pi's GitHub fetch each minute stays clear of GitHub's limits for git over https.
- `flock` through `bun:ffi` on the Pi's arm64 image, and the alarms reaching the phone.

## Open questions

1. **The old token values' paths.** Section 1 reads them from where the earlier setup left them in the
   assistant's tree. The assistant names those paths from his record of that setup before part 2 is
   built. Phase A proves what was found is live, so a wrong path fails safe (no upload).
2. **A read-only record token.** Section 3 reuses `github_token`, which can write the record. A
   fine-grained token with read access to the record alone would be a new credential, so it is not
   assumed.

## Non-goals

The site's app and Worker beyond the key list change, the areas views (pull request 138), read-aloud,
passkeys, push, the open list's format, `harness/`, pull request 130 itself, and installs or restarts
of the App.
