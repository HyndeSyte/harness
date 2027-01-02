# Surface

The owner's own app. Piece one is **In motion**: every open thread with its outcome, who has
it, the step it is on, what it waits for, and when it last moved. Nothing on it is written by
an agent at display time: agents write typed data in the record, the exporter copies it into a
signed snapshot, and only code draws it.

The **Roadmap** is one tap from Cain's page: how many are in motion, then Next, then Later
grouped by area and folded, so where anything stands is never a question. Home keeps its order. Which
item goes where is decided by the app's code (The Roadmap screen, below).

Each part of the owner's life has its own page, `/part/<id>` (Areas, below).

Three parts, none of them a Home Assistant App:

- `export/`: reads a checkout of the record and writes a surface-safe, signed snapshot.
- `app/`: an Expo universal app (web first, native later from the same code).
- `worker/`: a Cloudflare Worker that stores (in a Durable Object) and serves the latest snapshot.

## The exporter

It reads `state/PENDING.md` (the open table), `state/holds.json` and `state/notes/<ID>.md` from
a record checkout, and writes
`{version, app, purpose, key_id, made_at, revision, threads, excluded_rows, skipped_rows, sig}`.

```sh
# once: a key pair (keep the private key on the machine that exports, never commit it)
bun run surface/export --keygen <dir>   # writes surface.key, surface.pub, surface.pub.b64, surface.pub.entry

# read what would be exported, signed and written nowhere; the private word list goes only to the
# --report file (mode 0600, outside any git work tree), never to the screen; with --key and --report it
# writes the exact signed bytes beside the report (<report>.signed.json, mode 0600) and prints the
# approval flags (--approved <that file> and --approve <its SHA-256>)
bun run surface/export --record <record checkout> --private-terms <terms file> \
  --config <exporter config> --dry-run --key <dir>/surface.key --report [<private file>]

# each export (the signer refuses an unknown lower-case or uncased word whatever the flags)
bun run surface/export --record <record checkout> --private-terms <terms file> \
  --config <exporter config> --out snapshot.json --key <dir>/surface.key [--strict]

# sign and upload exactly the bytes a dry run showed (--out is optional with --put; --put implies --strict)
# (SURFACE_PUT_HOST is the ingest hostname, never the app's: Deploy, Access)
SURFACE_PUT_HOST=<ingest hostname> \
SURFACE_ACCESS_CLIENT_ID=... SURFACE_ACCESS_CLIENT_SECRET=... SURFACE_PUBLISHER_TOKEN=... \
bun run surface/export --record <record checkout> --private-terms <terms file> \
  --config <exporter config> --key <dir>/surface.key --put https://<ingest hostname>/snapshot \
  --approved <the dry run's signed-bytes file> --approve <the dry run's digest>

# check a snapshot (one key, PEM or raw, or a key list)
bun run surface/export --verify snapshot.json --pub <dir>/surface.pub

# check the exporter's key is listed, and not retired, in the keys the Worker and the app hold
bun run surface/export --key-match --key <dir>/surface.key --pub <key list, or a file>
```

`--put <url>` sends the signed snapshot as a PUT with three headers: `CF-Access-Client-Id` and
`CF-Access-Client-Secret` (the Access service token, checked by Access) and `X-Surface-Publisher`
(checked by the Worker). Their values come only from the environment variables
`SURFACE_ACCESS_CLIENT_ID`, `SURFACE_ACCESS_CLIENT_SECRET` and `SURFACE_PUBLISHER_TOKEN`, never
from flags or files. A missing one stops it with exit 2 before anything is read or sent. So does a
URL that isn't https, carries credentials (`user:pass@`), whose host isn't exactly
`SURFACE_PUT_HOST`, whose path isn't exactly `/snapshot`, or that has a query string or a fragment
(an empty `?` or `#` included). It never follows a redirect: any 3xx (Access sending the request to sign in, or
anywhere else) is refused with "Access redirected: the service token or its Service Auth policy is
wrong", and nothing goes to the redirect's target. It prints the response status and at most 200
characters of the Worker's own JSON message (no other body, never a header). `--put` implies
`--strict`. With `--put` and `--out` the file is written only once the upload is stored, whole (a
temporary file, then a rename), so a failed run, in any mode, writes no file and leaves an existing
one as it was.

**The owner approves the bytes he read (seventh round; eighth round: the bytes themselves; ninth
round: the file itself).** `--put` needs `--approved <file>` and `--approve <digest>`, both printed by a
dry run run with `--key` and `--report`: the file is `<report>.signed.json`, the exact canonical signed
JSON as text, written beside the report (mode 0600, written atomically, refused inside a git work tree
like the report), and the digest is its SHA-256 (`sha256sum` of that file), which is the snapshot's
identity (below): the SHA-256 of the full canonical signed bytes. So what the owner approves is what he
can read. A dry run prints no approval when the bytes can't be uploaded (no record revision, or the
gate or `--strict` refuses them), or without `--report` (there is no file to approve). The upload first
checks the file: its SHA-256 must be `--approve`, and its `made_at`, which the upload carries (never the
clock's, and `--made-at` is refused with `--put`), must be under 24 hours old and not more than 5
minutes ahead of the clock: **an approval expires 24 hours after its `made_at`** (exit 2, "the approval
has expired"; run the dry run again). Then it builds the snapshot once, at that time, from the
revision's commit (below), compares its signed bytes with the file byte for byte (and so its identity
with `--approve`), signs that same in-memory object and uploads its one serialization, sending the
identical body on every reconciling try; when they differ (the record, the config, the key or the code
changed since) it stops with exit 2 and nothing sent: run the dry run again and read it. A test runs the
dry run, captures the request body the upload sends, and checks that the body's signed bytes are the
file's, byte for byte; another changes the record between the two and checks nothing is sent. Every
`--put` needs an approval, so wiring the record keeper to upload by itself after each change (Deploy,
step 7) needs the owner's decision on how that approval is given.

**Unattended uploads (Cain 0.21.0; the owner's decision of Dec 1: no approval per upload).** `--unattended`
goes with `--dry-run` (the check: with `--key`, `--report`, `--config` and `--private-terms`) or `--put`, and
takes no `--first-upload` or `--made-at`. A row holding an unknown word, a capitalised word off the allow
list, or a name-like word (name-words.txt's [common], such as "will") is left out instead of the snapshot
refused; the report holds only those rows' words; one stderr line gives the counts, `unattended: <n> in, <t>
term, <w> word, <o> other, <u> up, <v> by the vocabulary.` (in = the rest summed; v = the rows up that pass only
because of `vocabulary.txt`); since Cain 0.24.0 the report ends with one line of 16-digit digests of the rows up only
through `vocabulary.txt` or the allow list (`rowPrint`, of each row's table line; never its text), so the feed can
tell rows it has seen from new ones; and the check fails unless the bytes can be uploaded, with exit 5 (`EXIT_DRY_REFUSED`,
Cain 0.27.1) only when the bytes themselves are refused (never for a row left out alone, which is warned of and counted in `<o>`, and the feed reads those warnings from the report, tells of each once and holds many of them; no key, report or record revision is exit 1): the feed waits for the record's next change on that code alone and retries any other. `--added-terms <file>` takes
the terms Cain's App adds for its assistant in a file of their own, parsed only as plain private terms (letters,
spaces, ' and -, one a line; any other line or a file over 64 KB refuses), committed and in the policy digest
like the terms file, so they can only add to the owner's filter, never change how his file is read. The put then takes the check's `--approved` and `--approve`, as
attended, so it sends exactly the bytes checked or nothing. With no `surface.last-upload.json` beside the key
it goes only into an empty store; `--history-reset` (the feed saw the last uploaded commit rewritten away)
skips the ancestry check once. `export/vocabulary.txt` is the lower-case word list (SCOWL sizes 10 to 35,
built by `export/tools/build-vocabulary.ts`, its header naming the source and licence). Cain's App runs this
after each change to the open list (cain/DOCS.md, The surface feed).

From snapshot version 4 (The plain lines, below) the text sent is the plain lines', which skip the word
lists, so the line keeps its form with `word`, `by the vocabulary` and `by the allow list` always 0 and the
digests line empty: `term` counts the rows a gate left out, `other` the rows skipped (a line or row that
can't be read) or with no line yet, `up` the items plus the rows counted by theme. A first run over a record
with many rows and few lines counts them all as `other`.

**An upload needs a revision (eighth round; ninth round: every input committed, the upstream fetched,
the last upload's ancestry).** `--put` refuses with exit 2, nothing sent, when the record's revision
can't be signed (The signature, below), naming why: not a git checkout, not the top of its own work
tree, a shallow clone, no upstream branch, not at the upstream's tip, or which path the exporter reads
has changes not committed (`state/PENDING.md`, the holds file, the notes folder, or anything else under
`state/`). The Worker refuses a snapshot without a revision once it holds one, so nothing would order
it. Ninth round:

- **Every input that shapes the signed output is committed, not `state/` alone.** The exporter's own
  code and word lists (`surface/export` and `surface/shared` in the exporter's git work tree, its tests
  and fixtures aside), the config file (the allow list, the names, the areas, the stems) and the private
  terms file must each be in a git work tree with no change there not committed (untracked and ignored
  files included); a policy given in the environment (`SURFACE_OWNER_NAMES`, `SURFACE_NAMES`,
  `SURFACE_EXCLUDE_STEMS`) is committed nowhere. Any of these, and there is no revision, naming which.
  So one revision always comes with one policy, and the store refuses a second, different snapshot at
  the revision it holds (Deploy, the store's order): a change of policy is uploaded with a new record
  commit.
- **The upstream is fetched first.** Before the revision is read, `--put` (and a dry run) runs `git
  fetch` in the record checkout; a fetch that fails stops `--put` with exit 2 ("the record's upstream
  could not be fetched"), and a dry run then prints no approval. So a checkout behind its upstream
  (another machine pushed since) is "not at its upstream branch's tip", not signed as if it were.
- **The last upload's commit is kept on the trusted machine**, in `surface.last-upload.json` beside the
  private key (mode 0600, written after each stored upload: the commit, its seq and the snapshot's
  identity). The next `--put` refuses with exit 2 when that commit is not an ancestor of (or the same as)
  the one it would sign: a rewritten history, or a checkout on another line. A file that can't be read
  refuses too; fix or remove it by hand once you know why (after a deliberate history rewrite, with the
  key rotated as The signature says, remove it). Tenth round (follow-up 4): a missing file refuses too,
  unless the run says `--first-upload`, and then only into an empty store, read first through the
  digest route (anything held, or a read that fails, is exit 2 with nothing put), or over the one
  snapshot `--replaces <digest>` names (the synthetic one, Deploy); `--first-upload` with the file there
  is refused. The file is written on every stored outcome, the read-back's "already stored" included.

Tenth round, the rest of the follow-ups:

- **The policy digest is in the signed revision (follow-up 6).** The revision is `{seq, commit,
  policy}`: `policy` is the SHA-256 of the exporter's code trees (each folder's tree id at its HEAD),
  the config file's bytes and the terms file's bytes, the very bytes the policy was made from (each file
  is read once; its bytes on disk, its committed blob and the text read must all be the same). After
  the export has read everything, the revision is worked out again and must be the same commit, seq
  and policy digest: an input that changed while it was read is exit 2 for `--put` and no approval in a
  dry run. The store tells a change of policy at the same revision from the same policy at another time.
- **git is hardened (follow-up 2).** Every git call runs with replace objects off
  (`GIT_NO_REPLACE_OBJECTS=1`), `core.fsmonitor` and the untracked cache off, and none of the caller's
  variables that could point it elsewhere (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and the like).
  Every path is resolved with realpath first. No revision when the repository has a graft file or a
  replace ref, a tracked file the exporter reads is marked skip-worktree or assume-unchanged, a file
  has a `filter` or `ident` attribute, or a pathspec matches nothing (`state/PENDING.md`, the config
  and the terms file must be tracked). The commit's tree is read only as regular files (100644 and
  100755): a link or a submodule under `state/` refuses the read.

**The uploader's four outcomes.** Every upload ends in one of these, named on its last line:

- **Preflight rejection, exit 2: nothing sent.** The URL or environment checks above, no record
  revision, a missing, expired or wrong approval (`--approved` and `--approve`), a failed fetch of the
  record's upstream, a last upload that isn't an ancestor, a signed body over the Worker's
  512 KiB limit, or a body that doesn't verify under the exporter's own key.
  (A `--strict` failure stops earlier still, exit 1, also with nothing sent.)
- **Server rejection, exit 1: nothing stored.** A definite answer refusing it: any 4xx (403 from
  Access or the Worker, 409 when the Worker holds a snapshot that keeps its place, 413, 400) or an
  Access redirect. It is not retried. (Eighth round: a refusal met while reconciling is not this
  outcome; see below.)
- **Unknown remote outcome, exit 3.** No answer, a 5xx, an answer cut off, or a 2xx naming another
  snapshot: the request may have been stored with its response lost. The uploader reconciles by the
  snapshot's signed identity (the SHA-256 of its signed bytes, 64 hex digits): it sends
  the same signed bytes again, up to 3 tries in all (1 and 2 seconds apart), and the Worker answers
  every PUT with the identity it holds; the same identity already held is a 200 (`already`), so a
  lost response settles as **stored, exit 0**, printing `(snapshot <id>)`. If no try gets an answer,
  it says the snapshot may or may not be stored and exits 3; running the same export again later
  reconciles the same way (a newer snapshot simply replaces it). Eighth round: when an earlier try
  ended unknown and a later try is refused (a 409 because a newer snapshot landed since, or any other
  refusal), the first try's outcome is unresolved (it may have been stored, then replaced). A 409 that
  names this snapshot's own identity as the one held is stored, exit 0. Ninth round: an unresolved
  outcome (that refusal, or every try unknown) is settled by reading the stored snapshot's digest
  back through the Worker's digest route (`GET /snapshot/digest` with the same service token and
  publisher header; review round 1: the full body stays the owner's) and comparing it with this
  snapshot's: equal, it is **already stored**, exit 0. Tenth round (follow-up 8): the digest's answer
  is read against its exact schema (exactly `digest`, `seq`, `commit` and `key_id`, each in its shape,
  at most 512 bytes; anything else is a failed read), and the two ends that stay unresolved are told
  apart, each logged: a read-back that fails leaves it **unknown, exit 3**; one that answers with
  another snapshot, or none, is the next outcome.
- **Unresolved after the read-back, exit 4** (tenth round). The store answered, and what it holds is
  not this snapshot (another, or nothing): this one is not the one held. Dry run again and read it
  before another upload.

A 2xx counts as stored only when it names this snapshot's identity: success is reported only when the
server says this identity is the one current. A different identity, whatever its `made_at` (equal or
newer included), is never success: a 2xx naming it is exit 3, a 409 naming it exit 1 (after an earlier
unknown try, the read-back decides: exit 4, or 3 if it fails).

`--dry-run` runs every check a real run does (the exit-2 checks: no real owner name, no `names`
list, config JSON that doesn't parse, a missing or empty terms file, a term that doesn't compile)
and the whole pipeline before it prints anything; then it prints the snapshot it would sign on
stdout (gated text only; with `--key`, the very object signed, key id included), the approval flags
for those bytes on stderr (with `--key`; without it, a line saying there is no digest), and on stderr counts only
(version 4): `Dry run: <n> items (<s> stale), <t> counted by theme, <x> rows left out, <k> skipped, <u> with no
line in state/surface.md yet. Nothing written.`, then `Dry run, items per area: dock 5, farm 2, home 1.` (the
fixed areas, by name), and (eighth round) the run-time gate's verdict, checked without
signing: "the gate would refuse to sign: <path>", with no approval printed. **The words themselves
never go to stderr or stdout.** With `--report <file>` they go to that file alone, written with mode 0600 from the moment it exists (a
new temporary file, `<file>.tmp-<pid>-<random>`, created exclusively, then renamed over the path),
under a first line saying it is private and never to be relayed: the approval flags (and the path of
the signed-bytes file), the threads per area, then every strict failure (eighth round): each row
warning, each capitalised word the gate replaced and each unknown word, with its path, row, field and
word, and on the next line a suggested line to add (`allow_words: "<word>"` for the config, or, for a
capitalised bundled name word, a `name-words.txt [common]` line, only if it is an ordinary word too;
a person's name goes in the config's `names`); then each lower-case word known only as a name-word (not
a failure). `--report`
with no file writes `~/surface-dry-run.private.txt`. A report path inside any git work tree (a `.git`
folder or file in its folder or any above it, or git saying so) is refused with exit 2 before anything
is read; the folder is taken as it really is (eighth round: its first existing ancestor resolved with
realpath, so a folder outside any repository that is a link into one is refused), and the temporary
file and the rename use that resolved folder, so the check and the write see the same directory; the absolute path of the report is printed on stderr; the temporary file is removed on any
failure, an exception, an exit or a signal; and `surface/.gitignore` lists the default name and the
temporary-file pattern as a second line. `--report` goes only with `--dry-run` (else exit 2). With `--put` or `--out` a dry run is refused (exit 2). With `--strict` a leftover fails it
like a real run, and no snapshot is printed.

What version 3 keeps (its builder, `buildSnapshotV3`, stays until the first version 4 upload; the command
line signs version 4, The plain lines, below, and keeps the same envelope): per snapshot, `app` and `purpose` (fixed: `harness-surface` and `in-motion-snapshot`),
`key_id` (the signing key's id) and `revision` (the record's commit, see The signature, or null); per
open row: `id`, `title` (the Item's first sentence, at most 140 code points),
`area` (the project folder the Item names, as in `projects/surface`, when it passes the privacy
checks below and is on the config's `areas` list, else `other`; the name exported is the list's own
entry, never the record's text), `who` (one fixed word: `you`,
`the assistant`, `a build job`, `a laptop session`, `at his PC`, or `someone` for any other person;
never the Who cell itself),
`step` (the Next step's first sentence, at most 200 code points), `waits_for` (or null),
`outcome` (Done when), `last_moved` (the newest of Since, the item's notes and its hold, as an
ISO time), `state` (`running` while a job holds it, `waiting on you` when Who is the owner or
Waits for names the owner, `at his PC`, else `moving`) and (version 3) `phase` (`in motion`,
`next` or `later`: The roadmap, below). Cuts count whole characters: grapheme
clusters where `Intl.Segmenter` exists (Bun has it), so a joiner sequence like a family emoji, a
flag or a letter with its accent is never split; code points elsewhere, so a surrogate pair never
is.

### The plain lines (snapshot version 4)

The exporter signs version 4 (`shared/v4.ts`, the contract the app reads). What he reads is written
for him, one plain line per open row, in `state/surface.md` beside the open list; the open list's own
cells are never sent. The file is a Markdown table with the columns `Id | Area | Theme | Title | Status |
Waits | Done | Move | Asked | Written`, read from the same commit as the open list (An upload needs a
revision, above: it is one of the files read from the commit's tree).

- **Area** is one of `farm, family, home, money, health, vehicles, outdoors, dock, else`; **Move** one of
  `you, cain, queued, parked`; **Theme** (empty, or one of `installs, checks, calendars, discord, app,
  other`) only on a `dock` line with an empty Asked: the assistant's own work, counted, never listed,
  unless its Move (the line's, or forced) is `you`: then it is an item.
- **Title** at most 60 characters; **Status**, **Done** and **Waits** (or empty) at most 160; no control
  characters. **Asked** is the day he asked (`Nov 20` or `2026-11-20`), or empty. **Written** is when the
  line was last written (an ISO time).
- Per item the snapshot carries `id, area, title, status, waits, done, move, asked, since, last_moved,
  fresh`. `move` is the line's while the line is fresh: it is the judged answer, and a
  word match on the open row ("Dane, only if he wants") is not. Once the line is stale, `move` is forced
  to `you` when the open row waits on the owner (Who is the owner, or Waits for names him). `since` is the row's Since (a yearless day is placed by
  made_at), `last_moved` the newest of Since, the notes, the hold and the last change the exporter saw to
  the row's Who or Waits for, `asked` the Asked day, and `fresh` is whether Written is at or after
  `last_moved` (an unreadable Written is not fresh).
- **An edit to Who or Waits for makes the line stale**, however it was made: with `--key`, the exporter
  keeps its own state beside the key, with its other state (`surface.row-seen.json`, mode 0600, beside
  `surface.last-upload.json` and `surface.push-failures.json`). Per open row it holds a digest of the
  Who and of the Waits for it last saw (never the text) and when it first saw them. When either differs,
  it records the time it saw the change, and that time counts in `last_moved`, so a line written before
  it is stale and the word match forces `you` again. A first sighting records no change, so the first
  run, or a run after the file is lost or unreadable, makes nothing stale.
- **The writer's rule**: any change to a row's Who or Waits for updates its line in the same change
  (Written included), so a fresh line never trails the row it judges.
- Items are in the app's order: Move (`you`, `cain`, `queued`, `parked`), then `last_moved` newest first;
  `themes` lists every theme in order with its `count` and `paused` (a parked row), zeros included.
- The counts: `excluded_rows` (a gate left the row out), `skipped_rows` (the row or its line can't be
  read, or there are two lines for it: a warning names the file and row, never the text, and fails
  `--strict` and an attended `--put`), and `unwritten_rows` (an open row with no line yet: counted, never shown).
  A line whose Id is not an open row is ignored. Without `state/surface.md` every open row is unwritten;
  a file with no such table refuses the run.

**The lines check** (`export/tools/lines-check.ts`, for the assistant's nightly self-repair):
`bun surface/export/tools/lines-check.ts --record <record> [--config <exporter config>] [--now <ISO time>] [--state <surface.row-seen.json>]`
prints `no line: <Id>` for each open row with no line, `stale: <Id>` for each line older than its row's
last move, and `rule: <Id>: <what>` for each line that breaks a rule (a length or a fixed word, a Theme out
of place, Written empty, a code-like token such as P123 or R-013, a path with a slash, "pull request", an
amount, an account number, a long number, one of the config's added stems or a configured name, which the
exporter would leave out, the private marker, two lines, or a Theme on a line whose Move is `you`: drop
the Theme, it shows as an item). Given the exporter's state (`--state`), it also prints `judged: <Id>`
(Ids only) for each line, fresh by its row's own times, whose Move is not `you`, over a row whose Who or
Waits for changed after its Written (a value that differs from the state counts as changed now, as the
exporter's next run will record it): the exporter counts it stale, and forces `you` when the row waits on
the owner, so the self-repair re-judges it. A judged line is a finding; a run with only judged lines says
so in its summary. Without the state, or with it lost, nothing is judged. A money or health topic is no rule break: it shows. It prints Ids and
field names only, never a cell's text, reads no private terms (the config, when given, gives only the
names and the added stems), and exits 0 with nothing to fix, 1 with findings, 2 when the
record can't be read.

### Needs you, live (snapshot version 5, Cain 0.27.0)

Needs you used to come only from the hand-kept lines (rows of `state/surface.md` whose Move is `you`), so
it drifted, and nothing on the site could act. Version 5 (`shared/v5.ts`) is version 4 plus what waits on
the owner's tap in Discord now: the open asks and open cards with buttons that Cain's link tracks.

- **Where the rows come from.** The Cain App's feed (root) reads the link's own records
  (`/data/link/state.json` and its second copy; read only) each minute (`feed/core.ts` `waitingOf`): every
  message whose buttons are up, with no outcome (answered, expired, replaced) and its own expiry not passed.
  Cain's asks and Ship cards give the question as posted; the calendar specialist's cards their whole text
  (the title is its first line); the link's own tap cards (the keeper's rotation, drill and retry cards) no
  text. Stop, Turn back on, the morning message and his plain replies are never rows. Since Cain 0.27.5 a
  specialist's card is a row only when it asks him to choose (`asksChoice`): the specialist says what each card
  is (harness `choices.card_role`, from what its buttons do) and the link keeps it per message beside its
  labels (`Shown.role`), rewritten or cleared on every edit of its buttons. A receipt or notice whose only
  buttons are Undo or the toggle row, or an answered card showing its "Stored:" button, is left out. The role
  is kept only for the exact buttons (labels and custom ids, the toggle row aside) it was given for. A record
  the link posted or edited with no role counts; one from before roles (no `roled` mark) falls back on the
  exact labels proven receipt-only by `tests/test_card_role.py`, and otherwise counts. The privacy filter
  below runs in the feed itself, as root (`feed/main.ts` `liveFilter`, the exporter's own `waitingText`), on
  a policy made exactly as the exporter run makes it: the pinned private terms, config and added terms (the
  same bytes the run copy hands the exporter as `--private-terms`, `--config` and `--added-terms`), the
  config checked the same way (`configProblem`), and the exporter run's own environment (`side.ts`
  `exporterEnv`, the one function that also builds the environment the uploader runs the exporter in). A
  test runs both on the same raw texts and pinned policy and checks they hold the same ones. It runs on each
  full text (a text over 4000 characters, too long to
  check whole, counts as none). The uploader is handed only each row's excerpt that passed, or no text (the
  generic line), with its message, time and item: never a full text, nor a word past the excerpt. That input
  (`run/waiting.json`) lasts one tick: it is removed before each tick and after it, whatever the tick ended
  in, which also removes any left by an earlier build. The exporter runs the filter again on what it is
  handed. An edit anywhere in a text makes an upload due.
- **The link's records, checked strictly.** Each copy of the link's records is checked whole (`usableLink`)
  before their generations are compared (`linkState`). A message record counts only when every field that
  decides whether it is open is present and of the shape the link writes (`messageOk`): its key a Discord
  id, `digest` a string, `until` a time, `kind` one of the link's kinds, `buttons` true or false, `outcome`
  absent or one of answered, expired, replaced, and `gone` absent or true or false (null is refused where
  the link never writes one). A record that could still be open (an ask, Ship card, card or notice with its
  buttons up, no outcome, not gone) also needs its `item` and `question`, `posted` (a positive time),
  `expires` (a time, or null for none), and for an ask or Ship card its question text (`q.q`), for a card its
  card number (the link's Stop card excepted). One empty or incomplete record makes its whole copy unusable,
  and the other copy is used. `cards` is an object or absent, `dm` absent, null or a Discord id, `saveGen`
  absent or a count. An empty list goes up only from a usable copy with no open rows.
- **No outage fallback.** When neither copy is usable once live rows were sent, nothing new goes up for the
  live list: the feed holds the upload (`held: the link's records can't be read`), so the site keeps
  whatever it last showed, and the top of the page says when it was last updated. The feed keeps no copy of the rows and
  republishes nothing. `status.txt` says so from the first such tick, and after 10 minutes (`LINK_GRACE`)
  it raises `surface-off` ("the link's records can't be read"). The first usable read clears that alarm,
  and whatever changed meanwhile goes up by the usual rules.
- **What is sent per row**: `text` (at most 160 characters), `link`
  (`https://discord.com/channels/@me/<his DM's id>/<the message's id>`, nothing else), `posted` (its age)
  and `item`: the record code of one of the snapshot's own items, or null (a code no item has is never
  sent). And `live`, a number that grows whenever the rows change, and `waiting_more`: past 50 open rows
  (`WAITING_MAX`) the newest 50 are sent and the rest only counted, never a refusal of the input; the site
  shows the count with a link to his DM. Nothing else leaves the Pi. `waiting_more` is optional in the
  signed shape: a version 5 signed without it still verifies in the Worker, the exporter's `--verify` and the
  app, and reads as 0; present, it must be a count (`waitingMoreOf`), so a signed null is refused.
- **The privacy filter** (`waitingText`, `liveTextProblem`). It runs on the full text first, before any
  title is taken or anything cut, and live text gets the same strictness as an unattended row: the private
  marker, the private terms and every stem (the generic money and health stems included), money amounts,
  account shapes, long numbers, configured names, a capitalised word off the allow list (the proper-noun
  gate) and a lower-case word off the common, name and vocabulary lists, or a name-like word off the allow
  list. A text that fails any of them, or none at all, is sent as `A question waits in Discord`, with its
  link and nothing else. Since Cain 0.27.6 a text held only for a name (a configured name, or a capitalised
  word off the lists) goes through a separate name step (`namesReplaced`), never part of the gate: only a token
  the configured name rules call a name (a part of `owner_names` or `names`, or a word only name-words.txt
  `[names]` holds) becomes "someone" ("Someone" at the start of a line or a sentence, never "you"); any other
  capitalised word the gate catches, a configured part that is also a common word (common-words.txt or
  name-words.txt `[common]`) outside an exact match for one configured full name that has a part that isn't
  ("Will Zach sign the packet?" stays generic with "Will Smith" and "Zach Jones" configured), or a text left with
  only stand-ins, keeps the row generic. A name run starts or extends only on a token capitalised as written in
  the original, so a lower-case "will" or "may" beside a name is never part of one. Before any name is replaced the
  original text meets every rule but the name ones (`nonNameProblem`: `LIVE_RULES`, the rule list
  `liveTextProblem` itself runs, without the rules marked as name rules, so a rule added there applies here); the
  unchanged gate then runs on the result and on its excerpt. Round 2 of review: what the stand-ins leave is judged on the excerpt the row will
  actually show (`standInProblem`), never on the whole text, and the row stays generic when a stand-in opens that
  excerpt or a later sentence as a vocative ("Someone, is the packet filed?", "Done. Someone, is it filed?", or set off by a dash, "Someone - is it filed?"), is set
  off on both sides or ends a sentence after a comma ("Thanks, someone - is it filed?", "Is it filed, someone?"),
  or when the stand-ins are more than one or more than a third of its words, or (fix round 2) a stand-in ends the
  excerpt ("Is it filed someone?", "Is the folder someone's?"). A row whose DM and message id the
  link's own records name as one of its notice kinds (rotation, drill, drill page, retry), still listed in Needs you
  (`listedInNeedsYou` in shared/v5.ts, the feed's and the sweep's own test), sends that kind's fixed line
  (`NOTICE_LINES`, a Map in shared/v5.ts); a row the filter held whose record is the calendar specialist's card, one of
  Cain's asks or a Ship card sends that kind's plain line (`HELD_LINES`), with no answer offer. Only the signing path
  reads those records, itself, at their fixed path (`buildSnapshotForSigning`, which calls lib.ts `linkNotices` with
  export/link-records.ts `LINK_RECORDS`, `/data/surface-feed/run/link-records.json`, exactly that one file and never a
  sibling, and its own module-private check that the owner is uid 0, which nothing exported holds or can widen; no flag,
  IO field or argument names them; only `linkNotices` itself, the standalone reader, takes other owners). That file is
  root's copy for one run (Cain 0.28.2): the feed works out, at its own clock, which records Needs you lists and what
  kind each is, and writes only that, a closed projection (`{format, run, dm, messages}`, each record exactly
  `{kind, open}`, the kind from `COPY_KINDS`): no question, button label or other field of a record. Its `run` must
  equal the waiting file's own `run`. The reader uses it only when it is a plain file with one link, owned by root, at
  most 8 MiB, not writable by group or others, in folders all owned by root and not writable by group or others, of
  exactly that shape, naming the waiting file's DM and run; otherwise no row gets a fixed line, and the private report
  says why (`linkNoticesKey`: missing, the owner, the mode, a link, hard links, a parent folder, the DM, another run, a
  parse error or a record outside the shape, the size, or unreadable). The feed keys its uploads on the projection, so
  a kind that changes uploads again. A copy the feed can't write is taken away and reported in root's report, and the
  upload goes on with the generic line. A `notice` field in the waiting
  file is ignored. The four lines are reserved: a text that reads exactly like one is sent as the generic line, and
  the signing gate refuses one on any row but the one the link recorded as that very kind. The kinds never travel
  inside the snapshot (a signed row keeps exactly its four fields) nor through the public API: `buildSnapshot` and
  `waitingRows` take none, `buildSnapshotForSigning` keeps them against the snapshot object it returned, and only the
  exporter's own path (`gateBuiltForSigning`, then `signGated`) reads them, bound to the frozen copy it checked.
  `checkSigned`, `checkSignedV5`, `gateForSigning` and `signSnapshot` take
  no kinds, so every fixed line through them, and any other row holding that text, goes through the ordinary rules. Then the excerpt (cut at a word, with "...") is checked again, and its form (one
  line, the normal form). Each held text is listed in the private report (the feed's root-only
  `left-out.txt`) with its message and rule. The signer's run-time gate (`checkSignedV5`) checks every row
  again, whatever built the snapshot: the closed shape (`waitingProblem`: the fields, a line, a link to one
  message in his DM, a time, an item of this snapshot's or null, no message twice, newest first), the
  overflow count (only with a full list) and `liveTextProblem` on each text.
- **When it uploads.** An ask posted, answered or expired, or a card's buttons coming off, changes the
  rows, and the feed uploads at its next tick (each minute), with no record commit. The Worker keeps one
  snapshot per record revision; at the same revision and policy (`worker.ts` `order`) a version 5 replaces a
  version 3 or 4 (the upgrade), a version 3 or 4 never replaces a version 5 (`conflict`, `DOWNGRADE`; the
  exporter prints a 409 in a fixed line, `upload: refused 409 DOWNGRADE` or `upload: refused 409: <the
  Worker's words>`, which `side.ts` hands back to the feed with the rest of its stderr, and the feed names
  the refusal in its alarm), and between two version 5 snapshots the higher `live` replaces the
  lower and the lower is "older". Version 6 (site answers) sits above it the same way: a version 6
  replaces a version 3, 4 or 5 at the same revision and policy, none of those replaces a version 6 there
  (409 with the Worker's own words, `DOWNGRADE_V6`, which the exporter prints as any other 409), and
  between two version 6 snapshots `live` decides. Another policy at the same revision is still a conflict. A rollback to an
  exporter that builds version 4 uploads under a new revision: commit a record change (after a rewritten
  history, the feed's `--history-reset` run). Since 0.27.0 an edit to `state/surface.md` also makes an
  upload due.
- **The app.** Needs you shows the live rows first, each with its question, "In Discord · asked today"
  and one button, Open in Discord, which opens that message (in version 5 nothing on the site acts on it;
  version 6 adds answering here, below), then a line
  with how many more wait past the rows sent and Open in Discord for the conversation, then the hand-kept
  `you` items, each marked "To do". An item that also has a live row shows once, as the row. The count in
  the state line and on Needs you is all of them together.
  While the lock is shut Needs you says how many there are, over one box with the one next step: open them, set this
  device up, or go to Discord.
- **Without `--waiting`** the exporter builds version 4 as before; the Worker and the app read 3, 4 and 5.

### Answering from the site: the exporter and the feed (snapshot version 6)

The link keeps `/data/link/site.json` (the shared `SiteFile` shape in `shared/v6.ts`: `v`, `seq`,
`offers`, `answers`, `devices`, `pending`). The feed reads it each minute as root (`feed/main.ts` `readSite`).
A missing or malformed file means no site data: the feed logs why once, still uploads version 6, with an empty
`site` (`feed/core.ts` `EMPTY_SITE`: no offers, answers or devices, nothing pending, so every row is a link to
Discord meanwhile), and never stops for it. It never falls back to version 5: once a version 6 is stored, the
Worker refuses an older version at the same record revision (`DOWNGRADE_V6`) until the next record commit, so
a fallback would hold every live change until then.

- **How the exporter gets it.** Inside the waiting file, as its optional `"site"` field, shaped exactly
  like `SiteFile`: `{"live": ..., "dm": ..., "rows": [...], "site": {"v": 1, "seq": ..., "offers": {...},
  "answers": [...], "devices": [...], "pending": null}}`. The feed always sends it with the rows. There is no
  new flag: one pinned file, one lifetime, and version 6
  needs the rows anyway. `parseSite` (in `export/lib.ts`) reads it strictly and whole, in the feed and again
  in the exporter; a bad `site` refuses the whole waiting file ("the waiting file's site: ...").
- **What gets built.** With `site`, the exporter builds version 6: the version 5 fields plus an `offer` on
  every waiting row, and `answers`, `devices` and `pending`. Without it, version 5 exactly as before (the feed
  no longer hands in a waiting file without it); without `--waiting`, version 4.
- **The offer.** A row's offer is `site.offers[<the message id at the end of its link>]`, or null. It is
  null for a held row, a notice line, a row whose text was cut short (its source was longer than the row
  allows, or ends in "..."), and when any choice label fails: not one line in the normal form, Stop or
  Turn back on, or the live text filter (`liveTextProblem`). Labels are never rewritten. Each row left
  without its buttons is named, with why, in the private report.
- **Answers and devices.** Copied after `answersProblem` and `devicesProblem`. An answer's reason that
  fails the filter becomes "Not applied". A device label must pass the filter, or be a fixed
  "<browser> on <system>" label made of the shared words (`shared/answer.ts` `BROWSERS`, `SYSTEMS`), such as "Safari on iPhone", or the device is left out and counted in
  the dry run and the feed's log.
- **The pending enrollment (review round 2).** `pending` is null, or the one device the Pi holds waiting
  for his Add it tap in Discord: exactly `{"id": <its device id, 16 hex digits>, "code": <the six digits its
  card shows, as "123 456">}` (`shared/v6.ts` `Pending`, checked by `pendingProblem`). The link writes it on
  every write of the site file (a file without the field is malformed), the feed and the exporter copy it as
  written (it holds nothing he wrote, so it never goes through the word rules), and the signature covers it.
  Why it is signed: a compromised Worker could swap his posted enrollment for one with its own keys and grind
  its own passkey id until the six-digit code matched his screen; with `pending` signed, the site sees whose
  enrollment the Pi actually holds, and shows the code only when it is this very device's.
- **The signing gate.** `checkSignedV6` refuses an offer on a held row, a notice line or a cut row, any
  choice label, answer reason or device label that would not pass, a `pending` off its shape, and anything
  off the closed shape.
- **When an upload is due.** The feed's due key and live counter include the site file's `seq` and a
  digest of its answers, devices and `pending` (`feed/core.ts` `siteKey`, `liveKey`), so a settled answer, a
  new device, an enrollment waiting (or gone) or a new `seq` makes an upload due.

### Answering from the site: the app (snapshot version 6, Cain 0.28.0)

The build spec is `org/projects/surface/answer-on-site-spec.md`; the shapes and bytes are `shared/answer.ts` and
`shared/v6.ts`. The app reads version 6 as well as 4 and 5 (`app/src/snapshot.ts`): a waiting row may carry an
offer (its buttons), and the snapshot lists the answers the Pi has settled and the devices that may answer. A
row with no offer, and every row in a version 5 snapshot, stays a link to Discord as before.

- **Set-up, once per device.** When a row offers buttons and this device is not in the snapshot's devices,
  Needs you shows Set up this device. One tap asks for a passkey (Face ID or Windows Hello, on `RP_ID`, ES256
  only, no attestation), makes the device key (WebCrypto P-256, not extractable, kept in IndexedDB), signs the
  enrollment with it and posts it to `POST /devices`. What it shows next comes only from the signed snapshot's
  `pending` (`app/src/answers.ts` `enrollmentOf`): while it is null, "Your code shows here within a minute or
  two, to check against the card in Discord. This page catches up by itself, so there's no need to start over."; once it holds this device's id and the code this device worked out, the six-digit code and "Check
  Discord: tap Add it on the card showing this same code."; when it holds another id, or this id with another
  code, "Another device is waiting for your OK in Discord. Tap No on that card, then start over here.", with
  Start over; and once this device's own enrollment has left `pending` without being added (his No), or
  home hasn't named it 12 minutes on (home takes none over 10 minutes old), "This set-up ended without your OK in
  Discord. Start over to try again." When its post got no answer, or there was no signal, the signed enrollment stays with the device and the
  same one goes again every 30 seconds until the site has it or home names it (home takes an id once): "Not confirmed yet: this set-up may
  not have reached home. It's sent again by itself, so there's no need to start over.", and after those 12 minutes "No
  word from home about this set-up, so it may never have got there. Start over to try again." The buttons
  appear once the next snapshot lists this device. On iPhone or iPad in Safari it says once that adding the site to the Home Screen keeps the key.
  If the key is gone (Safari can clear it) or the device was removed, it offers set-up again.
  On an added computer whose approval the browser says his phone answered, one quiet card offers a key made there: a
  second set-up with its own Add it tap. The first goes on being used until his list has the new one, and stays on the
  list until he removes it. Not offered again once he says no, or once home
  says it wasn't added for any reason but its time running out: that is said with a Try again, until he leaves the page.
- **A tap.** An ordinary choice is signed by the device key with no prompt; a strong one asks for Face ID or
  Windows Hello inside the tap itself (Safari needs that), its challenge the answer's own hash. Each goes to
  `POST /answers` from the app's own origin, as JSON with `X-Surface-Reset: answers` (set-up's post carries
  `X-Surface-Reset: devices`; the browser adds the Origin). Only the Worker's 202 counts as sent. The row shows
  Sent at once, then "Sent, waiting for home" with the time, then Done, or the Pi's own plain reason, once a
  signed snapshot lists the answer; after 3 minutes with nothing it says "Home hasn't picked this up". A full
  queue (507), too many at once (429), a store fault (503), a device already waiting for his OK (409, set-up)
  and any other refusal each say so. The snapshot
  is read every 10 seconds while an answer or a set-up waits. Sent answers are kept in localStorage, so a
  reload keeps their lines; an answer whose row has left shows under Answered here for half an hour.
- **Clear these.** On the Needs you screen, when two or more rows offer the same ordinary choice (for example
  Not needed), one tap answers all of them (at most 20) with one signature, each answer with its own nonce. A
  choice that needs Face ID is never in one.
- **Where it lives.** `app/src/answers.ts` (the device's words, the answer and its envelopes, Clear these, the
  posts, each answer's line), `app/src/device.ts` (the keys and set-up), `app/src/answering.tsx` (held once for
  the app) and `app/src/components/Answer.tsx` (what he sees). A browser without passkeys or IndexedDB, and the
  native app, see the rows as before.

### Talking to Cain on the site (snapshot version 7, Cain 0.30.0)

The shapes, seals and bytes are `shared/talk.ts` and `shared/v7.ts`. Version 7 is version 6 plus `talk`: the Pi's inbox
key and the conversation, each entry sealed (AES-GCM) with its key wrapped for every device he added. Nothing in it reads
without one of those devices' box keys, so no word filter runs on it.

- **One source for where a message is.** Until his entry is in the thread the app shows its own line (Sending, home's
  plain refusal, Not confirmed yet with Send again under the same id). From then on only home speaks, inside the sealed
  entry (`got`): "Home has it. Waiting for Cain.", then "Cain has it", the same on every device. There is no failure
  after home has it, so nothing offers to send it again. Review round 1: one Cain's session has had 10 minutes with no
  answer threaded to it carries `late: true` in its sealed body (only then, so others seal as before) and shows "No
  answer here yet. Cain has been reminded; it may be in Discord." until one joins; the link reminds Cain once, and raises
  the App's alarm once if none joins 10 minutes after that (`cain/rootfs/opt/cain/link/site.ts` answerWatch).
- **When Send is on.** On a device he added, at once while nothing has been said yet: each message carries the
  device's box key, so home can seal the answer for it. Once there is a conversation, a device that can't open its newest
  entry posts a box note and waits until home has sealed the thread for it (home doesn't list the note as a result).
  `cain/tests/site-first-message.test.ts` runs home's code and the site's rule together.
- **This device's ID** stands under the message box on every device he added, whatever Send can do there: the device id
  its messages are signed as (`shared/answer.ts` `deviceIdOf`: the first 16 hex digits of the SHA-256 of its own public
  key), worked out on the device as its key is made and kept beside it, never read from the snapshot. The Discord message
  that asks about a change sent from a device names the same ID. A device not added yet shows none. It is not the six-digit
  code the set-up screen and the Add it card show before a device is added.
- **Nothing expires on the way to Cain.** The link leaves each message in `/data/site-talk/in/<tag>.json`. The broker
  (`cain/rootfs/opt/cain/discord/site-in.ts`) hands his session the oldest, and its next look 2 seconds later, with the
  same connection still up, renames the file to `<tag>.got`, the receipt. A connection that ended first had none, so
  the next one gets the message under the same id. One waiting 10 minutes raises the App's alarm.
- **Cain's answers are what Discord shows.** A reply that names the message (or an answer in its thread) is noted by id
  and read back from Discord, one entry per Discord message, so none is cut. Ids not read yet are kept (`owed` in
  `talk.json`) and tried at every poll; after 10 minutes the entry says to read it in Discord. An edit is read again.
- **Never his go.** It reaches Cain marked `via="site"`. `keeper.sh answered` needs `--message`: his own Discord message
  sent after the ask, or the ask's card while his thumbs up or check is on it. The link refuses a site message there, and
  the calendar specialist acts only on messages he wrote in Discord (the copy is the bot's).
- **Sizes.** The link keeps the sealed talk under 128 KB (the oldest go first), a quarter of the Worker's 512 KB.
- **Deploying.** The site first, then the Worker, from `main`: an older site can't read version 7. The App may go before or
  after: its link makes the inbox key, and so the feed sends version 7, only once the Worker's `x-surface-reads` names 7.

### Overdue and put off (version 8)

Version 8 (`shared/v8.ts`) is version 7 plus two signed fields, each null when it can't be told.

- **`overdue`**: the record's own count of promises past their date, with the item each is on (one of this
  snapshot's, or null) and how many days late. The App's feed reads it from the record keeper's status
  (`feed/core.ts`, `lateOf`): item and days only, null when no promise was ever recorded, when an item is not
  a code, when the keeper marked it stale, when it is over an hour old or when it is dated more than five minutes
  ahead. "Ever recorded" is the keeper's lifetime marker (`commitments.next` past 1), so clearing every promise still
  counts zero late. Home says it in one
  row that opens Overdue (`app/src/app/overdue.tsx`), and the line at the top never says all is clear, or in hand, above
  it. "No overdue promises" is only ever a counted zero; null, or anything malformed, says it can't tell; a snapshot from before
  version 8 shows no row at all. An old snapshot dates the count and the lateness. In Needs you the things to do run
  most days late first, the rest in their order, on Home and on its own page; live rows still come before them.
- **How `overdue` reaches the exporter**: as `{count, list}` (`shared/v8.ts` `Overdue`), or null, in a file of its own
  named on the command line (`--overdue`), which root writes beside the waiting file for the same run and removes with
  it. Version 8 is made only with that option; an `overdue` in the waiting file is not read.
  - `count` equals `list.length`, and a list that doesn't add up, one of more than 500, or an unreadable file, signs
    `overdue: null`, never an empty list, and never stops the upload.
  - Each entry's `item` is mapped before signing: kept only when that code is an item in the snapshot being signed,
    otherwise `null`. `days` goes as given. No other field of an entry is read or signed.
- **`later`**: what is put off, titles only, read from the record's `state/later.md` (`export/lib.ts`, `laterOf`):
  one table, `Id | Area | Title | Asked | Written`. A title passes the same privacy gates as an open item's, at the
  read and again before signing; rows with no title yet, and rows held back, are only counted, and the dry run names
  the held ones by line. At most 300 are listed and the rest counted as held back.
  An Asked or Written day still to come is null, as one that can't be read is, so no age is made up for it.
  No file, or not exactly one such table, is null, and never stops the rest of the upload.
- **One bad row never stops an upload.** The checks before signing refuse the whole snapshot, so each
  open item, put-off title, row that waits on his tap, answer's button, reason an answer didn't go and device's name
  is tried alone as the list is built, and one whose text can't be sent is left out or held, and counted. Any other
  fault still fails the export.
- **Deploying.** In any order, and either can be put back. Each page says on every read, in `x-surface-reads`, the newest
  version it reads. The Worker keeps what the last one said (`page:reads`) and names 8 to the link only after a page that
  reads 8; the feed hands `overdue` on, and so the exporter makes version 8, only while the link's last poll saw 8 named
  (`overdue-live`). At one record revision versions 7 and 8 stand side by side in the Worker's order.
- **A page that can't read version 8** (one left open on an older build, or an older app put back) gets a 401 for a
  stored one. Every build answers that with "Sign in again", which reloads the page onto today's build. The refusal also
  stops the Worker naming 8, so Cain's next upload, a minute or so later, is a version 7 that page reads. The next page
  that reads 8 turns it on again. So with an old page left open and visible beside a new one the two take turns, and the
  overdue row and the saved ideas come and go on the new one **until the old page is reloaded**. Reload every open page
  after the upload (Deploy by hand, step 6).
- **Going back to a Worker from before version 8**: put the older app back first, open it
  once, and wait until it shows a view newer than that. Only then the Worker. One that old refuses a version 7 over the
  version 8 it finds stored, so nothing Cain sends would go up.

### Privacy: it fails closed

- **Version 4: the plain cells skip the rewrite and the topic gate, never a gate on what the text says**
  (`export/lib.ts`, `isPlainExcluded` and the comment beside `namesConfigured`). Title, Status, Waits and
  Done are written for him, so the strippers, the name replacement, the proper-noun gate and the word lists
  below don't touch them: what he reads is what the line says. The owner decided (Dec 3) that his money and
  health items show on his signed-in site, so no gate asks what a row is about: the generic money and
  health stems below apply to neither the plain cells nor the open row ("Student loan plan", or "Your
  patient portal is locked" over an open row that says "bank" or "clinic", is shown). What still leaves a
  row out: the private marker (`#private`) on the open row or the line; a cell too long to match whole, on
  either; and on the plain cells, the private terms, the owner's own added stems (the config's
  `exclude_stems`), money amounts, account shapes, long numbers and (in place of the replacement) any part
  of a configured name (`owner_names`, `names`). The open row's text is never sent, so nothing in it but
  the marker and its length leaves a row out. A row counted by theme sends no text, so only the private
  marker leaves it out. The signer's run-time gate (`checkSigned`) walks the closed schema again and
  refuses an item holding the marker, a term, an added stem, an amount, an account shape, a long number or
  a configured name, an id given twice, or items out of the app's order. A name on no list is not caught:
  the line's own rules keep names out, and the lines check names the lines to fix. Version 3 is unchanged:
  the rules below, the generic stems included, still hold for it.
- **The private terms file is required** (`--private-terms <file>`). One term a line; a line
  starting `re:` is a regular expression; a line starting `#` is a note. Every term matches any
  case, as a whole word. It has the same shape as the owner's review privacy list. A missing
  file, or one with no terms, stops the exporter before it writes anything. Every term is
  compiled when the file is loaded: a `re:` line that isn't a valid regular expression, or one
  that could backtrack without bound (a quantified group holding a quantifier or an alternation,
  like `(a+)+` or `(a|aa)*`, or a backreference), or a plain term longer than 2,000 characters,
  exits 2 naming the line number only, never the term, with no stack trace.
- **Long cells fail closed.** Every term and pattern runs over a whole cell, never in chunks: a row
  with any cell (or the row's whole line) longer than 4,000 characters, in its normal form or folded,
  is left out whole and counted, with a warning naming its path and row (so `--strict`, and an
  attended `--put`, fail on it). The chunked matcher is gone (seventh round): with every cell capped there is nothing to
  chunk.
- **One normal form.** Before any check, text is put in NFKC form with invisible formatting
  characters taken out (zero-width spaces and joiners, bidi controls, soft hyphens), and matched
  case-folded with accents off: "Jünîper", "ｂａｎｋ" and "ba<zero-width space>nk" are caught by
  "Juniper" and "bank". The strippers and the name replacement run on that same text, and it is
  what is exported.
- **Any row whose cells match a term is left out whole**, every column checked, the id too.
- **Stems.** A row is also left out whole when any cell holds one of the generic money and health
  stems (`STEM_RULES` in `export/lib.ts`), each with its token-boundary rule. Before a stem there is
  never a letter, digit or underscore, so no stem matches inside a word ("after" doesn't hold "er",
  "define" doesn't hold "fine"). Then:
  - **prefix** stems match any word that starts with them ("bank" catches "banking", "therap"
    "therapist"): money, financ, debt, bank, budget, paid, owed, invoice, rent, loan, mortgage, credit,
    salar, insur, refund, health, therap, doctor, appointment, surgery, psychiatr,
    dentist, dental, orthodont, periodont, endodont, denture, tooth, teeth, prescri, clinic, pharmac,
    medic, diagnos, price, quote, deposit, venmo, symptom, vaccin, pregnan, allerg, counsel,
    refill, biopsy, chemo, cancer, rehab, physio, results, urgent care, injur, zelle, cheque, tuition,
    blood, dosag, cardiol, ptsd;
  - **word** stems match only the whole word or the word with one of its listed endings, with no
    letter, digit or underscore after: pay (s, ing, ment, ments, ee, er, roll, check, checks, pal,
    able, out, day, slip), irs, pt, gp (s), mri (s), er, rx, meds, tax (es, ed, ing, able, ation), card
    (s), fee (s), cost (s, ing, ly), cash (ed, es, ing, back), owe (s, d), owing, scan (s, ned, ning,
    ner), pill (s), dose (s, d), sick (ness, er, est, ly), lab (s, work), fine (s, d), check (s, ed,
    ing, book, books, up, ups), wire (s, d), ticket (s, ed, ing), and (eighth round, moved from prefix
    because they matched ordinary words) hospital (s, ised, ized, isation, ization), bill (s, ed, ing,
    ings, able) and mental (ly). So "label", "labor", "checklist", "wireless", "payload", "cardboard",
    "taxi", "costume", "feel", "pillow", "hospitality", "billion", "billow" and "mentality" stay in.
  A stem of two words matches any spaces between them. A test checks every stem against its own word
  (and each ending), against the stem inside a longer word, and each short stem against its false
  positives, and (eighth round) every prefix stem against the common-word lists: none may start an
  ordinary word there but its own plain inflections. Config adds more (`exclude_stems`, each a prefix
  stem); it can't remove these.
- **Long numbers.** A row is left out whole when any cell has a run of four or more digits that
  isn't part of a date (`YYYY-MM-DD`, `M/D/YYYY`, or a year alone, 1900 to 2099): a card's last
  four, an account or a reference number, most phone numbers. A record code (one to three
  letters then one to five digits, like P1040) isn't such a run; a longer one is, so an IBAN written
  without spaces can't pass as a code.
- **Money in any form.** A row is left out whole when any cell has a currency symbol, an ISO
  currency code next to a number ("USD 40", "40EUR"; the common codes in lower case too, "40 usd"), or a number with a currency word
  ("50 dollars", "five quid", "2k euros").
- **Account shapes.** A row is left out whole when any cell has an IBAN (two letters, two check
  digits, then groups of letters and digits, spaced or not, six digits or more in all; any case, so a
  typed lower-case one counts), a card number (13 to 19 digits, with single spaces or hyphens between
  them in groups of any size), a UK sort code (12-34-56) when an account word is in the same cell or it
  isn't shaped like a date (DD-MM-YY, MM-DD-YY or YY-MM-DD: "12-05-26" alone is a date and stays), or a
  word naming an account number (acct, a/c, IBAN, BSB, ABA, routing number, sort code, account no or
  number), a number glued to it included ("acct42"). Every one of these patterns is case-insensitive.
- **The private marker is final.** A row carrying the tag `#private` in any cell, or a
  `Private` column whose cell is `yes`, `y`, `true`, `x` or `private`, never exports, whatever
  else it says.
- **Identifiers are stripped.** Every exported string has email addresses, phone numbers,
  street addresses, URLs and record codes (like P41) replaced by plain words ("an email
  address", "a link", "another item"); an area that is itself an identifier becomes `other`.
  Only the `id` field keeps a code.
- **Names never leave.** Who and state are worked out first, from the names as written. Then in
  every exported text (`title`, `step`, `waits_for`, `outcome`) each part of a configured name
  (first, last) is replaced on its own, whole word, any case, any accent: the owner's become
  "you" ("<name>'s" becomes "your"), everyone in `names` "someone" ("someone's"). A word joined
  to a name part by a hyphen or an apostrophe goes with it, so a double name is one "someone",
  never "someone-X", and a full name written out is one "someone". A name inside a longer word
  is left alone.
- **The proper-noun gate.** After that, in every exported text, every capitalised word, at the
  start of a sentence or not, becomes "someone" unless it is on the allow list: the bundled
  common English words (`export/common-words.txt`: function words, pronouns, common imperative
  and ordinary verbs, a few hundred), "I", "OK", and the config's
  `allow_words` (the product, place and ordinary words the owner lists; a record's sentence-start
  nouns like "Fence" or "Ladder" go here). A hyphenated word stays only when the whole of it or
  each part is listed.
- **Names that double as common words.** No word that is also a given name or surname is on the
  bundled common list. The check is against data, not a hand list alone: `export/names/surnames.txt`
  (the U.S. Census Bureau's Census 2000 surnames with at least 2,000 bearers, 13,862 names) and
  `export/names/given-names.txt` (the SSA's baby-name lists, 1880 to 2008, every name that reached 1 in
  20,000 births in some year, 6,380 names), both public-domain U.S. government data, bundled as used.
  Every word of `common-words.txt` found in them (an, back, book, call, check, do, fix, go, he, her,
  new, read, see, so, to, wait, walk, work, you and the like, 47 in all) moved into
  `export/name-words.txt`, beside the hand list (May, June, April, August, Will, Mark, Grace, Rose,
  Hope, Pat, Sue, Jack, Rich, Bob, Cook, Post and the like); a test fails if `common-words.txt` and
  the bundled lists, or `common-words.txt` and `name-words.txt`, share a word, and the code drops any
  that slips in. So "Will brings the drill", "ask May" and "Call the vet" are gated like any name,
  at a sentence start or not: the owner lists the ordinary sentence starts his record uses in
  `allow_words`, which lets a word stand everywhere. `name-words.txt` has two sections: `[common]`
  words are ordinary English words too, known in lower case ("the build will run" passes) and listed
  in the dry run's report; `[names]` words are names in lower case as well, so a lower-case one is an
  unknown word. Months and weekdays are on no list: one stays only next to a number or a date ("May
  5", "on 3 June", "the 3rd of May", "Friday 2026-11-20", "Friday, 20 November"), and only when no
  other name signal is there: a possessive ("May's"), a title before it (Mr, Mrs, Ms, Mx, Miss, Dr,
  Prof, Sir, Dame), a person cue before it (ask, tell, call, text, email, message, ping, meet, thank,
  remind, with, from, dear, hi, hey, cc, and their forms), or a gated or replaced name next to it. So
  "ask May 5 times" and "Mrs. May 12" are gated, "on 12 May" stays. Tenth round (follow-up 3): only a
  parsed date counts, a day of the month from 1 to 31 (with its ordinal or not), a year from 1900 to
  2099, or a whole ISO date that is a real day, so "May 45", "May 5000" and "Friday 2026-02-30" are
  gated. And a denylist: a word that is only a name (`name-words.txt`'s `[names]`) or a month or weekday
  is never an allow word, whatever the config's `allow_words` lists, and the signer refuses such a
  capitalised word itself (a month or weekday only beside a parsed date). The signer also walks every
  string of the signed object, whatever its field, and refuses one not in the one normal form (NFKC,
  the cut's ellipsis aside, no invisible formatting character).
- **The gate's words.** Words are runs of Unicode letters (with their marks), joined by an apostrophe
  or a hyphen; digits, underscores and everything else split them. A possessive ('s, or ' after s)
  and the contractions ('d, 'll, 're, 've, 'm, n't; can't, won't, shan't) are taken off before a
  lookup, and a possessive name is replaced whole ("James' car" is "someone's car"). A run of initials
  ("J.R.R.") is one word, and a lone capital other than I and A is an initial: both are gated. An
  all-caps word is a capitalised word: "KESTREL" is gated, "OK" and "DONE" stand. "a.m." and "p.m."
  are known.
- **Unknown words.** Every lower-case or uncased word in an exported text that isn't in the word
  list (the allow words, the months and weekdays, `name-words.txt`'s `[common]` words, and the words
  the exporter puts in itself: you, your, someone, a link, an email address and so on), looked up
  with its possessive or contraction off and as an inflection of a known word ("brings", "carried",
  "fixing", "stopped"), is counted and listed in the dry run's `--report` file. Eighth round: a letter
  run touching a digit is looked up by its letters ("zorblat2" by "zorblat"); only a whole record-code
  form (one to three letters then one to five digits, nothing else: "v2", "x86", "p40") is exempt, and a
  number's own letters right after it ("3rd", "20th", "10am") are known. Seventh round: under
  `--strict` (and so `--put`) an unknown word in **any** free-text field (title, step, waits_for,
  outcome) fails the run, named by field and row only. Eighth round: the signer itself refuses one,
  whatever the flags, so a plain `--out` run with an unknown word left is exit 1 with nothing written
  ("the gate refused to sign: <path>"); the owner adds the word to `allow_words` (the report suggests
  the line) or fixes the record. A name written in lower case, or in a script with no case, is caught by the
  names list, the terms file and this check. The owner lists his record's ordinary words in
  `allow_words` from the report. Sentences never end after Mr, Mrs, Ms, Dr or St, so "waiting on Mr.
  Vale" keeps "Mr." and gates the name. The gate runs on the case-preserved normal form (NFKC, so a
  full-width or styled capital is a capital); only the stems, terms and names are matched on the
  case-folded copy. Under `--strict` (and so under `--put`) a gated word fails the run: exit 1,
  nothing written, each one named on stderr by field and row number only, never the word. A plain run
  prints only how many it replaced.
- **The area** is checked too: the private marker, the stems, the terms and money, then the
  config's `areas` list. Anything else is `other`.
- **One pipeline, checked at run time.** Every free text goes through one function, `sanitise` in
  `export/lib.ts` (the normal form, the strippers, the names, the first-sentence cut, the proper-noun
  gate, the cap), which returns a `GatedText`; the id, the times, who, state, area, app, purpose, key
  id and revision each have their own gate (a checked shape or a fixed list). The `GatedText` brand is
  a compile-time aid only. What holds at run time is `checkSigned`, which `signSnapshot` runs on every
  call. Eighth round: the signer never signs the caller's object. It first checks the input's shape
  (closed, before the key id is added; the threads array's index descriptors, enumerable data
  properties with no accessor, before any value is read), then builds a fresh, frozen plain object from
  the validated primitive values, each read once, adds the key id, and `checkSigned` walks that copy,
  which is what is signed. `checkSigned` checks it against a closed schema (exactly the signed fields,
  exactly a thread's fields, exactly a revision's; an unknown field, a missing one, a dynamic or symbol
  key, a getter, a hidden property, a class instance or an extra array property is refused), and checks
  every string by its kind: each free text by running `sanitise` again under this policy with its own
  field's cap (140 for the title, 200 for the step, none for the outcome and waits_for), which must
  return it unchanged, and by the unknown-word check (no remembered set of texts: whatever made the
  string, it passes only on its own merits, so a string sanitised under another policy, or for another
  field, is refused); an area only if it is `other` or on the config's `areas` list (and passes the
  same re-run); who and state only from their fixed lists; the id, times, key id and revision only in
  their shapes. Ninth round, the signer's own checks beside that round trip: every capitalised token in
  a free text passes only when its lower-case form is on a word list (the allow words: the bundled
  common words, I, OK, a.m., p.m. and the config's `allow_words`), it is a month or weekday the gate
  keeps as a date, or it is a word the name replacement writes (you, your, someone); any other is
  refused. And the row gates run again on each free text itself: a bare digit run (an 8-digit number, a
  phone or card number with no cue), an amount, an account shape, a stem or a private term is refused,
  whatever made the string (sanitise leaves an 8-digit run as it is). `sanitise` is idempotent (a test
  runs it on its own output for every field and three policies over the fixture and strict corpora; a
  mandatory gate, Tests). A refusal names the path only, never the value. Area
  names come from the config's list: the exported name is the list's entry, and the config refuses an
  area that isn't a plain folder name. CI's cast check (`surface/check-casts.ts`) fails on `as
  GatedText`, `as unknown as` or the type `any` anywhere in `surface/`, `export/lib.ts` included
  (eighth round), but for one allowed line: `return s as GatedText;` in `mark()`, matched by its exact
  content under the exact line `function mark(s: string): GatedText {` (comments and strings don't
  count).
- **Counts.** `excluded_rows` (left out on purpose) and `skipped_rows` (no valid id or Since
  time) are signed with the snapshot; the app shows one line "N items not shown". Each skipped
  or oversized row is a warning on stderr with its path and row number (never its text);
  `--strict` makes any of them an error, and nothing is written; an unattended run leaves the row out and sends the rest.

### Config

`--config <file>`, a JSON file, and the environment add to the generic defaults:

```json
{
  "owner_names": ["<the owner's first name>", "<his surname>"],
  "names": ["<other people's names>"],
  "exclude_stems": ["<more stems>"],
  "areas": ["<project folders that may be shown>"],
  "allow_words": ["<product and place words that may stay capitalised>"]
}
```

or `SURFACE_OWNER_NAMES`, `SURFACE_NAMES` and `SURFACE_EXCLUDE_STEMS`, comma-separated. The code
knows the owner only by the role word ("owner", "the owner"); the owner's own name and other
people's names live in this config on the machine that exports, never in the repository.

The config fails closed: exit 2, before anything is read, written or sent, when it doesn't parse
(one line, no stack trace), when no real owner name is configured (the role words alone don't
count), or when `names` is missing. `"names": []` is allowed and means no one else is named in
the record; with no `areas` every area is `other`. Each part of a listed name is replaced wherever it stands as a
word, so a name part that is also a common word ("Rose", "Van") is replaced in its common use too. Tests use made-up values only
(`export/fixtures/exporter.json`, `export/fixtures/private-terms.txt`).

### The roadmap's phases (snapshot version 3)

Version 4 on carries no `phase`: the app works the Roadmap out itself (The Roadmap screen). In version 3, each
exported row's `phase` is worked out in code (`phaseOf` in `export/lib.ts`) from the row's own
cells and the holds file only, never from text an agent writes for display, and after the privacy
checks: a row left out or skipped has no phase and stays in the counts. The first rule that holds:

1. **in motion**: the holds file names the row (a holder or a job is on it); or someone other than
   the assistant has it (Who is the owner, a build, a laptop session, at his PC, or another person);
   or it waits on the owner (its state is `waiting on you`).
2. **later**: its Next step or Waits for names the code of another row in the open table (it is
   queued behind that row; its own code, or a code with no open row, doesn't count); or its Since is
   more than 14 days before the snapshot's `made_at` (the same 14 days after which the app writes an
   age in words). It is the snapshot's `made_at`, not the clock, so an approved snapshot rebuilds the
   same.
3. **next**: every other row: the assistant's, free to start, touched within 14 days.

Threads keep the open table's order in the snapshot. `phase` is one of three fixed words, made only by
`gateFixed` and checked again by the run-time gate on every signing (anything else, a private term
included, is refused naming the path only), so it adds no free text: no new field carries record text,
and the excluded and skipped counts are unchanged.

### The signature

Ed25519 over the canonical JSON (sorted keys, no whitespace, UTF-8 by the standard `TextEncoder`) of
the version's signed fields, in base64 as `sig`: for version 4 `{version, app, purpose, key_id, made_at,
revision, items, themes, excluded_rows, skipped_rows, unwritten_rows}` (`SIGNED_FIELDS_V4`), for version 3
`{version, app, purpose, key_id, made_at, revision, threads, excluded_rows, skipped_rows}`. Everything but
`sig` is signed:

- `version` is 4, the only version the exporter signs (the plain lines: items and theme counts in place of
  threads). The app and the Worker read versions 3 and 4 (`READ_VERSIONS`), so the version 3 snapshot
  already stored is still served and drawn until the first version 4 upload replaces it; version 2 is no
  longer read. `wellFormed` checks the exact shape for each version before the signature is read: for 4,
  every item's exact fields, fixed words, lengths and times (`itemProblem`), every theme in order with
  `count >= paused >= 0` (`themesProblem`), and `unwritten_rows`; for 3, each thread's exact fields.
  Version 1 (no app, purpose or key id in its signed bytes) is refused, and a test replays a validly
  signed version 1 blob to each. The version goes up with every change to the signed fields, an item's
  or a thread's fields or a revision's fields: a test pins each version to its schema's fingerprint.
  Version 2 was never deployed, so the seventh round settled its fields (key_id and revision joined) in
  place, with its fingerprint re-pinned; the tenth round added the revision's policy digest the same way.
- `app` (`harness-surface`) and `purpose` (`in-motion-snapshot`) are fixed identifiers, so a later
  command envelope can carry its own purpose under its own key and neither signature can be replayed
  as the other.
- `key_id` is the first 16 hex digits of the SHA-256 of the raw 32-byte public key. Being signed, it
  can't be moved under another listed key's id.
- `revision` is the record's commit when the exporter knows it for certain: `{seq, commit, policy}`,
  `commit` the full hash, `seq` the commit's count of ancestors, itself included (`git rev-list
  --count`), which only grows along a branch, and (tenth round) `policy` the policy digest (An upload
  needs a revision, above). Ninth round: the commit is resolved once (`git rev-parse HEAD`), its
  `seq` is counted from that hash, and the files the snapshot is made from (`state/PENDING.md`, the plain lines `state/surface.md`, the
  holds file, the notes) are read from that commit's tree (`git ls-tree` and `git cat-file --batch`, held
  in memory), never the checkout: an edit, a commit or a pull during the export changes nothing signed,
  and the signed revision always matches the bytes (a test edits, commits and pushes in the middle of an
  export). The dirty-path check stays. Without a revision the checkout is read as before. The exporter
  sets it only when it is a stable property of a commit (eighth round): the record checkout is the top
  of its own git work tree, not a shallow clone
  (`git rev-parse --is-shallow-repository`), HEAD is the tip of the branch's configured upstream
  (`git rev-parse @{upstream}` equals HEAD; no upstream means no revision), and no path the exporter
  reads differs from that commit, untracked or ignored files included: `state/PENDING.md`, the holds
  file `state/holds.json`, the notes folder `state/notes`, and the rest of `state/`; and (ninth round)
  every other input is committed (An upload needs a revision, above). Otherwise it is null, a note says
  why, and `--put` refuses. The Worker orders snapshots by it (below).
  **After a history rewrite that lowers the count** (a force-push that drops commits, a squash), the
  next revision's `seq` is below the one the Worker holds and every upload is 409 "an older record
  revision". The way out is to retire the exporter's key and rotate: make a new key pair, list the new
  key and mark the old `:retired` in the key list (`surface/public-keys.txt`, which both the Worker and
  the app read), redeploy the Worker and Pages, remove `surface.last-upload.json` beside the old key,
  and upload with the new key: the Worker replaces a snapshot signed by a key no longer active with the
  next valid upload, whatever its sequence.

The app and the Worker refuse a snapshot with any field outside these and `sig`, or an unknown
version, app or purpose, before they read the signature (the app says "This snapshot is in a format
this app doesn't know" for the last three). The snapshot's **identity** is the SHA-256 of its signed
bytes (64 hex digits): the Worker names it in every answer, and the dry run prints it as the approval
digest.

**Key lists.** The Worker's `SNAPSHOT_PUBLIC_KEYS` and the app's `EXPO_PUBLIC_SURFACE_PUBLIC_KEY` are
key lists: comma-separated entries `<key id>:<raw public key, base64>` (the line `--keygen` prints, in
`surface.pub.entry`), with `:retired` after a key that may no longer sign. Ninth round: **both come from
one file**, `surface/public-keys.txt` (one entry a line, `#` lines notes; empty until the deploy). The
app's build sets `EXPO_PUBLIC_SURFACE_PUBLIC_KEY` from it (`bun surface/check-keys.ts --line`), and the
operator puts it as the Worker's `SNAPSHOT_PUBLIC_KEYS` (`wrangler secret put`, piped from `bun
surface/check-keys.ts --line --require-active`); `wrangler.toml` sets no
list of its own and no repository variable holds one. CI's key list check (`surface/check-keys.ts`, in
`surface-bun`) fails when the file isn't a key list, when `wrangler.toml` sets the variable, or when the
workflow's app build stops taking it from the file; `--line --require-active` (the deploy's key step)
refuses while the file holds no active key. A rotation or a retirement is a pull request changing that one file. Each runtime checks every
entry's id against its key; a list with a malformed entry, a wrong id or an id listed twice is no list
(the Worker refuses every upload with 500, the app every snapshot). A snapshot verifies under the
entry its signed `key_id` names; a retired key's snapshot is refused by both (eighth round: the Worker
answers it with the same 403 message as a bad signature, "signature does not verify under an active
key ...", so its answer doesn't say which keys still count). `--verify` and `--key-match` take a key list, or one key raw or PEM. The canonical
form is one module, `shared/canonical.ts`, imported by the exporter, the Worker and the app (the app's
`metro.config.js` watches `shared/`).

### Moving needs proof (Dec 18)

The app counts an item as **moving** only when it has a recorded step (its `last_moved`: a note, a hold,
a change to its row) no more than three days before the snapshot's `made_at`. Its Move (`cain`, `queued`,
`parked`) or who has it is not proof: before this, every item that didn't need the owner was drawn as
moving, and most had sat for weeks. The rule lives in one place, `isMoving(board, item)` in `model.ts`,
and every count, row, chip and sheet uses it (`inMotion`, `notMoving`, `stalled`, `workingOn`,
`stateLine`, `motionSummary`, `ItemRow`, `Chip`, `ItemSheet`); `inMotion`, `notMoving` and `unchecked` hold
every item that isn't the owner's move exactly once. Area tiles, badges and `hiddenLine` count items or
rows, never motion.

- **One clock.** Everything is measured against `made_at`, never the phone's clock: the section an item
  sits in and its proof line ("Last moved 2 days ago") come from the same difference, so an old snapshot
  can't push a moving row's line past three days. When the phone's clock is more than three hours past
  `made_at` (`AS_OF_AFTER`), the In motion section titles and Cain's page's headings say when they were true:
  "Moving as of Thursday".
- **Real proof.** Both times must be ISO instants with an offset (`Z` or `+hh:mm`; one without an offset
  reads differently on each phone), and `0 <= made_at - last_moved <= MOVING_WITHIN_MS` (three days), with
  `CLOCK_SKEW_MS` (5 minutes) allowed for a `last_moved` just after `made_at` (said as "within the hour").
  A `last_moved` missing, unreadable, without an offset or later than that is not proof, and an unreadable
  `made_at` proves nothing (no "as of" is then shown).
- **Follow-ups (Dec 19).** Unknown is not idle: `proofOf` answers `moved`, `idle`, `future` or `unknown`
  (none, unreadable, or a date the calendar doesn't hold). Only `idle` is "Not moving"; the last two read
  "Unknown" under "Can't be checked". A parked item never counts as moving. Past `AS_OF_AFTER` the state
  line ends ", as of Thursday." and rows and the sheet read "Last moved 2 hours before this update". An
  open sheet shows its item as the current board has it.
- **Second follow-ups (Dec 20).** The state line keeps the unknown count beside the stalled one, on every
  branch, and every branch of it and of Home's In motion row is dated on an old snapshot. "Can't tell
  what's moving" only when nothing is known to stand still ("1 not moving, 3 unknown" otherwise). A parked
  item whose step can't be told stays Parked but is counted as unknown. The empty Moving section says
  "Nothing that isn't parked ..." beside a parked row that moved. One clock: the root's `Clock`
  (`data.ts`) is every `useNow`, `useBoard`'s included, so rows, titles and the sheet read one now. The
  sheet clears itself when its item leaves the board. `instant()` checks every part of the clock and the
  offset itself.
- **Third follow-ups (Dec 20).** With more than five asks the state line still says the unknown count when
  nothing is known to stand still. A close counts only for the opening it names (`sheet.tsx`), so a late one
  leaves a sheet opened since, and a closed one is always taken off the screen, whatever the library does. A parked item whose step can't be told is listed under "Waiting
  or parked, last step unknown" on In motion (its chip still Parked); "Can't be checked" there is Cain's own, the ones Cain's page counts. A row reads only
  the shared clock (`useNow`), never `useBoard`, so a list of rows opens no board query each. `toBoard` never
  drops an item for its last move: one with no offset, an impossible date or no time at all stays on the board as
  can't be checked, and a waiting row whose posted time has no offset still shows. Only the proof reads times with
  `instant()` (`shared/instant.ts`, which the exporter's tests hold its signed times to). `instant()` refuses years 0000 to 0099 on
  purpose: nothing written is that old, so such a time reads as can't be checked.
- **The line agrees with the section.** The day count is whole elapsed days, floored ("within the hour",
  "5 hours ago", "a day ago", "2 days ago", "3 days ago" at exactly three days), and anything past exactly
  three days but short of four reads "over 3 days ago", so nothing under Moving reads more than three days
  and nothing under Not moving reads three or less.
- **Chips.** An item with its proof shows its Move's word; one without shows "Not moving" (a parked one
  keeps "Parked": it is meant to sit). So an idle item never says "Cain's on it", on Cain's page
  (which lists it under Waiting), the In motion screen or the item sheet. The sheet of
  an item that isn't the owner's move shows the same proof line as its row, in place of "moved N days ago".
- **Words.** The state line says "Cain has it in hand" or "Cain has the rest" only when every item that
  isn't the owner's move is moving and no rows are still being written up (those carry no proof). Otherwise
  it says how many haven't moved in three days, or neutrally how many are moving, parked or being written
  up. **Parked items** are listed under Not moving with their proof line but are left out of that stalled
  count, since they are expected to sit; Home's In motion row names them separately ("One is parked.").
  Counts are said in words up to twelve and "Many" past that ("Many haven't moved in three days."), and
  "more" is used only beside items that are moving. The In motion screen's heading is "What doesn't need
  you".

App only: the snapshot and its signed fields don't change.

## The app, locally

```sh
bun run surface/dev.ts          # a dev key in surface/.dev, the fixture record exported to
                                # app/public/snapshot.json, its path and the public key in
                                # app/.env.local
cd surface/app
bun install
bun run web                     # opens Home in the browser; Roadmap is one tap away
```

`bun run surface/dev.ts --record <record checkout> --private-terms <file> --config <file>` shows a
real record instead of the fixtures.

Its settings, all from `EXPO_PUBLIC_` variables (see `app/src/config.ts`):

- `EXPO_PUBLIC_SURFACE_SNAPSHOT_URL`: where the snapshot is read. Default `/snapshot`, the
  Worker's route on the app's own hostname. Dev sets `/snapshot.json`.
- `EXPO_PUBLIC_SURFACE_PUBLIC_KEY`: the key list (The signature, Key lists): the exporter's entry,
  and during a rotation the new one beside it, the old marked `:retired` after. Without it nothing verifies, and the app shows one line saying so and nothing else.
- `EXPO_PUBLIC_SURFACE_TALK_URL`: the Discord DM link behind "Talk to Cain". A placeholder until set.
- `EXPO_PUBLIC_SURFACE_TRAIN_URL`: the iPhone training app's own link, exactly `<scheme>://open`. Start and Short
  add `?start=next` or `?start=MVS` to it. They are shown on an iPhone only; any other device says the workout is on the iPhone.
  Empty, or anything else (a web address too), and neither button is shown anywhere, and Today has a workout row only on a day
  one is done. `check-dist.mjs` fails a build given a link that is refused. The real link is never written in this repository. The content policy needs no change for it: it has no rule
  over where the page itself may go, only over what loads inside it, so the link is opened from the page and never in a frame.

What it shows when the read fails, each as one line: an opaque redirect, a 3xx, a 401 or a
redirect flag (an expired Access session) is "Sign in again", whose control reloads the whole page
so Access can sign the owner in; a fetch that throws with no HTTP answer (offline, DNS, a timeout)
is "Offline." with a Retry control that fetches again; a 403 from the Worker itself (its JSON
message) is "This account is not allowed to read the snapshot.", with no reload; any other failure
is "No snapshot could be read". A snapshot dated ahead of the device's
clock says so, never a negative age. A who or state the app doesn't know is a plain "other"
label, never dropped.

### The frame and the new look

Four places stand along the bottom, or down the left from 860 points wide: Today, Load, Plan, and Money and home
(`app/src/frame.ts`, `app/src/components/Frame.tsx`). What Cain is doing sits behind a small mark in the corner, at
`/cain`. A place with no new page yet opens the page the site already had, and every old page keeps its address.

A page made new uses `app/src/look.ts` and `app/src/components/Page.tsx`: white or deep blue, a sky band with one finding
in it, yellow for what is live, and one colour for each part of his life, always with its name beside it. Its text is
measured at 4.5:1 and its marks at 3:1 (`__tests__/look.test.ts`). The older pages keep the tokens below until their turn.

Every page under the four places opens with a link back, since the site opened from the Home Screen has no browser bar
(`app/src/components/Back.tsx`). It names the page he came from, never a private part. A page opened cold gets the pages
above it as the entries behind it before the router starts, so the link and the phone's own back do the same.

### One store of things

`app/src/life.ts` turns his open things (`shared/life.ts`), what waits on his tap and the mail he owes into the sentences and
lists the new pages draw, so no two pages can disagree. What he answered on the device is laid over the record first. What
it holds to: a last day never moves, a guess is said to be one, a part of his life is crowded only by things that are his,
on Today money is only "needs a look" and health isn't named at all, and nothing of either is read aloud. Pages read it by
`app/src/life-now.ts`: the sealed copy on the device, or made-up things in the developer build.

### Today

The page the site opens on (`app/src/app/index.tsx`), worked out in `app/src/today.ts`: when to leave, or plainly that there
is no drive, his day as a strip, then three things that need him and the rest behind one line. Each part stands without
the others, and one line says what is wrong, built from the calendar and Cain's updates both, with the older one's age.
While the lock is shut Cain's questions are one line that says how many there are and opens it (Cain's questions, below). That line
counts for as many as it stands for, so the count at the top is the same shut and open. Under the rows one block says how many of them are locked, with
the one button that opens them. "Nothing needs you" is said only when Cain's questions, his list and his mail were all checked
and none is over a day old; otherwise the page names the ones that weren't. A copy of the calendar over a day old says nothing about today. An
empty day is said only when every calendar was read. Read out uses only a voice kept on the device, has no button where there is none, and leaves out money, health
and every event's name, since a name may be a doctor's. No amount of money is on the page, in an event's name either (`noSum`). Tomorrow's events are read as a count.
"Coming up" is the next five events, his and Family's (`aheadOf`).
Up to three big projects with his move or a day within two weeks have Load's steps, no amounts (`sumless`) and none of Money's. Nothing is drawn twice, and the row to Load says how many more there are. The page that was here is now what Cain is doing, at `/cain`.

### Load

A row for each part of his life (`app/src/app/load.tsx`, `app/src/components/Lane.tsx`): how many jobs stand every week as a
thin strip, a solid block for each thing that is his, an outlined one for Cain's, a dotted one for what waits on someone. Tapped,
it lists his by time, then who he waits on, then those standing jobs by name,
with Cain's and what is set aside each folded into one line. A row with four or more of his shows its first
two by itself. The day at a row's right is his own nearest one, never Cain's.
While health is locked its row is its name and a lock: no count, no blocks, not even "nothing open", and it is said as "Health,
locked". Unlocked it is a row like the others on the screen. Locked or not, health is left out of the headline, the line under it
and Read out, whose words are about the parts counted "here". An opened row ends in "All of" that part. A thing opens its own sheet (`app/src/components/Thing.tsx`), from here and from Today, which leaves out what
the record doesn't say and keeps the background behind "More about it". `app/src/acts.ts` is the one place a thing's buttons come from; it gives none until they can be
sent, so none are drawn. With no list on the device the page says why. The roadmap keeps its page, one tap down.

### The decision page

A thing with a question open leads to `/decide/<k>` (`app/src/app/decide/[k].tsx`, worked out in `app/src/decide.ts`), from Today
and Load (`app/src/go.ts`). Cain's pick is the title, or that there is none and how many things aren't known. The
options stand side by side, two by two where a column would be too narrow for a word, so none is out of sight. A bar is
drawn over a cost or a time only when every option gives one plain sum or length of time of the same kind ("$400 or more"
and a clock time get none); the words always stay, and a cost or a time nobody knows is said. A
question Cain is still preparing says the choice is his, and what Cain is finding out. Its buttons come from `acts.ts` too.

### The lock

On a phone or tablet Health opens with Face ID, once a day (`app/src/lock.ts`, `app/src/components/Lock.tsx`): its page, its set-aside list, a
health thing's decision and sheet, and an item's sheet. So does the sheet of any item that waits on
him (an item has no mark of its own), and the message to Cain about a health item or one of those, which once locked stays so while
it is up. In the conversation with Cain, a line about anything but an item the board has as neither says only "About something that
is locked." What may hold an amount of money is behind
the same lock (Amounts of money, below). It asks for the passkey the device already answers with, by its id and
with verification required, and checks the site, the question, the passkey and the "present" and "verified" marks in what
comes back. No new key, and nothing is sent anywhere. One yes opens every page until 4:00 AM next comes on the device's clock, 24 hours at
most, whether the site is reloaded, closed or stopped. Only when the yes was, the latest time the clock has shown since, and the device and passkey it was for, are kept, on the device; anything
else there opens nothing, and another passkey's is left alone. With nowhere to keep it, it holds for that visit. A clock set back to more than five seconds before the yes, or to before the last 4:00 AM, shuts it; set back to after it, an open page counts on
by the steady clock, and one loaded anew shuts when the clock is more than ten minutes behind that latest time. The gap that leaves: set back to a time between that latest time and 4:00 AM, or by less than ten minutes, a page loaded anew still opens. An open page looks at both clocks every 15 seconds, at the
earlier end, and at each tap, key, focus or return, before the page acts on it; being idle shuts nothing. A yes in one tab opens the others. It shuts at once when this device is taken off his list or its passkey changes. What he had typed is still there when it opens again. Cancelled or failed, it stays shut with one button; a request ends after two minutes, and an answer later than that opens nothing. With no passkey on the device it says so and stays shut;
there is no other way in: such a device can't open the sheets, the messages or the lines above. A locked page is given nothing of what it hides. While the site is out of sight and the lock is open, a
plain cover hides the page, so the phone's app switcher has only that to picture, if the browser draws it in time.

**A computer that is one of his has no lock**: all of it is there, with no button, question or cover, for as long as the computer is on his list. It takes both: the browser looks like a computer now, and
the list names this device as one ("Chrome on Windows", the name he saw when he tapped Add it; `isComputerLabel`). What the list last said is remembered, so a page that shows before it, or offline, doesn't ask. Until the list
has said, nothing says locked and nothing private opens. One named anything else, or not added, is locked as a phone is. So a phone or tablet he added as one can't pass as a computer later; one that already hid what it was when he added it can.
To the browser, Windows is a computer, with a touch screen or not, and so is a Mac or Linux with none; anything else counts as a phone
(`isComputer` in `app/src/answers.ts`).

When the device's keys take more than five seconds to read, the board shows all the same: what is private stays shut, with one line that says so and a button to try again, and the day's yes is kept.

- **It protects** against someone holding his unlocked phone before he has opened it that day.
- **It doesn't protect** against someone holding it later that day, or at his signed-in computer: he chose that.
- **Nor does it protect** the list itself. The device opens the sealed list with its own key before the lock is asked, so
  someone who can run code in his browser or take its unlocked key store gets past it. The passkey's signature isn't checked
  (its public key is kept at home, and only this page asked), so it is a door on the page, not a second key on the data.
- **Outside it:** a health matter that shows on the older pages (the board's lists and cards, the calendar, his mail), which have
  their own rules; a screenshot; and the word "health" in the address of the page itself.

#### Amounts of money

Whoever writes a thing on his list marks what may be seen of it while the lock is shut (`shows` in `shared/life.ts`), and the app
goes by the mark alone. No code reads his words to look for an amount.

- **Marked `all`**: nothing in it is an amount, so it is there whole and can be answered. **Marked `name`**: its name, its days and
  who has it. **No mark**: only its part of life ("Something for the house"), its days and who has it. The row says no more
  than that. Each page with such a row says once, over one button, that some of it is locked, counting only the rows in view
  where it counts (one row for five questions is one), and a tap on the row opens the thing and, while it is shut, asks for Face ID. A regular job is seen only with the mark `all`:
  while it is shut a yearly one has no name and no day, and on Plan its hours are never drawn. A place those hours touch only might work: it keeps the reason it had, or says "Something may be in the way"; the others stay as good as they are. Health's jobs are left out of this (Plan, below).
  One with a day and no hours may be in the way on that day alone.
  The lock hides what is drawn and said. The list it came from stays in the app's memory, on his own device, until the app is closed.
- **A choice's last safe day** is one of those days, so what is short still comes up in time. It passes only as a checked date
  (`decideBy`), never as words. Every page, order and line goes by the earliest day that binds (`bindDay` in `app/src/life.ts`): the
  firm last day, or "Decide by" the safe day of a choice still open. A thing put off is back on that day too. A safe day gone by
  never hides a last day still ahead, nor the other way round: Load's nearest day and Today go by the soonest one still to come
  (`nextDay`), and the line and what is read out name that same thing and day. On every page a row that is shut has
  the day alone, with no "Decide by".
- **What is short takes no tap** but the one that opens it. That is asked where the button is drawn and again as he taps.
- **Today, Load and the house page stay short after it opened**, and so does what is read aloud. A row there opens the thing's own
  sheet, which has the rest. Load's big projects, and Today's but for amounts, are drawn whole there; while it is shut Load alone has a locked line where
  one is missing, and all that is known of it is that it has steps. The money page, a part's page, what is set aside, a decision and a sheet have all of it while it is open.
- **On Today a mail says who it is from and what it waits for**. Its words are on the Mail page.

**An item on the board has no mark**, so `told` in `app/src/lock.ts` decides what of it is drawn or read out while the lock is shut, for its rows
and its sheet alike. One of health's, or one that waits on him, is only its part of life. One filed under Money keeps its
name and no other words, whatever they are: where it is filed holds it, not what it says. Its name goes too if it has a number in it
that isn't a year. In the other parts one that quotes an amount keeps its name, unless the amount is in it, and no other words. A currency is an amount,
and so is a number of hundreds or more, "five grand" and "two million". A number like a year is one only within three words of a word for
paying, and the number of a PR, an issue or an error is none. A row that holds something back says "Details locked" where its reason would be.

What this doesn't do: **a wrong mark shows an amount**, and nothing here can tell (home refuses a mark beside a cost or a currency
sign, and takes it off when the words change). **Calendar titles aren't covered**: an event shows as his calendar has it. Neither is
the Mail page. **A small number with no currency** ("60") on an item filed anywhere but Money isn't seen as an amount, so it shows; nor
is a sum like a year with no word for paying near it, a small one spelled out, "2m", slang, or a currency code past the usual three.

#### Cain's questions

A question comes with no mark. It is never tied to a thing by its words, so while the lock is shut none is read or answered: all of
them are one row, "Cain has a question" or how many, with the way to open the lock. Those held only in Discord are in that number:
the box says how many ("Three of them wait in Discord", as does every page), and Open in Discord stands there whatever Face ID did. With only those, neither the box nor Today offers Face ID,
and setting the device up is a quiet second way. The counts stand while a set-up waits, and its code is always in sight. An answer he gave whose question has left
says only how it went, in the page's own words. A tap is asked about again as it is made. A thing on his list stands on its own
mark, and the same matter as a thing and as a question is two rows.

**An open lock shows a question's words, on Today too, and so one about his health.** Nothing says which question that is, and
opening it is the proof that it is him. Read out never says a question's words, lock open or not.

### A part's page, and what is set aside

`/part/<id>` (`app/src/app/part/[id].tsx`, worked out in `app/src/part.ts`) is one shape for all eight parts: how much is his,
a small picture of when it is for, the next thing, the rest of his, who he waits on, then what Cain has, the standing jobs and what
is done, each folded. With nothing of his those folds start open. The money page leads with what is to decide, what has a day and,
while the lock is open, what else has a cost, each once. Health is named only on its own page, behind the lock below.

The Set aside row says when one of them needs a look before its last day. `/aside/all` counts what is "here": a private one
is only on its own page. `/aside/all` and `/aside/<id>` hold what is set aside: a thing whose last day comes before it does is first, then what comes
back on a day, then the rest by part. Health's are left out of the list of all and found from its own page.

### Plan

`/plan` (`app/src/app/plan.tsx`) is the bar's third place; `/days`, the page of days, opens from it. Its words are worked out in
`app/src/plan.ts` from the two sealed parcels, the calendar and the life list, and from nothing else.

- **Where could three hours go?** Seven days from 6 AM to 10 PM, and only the sure places are counted in the title. Sure is a
  weekend day between 8 AM and 6 PM, with the calendar, Family and work all read lately, nothing on all day (Family's counts,
  marked his or not), and nothing beside it
  that is somewhere to be with no drive on the calendar. Every other place is hatched and says why: a workday, an evening, a Family
  thing not marked his, an old copy. The picture is there at first; "Exact times" opens the hours of each place, why one isn't
  sure, and how many regular jobs the list gives no hours.
- **The weeks ahead** counts hours the calendar has, his and work, each hour once. A day that is all day on the work calendar is in no sum, and is said beside it. What is due with no hours given is said as that.
  The picture has every week, and "Week by week" opens the words, with the way to `/days`; its row says how many days are blocked all day and not counted. Hours on the work calendar are called
  busy there, never his week at work. In words only a week with something in it stands alone; quiet ones next to each other share a line.
- **What doesn't fit** is two of his own things at one time, one due before it comes back, and what is past its day. A clash with
  work isn't one: work shares only its busy times, and his own things are often held there too.
- **Last days** are real ones only: three rows, then one that says how many more, names the nearest day among them, a guess said as one, and opens them, guesses last and called that. What is due in seven days with no hours is said outside it. A thing put off past its real last day isn't put off.
- **What is set aside** is two rows: how many have a day, which opens the next five and then leads to `/aside/all`, and how many
  have none, which leads there. A fold's number is always what is under it, and what it holds back about the
  page's own numbers is on its row. A second press within 300 ms is the same one. A locked row is its name and its day, never that there is something to decide by it.
- With a calendar unread, or an old copy, no week is said to be all there is: "but some may be missing".
- **Health** is one row that leads to its own page, always there, whatever it holds. Nothing here says it has a day, a count or a
  regular job, locked or open: none is listed, counted, said to be due or marked as in the way. So no place is ever called free: each good one is
  "clear of everything outside Health" (`CLEAR`), the same words locked and open and whether or not there are any. A thing not marked `all` is short, as on Load. An event shows as his calendar names it, but
  one with a Health thing's name anywhere in its title is only "Something private" there, and so is a drive to it. While his
  list isn't there (still opening, missing or failed) nothing says which those are, so no title shows: each is "Something of yours",
  "Something on Family", "A drive" or "A school run", with its hours. A tap opens the event whole.
- It holds no place and books nothing yet, so it has no button for that.

### His money

`/part/money` leads with what his own papers tell, when his list carries it: the optional part `money` of `state/life.json`
(`shared/money.ts`). `app/src/money.ts` works the page out and `app/src/components/Money.tsx` draws it. Top to bottom: an ordinary
month against his take-home, what leaves by kind with the farm apart, the next 45 days, what he owes, then his things under Money as
before, and what is still missing. It shows and never pays, moves or changes anything, and what is tapped opens in place.

- Every number is the file's or a sum of the file's. What nobody has seen (`sure: "guess"`) says "about", is named as guessed and is
  drawn thin with a broken edge, the farm's too. What no paper shows is "The rest", never money left over.
- The part is right or it is left out whole, since a sum with a line missing is wrong (a coming charge is in no
  such sum), and it takes only the room his things leave.
  Left out, Cain is told why, the list says `moneyOff` and the page and `/house` say it couldn't be used. Only the named fields leave home, so
  where a number was read does not.
- A charge the file names in `coming` says whose it is, and nothing is worked out from a name, an amount or a near day. `of` is its
  bill's exact name, and `turn` which time of that bill it pays: the day that one was due ("2027-01-14"), or the month ("2027-01") for
  a bill with no known day. `own: true` is a charge that is no bill's. `part: true` stands on each of several that pay one turn together.
- A charge takes its turn's place in Coming and as the bill's next day, on its own day, and every other turn is the bill itself. So
  each turn is there once.
- What it says is held against the bills (`unplaced` in `shared/money.ts`): the bill is there, and carries `holds` when the charge does;
  the turn is a day that bill is due as the page counts it, the month's last day for one of day 29 to 31, or up to five days off it,
  since its paper may have moved it off a weekend; the charge is within two weeks of it; the turn has one charge, or two or more parts
  that come to the bill's amount, no less and no more; and the name is no other bill's.
- One name twice on one day is one charge written twice, and neither is taken (so parts on one day have
  names of their own). A charge of its own may have `holds` too (a card that is no bill here), under a name no bill has.
- Each of these is asked of the file as it was written, never of what an earlier step left, so its order says nothing. A charge that isn't
  well formed is nothing to the others. The charges of one turn stand or fall together: one that is wrong takes the rest of its turn with it.
  A bill with no known day has all its charges held together: their months are whole periods apart, and one day of the month is within two
  weeks of each, or none of them is taken.
- What falls is left out and costs the rest of his money nothing. Cain is told which row and what to write, and the page says how many can't
  be placed (`unplaced` in what is sent). The bill then stands as due: a bill is never shown as paid on a guess. Only one that is well formed
  and whose day and turn are both over goes without a word: it is in nothing shown.
- A bill whose amount changed while its parts add up to the old one loses them, since nobody can say which is old. Cain's line names both.
- The whole part is refused when a bill's `next` is more than five days from its `day`, and when an amount is no whole cents.
- What that can't catch: a charge that names the wrong bill and a day that is taken as a turn of that bill, within two weeks of the charge.
  Two bills due within five days of each other can be named for each other so. The bill it does pay then shows twice, as itself and as the charge, and the one it names is gone for that turn. The same amount tells
  nothing, and no nearness decides. So where two bills of one amount are due within two weeks of a charge, whoever writes the file takes the
  name from the paper, never from the day. Nor does it catch a charge called its own that pays a bill under another name (both show), one
  less than its bill and not marked as a part, or one left out. The file is trusted there.
- A card that other bills are paid on is marked `holds`, on the bill and on its charge: it is listed on its day, and it is in no sum
  and no bar. Nothing can tell a card whose mark was forgotten.
- A day that has passed is never coming. A monthly bill with only its `day` is counted on from it, and the page says how many bills
  have no day.
- When a debt ends is the file's word, or "about" from its balance, rate and payment. Nothing is said when the balance is a guess or
  the payment holds more than the loan (`more`).
- Which way a debt goes is from the balance before its last one, which it says when its line has more; a guess has none, and a line
  that moved less than a dollar is flat. One at zero says no more of paying: it is paid off when a paper shows it, and "likely" when it
  is worked out or a guess. Two of one name are numbered by their place in the file, never one.
- While the lock is shut `useThings` leaves the part out and says only that it is locked; open, the page's title is about his money. `/house` begins with the month's bar
  and no amount, open or not.
- An app from before it ignores the part, and a home from before it leaves it out.

### Money and home, and one room

`/house` (`app/src/app/house.tsx`) leads with one finding about the home, then what is off, a tile for each room, unit and tent, the
measured plugs, and what is open at home. `/room/<n>` is one room: each reading's last day or week as a line, and what a plug used.
A plug that has measured nothing, no watts in all its readings and nothing on its meter, says that no power was measured, in the last week or
yet, and that whether it is on isn't known, since a switch's own state doesn't come here yet.
The words and the lines are worked out in `app/src/house.ts` from the sealed readings (`shared/house.ts`, opened by
`app/src/house-live.ts` the way the life list is). They show and never control.

- `<n>` is the room's place in the list, because the address reaches the site's host and a room's name must not.
- A silent reading shows since when and no number. When the whole copy is old, the page's title says when it is from.
- A meter's day is what went through it, never its totals. A total with a part missing says "at least". A silent meter has no today.
- A unit isn't working only when it says so. A mode is told as what it is set to, and a silent unit as unknown.
- A gap in the history is left open in the line, and the sentence under it says when nothing came.
- "Every room is in its usual range" is said only when every temperature and humidity has a range. Else it is only that they come in.
- "Too warm", "too damp" and the like come only from a reading's own `low` and `high`. With none set anywhere, the page says
  nothing is judged.
- Each line has its sentence for a screen reader and a fold with every hour or day, so no value needs a touch on the line.
- With no readings the page says why and still shows what is open at home.

### The look

One set of tokens in `app/src/theme.ts`, and every screen is built from the pieces in
`app/src/components/Parts.tsx`:

- **Colour**: the look's own (`app/src/look.ts`), light and dark by the system setting. `theme.ts` holds the names the
  older pages use, each with the look's value or one thinned from it. One accent. Every text pair is
  measured at 4.5:1 or better (`__tests__/theme.test.ts`).
- **Surfaces** (`elevate`): three steps. Flat lies on the page with a hairline and no fill; a resting
  card; raised, for what is live. In light the shadow carries the step; in dark each step is a lighter
  fill with a lighter hairline, since a shadow can't show there. A sheet sits at card height.
- **Needs you** is a list of plain rows with a line under each: the question, when it was asked, and its answers as
  buttons that wrap. Its first answer is the one filled button.
- **Type** (`RAMP`): the look's sizes (`SAY`), in the system's own letters; the site ships no font. Nothing he reads is
  under 14 points.
- **Space and corners**: `SPACE` (4, 8, 12, 16, 24, 32) and `RADII` (control, row, card, need, pill).
- **Taps**: every control is at least 44 points tall (`TAP`); a card's or a sheet's own answer is 54
  (`TAP_MAIN`).
- **States** (`tone`): his move (a diamond in the accent), moving (a filled green dot), queued (a
  ring), not moving or parked (a short bar): four shapes, so a state never rests on colour alone, and
  the word beside the mark says it too. What is his move or moving sits raised; what is not lies flat
  on the page.
- **Only a question of Cain's is called one, and only it has answers.** A thing to do is a plain row that opens its sheet, where he can
  talk to Cain about it; with any of those in it a count says "things need you" (`needLine`). Cain's page never
  names them: one row there, "Your to-dos with Cain" and how many, leads to Needs you, which names them all.
- **Cain's page** (`/cain`) is short on purpose: Cain's questions, then what Cain is working on (five at most) and what
  waits (three), a short row each whose words wrap and are never cut, then one row each to the Roadmap, what is overdue, Cain's own fixes and the mail he owes,
  and Alerts. Working on is only what the board gives Cain with a step in the last three days, by its name and that step's
  age. Waiting is the rest that isn't parked: Cain's own that stand still, then the longest unmoved, each with what it
  waits for in the board's own words (`waitKnown`, `told`) and its time once that is over three days. One of Cain's whose
  last step can't be told is in neither: one row counts those. No row says where a thing stands; that is on its sheet.
  The rest of either list opens where it is. Once the board is over three hours old both headings say when it was true
  ("as of yesterday at 2:02 PM", `motionAsOf`), and so does the row of fixes; the rows then give no times. While the lock is shut, one it holds is only in that count, and in the open
  list by its part of life. From 860 points the questions are on the left and the rest on the right.
- **One order in every piece**: what it is, where it stands, then its state and proof on the last line.
  The text always has the full width.
- **Control edges** (`edge`): the message box, the talk bar and a notice's button are set off by their outline
  alone, so it is 3:1 or better on every surface. Hairlines round rows and cards are decoration and fainter.
- **Large text** (`BIG_TEXT`, from 1.2 times): the older pages' side-by-side buttons stack at every width.

### The Roadmap screen

`/roadmap` (`app/src/app/roadmap.tsx`) draws what the snapshot already carries (version 4 on), and version 8's
`later`. `roadmap` in `app/src/model.ts` puts every item that isn't his move in exactly one of three:

- **In motion**: what has its proof (`isMoving`), as one row with the count. It opens In motion's own screen, which
  lists the same items, and is there with nothing moving too.
- **Next**: the rest that aren't parked, each with what it waits on and its age. Oldest first by that age
  (`asked`, else `since`, then the number in its code): the snapshot sorts its items
  by move and last step, so the app sorts them again. Past eight, the rest fold under them with their count.
- **Later**: what is parked, then the ideas put off that never reached the open list (`later`), by area in the
  tiles' order, each area closed to its name and count until tapped. An idea is a title, and when he asked if that day is
  known, with nothing more to open. The day the file was written is not its age, so it is not shown.

What is counted but not listed gets a line each: what needs him, rows still being written up, rows left out,
and Cain's own fixes, and under Later the ideas with no title yet and the ones held back. With no `later` in the
snapshot, or a null one, Later says the ideas can't be shown, never that there are none. Home's count for later is
every one of these, listed or not; while the ideas can't be read it says it can't tell, and gives no number.

### The calendar page

`/days` shows the owner's calendar: today, then tomorrow, the seven days from today (Week), or five weeks as a grid, each day opening on its own. Today and Plan lead to it. The page can't be at `/calendar`: on the app's hostname the Worker answers that path with the sealed parcel (`src/calendar-live.ts` fetches it, `src/calendar.ts` turns it into lines).

- The app's cache keeps the parcel **sealed**. It is opened in memory only, with this device's box key.
- A newer parcel replaces an older one, never the other way (`replaces`), and one that doesn't open replaces nothing.
- 404 (none yet) keeps what is held. 410 (not a device) takes the days off the screen and the copy out of storage at once, and
  nothing shows until a newer parcel comes for this device. The signed device list without it does the same. It hears either
  from the next answer: the page asks every 5 minutes while it is open and each time he comes back to it. With no signal it
  hears nothing, and the 3 days below are the limit.
- A device just added, while the parcel up there is sealed only for the others, says it was just added and the calendar is coming,
  and asks every 5 seconds. That is for three minutes by the page's own time, and only when this page saw home's list take the device; any other
  "not one of the devices" is said as that and asked about every 30 seconds. Only a parcel sealed for it that won't open is said to be one.
- A device not added yet is added from the page, with the same set-up card and the same Add it tap as on a question.
- The week counts events, never work: a day's work is one quiet line. A day is "Busy" by what is his to be at. A week with
  nothing in it is one line, and it says plainly that there is nothing only when every calendar was read whole and lately.
  When the copy ends before the seventh day, or before the end of the five weeks, the title says "through Thursday" or
  "through January 7". A day that holds only work still says what may be missing on it.
  On a desktop the five weeks sit beside today and tomorrow, and the week's days side by side.
- Five weeks start on this week's Sunday. Each day is its date and a dot for each event, never told apart; work is not a dot, and
  the line under the grid says so. What lasts several days is a band, two deep at most (a third is counted as a dot). Its name is
  said once, whole: in the first piece it fits (`nameAt`), else on a line of its own under the widest. A screen reader hears each
  day in words, every trip named on each of its days, the third too. A day gone by, or one past the end of the copy, is only a
  date, and a screen reader is told which. The line under the grid says when his own calendar or Family wasn't read.
- An event opens a sheet: when, its drive, where, whose calendar, and Directions (Apple Maps) when its place is a street.
  It follows the newest copy: an event gone from it is no longer named, one that is over says so, one from an old copy says how
  old and offers no directions, and when the days go the sheet closes. Work and what couldn't be shown open nothing. Maps is
  given the place alone, never this site's address.
- One event's address is `/days#event=<its k>`: the page opens with that event's sheet up, once, and takes the `#` off. What
  follows it never leaves the device.
- A school run holds the drive there, the bell and the drive home. Its time is the bell, read from the school day it is for
  (`o`), and its start is when to leave.
- The highest parcel number a device opened is remembered under its id, apart from the copy, so a wipe never lets an older one back in.
  A copy held from before that is under it stays hidden, as when the app was closed before its cache took the last one. Such a copy,
  one past its time or one that won't open is no fresh answer: the site is asked at once. The one number an earlier version kept for the whole browser moves under the id
  as the device loads. Parcels are numbered by home's clock, the same for every device, and the numbers only rise. Another tab
  raising it is seen at once.
- Only what came and can't be read says so. A failed fetch says its own reason, and with no board nothing is asked for and no
  retry promised.
- A copy home made more than 3 days ago by the device's own clock (`src/sealed-keep.ts`) isn't drawn and is taken out of the app's cache,
  whatever keeps a newer from coming: no signal, a sign-in that ran out, a silent home. It is dropped as that cache is read
  back, whichever screen opens, and one that comes in already past its time is never opened or kept. Opening the app adds nothing
  to the 3 days, and one more than an hour ahead of the clock counts as old. The number above stays. Nothing runs while the app is shut, so until it
  is next opened the sealed copy is still there; until the 3 days are up the phone's own lock is the guard, and setting its clock
  back defeats the limit.
- When that is only the device's clock, the page and Home say its clock is wrong and to set it to automatic, never that his calendar
  is too old. It is known from a copy made in this clock's future, or from the site's own time on the answer (its `Date`, counted only when that answer is `no-store`, so never a kept one's) being over
  an hour away. With no answer, a clock days ahead can't be told from an old copy, so it says too old.
- The Worker sends `/calendar` `no-store`, as it does every answer; the page asks for it the same way, and the service worker never handles that request.
- Work comes only as busy times. Each stretch is a line of the day, and counts for what is next and for clashes.
  A whole day at home that it covers says "Work calendar blocked" and no more, since a holiday reads the same: it isn't in the
  day's list or any count, and a day with nothing else says so over that line. The hours either side of such days stay work.
  Plan does the same: such a day adds no hours of work, and no place in it is called sure.
- "Next" is what is his to be at: his own, a school run, work, or a Family event he goes to (`h`, or a drive of his). Two such things that
  overlap, the drive there counted, say so on the later one. Other Family events are listed, never raised.
  One of his own marked free (`f`, read on no other calendar) is listed and nothing more: never the title, next, Home's line or a clash, unless he drives to it.
- A day is a day at home (the parcel's `tz`). Times are on the device's clock. Where the two differ the page says so, and a
  day goes by its date and says it is home's, never as today or tomorrow. What he leaves for on a day is on that day too. A
  time whose own date isn't the day it is listed under carries that date, and so does an end on another date than its start.
- Past an hour old, the title is the copy's age, nothing in it is called next, on now or over, and a drive is what was planned.
  Home's row names nothing.
- Home's row says what is missing whatever it names, and tomorrow's first is "next here" unless every calendar was read whole and
  lately. Its times are told against this device's date. It says a device is added only when home's signed
  list has it, and to add it or finish adding it only when the page has the card for that.
- One rule for every line that says nothing, only or next (`Read`), the title's too: it speaks only for the calendars read whole and lately
  (his own and Family within 45 minutes, work within three hours), and names them when one is missing. It never says he is free, and
  never what this device can't know: that a retry runs when none does, or that it is added when the Worker says it isn't.
- It offers no change to an event. "Family" is its only label: the data has no person's name.

### Opening with no signal

With no signal the app opens from the phone, on the last view it saved, with "You're offline." and when that
view was updated. The view is where it always was, in the app's own saved cache (`app/src/data.ts`, at most 7
days old). The page, its code and its fonts come from a service worker, `app/public/sw.js`:

- **It keeps one build's files and nothing else.** `app/scripts/make-sw.mjs` writes their names and SHA-256
  hashes into `dist/sw.js` after the export. The worker fetches exactly those, refusing a redirect, and keeps
  the build only if every hash matches and the page names that build's scripts. So a sign-in page, an error, or
  half of a deploy is never kept. Nothing he opens is added to it: `/snapshot`, `/answers`, `/alerts` and every
  other data address go to the network untouched, and so do posts and Access's `/cdn-cgi/` addresses.
- **The network comes first.** Every opening asks it, so an expired sign-in goes to Access's page and a new
  version shows at once. The kept page answers only when the network fails, or takes over 4 seconds. "Sign in
  again" marks its own address (`?signin=1`), and that opening waits up to a minute for the network. The mark comes
  off as the page starts (`app/entry.ts`, before the router reads the address), so a later reload waits 4 seconds
  again. With no kept page and no network, a plain page says there's no signal.
- **Until the app draws, the page says "Opening…"**, from its own HTML (`app/public/index.html`), also while the
  fonts come (`app/src/app/_layout.tsx` draws nothing before them): a first open on a slow line takes seconds, and was blank for all of them. After 20 seconds with
  nothing drawn it says "The page hasn't opened yet." with "Open again". Styles alone do that, so it holds when the app's code never comes or fails to start.
  A fault later on says "The page stopped working." with "Open again" (`ErrorBoundary` there).
- **A new version** is fetched beside the old one and takes over only when all of it is here. The files of the
  one before stay until the next, so a page left open on it still finds its own. That page reloads onto the new
  version when he comes back to it after 5 minutes away, unless there are typed words on it
  (`app/src/offline.ts`). Left open across two versions it can miss a screen's file; it then asks to reload.
- **Nothing is sent later**, but a device's own set-up (above). With no connection, a message or an answer says "You're offline, so it didn't
  send", and only his tap sends it again. It says that only when nothing was handed over (`postEnvelope`,
  `app/src/answers.ts`). Once a post went out, only the Worker's own refusal (its `{"error"}`, on a 4xx or a full
  queue's 507) or a sign-in that ran out says it wasn't taken. No answer, a gateway's, or a 5xx means it may have reached home, whatever the browser says of
  a signal: a message is "Not confirmed yet" with Send again under the same id (home takes an id once), an answer to a card is "Not confirmed yet" with its
  buttons back after 3 minutes, its line keeping the first choice (home takes the first answer to a card and refuses the next), and a device being added is kept.
- **The phone's word that it has no signal is a hint.** A Home Screen app can go on saying so once it is back. So a
  tap then asks the site with a small read first (`/snapshot/digest`, which `sw.js` never answers; 5 seconds at most) and sends when that gets through, and "You're offline." or
  "No signal." shows only until a read gets through (`useNoSignal`, `app/src/data.ts`), which is asked for as soon as the phone says it.
- **Signing out** at `/cdn-cgi/access/logout` drops the kept app, one still being kept included, so nothing
  opens offline until he signs in again. Signing out anywhere else, or on another device, doesn't, and nor does an
  expired sign-in: offline, the phone can't know, and the last view still opens. The saved view itself stays in the
  browser's storage, as before.

**If the worker goes wrong**, turn it off with a deploy; he does nothing but open the app. Browsers look for a
new `sw.js` on every opening, past the worker itself. Build as in Deploy, but run `bun scripts/make-sw.mjs
--off`: that worker removes everything kept, ends this device's alerts, then removes itself, and the next normal
deploy turns it on again (alerts he had on come back by themselves where the browser still allows them).
**Never remove `sw.js` to turn it off**, and don't rely on the dashboard's Rollback to a build from before it:
Pages answers a missing `/sw.js` with the app's page, which browsers refuse as a worker, so the old one stays
(offline he gets the newer app). `check-dist.mjs` fails a dist whose `sw.js` is missing or doesn't list its
files. A worker that never answers an opening holds back its own replacement, the off switch included (tried
in Edge), so every wait in both has a limit and a change must keep it (`app/scripts/make-sw.test.ts`).

### Alerts

A new question from Cain sends one alert to each device he turned on: "Cain has a question for you", and nothing
else. (A reminder comes by the same push: Reminders, below.) The Worker's part (`worker/src/alerts.ts`) does nothing at all until its sending key is set. The switch is the
last thing on Home (`app/src/components/Alerts.tsx`, `app/src/alerts.ts`).

- **On and off are one tap, per device**, and the line says which this device is. Where alerts can't be on it says
  why and shows no button: not set up, blocked in the device's settings, a browser without them, or an iPhone
  or iPad outside the Home Screen app (Apple allows them nowhere else). Alerts the browser or its push service ended
  are turned back on the next time he opens the site there, at a new push address, and the site says they had stopped.
  Refused in the device's settings after he turned them on, the Worker lets go of that device the next time the site is
  opened there, and allowing them again puts them back the same way.
  Where the browser doesn't allow that, or the sending key is gone, it says they stopped. His own tap is always the last
  word: a check still running then changes nothing.
- **A device remembers the address it last gave the Worker** and has it dropped before it gives another. A browser can
  lose its address by itself while its push service goes on taking pushes for it, so nothing else would ever say it is dead.
- **When a device's alerts stop** (its push service answers 404 or 410), Home says so at the top the next time he opens
  it there, and on each other device he opens, once each; the Alerts line goes on saying it on the others until alerts
  are turned on or off there, for 30 days at most. When they aren't getting through to a device, Home says so on that
  device until one does.
- **What sends one**: an upload whose Needs you holds a question posted in Discord after
  the newest one seen before, known by its message's id. So a repeat upload, a new export or new words for the same
  question send none, and nor does a question already waiting when the key was set. Several at once are one
  alert. The object's own alarm sends it, never the upload, so a slow push service can't slow one down. It
  looks again first: a question answered meanwhile, here or in Discord, sends none (one answered here counts at once,
  before Cain's next upload).
- **From 10 PM to 7 AM, home's time, it waits** (the App's quiet hours, `link/core.ts`), and goes once at 7
  if a question is still open. One sent before 10 PM is held for a phone out of reach only until 10 PM, so nothing goes
  out in the last minute before it: a push is always held for at least 60 seconds. On a trip these stay home's hours.
- **Told again once, at the next 7 AM**, when the question is still open and he hasn't had it on screen on the site,
  from its alert or otherwise. A push service says only that it took a push, not that the phone showed it, so one he saw only as an
  alert comes again too. On screen means on Home, Needs you or the alert's own page, within a minute of his opening it,
  coming back to it, an alert's tap, a touch or a key; a page left open says nothing.
- **A push carries no payload**: the words are made on the device (`app/src/remind.ts`), so the push service is told
  nothing of what it is for, and a lock screen not what he was asked. What a push service (Apple, Google, Mozilla or Microsoft) learns is that something was
  sent to that device, when, and the site's address, which the standard asks for as the sender's contact.
- **A tap** opens `/question`: the question alone. Already answered, it is Home, saying so, but only when a
  whole view that came since the tap no longer holds it. With none (no signal, a weak one, an old view), it is
  everything that needs him, and the question is still told again in the morning. A page already open is asked to go there, so
  nothing typed in it is lost; one that doesn't answer in two seconds is sent there, or a new one opens.
- **An alert still showing goes** once he has seen, opened or answered on that device everything it was about.
- **What is stored:** at most 10 push addresses, each with its device's name, and the ids of the questions seen, in the same Durable Object,
  never in a snapshot, an answer or a log. A 404 or 410 from the push service drops that device, and its name is given as
  one whose alerts stopped for 30 days, or until they are turned on or off there; not when that device is on at a newer
  address. A device is named only in the site's own fixed words ("Safari on iPhone"). Any other failure is
  tried again after 1, 5, 30 and 120 minutes, for the devices it failed on only; the log line is a count and the
  status numbers. A send with no answer in 10 seconds may still have been taken, so that try can buzz a device twice.
  Each device is crossed off as its push is taken, so a send that is cut off is finished for the
  others, not started again.
- **An address works only with the key it was made for.** With another key in place the ones before it count for nothing
  and are sent nothing; each device turns itself back on the next time he opens the site there.

To stop all alerts: `"$W" secret delete PUSH_KEY`. Cain's next upload then deletes every push address and what was
kept about the questions, and keeps only how many devices were on. `worker/push-key.ts` can only make a new key, never bring one back.

**Going back** to a Worker from before alerts: delete the key first, see GET `/alerts` answer `"key":null`, wait until the
site shows a view newer than that, and only then roll anything back. The older Worker knows nothing of the addresses and
would leave them stored. Never go back past the version that brought the key with the key still set: assume that
loses the key.

**Going back on the site:** delete the key first, then deploy the off switch (`make-sw.mjs --off`, above). **Never put back
a build from before alerts while the key is set.** Its service worker shows nothing for a push that still comes, and a
browser ends the alerts of a site that does that a few times.

### Reminders: the phone's part

A push carries nothing, so the phone works out what it is for and words it, with no page open: `app/src/remind.ts`, which
`scripts/make-sw.mjs` builds into `dist/sw.js` (`check-dist.mjs` fails one without it).

- **Every push shows something**, or the iPhone ends the site's alerts. The worker takes one push at a time, gives the work
  6 seconds, and when that fails, is late, finds nothing or its words can't be shown, says "Something on your calendar is
  coming up. Open to see."
- **Where the words come from.** This device's own sealed calendar, fetched at the push (2 seconds). When that fails, the
  copy the calendar page keeps, if home made it in the last 20 minutes: in an older one the event may have moved, so the
  words are the vague ones. An event is named only when those days have it due at this minute, by the rule home counts by
  (`shared/due.ts`): "Dentist, 2:30 PM", "Leave at 2:05 PM." and the place; then "Leave now."; then that it started.
  They show on a locked phone unless its own settings hide them.
- **A question's or a reminder's?** GET `/alerts` gives `asked`, how many question alerts were sent (tries again apart).
  Higher than at the last push: a question's, whose words show beside any reminder that is due, and show for nothing else.
  When nothing tells, the vague words show while reminders are on: a look for nothing costs less than a missed
  appointment. With reminders not on as far as this device knows, or none due in days it just fetched: "Cain has something
  for you. Open to see." Words that name no event confirm no reminder, and what he is told of one that no device confirmed
  says so. A tap on one known to be a reminder's opens the calendar; on any other of these, the question if there is one.
- **Once with sound.** A push for one this phone showed already puts it in its place with no sound, in the words of now,
  never the old ones. An event moved, in its start or its alert, is told again.
- **The kept copy keeps the page's rules**: over three days old it is emptied, unopened; a device the site no longer counts
  loses it; one wiped while the worker fetched stays wiped; an older parcel never replaces a newer.
- **The word back.** What really showed is said to POST `/alerts/shown` as its pairs. Taken or refused as wrong (400): said
  no more. 409: six times at most. No answer or no sign-in: again at each push and each visit, until 8 minutes past the
  event's start.
- **What the worker remembers** (`reminded`, beside the device's keys, for that device alone): which reminders it showed, by
  the event's id and minutes, the words it still owes, `asked`, and whether reminders are on. No title and no place.
- **A tap** opens the event's sheet over whatever page is open. With a sheet up already, which may hold typed words, the
  calendar opens behind it.

### Reminders: the Worker's part

A reminder he set on an event in his own calendar reaches his phone as the same empty push a question brings; the
phone finds the words in its own sealed copy of the calendar. All the Worker is ever handed is **minutes, in pairs**
(`shared/moments.ts`): when to alert, and when the event starts. No name, place, calendar, kind or time zone, and
`momentsProblem` refuses a list with any other field. The second minute is there so a reminder is given up once
its event has begun: the push service is told to hold it no longer than that, a few seconds if that is what is left, and none is sent after it
(an alert set for the start itself has 7 minutes more).
`worker/src/remind.ts`; made-up lists both halves test against are in `shared/__tests__/moments-vectors.json`.

- **One setting, `REMIND_HOLD`, blank as it ships.** Blank: a list is answered and then
  dropped, and Cain's link sends none as on to a site that says so, so no reminders come. `"on"`: the list (at most
  400 pairs, 7 days ahead) is kept, replaced by each upload, and reminders still come while home is down. Turned back to
  blank, the next upload deletes what was kept.
- **What is kept either way** (`Held`): the store's own random id, the last list's number, whether reminders are on, and
  the pairs that fired or were counted in a dry run, each for two days. It has a version, and what another version
  kept counts as an emptied store.
- **`fired` is not "pushed" and not "shown".** It says only that the pair was written down as gone, before any push, so
  that it can't go twice. GET `/alerts` says what a push service took: `failed`, as for questions, when a device's last
  send failed, and `unsent`, `{"n","at","late"}`: the last run with a reminder none took, how many, when, and how many of
  those because their event had begun before the alarm came. The rest had no device on, no key or another one, a send
  that failed everywhere, or a run that was cut off. No later success takes it away; it goes after two days. What no phone
  has confirmed is in GET `/alerts/shown`; the check at home that asks it is a part of its own.
- **Which list counts.** A list names the store it is for and has a number, off included. One for another store, or whose
  number isn't past the last one taken, is refused (409; off wins a tie), so a list replayed or held back can't bring back
  alerts he turned off, not even at a store that was emptied. No clock has a say, and no signing key is remembered: a
  leaked one is retired in `public-keys.txt`. At the highest number there is, only off gets through; the
  remedy is to empty the store.
- **A pair fires once**, when its minute comes by the store's own clock, whatever lists bring it, and is written down
  before its push goes. It may come late, however long, while its event has not begun (an event moved at the last
  moment, a site that was away, or reminders just turned on: then all past ones of the day, in one push). One set for the start itself may go until 7 minutes after it. Two pairs due together are
  one push, held as long as either is of use: the phone looks up by its own clock which still is. One counted dry still goes if reminders are turned on in
  its window.
- **No quiet hours**: he chose the minute himself. One push a device and no second one,
  whatever its service answers. The pushes start in the locked step that reads the list, the switch and the devices, so
  nothing changes in between. `"state":"dry"` counts what would be sent and sends nothing; `"off"`
  empties the list.
- **One alarm.** The store object has a single alarm, which questions and reminders share: each sets down when it
  next wants waking, the alarm is the sooner (one already set for sooner stays), and a run does only what is due. One
  that fails stops neither the other nor the next alarm, a minute later.
- **Not on before the phone's part is live.** With no listener for a push a phone shows nothing, and iPhones take the
  address away after a few of those. So no list may say `"on"` before that.
- **The log holds counts and status numbers**, as for questions: never a minute, an address or a device.

**The routes.** PUT `/calendar/moments` on the ingest hostname, with the exporter's service token and publisher
header: `{"list":{"v":1,"store","n","state","moments":[[at,start],...]},"key_id","sig"}`, up to 16 KB, signed by the
snapshot's key over `heycain-moments-upload v1\n` and the canonical `{key_id, list}` (so neither a snapshot's nor the
calendar parcel's signature passes for it). Every list is answered with
`{"store","n","state","now","holds","fired"}`: the store's id, the number it holds, whether reminders are on there, its
clock, whether it keeps lists, and the pairs that fired and are still of use. The house calls them off only by that
`"state"`, since a store that keeps a list goes on by it while the house can't reach it. 200: taken. 409, with `"error"`: for another store, or not newer. 400, with
`"error"`: wrong by itself.
POST `/alerts/shown` on the app hostname, the owner, with the reset's checks (exact `Origin`, `X-Surface-Reset:
alerts/shown`): `{"url","pairs":[[at,start],...]}`, a device's word that it showed these pairs, at most 40, as its own
copy of his calendar has them. `url` is its own push address, as for POST `/alerts`. 400: wrong, or alerts aren't on
there, or a pair more than a day ahead. Any device's word counts, since home asks only
whether one of his showed it. One said before its pair has gone, or of a pair no list here has, is kept as said, by that exact pair, until the
time a row for it would end: a phone goes by its own copy, and the list may be on the way, reminders off or dry here, or the
alarm late. When the pair does go, or its event begins with no alarm, it is confirmed at once. At most 80 are kept. 409: one
that hasn't gone found no room; the others are noted, and the device says it all again later, a bounded number of times.
GET `/alerts/shown` on the ingest hostname, for the link: `{"v":1,"now","open":[{"at","end","from"}],"ended"}`, `now` in
milliseconds, as in the answer to a list, the rest in minutes. `open` is each pair that no device has confirmed: its
minute, its last, and when its push went (its own minute, while the alarm is late for a kept one).
**Open means "not confirmed", never "not shown":** a device can show one and fail to say so. A row is written once, before
its push, and is open until its event starts, or 8 minutes from its push if later. A newer list that lacks it closes it
(off and a dry run close all), and one that has it again opens it as it was. `ended` counts those that ended unconfirmed,
also one the alarm never came for, and by the clock alone, whether or not anything was written since. It only grows, so a lost answer loses nothing, and starts again from 0 at a store emptied or kept by another version. Two
events with the same minute and the same start are one pair, so one reminder.

### Areas

The older pages `/area/<id>` and `/everything-else` are gone. The Roadmap's "By part of life" opens `/part/<id>`, and an
old address goes there too: `dock` to `/cain`, one that is no part to the Roadmap (`areaPage`, `app/src/frame.ts`). What
is broken in Cain opens in place on `/cain`. An address the site has no page for says so, with a row to Today
(`app/src/app/+not-found.tsx`): the build is one page and has no `404.html`, so the site itself answers every address.
The dist check fails if that stops holding.

## Tests

```sh
bun test surface/export surface/worker surface/app/scripts surface/check-live.test.ts surface/no-deploy.test.ts
bun surface/worker/check-wrangler.ts
bun surface/check-casts.ts
cd surface/worker/workerd && bun install --frozen-lockfile --ignore-scripts && bun test ./suite.workerd.ts
cd surface/app && bun run test && bun run typecheck
```

The app's tests need `TZ=UTC` (dates and clock times are checked as written): `bun run test` and
`npm test` set it; a bare `jest` in another time zone fails them.

The exporter's tests include **the strict-mode regression corpus** (`export/corpus.test.ts`):
every row of the fixture record, exported alone under `--strict`'s rules, must come out as
`export/fixtures/strict-corpus.json` says (`pass`, `excluded`, or `fail:` with the reason:
`capitalised`, `unknown`, `skipped`, `oversize`), and a fixture row without a line there fails
it. Rows P103 to P108 put May, June and Will at a sentence start and mid-sentence, and fail. The
seventh round's rows: P110 to P112 and P120 an unknown word in waits_for, the title, the step and an
uncased script; P113 and P114 possessives and contractions; P115 initials; P116 and P121 all-caps;
P117 and P118 a month beside a number with a person cue or a title (gated); P119 a month beside a
number alone (kept). The fixture config's `allow_words` lists the fixture record's ordinary words,
as the owner's would.
P122 and P123 are the assistant's rows touched within 14 days: the fixture's Next.

**The plain lines** (`export/v4.test.ts`, with the fixture `export/fixtures/plain`, a record with
`state/surface.md`, holds and a note): version 4's items in the app's order, Move forced to `you` only on a stale line, since,
last_moved, asked and fresh, every theme counted with zeros, the left-out, skipped and unwritten counts, a
line for a closed row ignored; each privacy gate on the plain cells and the open row (the marker, a private
term, an added stem, an amount, an account shape, a long number, a configured name, an oversize cell), a money
or health topic shown (the owner's decision of Dec 3), the plain text
sent as written; every malformed version 4 shape refused by `wellFormed`, signed or not; the signer's gate;
the command line (`--out`, the dry run and the unattended line); and the lines check, as functions and as a
command. The Worker accepts and serves version 4 and still 3, and refuses a malformed 4 (`worker/worker.test.ts`
and under workerd).

**Needs you, live** (`export/v5.test.ts`, `app/__tests__/screens.test.tsx`, `app/__tests__/snapshot.test.ts`,
`cain/tests/surface-feed.test.ts`): an open ask appears with its question, its age and its link; answered and
expired ones leave; a text the filter would hold shows only the generic line; a hand-kept row and a live ask
for the same item show once; the run-time gate refuses a held text, a bad link, another item's code or rows out
of order; a malformed waiting file is refused whole; version 5's schema pinned; the Worker's order at one
revision (a higher live replaces, a lower is older, another policy conflicts); and the feed's reading of the
link's records and its upload with no record commit. Round 1 of review: a private word past the title or
the excerpt holds the row; an off-list word, an unconfigured person's name and a health word each give the
generic row and are refused by the signing gate; version 4 held then version 5 at the same revision is
stored, and version 4 after it is a conflict; both copies missing, unparsable or without messages keep the
last rows with no upload and raise the error after 10 minutes; 600 rows send the newest 50 and a signed
count the app shows with a link; held texts go to the private report; no waiting.json is left with nothing
pinned; a Worker refusal is named in the feed's alarm. Round 2 of review: the uploader's input never holds a
private line or a word past the excerpt, and is gone after every tick, a skipped one included; a newer copy
with one malformed record loses to a valid backup, and the link's own fresh and reset records (from its own
code) pass; the upload owed after recovery survives a failed try and a restart; a version 5 signed without
`waiting_more` verifies; record changes go up with the last good rows while the records can't be read; the
Worker's 409 DOWNGRADE reaches the alarm by name through the real exporter's stderr.

**Answering from the site** (`app/__tests__/answers.test.ts`, `app/__tests__/answer-screens.test.tsx`): a
signed version 6 loads with its offers, answers, devices and pending enrollment, and a changed or malformed one
(another device's id in `pending` included) is refused; set-up shows its code only while the signed `pending`
holds this very device, says so when it holds another, waits while it is empty, and ends after his No; a
version 5 row has no offer; the user agent maps onto the fixed browser and system words; an answer and a batch
verify under the device key and pass the Worker's shape check; a strong answer's passkey request carries the
answer's own challenge and is made before the tap's handler returns; Clear these covers only an ordinary label
two or more rows share; the posts' header and every refusal's words; Sent, "Sent, waiting for home", the
3-minute line, Done and the Pi's reason; set-up's passkey options, its signed enrollment and its code; a lost
key offers set-up again; every new control is at least 44 points tall.

**The roadmap** (`export/roadmap.test.ts`, `app/__tests__/roadmap.test.tsx`): each rule of the phase
and its order, every fixture row's phase, threads in the open table's order, a private or skipped row
in no phase, the phase refused by the gate as anything but its three words (a private term included,
the refusal naming the path only), version 3's shape under `wellFormed` and its signature (version 2 now
refused), and the Worker storing and serving it (in Bun and under workerd). The app's own Roadmap: every
item in exactly one place whatever its move and last step, the open list's order, each row's words and age,
Later closed until tapped, the counted lines, an empty list and a missing one, and Home's way in. An area's page: a
late item's line, its saved ideas, none, and a missing or broken list; and Needs you with the latest first.

**Old addresses** (`app/__tests__/old-addresses.test.tsx`): where each goes, and what one with no page says.

**The Worker under workerd** (`worker/workerd/suite.workerd.ts`): the Worker bundled as one module
by wrangler itself (`wrangler deploy --dry-run`, the version the manual deploy runs, pinned in the suite's
lockfile), run by Miniflare (pinned, with its own lockfile) in workerd, the runtime
Cloudflare runs, with the real SQLite-backed Durable Object bound as `STORE` and Access's certs served
by an outbound stub. It covers PUT and GET, a concurrent upload race (twenty PUTs at once, and a
newer and an older together in both orders: the newest is always held), the clock bounds, a retired
key's far-ahead snapshot replaced by a valid key, reconciling and an older replay, version 1, and
Access. Its first run found that workerd refuses a main module exporting anything but handlers and
classes: the entry (`worker/src/index.ts`) now exports only the fetch handler and `SnapshotStore`,
everything else lives in `worker/src/worker.ts`, and a test pins the entry's exports.

**Ninth round's tests** (`export/ninth.test.ts`, `worker/keys.test.ts`, and new cases in
`worker/worker.test.ts` and the workerd suite): the signer refusing a capitalised word on no list in
every free-text field, and a bare digit run that reached it, with 8-digit, phone and card numbers left
out as rows; no revision when the config, the terms file or the exporter's code has changes not
committed, or a policy comes from the environment; the store's 409 for the same revision with other
bytes, naming the policy change; the dry run's signed-bytes file equal, byte for byte, to the signed
bytes of the request body sent, `made_at` carried from it, a record change between the two sending
nothing, and an approval refused after 24 hours; a checkout edited, committed to and pushed during an
export changing nothing signed; a checkout behind its upstream refused after the fetch, a fetch that
fails refusing, and the last upload's commit refusing a rewritten history; the read-back after an
unresolved try through the digest route ("already stored" when the digest matches, exit 3 when it
differs or the read fails); the publisher's credentials refused on GET `/snapshot`, the digest route
returning its four fields and nothing else, and a forged `CF-Access-Client-Id` with no valid
assertion refused on both;
the one key list and its wiring; a wrong `aud`, a wrong `iss`, an expired token and an unknown `kid`,
each refused by name on GET and PUT (nothing stored). The workerd suite rehearses the key-compromise
and replay runbooks step by step against the real runtime and Durable Object.

**Tenth round's tests** (`export/tenth.test.ts`, and new cases in `worker/worker.test.ts` and the
workerd suite): the git hardening (a graft file, a replace ref, each flag, each attribute, an untracked
open list, a link in the tree, the caller's `GIT_DIR`); the denylist, the parsed dates and the
normal-form walk; `--first-upload` and `--replaces`; the policy digest and the re-check after reading;
the read-back's exits 3 and 4 and the digest's exact schema; the same revision replaced only from a
retired key by an active one, the store refusing an inactive candidate, the owner's reset (refused for
the publisher, without the exact Origin or the header, or naming another snapshot); the digest's keys
exactly the four in a bounded body; a table of routes, methods and path variants the publisher reaches,
none returning anything of the body; the unhealthy Worker; the data routes taking only the owner and the
publish route only the exporter's token by `common_name`; `/snapshot` and `/snapshot/digest` with and
without a query string, every other path under the route 404; and `Cache-Control: private, no-store` on
every Worker answer, in one wrapper.

**Rotation without an outage** (round 1 of pull request 109, item 4; `worker/worker.test.ts` and the
workerd suite): the current exporter secret always publishes; the previous one publishes only while the
rotation record's end time is ahead. Idle (`none`), overlap, after the window, and a missing or
unreadable record (no previous secret, the current one still accepted) are each tested.

**The rotation end time set once** (pull request 109's follow-up, item 1; `worker/worker.test.ts` and the
workerd suite): `worker/rotation.ts` refuses an end more than 31 days from the moment it writes (40 days
out is refused at write), in the past or malformed; the record it writes carries its write time, and the
Worker judges the end against that, so a record ending 40 days after its write is refused at once and
stays refused as the end comes near. An in-range record accepts the previous secret until its end and not
after; the current secret always publishes. A record dated more than 5 minutes ahead of the Worker's
clock, an end not after its write time, and a bare end time (the earlier form) are unreadable.

**Never stale without saying so** (pull request 109's follow-up, item 2; `app/__tests__` and
`worker/worker.test.ts`): `GET /snapshot` carries the held snapshot's time (`X-Surface-Snapshot-At`) and
when the Worker received it (`X-Surface-Received-At`), the body unchanged; the app always shows the
snapshot's age, and a stale banner (with Check again) once the newest snapshot is older than 30 minutes
(`STALE_BANNER_AFTER` in `app/src/time.ts`), not at or before it, including on an open page as time
passes, and from the Worker's header when the snapshot can't be shown.

**Default deny and Access in the Worker** (round 1 of pull request 109, items 1 and 2): every method on
an unknown host, `workers.dev` hosts and `pages.dev` preview or alias hosts is a plain 404; each method
on each configured hostname gets its own answer; and on each hostname a valid assertion for that
hostname's application is taken, while a wrong-audience or missing one is 403.

**The live check** (`check-live.test.ts`): a 302 to a login page on the ingest hostname is reported as
wrong (item 3), and whether `pages.dev` is open is reported (item 6).

**The deploy runbook** (`no-deploy.test.ts`): this README's wrangler version is the one pinned in
`worker/workerd/bun.lock`, and its deploy commands come in order: the Worker, then the app, then the live
check (item 5).

**Two hostnames** (`worker/worker.test.ts` and the workerd suite): the exporter's valid PUT a 405 on the
app hostname (nothing stored), the owner's GET `/snapshot` and reset a 405 on the ingest hostname
(nothing of the snapshot returned), each hostname's table of method and path pairs (round 2 of pull
request 109, item 2), the routes in `wrangler.toml` and the deploy file, the digest taken from the owner only on the app hostname and from the
exporter only on the ingest hostname, any other hostname a plain 404, and a blank `APP_ORIGIN` or
`INGEST_HOSTNAME` leaves its own hostname unserved (404, with a loud `SURFACE ALARM` line in the Worker's
logs) and the other 503; a previous exporter secret refused when its recorded end is more than 31 days
after the record's write time.

**The live check's decisions** (`check-live.test.ts`), against a made-up Cloudflare: each check passing,
and each failing by name (another build id, a route served without Access or without `no-store`,
`workers.dev` answering as the Worker, a second application on a hostname or one on a path, a wildcard
over both, a policy with another action, a wider or second include, any exclude, require or extra rule, or
a second policy, a `pages.dev` host or alias answering without Access, a blank or mismatched Worker
hostname setting, Pages answering the owner's digest, an answer route taking an anonymous POST without
Access's refusal or without `no-store`); every request a GET but the three anonymous POSTs with the inert
body (`/answers` and `/devices` on the app hostname, `/answers/ack` on the ingest hostname), the read-only API token sent
only to the API, the owner's Access token only to the build id and the owner's digest, and nothing of the
exporter's credentials anywhere.

**No silent ingest stop** (`export/round2.test.ts`): every push that isn't a 2xx logged with its status,
and one clear line once 3 pushes in a row have failed, counted across runs.

**No deploy in CI** (`no-deploy.test.ts`): no workflow references a secret, a Cloudflare setting, a surface
production setting or a deployment environment, or runs a deploy, a Pages deploy or `secret put`.


**Two mandatory gates.** The idempotence test (`export/idempotence.test.ts`: sanitise on its own
output, every field and three policies, over the fixture and strict corpora) and the strict-mode
corpus (`export/corpus.test.ts`) also run in the required `bun` job of `.github/workflows/tests.yml`,
so no merge passes without them; `export/gates.test.ts` fails if that step goes or stops naming both.

`--put` tests need the exporter's code committed (An upload needs a revision): with an edit to
`export/lib.ts` not committed they fail with "the exporter's code ... has changes not committed".
Editing a test or a fixture doesn't count.

`.github/workflows/surface.yml` runs them on every pull request and every push to `main`, with no
Cloudflare token: the Bun suites and the Worker config check, the cast check and the key list check
(`surface-bun`); the Worker bundle check (`wrangler deploy --dry-run`) and the workerd suite
(`surface-workerd`); and the app (`surface-app`: the SDK 58 set, checked offline against expo's own
`bundledNativeModules.json`, the app's tests and typecheck, the web build, and the dist
checks: no inline script in any `.html` file, `dist/_headers` present with its Content-Security-Policy,
parsed directive by directive, `script-src 'self'` alone, `connect-src 'self'`, and `frame-ancestors`,
`form-action`, `base-uri` and `object-src` each `'none'`, and no snapshot anywhere under `dist`). **The
CI artifact is synthetic only:** it is the app's code and its public settings (the key list and the
talk link), built from the repository with no record data. CI deploys nothing and keeps no build for a
deploy: the operator builds from `main` and deploys by hand (Deploy, below).


**Eighth round's tests.** `sanitise` run on its own output for every field and three policies over the
fixture and strict corpora (and edge cases: a cut, markdown, an ellipsis); the signer refusing an
accessor-backed field, an accessor on an array index (before any read), a string reused across fields,
a string sanitised under another policy and unknown text in each free-text field, and signing a copy a
later change to the caller's object can't touch; the digit rule; the dry run's gate verdict and its
signed-bytes file (its SHA-256 is the approval); the uploaded body's identity equal to `--approve`,
the identical body on every try, and a refusal after an unknown try being exit 3 (a 409 naming this
snapshot, exit 0); the revision's shallow, upstream and dirty-path rules and `--put` refusing without
one; a folder that is a link into a work tree refused; the cast check on `export/lib.ts` with its one
allowed line; a lower-case IBAN, a spaced card number, "acct42", and two-digit dates and versions that
stay; every prefix stem against the common-word lists; the report's suggested lines; the Worker's
mixed revisions both ways, one 403 for a retired key and a bad signature, and a JWK of another type or
algorithm. The workerd suite adds races with revisions, each in both arrival orders, one after the
other and both at once: equal `seq` with different commits (one 200, the other 409 conflict), a
higher `seq` with an older `made_at` (it wins), and the mixed cases (held with a revision and a
candidate without, and the reverse). Since the signer refuses unknown words whatever the flags, the
signing tests use the synthetic record or the fixture record without its unknown-word rows
(`export/fixtures/temp-record.ts`, `signableRecord`), and `--put` tests a record made a git checkout
with an upstream (`gitRecord`).

`app/__tests__/fixtures/snapshot.json` is the fixture record as the exporter signed it (since the
eighth round without its unknown-word rows), and
`vector.json` a cross-runtime vector (an emoji at the cut, non-BMP text, a revision), so the app's
tests check the exporter's signatures; `bun run surface/app/__tests__/fixtures/make.ts` remakes them
(and `snapshot.pub`, the key list) after the exporter changes.


## Deploy

**Deploys are manual, by design.** No GitHub workflow deploys the surface, and no workflow references a
Cloudflare token, the exporter's credentials or any other production credential
(`surface/no-deploy.test.ts` fails CI if one comes back). CI only checks (Tests, above). The operator
(the owner, or Cain on his behalf) deploys by hand from a commit on `main`, with Cloudflare's own tool,
`wrangler`, pinned in `worker/workerd/bun.lock` (the one CI's bundle check runs). There is no uploader of
our own, no rollback code and no deploy credential stored anywhere in the repository: a bad deploy is
rolled back in Cloudflare's dashboard (Workers and Pages: the deployment's Rollback).

**The store is a Durable Object** (`SnapshotStore` in `worker/src/worker.ts`, exported by the entry
`worker/src/index.ts`, bound as `STORE`, SQLite-backed, which the free plan allows). The Worker checks
Access, the publisher header, the signature (under an active key) and the clock bounds, then hands the
snapshot, its identity, its receipt time and the list of active key ids to the one store object, which
reads what it holds and decides in one step under its own lock (`blockConcurrencyWhile`), so two
uploads can't both pass the check. It stores the signed snapshot with its identity, `made_at`,
`key_id`, `revision` and the server's receipt time (`received_at`). The order, seventh round:

1. **The same identity** again is a 200 (`already`), nothing rewritten.
2. **A held snapshot signed by a key no longer active** (retired, or no longer listed) is replaced by
   any valid upload, whatever its `made_at` or revision: so a stolen key's snapshot, however far
   ahead it is dated or numbered, is cleared by retiring that key (the answer says
   `replaced_retired`).
3. **The held snapshot carries a revision and the upload doesn't** (eighth round): 409, "a revision
   is required once the store holds one". It never falls back to `made_at`.
4. **Both carry a revision:** the revision decides. A lower `seq` is 409 ("an older record
   revision"), the same `seq` with another commit is 409 ("another commit at the stored snapshot's
   record revision"), a higher `seq` is written whatever `made_at` says. Ninth round: the same commit
   with other bytes is 409 too, naming the policy change ("the same record revision as the stored
   snapshot with different bytes: the export policy ... or the approved time changed"): one snapshot
   per revision. (The same bytes are step 1, `already`.)
5. **Otherwise (the held snapshot has no revision) `made_at`:** an older one is 409, anything else
   (an equal one too) is written, an upload with a revision included; from then on a revision is
   required.

Every 409 names the identity held. A test runs a newer and an older PUT together with every storage
step yielding, in both orders, and the workerd suite runs twenty at once against the real Durable
Object: the newest is always what's held. There is no KV namespace.

### Access: two hostnames, one application each

The Worker serves two hostnames, and each has exactly one Cloudflare Access application, on the whole
hostname. There is no path-level Access application anywhere, so no two applications' paths overlap,
there is no question of which one takes precedence, and the owner can't be locked out by a narrower
application on his own hostname.

- **The app hostname** (`<app hostname>`, the Pages project's custom domain): the app's static files,
  served by Pages, and the Worker's routes, exactly `<app hostname>/snapshot`, `<app
  hostname>/snapshot/digest`, `<app hostname>/answers`, `<app hostname>/devices`, `<app
  hostname>/outages`, `<app hostname>/alerts`, `<app hostname>/alerts/shown`, `<app hostname>/calendar`, `<app hostname>/mail`, `<app hostname>/life` and `<app hostname>/readings`, so the app reads
  `/snapshot` and posts its answers on its own origin (`connect-src 'self'`, no CORS). One Access
  application, one policy: Allow, include the owner's email only. The Worker takes the owner's routes here
  (GET `/snapshot`, GET `/snapshot/digest`, the reset, DELETE `/snapshot`, the site's POST `/answers`
  and POST `/devices`: The answer queue, below, GET `/outages`: Outages, below, GET and POST `/alerts` and POST `/alerts/shown`: Alerts and Reminders, above, GET `/calendar`: His calendar, below, GET `/mail`: The mail he owes, below, GET `/life`: His open things, below, and GET `/readings`: The house, below) and **refuses snapshot writes**: PUT `/snapshot` is 405
  here, whoever sends it.
- **The ingest hostname** (`<ingest hostname>`, a separate hostname in the same zone): the Worker's route
  `<ingest hostname>/*`, for the exporter only. One Access application, one policy: Service Auth, include
  the exporter's service token only. The Worker takes the exporter's routes here (PUT `/snapshot`, its
  digest-only read-back, GET `/snapshot/digest`: the stored snapshot's hash, revision and key id, no text,
  the Pi's side of the answer queue, GET `/answers` and POST `/answers/ack`, PUT `/calendar`, PUT `/mail`, PUT `/life` and PUT `/readings`) and **refuses reads**: GET
  `/snapshot` is 405 here, and so is the owner's reset.
- **Any other hostname** is refused, default deny (round 1 of pull request 109, item 1): the Worker serves
  only the two hostnames on its allowlist, read from its settings `APP_ORIGIN` (`https://<app hostname>`)
  and `INGEST_HOSTNAME`, and answers every other `Host` (a `workers.dev` host, a preview or alias host,
  anything else) with a plain `404` (`not found`, text/plain), before it looks at the method, the path,
  Access or the store. The Worker has no `workers.dev` host and no preview URLs anyway (`workers_dev =
  false` and `preview_urls = false` in `wrangler.toml`, checked in CI).

**The routes, and the Worker's table** (round 2 of pull request 109, item 2). The routes are in
`surface/worker/wrangler.toml` and nowhere else: `<app hostname>/snapshot`, `<app hostname>/snapshot/digest`,
`<app hostname>/answers`, `<app hostname>/devices`, `<app hostname>/outages`, `<app hostname>/alerts`, `<app hostname>/alerts/shown`, `<app hostname>/calendar`, `<app hostname>/mail`, `<app hostname>/life`, `<app hostname>/readings` and `<ingest hostname>/*` (placeholders under `.invalid` in the file; the deploy file fills in the
operator's two hostnames, Deploy by hand, below; CI fails if the routes are any other). They carry no
wildcard on the app hostname: Cloudflare matches a route pattern against the whole URL, query string
included ("the only way to have a route pattern match URLs with query parameters is to terminate it with
a wildcard", Workers docs, Routes), so `/snapshot?x`, `/snapshot/` and every other path there go to Pages,
behind the same Access application. The Worker also keeps its own table of method and path pairs per
hostname (`ROUTES` in `worker/src/worker.ts`): the app hostname takes GET and DELETE `/snapshot`, GET
`/snapshot/digest`, POST `/answers`, POST `/devices`, GET `/outages`, GET and POST `/alerts`, POST `/alerts/shown`, GET `/calendar`, GET `/mail`, GET `/life` and GET `/readings`; the ingest hostname takes PUT `/snapshot`, GET
`/snapshot/digest`, GET `/answers`, POST `/answers/ack`, PUT `/calendar`, PUT `/calendar/moments`, GET `/alerts/shown`, PUT `/mail`, PUT `/life` and PUT `/readings`. Any other path is 404 and any other method 405
(with `Allow`), before Access or the store is looked at.

**The answer queue** (site answers, `org/projects/surface/answer-on-site-spec.md`). The site posts the
owner's signed answers and new devices to the Worker, which keeps them for the Pi to pull. The Worker
checks shapes and sizes only (`shared/answer.ts` `envelopeProblem`); the Pi is the only judge.

- **POST `/answers`** (an answer, strong or batch envelope) and **POST `/devices`** (an enroll envelope),
  on the app hostname: the owner only, with the same checks as the reset, an `Origin` of exactly
  `APP_ORIGIN` and the `X-Surface-Reset` header, here set to the route's name (`answers` or `devices`);
  `Content-Type: application/json`; at most 16 KB. Answers 202 `{queued, seq, received}`. Refusals: 403
  (Access, not the owner, Origin, header), 415 (not JSON), 413 (too big, refused before more is read),
  400 (not JSON, or the wrong shape, named), 409 (a device already waits to be added), 429 (more than 30
  answers or 5 device posts in a minute, with `Retry-After: 60`), 507 (the queue is full).
- **GET `/answers?after=<seq>`** and **POST `/answers/ack` `{"through": <seq>}`**, on the ingest hostname:
  the exporter's service token with the publisher header, as PUT `/snapshot`. The read answers the entries
  after `seq`, oldest first, as `[{seq, received, body}]`; the ack drops every entry up to and including
  `through` (400 if `through` is past the last entry queued).
- **The queue** lives in the same Durable Object as the snapshot, under keys of its own (no migration):
  at most 200 entries, each kept 7 days at most (dropped on every read and write), and at most one
  device waiting. `seq` grows and never repeats; a new queue (a new `STORE_NAME`) starts from the clock
  in milliseconds, so a cursor the Pi kept from the old one never hides a new entry. Seqs are not
  contiguous.

**His calendar** (`shared/calendar.ts`, `shared/sealed.ts`, `worker/src/calendar.ts`). The days ahead go up as one sealed parcel of their
own, never in the snapshot, so a paused feed never ages them. The Worker can't read it: the calendar is sealed for each
added device. What whoever runs the host can see, and nothing else:

- `n`, when the parcel was sealed, to the millisecond, and so when and how often uploads come;
- `at`, when the calendar App put the days together, to the second;
- the id of each device it is sealed for, so how many there are and when one is added or leaves;
- its size in 8 KB steps, so roughly how full the days are, never the number of events;
- when, and from which address, home uploads it and a device asks for it, as with the rest of the site.

The routes:

- **PUT `/calendar`**, on the ingest hostname: the exporter's service token and publisher header, and the body
  `{parcel, key_id, sig}`, at most 96 KB, signed with the key that signs the snapshot (an active one of
  `SNAPSHOT_PUBLIC_KEYS`), over bytes with a prefix of their own, so neither's signature passes for the other's. The
  push token alone is not enough. 400 for a wrong shape, or a parcel not sealed within 5 minutes of the Worker's clock;
  403 for any other signature; 409 unless its number is higher than the one held and its days are no older, so a parcel
  sent again never takes a newer one's place. That refusal carries the held `n` and `at`, so the link can step past them. The same days sealed again are taken: a removed device drops
  out with the next upload the Worker accepts, and until then it is still served the parcel it had.
- **GET `/calendar`**, on the app hostname, for the owner only, with the `x-surface-device` header naming the device that
  asks: 200 the parcel; 404 none yet; 410 `not a device` when the parcel isn't sealed for it (removed, or it has sent no
  key yet), and the page then wipes its copy at once; 400 without the header.
- It is one value in the snapshot's Durable Object, under a key of its own (no migration), replaced whole. The owner's
  reset of the snapshot leaves it. Once he has removed his last device, the link's next upload is
  sealed for none, and nobody can open what is left there. The time it was made is also inside the seal, so a page held
  back on an old one can still show its true age.

**The mail he owes** (`shared/mail.ts`, `shared/sealed.ts`). The open matters go up as a second sealed parcel, at
`/mail`, on the calendar's road: the same keys, checks, answers and refusals as PUT and GET `/calendar` above, from one
table (`ROADS` in `worker/src/calendar.ts`), with a purpose, a key label and a signature prefix of its own, so neither
opens or uploads as the other. It is kept under `parcel:mail`. An upload is at most 48 KB. What whoever runs the host
can see is the calendar's list with one difference: every list is padded to the same 24 KB, so its size says nothing,
not even whether it is empty. When uploads come still shows.

What travels, sealed for his own added devices and opened by nothing else (not the Worker, not whoever runs the host),
for each matter and nothing more:

- the sender's name as the mailbox shows it;
- the newest email's subject, as the sender wrote it. It is how he knows a mail and finds it in his mail app, so it
  stays, and it can hold whatever the sender put in a subject: an amount, a case number, a health word;
- one line of what he has to do, written by the judge;
- the day it came and its last day, who waits and what happens if he does nothing as fixed words, and whether it is
  unsure, replied to, archived or gone;
- a key minted at home (random, or an HMAC under a key that stays home), never the mailbox's own id.

What never travels: an address of its own, an email's text, an attachment or its name, a mailbox's id. What the shape
refuses, and no more than this. In every line: a character that hides, reorders or draws as nothing (all that Unicode
says to ignore, every format and control character, the line and paragraph separators, half a surrogate pair, the
empty braille pattern, the object mark), and what leads somewhere: `www.`, a scheme (`://`, a word, a colon and a
letter or a slash with no space, or a known one such as `tel:` before anything), and a site or IPv4 host followed by a
path, a query, a fragment or a port. Look-alike dots, slashes and letters are read as a browser reads them. In the
name also an at sign. A store's name, a file's name or an address stays in a subject and in the judge's line, because
it is what they are about; the page shows them as plain text. So one odd mail never stops the list, `cleanMail` turns
breaks, tabs and runs of spaces into one space, takes hidden characters out, cuts each line to its length, leaves out
a subject that still can't be shown, and puts fixed words in place of a name or line that can't. It gives back counts
by field, no text, for the sender to log and raise an alarm on; a missing name or line is not mended but refused.
`sealMail` runs it and `fitMail` itself, and tells the counts to the function it is given. A last day may be before
the day the mail came. What is still refused is thrown with a field and a place only, for the sender to raise as an
alarm; the page then shows the last list's age. No subject, name or line is ever in a log, an alarm or an error: a
problem names a field and a place (`mailProblem`), tested. A list that would not fit in 24 KB is refused by the shape
itself, and `fitMail` is how every sender shortens one: the least pressing stay home, counted. Nothing sends a list
yet.

The page is at `/owed` (`app/src/app/owed.tsx`, `src/owed.ts`), because the Worker answers `/mail` on the same host.
It only shows: nothing on it sends a reply or changes a mail. Each matter is one line to do, its last day with what
follows in fixed words, and who waits since when, read as one stop by a screen reader; three show, the rest fold, the
unsure sit lower and never reach Home. Opening one says how to find the mail by its subject and sender; a button that
opens the mail waits behind one constant (`OPEN_MAIL` in `src/owed.ts`) until a link is proven to land in his mail
app. It never says nothing is waiting unless the mail was read in the last two hours and this device's copy is under
an hour old, both by the clock now: otherwise the title is the list's age and the reason is said. A matter he replied
to or archived still counts as waiting, and its line says so; one that is settled has left. Home has one row, naming
one sender; once this device has shown him the list, on the page itself, in front and not in doubt, the row is one
quiet line until a matter comes, goes or changes state, the number kept at home changes, or a last day is within three
days. Only what was drawn counts as shown: while the fold is closed, a matter in it keeps the row a card that names it,
unless it is one that stepped back. What was shown is kept under the device's id, through a reload and a list that
can't be shown, and goes when the device starts over, when home's signed list no longer names it, or when it names
another here. On a device that once opened a list, Home says quietly that it isn't here whenever it can't be shown:
not fetched, not opened, too old, or none on the site any more. On one that never opened a list, on one being added,
and on one that was removed, Home says nothing; the page says why. A site name in a line is plain text: the page makes no link
of it, and the page's head asks the phone to make none of a number, a date, an address or an email (`format-detection`
in `app/public/index.html`, on every page). The
device's copy is fetched, kept sealed and guarded against an older parcel by the same code as the calendar's
(`src/sealed-live.ts`).

**His open things** (`shared/life.ts`). Everything he or Cain carries goes up as a third sealed parcel, at `/life`, on
the same road and under the same rules, kept under `parcel:life`, with a purpose, a key label and a signature prefix of
its own. What always holds:

- Whoever runs the host sees no word of it and no number. Every list, full or empty, is padded to the same 192 KB (an
  upload is at most 288 KB). When uploads come still shows, as with the mail.
- Only the fields in `shared/life.ts` are sealed, at every level. A thing's own number in the record (`id`) and where each
  fact was read (`proof`) stay home. Its key `k` is made at home and says nothing.
- One bad thing never costs the list: `cleanLife` leaves it out and counts it in `more`, and tells the sender the field and
  the place, never the words. Nothing is cut short, since half a sum would be a wrong one. A field that is empty or null is
  one left out. A hidden character is never taken out to mend a line: the thing is left out. A bad duty is left out too, and
  isn't counted.
- A list from a newer home still opens on an older page: a thing in an area, or with a word, the page doesn't know yet is
  left out there and counted in `more`.
- A big thing may carry its track (`steps`): three to seven in order, those done, the one now, those later. A track that
  isn't sound, at home or by the page's own rules, is left out alone and its thing stays, marked `slim`. What a page left out of a thing it
  still has as it came (`asItCame`), to sign his taps over. Home takes `done`, `gone`, `step` and `take` only from a copy with its track (`ACT_WHOLE`); `later`, `back` and `pick`
  count also without. No act goes by a track's notes, so any counts from a copy that has none of them. A thing whose track isn't there says so (`slim`), whether the list was too long for it or it can't be read, and the page offers none of the four on it. The sender's log tells the two apart. Whose move the thing is, the step that is on says, unless the thing's next step is another one,
  still to do (`whoOf`): home sends it that way, and names one that says otherwise to whoever writes the list. When it is his and no
  next step is written, home sends that step's words as `next`, so he can say he did it, and it does so whoever has the move where the
  next step written is one already done. The record itself stays as it was.
  Its buttons are drawn under the step that is on, so what ends all of it always stands apart under "The whole thing", whoever has it, and no row says Done of it.
- Beside the list go his workouts (`Moves`), and of them only this: the day the training log was copied (`whole`), which the
  history shows; which one that log says is next (`next`), which his page says beside Start on the day of the copy alone, as
  the log's word; and for each session its day, which one from a fixed list, its minutes, and whether its main part was left
  unfinished.
- A list too long leaves the least pressing home (`fitLife`), in this order: his oldest workouts, his tracks' notes, what has
  ended, whole tracks, then the rest. Of his things that is what has ended first, then put away, then the farthest off, and
  those left out are counted. Before any of it goes, his money is left out whole. Home's log and Cain are told how many tracks
  stayed home.
- Text may hold money and days. A link, an email address or a hidden character is refused. A street address isn't
  something a check can tell from other words, so whoever writes a thing leaves it out.
- `shows` is the writer's mark for what may be seen while the page is locked: `all` says no amount of money is anywhere in
  the thing, `name` says none is in its name, and with no mark no word of it is to be seen. A duty has `all` or none. No
  code sets a mark or reads words to decide one. The record keeps a short hash of the words it was set over (`shows_of`, which
  stays home), and a mark over any other words is taken off before the list is sealed. One that plainly can't be true (over a cost or a currency sign) is dropped, never the thing,
  and named as a bad field is; that catches slips only, and a wrong mark shows an amount.

In the app `src/life-live.ts` (`useLife`) holds it, sealed at rest and dropped as the other two are. No page of the app may
be at `/life`: the Worker answers there.

At home (`cain/rootfs/opt/cain/link/life.ts`) Cain's App reads `state/life.json` in the record's copy every minute. The file is
this list without `made` (and `v` may be left out), each thing with its private `id` (a number or a word) and, if it likes, a `proof`; neither leaves the
house. `duties` and `more` may be left out. `k` is made from the `id` with a key that never leaves the Pi, so it stays the same
for an id and tells nothing of it. The list goes up when the file changes, and again after 55 minutes when it hasn't. `made` is when
the App read the file, not when the record was last brought up to date. A file that is missing or broken at two looks in a row
sends nothing: the site keeps the last list with its time, Cain is told why, and after 20 minutes an alarm says so. How it is sent, tried again and closed to
a removed device is the calendar's own code (`SealedSender` in `link/calendar.ts`).

**The house** (`shared/house.ts`). Each room's temperature and humidity, each heating and cooling unit and each plug that
measures go up as a fourth sealed parcel, at `/readings`, on the same road and under the same rules. The path isn't `/house`,
because the app has a page there. What always holds:

- Whoever runs the host sees no name and no number. Every parcel holds the same 192 KB (an upload is at most 288 KB). They
  come once each quarter hour, whether the house is heard from or not, so when they come shows only that Cain's App runs.
- Five kinds: `temp`, `humid`, `power`, `energy`, `unit`. A door, a lock, motion, who is home, a camera and a light have no
  kind. This file checks the kind's label and that the number fits it. It can't tell which device a number came from; the App's
  way in will check what Home Assistant has it down as. That way in isn't in the App yet, so nothing is sent.
- A gap is null, in the quarter hours (`qs`, two days) and in the days (`days`, five weeks of low, high and mean). `q0` and
  `d0` say where each starts. Longer histories stay at home.
- `silent` is set when a reading says nothing now, and `at` is its last real word. `silentAt` is the one a page asks: it also
  counts a house nobody has heard from for 30 minutes, on a page left open too. A unit's `val` is the temperature it is set to.
- One dead sensor in a live house goes silent by its own `at`: after 12 hours for temperature and humidity, 24 for a plug or
  a unit (`STALE_MS`). `at` moves with each report, the number changed or not, so that outlasts a sensor that only speaks
  when something changes. A parcel that shows an older one as now is refused, and so is a time later than its `made`.

**Outages** (`worker/src/outages.ts`). GET `/outages`, on the app hostname, for the owner only, says how many
times the home system was down in the last 30 days. The Worker counts it from what an outside watching
service, Healthchecks, recorded: nothing at home is asked, nothing is stored, and the snapshot carries
nothing of it. It answers `{"v":1,"state":"off"}`, `{"v":1,"state":"unknown"}` or
`{"v":1,"state":"counted","days":30,"count":3,"open":false}`, and no check, time or cause.

- **Off** while `COUNT_FROM` is blank or the Worker has no `OUTAGES_READ_KEY`.
- **What it reads:** the list of checks, then the stored changes of two: `app` (pinged while the App runs)
  and `parts` (pinged while the assistant answers). A good answer is kept in memory 5 minutes, an unknown one 1.
- **What counts:** down times of either check that overlap or sit under 10 minutes apart are one outage, and
  it counts when some stretch of it lasted 10 minutes without a break. So short stops close together never add
  up to one. The service doesn't tell a pause from a stop, so the number is of times nothing was heard from
  home for that long, whatever the reason: a planned stop of 10 minutes or more counts too.
- **Unknown, never a lower number**, when anything isn't exactly as expected. The Worker then logs
  `outages: not counted: <word>`: `setup` (a value missing in the file), `read` (no 200 within 5 seconds),
  `shape` (an answer it can't read), `key` (the key can write), `names` (a check missing, or two of one name),
  `settings` (another period or grace, a schedule, or pings ignored after a pause), `paused`, `new` (never
  pinged), `history` (the check was made again, a change is missing from its list, or it was already down when
  counting began: then set a later `COUNT_FROM`), `status` (its status and its changes disagree).
- **How far back it can see:** the service's API page says it stores every change of this month and the two full
  months before it, so an empty list is a check that stayed up. It stores a pause as going down and doesn't say
  which it was. The next ping ends a pause, so only one with no ping for 10 minutes can count.
- **Its settings** are in the file: for each check its exact `name`, `id`, `periodS` and `graceS` (`name`,
  the first 8 characters of `unique_key`, `timeout` and `grace` in the service's own list, `GET /api/v3/checks/` with the project's read-only key),
  and `COUNT_FROM`, a UTC time. The key reads one project, so both checks are in that project. Changing a
  value or a 10 minute rule once counting is on needs a new `COUNT_FROM`: `outages.test.ts` pins them together.

**The alerts route.** GET `/alerts` answers the owner `{"v":1,"key":<the public half, or null>,"on":false,
"last":[<ids the last alert was about>],"devices":<how many alerts are on for>,"had":<how many were on for the key before this one, while none is on for it>,"failed":<null, or the {"status","at"} of the last
send that failed>,"stopped":{<a device's name>:<when>}}`, a
status of 0 being no answer. POST `/alerts` `{"url":<push address>,"on":true|false,"name":<the device's>}` turns a device on
or off, and with no `on` says whether that address is on; `failed` is then its own. `{"opened":true}` says he opened the
last alert (the site doesn't send it), and `{"opened":[<ids>]}` that he had those questions on screen on the site. It has the reset's checks (exact `Origin`,
`X-Surface-Reset: alerts`), takes JSON up to 2 KB and only the four push services' own addresses. 503 with no
key, 507 with 10 devices already on.

**Which answers a data path on the app hostname: the Worker, not Pages.** Cloudflare's Workers docs
(Routes, as of December 2026) say a route takes precedence over a Custom Domain configured on the same
hostname ("Routes can fetch() Custom Domains and take precedence if configured on the same hostname"),
and that the most specific route pattern wins. They say nothing, in so many words, about a Pages
project's custom domain; this README does not claim more than that. So the live check confirms it on the
real hostname after every deploy: the owner's GET `/snapshot/digest`, through Access with his own token,
must come back as the Worker's JSON (`Cache-Control: private, no-store`), never as Pages' HTML (After a
deploy, below). If Pages ever answers there, the check fails and the deploy is rolled back.

**No silent ingest stop** (round 2 of pull request 109, item 4). `APP_ORIGIN` and `INGEST_HOSTNAME` are
written into the deploy file from the same two values as the routes, so the two can't disagree. The
Worker logs a loud line (`SURFACE ALARM: ...`, in Workers Logs and `wrangler tail`) whenever a request
isn't served because one of them is blank or unreadable, or because its host matches neither. The live
check reads both back through the API and fails if either is blank or names another hostname. The
exporter logs every push that isn't a 2xx with its status, and once 3 pushes in a row have failed (the
count is kept beside the key, `surface.push-failures.json`, across runs, and a stored push sets it back to
0) it prints one clear line: `upload: 3 pushes in a row have failed ...: nothing is reaching the surface`.

**Access is verified in the Worker too** (round 1 of pull request 109, item 2). On each hostname the Worker
checks the `Cf-Access-Jwt-Assertion` header itself against the team domain's signing keys (JWKS,
`<team domain>/cdn-cgi/access/certs`) and against **that hostname's own** Access application audience:
`APP_ACCESS_AUD` on the app hostname, `INGEST_ACCESS_AUD` on the ingest hostname. A request with no
assertion, or one issued for the other application (or any other), is 403 with nothing done. So the
exporter's service-token assertion is taken only on the ingest hostname and the owner's only on the app
hostname, even if an Access application were ever misconfigured or bypassed.

While a hostname setting is blank that hostname is not served (404, with the loud line above); while any
other Access setting is blank every route on a served hostname is 503 naming it. The exporter's target is a setting too,
`SURFACE_PUT_HOST` on the Pi, set to the ingest hostname. Tests cover a write on the app hostname, a read
on the ingest hostname, each method on each hostname, an unknown host, a `workers.dev` host and preview or
alias hosts, and a valid, wrong-audience and missing assertion on each hostname, in Bun and under workerd.

### Deploy by hand, from main

Round 1 of pull request 109, item 5: the exact commands. Always from **a clean checkout of the `main`
commit** being deployed, after its checks passed, and always with **wrangler 4.156.2**, the version pinned
in `surface/worker/workerd/bun.lock` (the one CI's bundle check runs; `surface/no-deploy.test.ts` fails CI
if this README names another). The Cloudflare token comes from the operator's own environment,
`CLOUDFLARE_API_TOKEN` with `CLOUDFLARE_ACCOUNT_ID`, never a file in the repository; it needs Workers
Scripts: Edit, Cloudflare Pages: Edit and Workers Routes: Edit on the zone.

**Order: the Worker first, then the app**, then the live check. (The Worker accepts the app's current
and new builds alike; an app deployed before its Worker could ask for something the old Worker lacks.)

**Snapshot version 6 with `pending` (Cain 0.28.0): the whole order, site first this once.** Deploy the site
(step 4) first, then regenerate the Worker's deploy file with `deploy-config.ts` (step 3) and deploy the Worker.
The new site reads version 5 as before and shows no set-up and no answer buttons (so it posts nothing to the
Worker) until a version 6 snapshot carries offers, and only the new Worker takes one. Cain 0.28.0 may be
installed before or after either (a Ship installs it as soon as it lands): until its link sees the Worker take
answers (the first 200 from `GET /answers` on the ingest host, kept as `/data/link/site-live`), its feed keeps
uploading version 5 and its link stays quiet on the Worker's 404. The Worker going live is what switches the
feed to version 6, so the site must already be the new one: an older site can't read version 6. Rolling the
Worker back once a version 6 is stored leaves the site on its last snapshot (version 5 is refused at that
revision).

1. A clean checkout of the `main` commit, in a new folder:

   ```sh
   git clone --branch main --single-branch https://github.com/hyndesyte/harness surface-deploy && cd surface-deploy
   git status --short                                         # nothing listed
   SHA="$(git rev-parse HEAD)" && echo "$SHA"                 # the main commit being deployed
   ```

2. The pinned wrangler, from the lockfile, and the app's packages:

   ```sh
   (cd surface/worker/workerd && bun install --frozen-lockfile --ignore-scripts)
   W="$PWD/surface/worker/workerd/node_modules/.bin/wrangler"
   "$W" --version                                             # must print 4.156.2
   (cd surface/app && bun install --frozen-lockfile --ignore-scripts)
   ```

3. **The Worker**: write its deploy file (the routes and the two hostname settings, from the same
   `SURFACE_APP_HOST` and `SURFACE_INGEST_HOST` the live check uses; it refuses, writing nothing, unless
   both are plain, different hostnames), then deploy that file (its secrets are already in place, below):

   ```sh
   SURFACE_APP_HOST=<app hostname> SURFACE_INGEST_HOST=<ingest hostname> bun surface/worker/deploy-config.ts
   "$W" deploy --config surface/worker/wrangler.deploy.toml
   ```

4. **The app**: build it (public values only: no secret goes into a web build), check it, then deploy it
   to the Pages project's production branch, `main`:

   ```sh
   (cd surface/app && EXPO_OFFLINE=1 EXPO_PUBLIC_SURFACE_TALK_URL=<talk link> \
     EXPO_PUBLIC_SURFACE_TRAIN_URL=<training app link, or empty for no buttons> \
     EXPO_PUBLIC_SURFACE_PUBLIC_KEY="$(bun ../check-keys.ts --line --require-active)" bunx expo export --platform web \
     && bun scripts/make-sw.mjs && echo "$SHA" > dist/build-id.txt && bun scripts/check-dist.mjs)
   "$W" pages deploy surface/app/dist --branch main --project-name surface --commit-hash "$SHA"
   ```

5. **The live check**, one line (its other settings exported beforehand: After a deploy, below):

   ```sh
   SURFACE_BUILD_ID="$SHA" bun surface/check-live.ts
   ```

6. **Reload every page of the site left open** in any browser the operator can reach. A page still on the build before
   reads an older snapshot version, and until it is reloaded it can take turns with the new one (version 8, above).

The Worker's secrets are set by the operator with `"$W" secret put <NAME> --config
surface/worker/wrangler.deploy.toml` (each value typed or piped in, never written to a file in the repository),
once at setup and again when one changes (The Worker's settings, below); the key list is piped from the
one file: `bun surface/check-keys.ts --line --require-active | "$W" secret put SNAPSHOT_PUBLIC_KEYS --config
surface/worker/wrangler.deploy.toml`. Never deploy with `--branch` other than `main`: any other branch makes a
preview deployment (Pages previews, below).

### After a deploy: the live check

`surface/check-live.ts` is read-only: it makes only GET requests, apart from three anonymous POSTs whose
body no route accepts (`/answers` and `/devices` on the app hostname, `/answers/ack` on the ingest hostname,
each of which must get Access's refusal with `no-store`), writes nothing, and never reads or sends the
exporter's credentials. Run it after every deploy:

```sh
# once per shell, from the operator's own records (none of these is a secret of the exporter's):
export SURFACE_APP_HOST=<app hostname> SURFACE_INGEST_HOST=<ingest hostname> \
  SURFACE_OWNER_EMAIL=... SURFACE_ACCESS_TEAM_DOMAIN=https://<team>.cloudflareaccess.com \
  SURFACE_APP_ACCESS_APP_ID=... SURFACE_INGEST_ACCESS_APP_ID=... SURFACE_EXPORTER_SERVICE_TOKEN_ID=... \
  SURFACE_WORKERS_SUBDOMAIN=... SURFACE_PAGES_PROJECT=surface SURFACE_CHECK_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=...
export SURFACE_OWNER_ACCESS_TOKEN="$(cloudflared access token -app=https://<app hostname>)"
# then, after each deploy, the one line:
SURFACE_BUILD_ID="$SHA" bun surface/check-live.ts
```

It prints one plain line per check:

1. the app hostname serves the expected build id (`/build-id.txt`, read through Access with the owner's
   own short-lived Access token, from `cloudflared access login https://<app hostname>`; it goes to that
   file, the digest and the outage count, nowhere else); and the owner's GET `/snapshot/digest` there is the
   Worker's answer (its JSON, `private, no-store`: the digest, or "no snapshot yet"), not Pages' and not
   the Worker's plain 404 for a hostname it doesn't serve (round 2 of pull request 109, items 2 and 4); and
   GET `/outages` there is one of the Worker's three answers (the line prints which); the Worker, not Pages, answers
   GET `/calendar`, GET `/mail`, GET `/life` and GET `/readings` there;
2. each data route on both hostnames (`/snapshot`, `/snapshot?x` and `/snapshot/digest` on the app
   hostname, `/snapshot` and `/snapshot/digest` on the ingest hostname), asked anonymously, is refused by
   Access and carries `Cache-Control` `no-store`; on the ingest hostname the refusal must be Access's own
   401 or 403: a 302 to a login page there is reported as wrong (round 1 of pull request 109, item 3: it
   means the ingest policy's action is Allow, not Service Auth);
3. the Worker's `workers.dev` host gives no Worker response; the `pages.dev` hosts (round 2 of pull
   request 109, item 1): the project's production `<project>.pages.dev`, its `main.<project>.pages.dev`
   alias and a preview alias (`check-live-preview.<project>.pages.dev`), asked anonymously, must each be
   refused by Access; the app served there is `pages.dev is open`, and any other answer, a 404 included,
   fails too; and the Worker's two hostname settings, read through the API, are set and name the two
   hostnames (item 4);
4. the account's Access applications, read through the Cloudflare API with a read-only token
   (`SURFACE_CHECK_API_TOKEN`: Access: Apps and Policies, Read, and Workers Scripts, Read, nothing else):
   exactly one application covers each hostname, the one named, on the whole hostname and never a path;
   the app hostname's has exactly one policy, Allow, with exactly one include, the owner's email; the
   ingest hostname's exactly one policy, Service Auth, with exactly one include, the exporter's service
   token (by its id); no exclude, no require and no other rule in either (round 2 of pull request 109,
   item 3: anything broader, an email domain, everyone, any valid service token, a second include or
   policy, fails).

Any failure exits 1, with a last line saying that Cloudflare's dashboard rollback restores the last good
deployment.

### One-time setup (the owner or Cain, once)

Done by hand in Cloudflare's dashboard, not by code, and nothing in GitHub.

1. **Two API tokens**, kept in the operator's own environment, never in the repository or GitHub. In
   Cloudflare, My Profile, API Tokens, custom tokens:
   - `surface deploy`: Account, Workers Scripts: Edit; Account, Cloudflare Pages: Edit; Zone, Workers
     Routes: Edit and Zone, Zone: Read (the app's zone only). It is `CLOUDFLARE_API_TOKEN` when deploying.
   - `surface check`: Account, Access: Apps and Policies: Read, and Account, Workers Scripts: Read
     (to read the Worker's two hostname settings back), nothing else. It is `SURFACE_CHECK_API_TOKEN`
     for the live check.
2. **The Pages project.** Workers and Pages, Create, Pages, Upload assets (Direct Upload, no Git
   connection): name it `surface`, with `main` as its production branch. Upload nothing: the first
   deploy does.
3. **The two hostnames.** In the project's Custom domains, add the app hostname (in a zone on the
   account). For the ingest hostname, add a proxied DNS record in the same zone (`AAAA <ingest
   hostname> 100::`, proxied): the Worker's route answers on it, nothing else does.
4. **The exporter's service token.** Zero Trust, Access, Service credentials: create `surface exporter`.
   Its Client ID and secret go to the Pi with the exporter (`SURFACE_ACCESS_CLIENT_ID`,
   `SURFACE_ACCESS_CLIENT_SECRET`), never anywhere else; its id is `SURFACE_EXPORTER_SERVICE_TOKEN_ID`
   for the live check, its Client ID the Worker's `PUBLISHER_CLIENT_ID`.
5. **The two Access applications**, Zero Trust, Access, Applications, each self-hosted on its whole
   hostname (no path), each with exactly one policy:
   - `surface`, on the app hostname: one policy, `owner`, action Allow, include Emails: the owner's
     address, nothing else (no exclude, no require). Sign-in by one-time PIN, session 30 days.
   - `surface ingest`, on the ingest hostname: one policy, `exporter`, action **Service Auth** (not Allow),
     include Service Token: `surface exporter`, nothing else. Service Auth is what lets the exporter
     through with its service token headers alone: with Allow, Access answers a request without a login
     session with a 302 to its sign-in page, and the exporter (which can't sign in) never reaches the
     Worker. The live check reports a 302 to a login page on the ingest hostname as wrong (round 1 of pull
     request 109, item 3).
   No other application on either hostname or any path under them. Note both applications' ids (for the
   live check) and their audience tags: the `surface` application's is the Worker's `APP_ACCESS_AUD`, the
   `surface ingest` application's its `INGEST_ACCESS_AUD`.
6. **The `pages.dev` hostnames, production and previews** (round 2 of pull request 109, item 1). The
   project's production `surface.pages.dev` hostname serves the same app as the app hostname, and every
   preview deployment gets a `*.surface.pages.dev` hostname of its own. Put the owner-only Access policy on
   both: in the Pages project, Settings, General, **Enable access policy**; that creates an Access
   application on `*.surface.pages.dev`. Edit it (Zero Trust, Access, Applications) so it covers
   `surface.pages.dev` **and** `*.surface.pages.dev`, with one policy, Allow, include Emails: the owner's
   address, nothing else. Not previews only: the production `pages.dev` hostname must be covered too.
   Never deploy a branch other than `main` anyway. The live check fails unless the production `pages.dev`
   hostname and a preview alias both answer with Access.
7. **The exporter's key.** Make the export key pair on the Pi (`--keygen`), keep the private key there
   only, and add its `surface.pub.entry` line to `surface/public-keys.txt` by a pull request (the deploy's
   key step refuses while the file holds no active key). Check with `bun run surface/export --key-match
   --key <dir>/surface.key --pub surface/public-keys.txt`.
8. **The first deploy** (Deploy by hand, above): `wrangler deploy` first, then every Worker setting
   with `wrangler secret put` (The Worker's settings, below), then `wrangler pages deploy`, then the live
   check. On the Pi, `SURFACE_PUT_HOST` is the ingest hostname and `SURFACE_PUBLISHER_TOKEN` the same
   long random value as the Worker's `PUBLISHER_TOKEN`.

Afterwards, the owner's own check: open the app hostname in a fresh browser profile, sign in by PIN, and
the app loads. Then the first upload (below).

### First upload, in order

1. **A synthetic snapshot first.** Upload the synthetic record (made-up rows only), so the Worker holds
   a synthetic snapshot, never a real one, until the owner has seen it draw. Run it with a copy of the
   key in a folder of its own (`<dir>/synthetic/surface.key`), so its record of the upload
   (`surface.last-upload.json`, beside the key) stays apart from the real ones. Its dry run prints the
   approval flags:
   `bun run surface/export --record <the synthetic record's checkout> --private-terms surface/export/fixtures/private-terms.txt --config surface/export/fixtures/exporter.json --key <dir>/synthetic/surface.key --dry-run --report <private file>`,
   then the same with `--put https://<ingest hostname>/snapshot --approved <file> --approve <digest>
   --first-upload` in place of `--dry-run --report <private file>`; note the snapshot id it prints. (An
   upload needs a revision, so the synthetic record is a git checkout with an upstream, like
   `export/fixtures/synthetic` copied into a repository of its own, with the config and terms files it
   uses committed too.) Then the owner opens the app and sees its rows.
2. **Dry run on the real record, read by the owner.** On the Pi, with the owner's private terms file
   and config:
   `bun run surface/export --record <record> --private-terms <file> --config <file> --key <dir>/surface.key --dry-run --report <private file outside any repository>`.
   The owner reads the snapshot it prints and the private report file, and adds terms, names, areas and
   allowed words until nothing on it should stay home and `--strict` passes, committing each change to
   the config and terms files; then deletes the report file. **Dry-run output, the report file above
   all, is never relayed anywhere**: no chat, no Discord, no record item, no pull request, no job
   report, no agent; it is read on the Pi only. Nothing real is uploaded until he says so.
3. **The first real `--put`**, with the real key folder:
   `bun run surface/export --record <record> --private-terms <file> --config <file> --key <dir>/surface.key --put https://<ingest hostname>/snapshot --approved <file> --approve <digest> --first-upload --replaces <the synthetic snapshot's id>`,
   with the flags the dry run he read printed, within 24 hours of its `made_at` (after that the approval
   has expired: dry run again). The store holds only the synthetic snapshot, which a first upload may
   replace only when named. It prints `200 stored <time> (snapshot <id>)`; then the owner opens the app.
4. Cain's App (0.21.0) runs the exporter unattended after each change to the open list, by the owner's
   decision of Dec 1 (cain/DOCS.md, The surface feed): a check, then a put of exactly the bytes checked.

**What protects what.** GET `/snapshot` is only on the app hostname, protected by its Access application
(only the owner's identity gets through) and by the Worker's own check of Access's assertion (the owner's
email, below); the exporter's service token can't pass that application, and the Worker refuses it there
too. The exporter reaches only the ingest hostname, where the Worker refuses every read of the snapshot;
it reads back only `GET /snapshot/digest`: the stored snapshot's digest, `seq`, `commit` and `key_id`, no
text. The public key gates PUT only: it proves an upload was signed by the exporter's private key, and
does nothing for who can read. The app's static files on the project's `pages.dev` hosts hold no data
(code and public settings only), and are behind Access as well (One-time setup, step 6); the data is only
on the Worker's route on the app hostname, behind Access.

### The Worker's settings

All from the Worker's settings; none is in the code. `STORE_NAME`, `APP_ORIGIN` and `INGEST_HOSTNAME`
are the plain variables, in the deploy file (the two hostnames written by `surface/worker/deploy-config.ts`
from the same values as the routes; round 2 of pull request 109, item 4); the operator sets every other
one with `wrangler secret put` (Deploy by hand, above), from his own records, never from a file in the
repository or GitHub.

- `SNAPSHOT_PUBLIC_KEYS`: the key list (The signature, Key lists): `<key id>:<raw
  base64>` entries, comma-separated, `:retired` after a key that may no longer sign (one active key,
  except during a rotation). Never typed or set in `wrangler.toml`: it is piped from
  `surface/public-keys.txt` (`bun surface/check-keys.ts --line --require-active | wrangler secret put
  SNAPSHOT_PUBLIC_KEYS`), whenever that file changes.
- `STORE_NAME` (variable, default `latest`): the store object's name; a new name starts an empty
  store (Recovering, below).
- `ACCESS_TEAM_DOMAIN`:
  `https://<team>.cloudflareaccess.com` (given without
  `https://`, or with `http://`, it is normalised to that form). The Worker fetches the team's
  signing keys from `<team domain>/cdn-cgi/access/certs` (cached ten minutes) and requires the
  assertion's issuer to be the full https form. A key id the fetched set lacks is remembered for a
  minute and refused with 403 without fetching again, so the key set is fetched at most once a
  minute for unknown keys.
- `APP_ACCESS_AUD`: the `surface` application's audience tag; the only audience taken on the app
  hostname (round 1 of pull request 109, item 2).
- `INGEST_ACCESS_AUD`: the `surface ingest` application's audience tag; the only audience taken on the
  ingest hostname.
- `OWNER_EMAIL`: the one identity whose assertion may GET `/snapshot` (the full body) and DELETE it, on
  the app hostname.
- `PUBLISHER_CLIENT_ID`: the exporter's service token Client ID; Access puts it in the assertion's
  `common_name`, and only that may PUT (by `common_name` only, never `sub`, and never beside an email), on
  the ingest hostname. It (with the publisher header) may also read `GET /snapshot/digest` there, and
  never GET `/snapshot`. The Worker compares the `common_name` in constant time, and refuses with 403 when
  it is not a non-empty string.
- `PUBLISHER_TOKEN`: the current exporter secret, the value `--put` sends in `X-Surface-Publisher` (the
  exporter's `SURFACE_PUBLISHER_TOKEN`). Always accepted.
- `PUBLISHER_TOKEN_PREVIOUS` (optional) and `EXPORTER_ROTATION`: rotation without an outage (round 1 of
  pull request 109, item 4). `EXPORTER_ROTATION` is the record of when the previous exporter secret stops
  being accepted, or `none`. Its end time is set once (pull request 109's follow-up, item 1): the record
  is written by `bun surface/worker/rotation.ts <end>`, which refuses an end more than 31 days from that
  moment (or in the past, or malformed) and prints `<written at>/<end>`, two UTC times
  (`2026-12-01T12:00:00.000Z/2026-12-08T12:00:00.000Z`), to pipe straight into `wrangler secret put
  EXPORTER_ROTATION`. Never type the record by hand. The Worker always accepts the current secret, and
  the previous one only until the record's end; the end is judged against the record's own write time,
  never against the time of a request, so a record whose end was ever more than 31 days after its write
  is refused for good and a retired secret can't come back as the clock moves on. A record that is
  missing, `none`, unreadable, dated more than 5 minutes ahead of the Worker's clock, or a bare end time
  (the earlier form) means there is no previous secret: the previous one is refused and the current one
  still publishes; nothing ever refuses the current secret. (The Access service token's own client secret
  rotates in Cloudflare, which keeps the previous client secret working until the end it was given; the
  Worker doesn't see which one was used.) Rotation, step by step: put the new value as
  `PUBLISHER_TOKEN`, the old one as `PUBLISHER_TOKEN_PREVIOUS` and the record as `EXPORTER_ROTATION`
  (`bun surface/worker/rotation.ts 2026-12-08T12:00:00Z | wrangler secret put EXPORTER_ROTATION`; all
  with `wrangler secret put`); switch the Pi's `SURFACE_PUBLISHER_TOKEN` to the new value; after
  the end time, `wrangler secret delete PUBLISHER_TOKEN_PREVIOUS` and put `none`.
- `OUTAGES_READ_KEY` (optional): the outside watching service's **read-only** API key, for GET `/outages`
  (Outages, above). Without it the answer is `off`.
- `PUSH_KEY` (optional): the key alerts are signed with, made and piped in by `worker/push-key.ts` (Alerts,
  above). Without it nothing is noted or sent, and the site says alerts aren't set up.
- `REMIND_HOLD` (variable, in `wrangler.toml`, blank): `on` keeps the whole list of reminder minutes at Cloudflare
  (Reminders: the Worker's part, above). Anything else keeps no list.
- `APP_ORIGIN` (variable, in the deploy file): `https://<app hostname>`: the hostname the owner's routes
  are taken on, and the one Origin the owner's reset is taken from.
- `INGEST_HOSTNAME` (variable, in the deploy file): `<ingest hostname>`, lower case: the hostname the
  exporter's routes are taken on. Never put either with `wrangler secret put`: a secret can't be read
  back, so the live check would fail.


What it checks. **The identity rules (round 2, fix 7)**, every one read from the verified assertion
(`Cf-Access-Jwt-Assertion`, checked against the team's certs: its signature, `aud` equal to the
audience of this hostname's own application, `iss` and `exp`), never from a request header such as
`Cf-Access-Authenticated-User-Email`, all in one table (`routeAllows`, review round 1 of pull request
101, item 2): a data route takes only the owner, the assertion's email equal to the owner's address, and
refuses an assertion with no email (a service token's, whatever its `common_name`) or with a
`common_name`; the exporter's publish route, PUT `/snapshot`, takes only the exporter's service token by
its `common_name` (no email) with the publisher header, and its read-back, GET `/snapshot/digest`, the
owner (app hostname) or the exporter (ingest hostname) the same way; the reset also needs the exact
`Origin` and its own header; and each hostname takes only its own routes (Access: two hostnames, above).
No `Access-Control-Allow-*` header is ever sent and OPTIONS answers 405, so another site's page
can neither make a non-simple request nor read an answer; a cross-site simple request (a form POST) is
405. Tests cover a forged email header, a service token's assertion on GET and on DELETE, and a
cross-site simple request.


- **GET** needs a valid `Cf-Access-Jwt-Assertion`: signed by one of the team's keys (RS256; eighth
  round: the key is imported only when its JWK says `kty` RSA and `alg` RS256, else 403),
  for that audience, from that issuer, not expired and not before its start (each with 60 seconds
  of leeway for clock skew), and the owner's email: nobody else, the exporter's service token
  included (review round 1 of the ninth round), gets the full body; they get 403 with nothing of it.
  Anything else, a header or payload that isn't a JSON object included, is 403. Tests refuse a wrong
  `aud`, a wrong `iss`, an expired token and an unknown `kid` by name, on GET and PUT, in Bun and under
  workerd.
- **GET `/snapshot/digest`** (the exporter's read-back after an unresolved upload) needs the same
  assertion check and either the owner's email or the two checks a PUT needs: the exporter's client
  id read from the verified assertion (never from a request header such as `CF-Access-Client-Id`)
  and the right `X-Surface-Publisher` value. It returns only `{digest, seq, commit, key_id}`: the
  stored snapshot's SHA-256 identity, its revision (`null` without one) and its key id, never any
  text or other field; 404 when nothing is stored. Any other method is 405.
- **PUT** needs the same assertion check with the exporter's client id (`common_name` only), the right
  `X-Surface-Publisher` value, a body of at most 512 KiB counted in bytes (else 413), exactly the
  signed fields and `sig` with version 4 (or 3, from before the plain lines), each item and theme, or each thread, with exactly its
  version's fields, the app and the purpose, a signature that verifies under the
  listed entry its signed `key_id` names, that entry not retired (else 403, one message for both since
  the eighth round, so the answer doesn't say which keys still count), a `made_at` no more than 5 minutes ahead of the Worker's clock and no more than 24
  hours behind it (else 400, saying which), and the store's order (above; else 409), that last check
  and the write being one atomic step in the Durable Object. It stores the signed snapshot and the
  time it received it, and every answer names the snapshot identity it holds (`id`): 200 `{stored,
  id, received_at}` (with `replaced_retired` when it cleared a retired key's snapshot), 200 `{stored,
  id, received_at, already: true}` for the same snapshot again, 409 `{error, id, made_at}`.
- **DELETE `/snapshot`** (tenth round, follow-up 1: the owner's reset) needs the same assertion
  check and the owner's email (the exporter's credentials are refused), an `Origin` header that is
  exactly `APP_ORIGIN` (`https://<app hostname>`; blank, the app hostname is not served), and `X-Surface-Reset` naming the held snapshot's identity. Under
  the store's lock the held snapshot is removed only when it is that one: another is 409 naming the
  one held (a reset never clears a newer snapshot that landed meanwhile), nothing held is 404, and a
  stored value that doesn't parse is cleared by naming it as 64 zeros. It is the way out of a forged
  high sequence or a far-ahead `made_at` from a key still active, without a deploy.
- **The same revision** (follow-up 1): a snapshot at the held one's seq and commit with other bytes
  is 409, naming whether the policy digest differs (another export policy) or not (only the approved
  time), with one exception: the held snapshot's key is no longer active and the new one's is
  (`replaced_retired`). The store itself refuses a candidate whose own key isn't active.
- A Worker with any Access setting blank refuses every request on a served hostname with 503, naming
  the blank setting (a blank hostname setting leaves that hostname unserved: 404, and a `SURFACE ALARM`
  line in the Worker's logs). One whose key list doesn't parse or holds no active key is unhealthy: every route answers
  503 saying so (tenth round, follow-up 5). A store read or write that
  fails, a stored value that doesn't parse, or signing keys that can't be read return 503, never
  cached. Every response, data or refusal, is `Cache-Control: private, no-store`, set in one wrapper
  (`noStore`, review round 1 of pull request 101, item 7) on every answer whatever its status or method
  (304, 401 and HEAD included, any other value replaced, a throw answered 503), and nowhere else; tested
  for 200, 304, 401, 403 and HEAD, and under workerd.

It holds no GitHub token and no record access, and has no way into the home network.

### Recovering a wedged store

If GET or PUT returns 503 saying the stored snapshot is unreadable, empty the store. (A snapshot
from a stolen key, dated or numbered far ahead, needs no new store: retire that key, above. One from
the exporter's own key with a wrong revision or clock is cleared the same way, by rotating the key,
or by emptying the store.) Two ways, both the owner's:

- **The owner's reset** (tenth round): DELETE `/snapshot` from his own signed-in session, with
  `X-Surface-Reset` naming the held snapshot's identity (the digest route gives it; 64 zeros for a
  value that doesn't parse) and his own origin. Nothing is deployed.
- **A new store:** set the Worker variable `STORE_NAME` to a new name (`latest-2`, then `latest-3`,
  ...) in `wrangler.toml` by a pull request, then deploy the Worker from `main` (Deploy by hand, above)
  and run the live check. The old object is simply no longer read.

The next PUT stores a fresh snapshot; until then GET answers 404 and the app says no snapshot
could be read.

### Runbook (eighth round)

No new routes: each of these uses the key lists, the deploys and the exporter as they are (the tenth
round's owner reset is one more way out, Recovering above).

**Key compromise** (the exporter's private key, or the machine that holds it, may be in other hands):

1. Make a new key pair on a clean machine: `bun run surface/export --keygen <new dir>`,
   and copy `surface.last-upload.json` beside it (it holds no secret).
2. Retire the old key in the key list (ninth round: one file, `surface/public-keys.txt`, which the
   Worker's `SNAPSHOT_PUBLIC_KEYS` and the app's `EXPO_PUBLIC_SURFACE_PUBLIC_KEY` both come from):
   change the old entry to `<old id>:<old key>:retired` and add the new entry, by a pull request. Check
   with `--key-match --key <new dir>/surface.key --pub surface/public-keys.txt` (exit 0).
3. Put the new list as the Worker's `SNAPSHOT_PUBLIC_KEYS` and redeploy Pages from `main` (Deploy by
   hand, above), so both
   refuse the old key: the Worker answers its uploads 403, the app refuses its snapshots.
4. Publish a replacement snapshot with the new key: a dry run with `--key <new dir>/surface.key
   --report <private file>`, read it, then `--put` with its approval. The Worker replaces whatever the old key wrote, however far
   ahead it is dated or numbered (`replaced_retired`).
5. If the upload credentials may be out too, rotate them as well: a new Access service token
   (`SURFACE_ACCESS_CLIENT_ID` and `SURFACE_ACCESS_CLIENT_SECRET` on the Pi, the `exporter` policy
   naming it, and the Worker's `PUBLISHER_CLIENT_ID`) and a new publisher value (`SURFACE_PUBLISHER_TOKEN`
   on the Pi, the Worker's `PUBLISHER_TOKEN`), each put with `wrangler secret put`. After a compromise
   the old publisher value must stop at once: put `EXPORTER_ROTATION` `none` and delete
   `PUBLISHER_TOKEN_PREVIOUS`, so no previous value is accepted (an ordinary rotation keeps it for a
   window instead: The Worker's settings, above).

**Replay of a captured snapshot into an emptied store.** A signed snapshot is not secret (the owner's
GET returns it), and it still verifies after the store is emptied (a new `STORE_NAME`), so whoever
holds one could try to put it back. Two things bound that. A PUT needs both upload credentials: the
Access service token, checked by Access before the Worker sees anything, and the publisher header,
checked by the Worker, plus the exporter's client id in Access's assertion; a captured snapshot alone
carries neither. And the Worker refuses a `made_at` more than 24 hours old, so even with the
credentials a replay works only within a day of the export. After emptying a store, upload a fresh
snapshot at once: the store then holds a newer revision, and any older one is 409.

Ninth round: the workerd suite rehearses both runbooks step by step against the real runtime and
Durable Object: the stolen key's far-ahead snapshot, the one list with the old entry retired and the
new added, the redeploy (the old key's upload 403, the app's check calling its snapshot retired), and
the replacement (`replaced_retired`); and a captured snapshot replayed into an emptied store without
credentials (403), as a day-old capture (400), and after a fresh upload (409).

**An unreadable stored snapshot** (GET or PUT answers 503 "the stored snapshot is unreadable"): reset
the store as in Recovering a wedged store above: the owner's reset naming 64 zeros, or `STORE_NAME` set
to a new name in `wrangler.toml` and the Worker deployed from `main`. Wrangler has no command that clears one Durable Object's storage in place; the new
name is the reset (the old object is never read again). Deleting every object of the class is a
migration (`deleted_classes`) and is not needed here. The next valid upload fills the new store; until
then GET answers 404.
