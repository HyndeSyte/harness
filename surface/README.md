# Surface

The owner's own app. Piece one is **In motion**: every open thread with its outcome, who has
it, the step it is on, what it waits for, and when it last moved. Nothing on it is written by
an agent at display time: agents write typed data in the record, the exporter copies it into a
signed snapshot, and only code draws it.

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
SURFACE_PUT_HOST=<app hostname> \
SURFACE_ACCESS_CLIENT_ID=... SURFACE_ACCESS_CLIENT_SECRET=... SURFACE_PUBLISHER_TOKEN=... \
bun run surface/export --record <record checkout> --private-terms <terms file> \
  --config <exporter config> --key <dir>/surface.key --put https://<app hostname>/snapshot \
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
for those bytes on stderr (with `--key`; without it, a line saying there is no digest), and on stderr counts only: threads, rows left out and skipped, the
threads per area (`surface 2, garden 1, other 5`: the config's `areas` list is the primary control
on what an area may be), and how many capitalised words were replaced and how many lower-case or
uncased words aren't in the word list, and (eighth round) the run-time gate's verdict, checked without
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

What it keeps: per snapshot, `app` and `purpose` (fixed: `harness-surface` and `in-motion-snapshot`),
`key_id` (the signing key's id) and `revision` (the record's commit, see The signature, or null); per
open row: `id`, `title` (the Item's first sentence, at most 140 code points),
`area` (the project folder the Item names, as in `projects/surface`, when it passes the privacy
checks below and is on the config's `areas` list, else `other`; the name exported is the list's own
entry, never the record's text), `who` (one fixed word: `you`,
`the assistant`, `a build job`, `a laptop session`, `at his PC`, or `someone` for any other person;
never the Who cell itself),
`step` (the Next step's first sentence, at most 200 code points), `waits_for` (or null),
`outcome` (Done when), `last_moved` (the newest of Since, the item's notes and its hold, as an
ISO time) and `state` (`running` while a job holds it, `waiting on you` when Who is the owner or
Waits for names the owner, `at his PC`, else `moving`). Cuts count whole characters: grapheme
clusters where `Intl.Segmenter` exists (Bun has it), so a joiner sequence like a family emoji, a
flag or a letter with its accent is never split; code points elsewhere, so a surrogate pair never
is.

### Privacy: it fails closed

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
  is left out whole and counted, with a warning naming its path and row (so `--strict`, and `--put`,
  fail on it). The chunked matcher is gone (seventh round): with every cell capped there is nothing to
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
  `--strict` makes any of them an error, and nothing is written.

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

### The signature

Ed25519 over the canonical JSON (sorted keys, no whitespace, UTF-8 by the standard `TextEncoder`) of
`{version, app, purpose, key_id, made_at, revision, threads, excluded_rows, skipped_rows}`, in base64
as `sig`. Everything but `sig` is signed:

- `version` is 2, the only version the app and the Worker accept: version 1 (no app, purpose or key
  id in its signed bytes) is refused, and a test replays a validly signed version 1 blob to each. The
  version goes up with every change to the signed fields, a thread's fields or a revision's fields: a
  test pins each version to its schema's fingerprint. Version 2 was never deployed, so the seventh
  round settled its fields (key_id and revision joined) in place, with its fingerprint re-pinned; the
  tenth round added the revision's policy digest the same way.
- `app` (`harness-surface`) and `purpose` (`in-motion-snapshot`) are fixed identifiers, so a later
  command envelope can carry its own purpose under its own key and neither signature can be replayed
  as the other.
- `key_id` is the first 16 hex digits of the SHA-256 of the raw 32-byte public key. Being signed, it
  can't be moved under another listed key's id.
- `revision` is the record's commit when the exporter knows it for certain: `{seq, commit, policy}`,
  `commit` the full hash, `seq` the commit's count of ancestors, itself included (`git rev-list
  --count`), which only grows along a branch, and (tenth round) `policy` the policy digest (An upload
  needs a revision, above). Ninth round: the commit is resolved once (`git rev-parse HEAD`), its
  `seq` is counted from that hash, and the files the snapshot is made from (`state/PENDING.md`, the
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
secrets workflow (`surface-secrets.yml`) puts it as the Worker's `SNAPSHOT_PUBLIC_KEYS` (one of its secrets; the
push-to-main deploy leaves it as it is, so a change to the file reaches the Worker only when the secrets
workflow is run); `wrangler.toml` sets no
list of its own and no repository variable holds one. CI's key list check (`surface/check-keys.ts`, in
`surface-bun`) fails when the file isn't a key list, when `wrangler.toml` sets the variable, or when the
workflows stop wiring both from the file; both workflows refuse to run while the file holds no active
key. A rotation or a retirement is a pull request changing that one file. Each runtime checks every
entry's id against its key; a list with a malformed entry, a wrong id or an id listed twice is no list
(the Worker refuses every upload with 500, the app every snapshot). A snapshot verifies under the
entry its signed `key_id` names; a retired key's snapshot is refused by both (eighth round: the Worker
answers it with the same 403 message as a bad signature, "signature does not verify under an active
key ...", so its answer doesn't say which keys still count). `--verify` and `--key-match` take a key list, or one key raw or PEM. The canonical
form is one module, `shared/canonical.ts`, imported by the exporter, the Worker and the app (the app's
`metro.config.js` watches `shared/`).

## The app, locally

```sh
bun run surface/dev.ts          # a dev key in surface/.dev, the fixture record exported to
                                # app/public/snapshot.json, its path and the public key in
                                # app/.env.local
cd surface/app
bun install
bun run web                     # opens In motion in the browser
```

`bun run surface/dev.ts --record <record checkout> --private-terms <file> --config <file>` shows a
real record instead of the fixtures.

Its settings, all from `EXPO_PUBLIC_` variables (see `app/src/config.ts`):

- `EXPO_PUBLIC_SURFACE_SNAPSHOT_URL`: where the snapshot is read. Default `/latest`, the Worker's
  owner route on the app's own hostname (never `/snapshot` or anything under it: Deploy). Dev sets
  `/snapshot.json`.
- `EXPO_PUBLIC_SURFACE_PUBLIC_KEY`: the key list (The signature, Key lists): the exporter's entry,
  and during a rotation the new one beside it, the old marked `:retired` after. Without it nothing verifies, and the app shows one line saying so and nothing else.
- `EXPO_PUBLIC_SURFACE_TALK_URL`: the Discord DM link behind "Talk to Cain". A placeholder until set.

What it shows when the read fails, each as one line: an opaque redirect, a 3xx, a 401 or a
redirect flag (an expired Access session) is "Sign in again", whose control reloads the whole page
so Access can sign the owner in; a fetch that throws with no HTTP answer (offline, DNS, a timeout)
is "Offline." with a Retry control that fetches again; a 403 from the Worker itself (its JSON
message) is "This account is not allowed to read the snapshot.", with no reload; any other failure
is "No snapshot could be read". A snapshot dated ahead of the device's
clock says so, never a negative age. A who or state the app doesn't know is a plain "other"
label, never dropped.

## Tests

```sh
bun test surface/export surface/worker surface/app/scripts surface/smoke.test.ts
bun surface/worker/check-wrangler.ts
bun surface/check-casts.ts
cd surface/worker/workerd && bun install --frozen-lockfile --ignore-scripts && bun test ./suite.workerd.ts
cd surface/app && bun run test && bun run typecheck
```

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

**The Worker under workerd** (`worker/workerd/suite.workerd.ts`): the Worker bundled as one module
by wrangler itself (`wrangler deploy --dry-run`, the version the deploy job runs, pinned in the suite's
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
differs or the read fails); the publisher's credentials refused on the owner's GET (now `/latest`), the digest route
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
publish route only the exporter's token by `common_name`; `/latest` and `/snapshot/digest` with and
without a query string, every other path under the routes 404; and `Cache-Control: private, no-store` on
every Worker answer, in one wrapper.

**Rotation without an outage** (round 1 of pull request 106, fix 2; `worker/worker.test.ts` and the
workerd suite): the current publisher value is accepted under every record; the previous one only while
the rotation record's window is open. Idle (previous refused), overlap (both accepted), after the window
(previous refused), a missing record and an unreadable one (previous refused, the current never a 503),
a window too far ahead (unreadable), and the owner's routes untouched by the record.

**The owner's data only on the owner's path** (round 2 of pull request 106, item 5;
`worker/worker.test.ts`, the workerd suite and `app/__tests__/config.test.ts`): the owner's reads and
reset are on `/latest`; every method under `/snapshot` (the path, a query, a trailing slash, `/digest`,
`/attach` and other paths below it), asked as the owner, as the exporter or with nothing, gets none of the
snapshot's body and never resets; GET `/snapshot` is 405 (allow PUT); the digest is the exporter's alone;
the app reads `/latest`. The exporter's own token with a missing or wrong publisher value gets the
Worker's own 401.

**The smoke test's decisions** (`smoke.test.ts`, round 2 of pull request 106, items 4 and 6), against a
made-up Cloudflare: each check passing, and each failing by name: an owner route, an exporter route, PUT
`/snapshot` with a made-up service token or another path on the custom domain answered by the Worker or
served without Access; another team's sign-in; the exporter's real token with a wrong publisher value not
getting the Worker's own 401 (stopped by Access, a 503 from the Worker, another 401); the build id read
with the deploy check's token on the custom domain's `/build-id.txt` and nowhere else, another build id
there, or `pages.dev` served without Access; `workers.dev` answering as the Worker or not at all; the
Access inventory (a wildcard or broader application over the hostname, a wildcard path or any other path
on it, a bypass, everyone, any valid service token, a group, another email or rule, an exclude or
require, a deny, a token beyond its one place, a stranger's token, an application on two places, a place
left uncovered, a reusable policy read in full that adds someone, an unreadable reusable policy, an owner
session over 24 hours on the application or the policy, the Worker's `ACCESS_AUD` other than exactly the
host's and `/snapshot`'s audiences); a service token's client id other than the configured one; and the
retries (a late success passes, a check still failing after two minutes fails).

**The deploy's decisions** (`release.test.ts`, round 2 of pull request 106, items 1 to 3), against a
made-up wrangler that does what the pinned wrangler's source says each command does: the live ids and
secret names recorded first, and the deploy stopping, changing nothing, when no Worker exists yet; the
failure line (why, both ids, the dashboard steps; a first deploy and a failure before the record each
said); no rollback anywhere in `release.ts` or either workflow; the code deploy exactly `wrangler deploy`
with the two routes and no secrets file, read back as a new live version of this build with the same
secret names, and stopping by name when it fails, isn't live or changed the names; the deploy job handing
no Worker secret to any step; the secrets workflow's upload, each extra removed with `wrangler versions
secret delete` on the newest version, the exact version compared and deployed once by its id, the first
deploy with `--secrets-file`, and a failed upload or delete, another upload meanwhile or a missing secret
stopping with nothing live changed; the switch exactly `true`; the environment's branch rule read back
(missing, unreadable, not limited, or a rule other than the branch `main`); and both workflows running
the gate.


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
`bundledNativeModules.json`, the app's tests and typecheck, the web build, its build id, and the dist
checks: no inline script in any `.html` file, `dist/_headers` present with its Content-Security-Policy,
parsed directive by directive, `script-src 'self'` alone, `connect-src 'self'`, and `frame-ancestors`,
`form-action`, `base-uri` and `object-src` each `'none'`, and no snapshot anywhere under `dist`). **The
CI artifact is synthetic only:** it is the app's code and its public settings (the key list and the
talk link), built from the repository with no record data. On `main` the deploy job (Deploy, below)
needs all three.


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

Cloudflare's own tool deploys the surface: `wrangler` (pinned, 4.156.2, from `worker/workerd`'s
lockfile), run by GitHub Actions and ordered and read back by `surface/release.ts`. There is no uploader
of our own, and no recovery machinery (round 2 of pull request 106): a failed deploy stops and prints one
line with why, what was live before it, and the dashboard steps to roll back by hand. Two workflows, both
in the GitHub environment `surface-production`:

- **`surface.yml`, job `surface-deploy`**: on every push to `main`. It deploys the Worker's **code only**
  and the app's checked build. It never touches the Worker's secrets.
- **`surface-secrets.yml`**: run by hand (Actions, surface-secrets, Run workflow, on `main`). The only
  place the Worker's secrets are set or rotated.

**The gate.** `main` is locked so that only the owner's Ship tap lands a change in it, so a push to `main`
is already his approval: no reviewer rule is added to the environment. Both workflows run `release.ts
gate` first: the repository variable `SURFACE_DEPLOY` must be exactly `true` (the deploy job's own `if`
compares without regard to case, so the gate checks the exact text), and the `surface-production`
environment, read back through GitHub's API, must exist, deploy from selected branches only, with one
rule: the branch `main`. Otherwise the run stops there.

The Worker runs as two routes on the app's own Pages hostname, so the app reads its snapshot from its
own origin: `connect-src 'self'` holds and there is no CORS. The two places (round 2 of pull request 106,
item 5):

- **`/latest`, the owner's**: GET reads the latest snapshot, DELETE is the owner's reset. It sits under
  the `surface` Access application (the whole host, the owner only).
- **`/snapshot` and below, the exporter's**: PUT `/snapshot` stores a snapshot, GET `/snapshot/digest` is
  its digest-only read-back. It sits under the `surface snapshot` Access application, which lets the
  exporter's service token in and covers every method on `/snapshot` and everything below it. So the
  owner's reads never use `/snapshot` or anything under it: the Worker serves the owner's data only on
  `/latest` (GET `/snapshot` is 405 for anyone, the digest is the exporter's alone), tested in Bun and
  under workerd.

Cloudflare attaches Worker routes only to a hostname in a zone on the account, so the Pages project is
given a custom domain in such a zone and that hostname carries the routes (`<hostname>/latest*` and
`<hostname>/snapshot*`, given on wrangler's command line). The Worker has no `workers.dev` host and no
preview URLs (`wrangler.toml`, checked in CI and by the smoke test).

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

**The jobs.** On a pull request and on every push to `main`:

- **The checks, with no Cloudflare token** (`surface-bun`, `surface-workerd`, `surface-app`). Each
  package installs from its own lockfile (`--frozen-lockfile`). They run the tests (Tests, below), the
  Worker bundle check (`wrangler deploy --dry-run`, the wrangler pinned in `worker/workerd`'s lockfile,
  no account), and the app's web build (`expo export --platform web`, from `app/bun.lock`). The build
  writes its build id (`<commit>.<run id>`) into the web output as `build-id.txt`, the dist checks run
  on it, and the checked `dist` is kept as the run's artifact (`surface-web-dist`).
- **`surface-deploy`**, only on a push to `main` once `SURFACE_DEPLOY` is `true`, after the three checks
  passed on that commit. In order:
  1. **The gate** (above).
  2. It downloads the checked `dist` (its build id must be this run's) and checks every setting it uses
     is there (none printed). The Worker's own secrets are not among them.
  3. **Record what is live**, before anything changes: the Worker's live version id (`wrangler
     deployments status`, one version at 100%) with its secret names (`wrangler versions view`), and the
     Pages project's live production deployment id (its canonical deployment, from the Pages API). If no
     Worker exists yet it stops here, changing nothing: the secrets workflow creates it (One-time setup).
  4. **The Worker's code only**: `wrangler deploy --route <hostname>/latest* --route
     <hostname>/snapshot* --tag <build id>`, with no secrets file. The pinned wrangler keeps every secret
     binding on a deploy (its source: "Never delete secret bindings when deploying. Inherit unchanged
     secrets from the previous Worker Version"), so the secrets stay exactly as they were, and a hand
     rollback to the recorded version stays allowed. Read back: a new version is live, tagged with this
     build, holding the same secret names as before.
  5. `wrangler pages deploy` of the downloaded `dist` to the Pages project `surface`, branch `main` (its
     production branch).
  6. **The smoke test** (`surface/smoke.ts`), each request check retried every 10 seconds for up to two
     minutes while the deploy propagates:
     - **Access inventory**, read through the API with the Access read token. On the custom hostname
       there must be exactly four applications, one place each: the whole host (the owner's email only),
       `<hostname>/snapshot` (the exporter's service token; the owner too if wanted),
       `<hostname>/build-id.txt` (the deploy check's service token; the owner too if wanted), and
       `surface.pages.dev` with `*.surface.pages.dev` (the owner only). It fails on a wildcard or broader
       application over the hostname (`*.example.com`, `*`, a wildcard path, or any other path, any of
       which could take precedence), a bypass, everyone, any valid service token, a group, another email
       or rule, an exclude or require, a token beyond its one place, a reusable policy that adds anyone
       beyond the owner's email or the two service tokens (each reusable policy is read in full from the
       account's reusable policies), and an owner session over 24 hours (on the application or the
       owner's policy). The Worker's `ACCESS_AUD` must be exactly the audiences of the whole-host and
       `/snapshot` applications. Each service token's client id is checked against the configured one.
     - **Refusals**: without credentials, the custom domain's root, `/build-id.txt`, `/index.html`,
       `/snapshotx`, `/latestx` and every Worker route (`GET` and `DELETE /latest`, `/latest?x`, `GET` and
       `PUT /snapshot`, `GET /snapshot/digest`, `POST /snapshot/attach`) get Access's answer (its sign-in
       redirect to the team's login host, or a refusal Access served itself), never the Worker's; so does
       `PUT /snapshot` with a made-up service token.
     - **The exporter's path, proven**: `PUT /snapshot` with the real exporter service token and a
       deliberately wrong publisher value must reach the Worker and get the Worker's own 401 ("the
       publisher header is missing or wrong"): Access let it through, the Worker checked the value, and
       its settings are there.
     - **The custom domain's build, proven**: `https://<hostname>/build-id.txt` read with the deploy check's
       service token is this run's build id. `pages.dev` without credentials gets Access's answer.
     - The Worker's `workers.dev` host answers, but never as the Worker.
     The owner's own sign-in is not something a job can check: it stays a manual check after the first
     deploy (below).
  7. **On any failure**: the job stops, and one line names why, both recorded ids and the dashboard steps:
     `Surface deploy failed: <why>. Before this run: Worker version <id>, Pages deployment <id>. To roll
     back by hand in Cloudflare's dashboard (only what this run changed): Workers: Workers & Pages,
     surface-snapshot, Deployments, roll back to version <id>; Pages: Workers & Pages, surface,
     Deployments, production deployment <id>, Rollback.` Nothing is rolled back automatically. A failure
     before the record says nothing was changed. The first deploy has nothing to roll back to, and the
     line says so.

**`surface-secrets.yml`** (run by hand, on `main`), in order: the gate; the settings; record what is live
(as above, a missing Worker allowed); then `release.ts secrets`, with the settings (The Worker's settings,
below) in one file (mode 600, removed whatever happens, never printed):

1. **One new version carrying the full expected secret set**: `wrangler versions upload --secrets-file
   <file> --tag secrets-<run>`, the code from `main`, not deployed. Its secret names are read back: a
   missing one stops the run.
2. **Extras removed**: an upload keeps every secret the newest version had, so an old setting (or
   `PUBLISHER_TOKEN_PREVIOUS` after a rotation) is still there. Each is removed with `wrangler versions
   secret delete <name> --tag secrets-<run>.d<n>`, which makes a new version from the account's newest
   one (`/versions/latest`, not the deployed one), not deployed. After each, the newest versions must be
   exactly this run's, in order, so nothing else came in between and each delete built on this run's
   upload.
3. **The exact version compared**: the newest of those, by id; its secret names must be exactly the
   expected list.
4. **That version id deployed once**: `wrangler versions deploy <id>@100% --yes`, then read back live.

With no Worker yet (the one-time setup), it is `wrangler deploy --secrets-file <file>` with the two
routes instead (a version upload can't apply the Durable Object migration), and the live version's names
are compared after. A failure prints the same one line as the deploy job.

**The wrangler commands, checked against the pinned wrangler's source** (4.156.2,
`wrangler-dist/cli.js` in `worker/workerd/node_modules`): `deploy` takes `--route` (an array, alias of
`--routes`), `--tag`, `--message` and `--secrets-file`, and always sends `keep_bindings` with
`secret_text` and `secret_key`; `versions upload` takes `--secrets-file`, `--tag` and `--message` and also
keeps the inherited secrets ("omitted secrets will not be deleted"); `versions secret delete <key>` takes
`--name`, `--tag` and `--message`, PATCHes `/workers/workers/<name>/versions/latest` with the key set to
null (a new version, never deployed) and, run with `CI=true`, takes its confirmation's fallback, yes;
`versions list --json` sorts by `created_on`, oldest first; `versions view <id> --json` prints the
version with its `resources.bindings` and `annotations`; `versions deploy <id>@<percent>` takes `--name`,
`--message` and `--yes`; `deployments status --json` prints the live deployment's versions and
percentages; `pages deploy <dir>` takes `--project-name`, `--branch` and `--commit-hash`. A manual
`wrangler deploy` from a laptop skips the checks and the smoke test: deploy from CI only.

### One-time setup (the owner or Cain, once)

Done by hand in Cloudflare's dashboard and GitHub's settings, not by code, in this order. Until the
switch is on neither workflow does anything; if a setting goes missing later, a run stops at its gate or
settings check and changes nothing.

1. **The account.** The Cloudflare account the surface lives in. Its id is `CLOUDFLARE_ACCOUNT_ID`
   below; its `workers.dev` subdomain (Workers and Pages, shown there) is `SURFACE_WORKERS_SUBDOMAIN`.
2. **The zone.** The app's hostname must be in a zone on that account (Worker routes attach only there).
   The hostname, lower case (`surface.example.com`), is `SURFACE_HOSTNAME`.
3. **The Pages project.** Workers and Pages, Create, Pages, Upload assets (Direct Upload, no Git
   connection): name it `surface`, with `main` as its production branch. Upload nothing: the first
   deploy does.
4. **The custom domain.** In the project's Custom domains, add `SURFACE_HOSTNAME`.
5. **The Access applications and policies.** In Zero Trust, Access, Applications, four self-hosted
   applications, session duration 24 hours or less (the smoke test fails on more), sign-in by one-time
   PIN. The policy `owner` is: action Allow, include Emails: the owner's address, nothing else (no
   exclude, no require). No bypass, no everyone, no group, no other application on these hosts, no
   wildcard application over the hostname (the smoke test reads them all, reusable policies included, on
   every deploy and fails otherwise):
   - `surface`, on `SURFACE_HOSTNAME` whole (no path), with `owner`. The owner's `/latest` sits under it.
   - `surface snapshot`, on exactly `<hostname>/snapshot` (the path covers everything below it, every
     method), with the exporter's policy (step 6). Nothing of the owner's is served there.
   - `surface build id`, on exactly `<hostname>/build-id.txt`, with the deploy check's policy (step 6).
   - `surface pages.dev`, on `surface.pages.dev` and `*.surface.pages.dev`, with `owner`, so the
     project's own hosts are behind Access too.
   The audience tags of `surface` and `surface snapshot`, comma-separated, go in `SURFACE_ACCESS_AUD`.
   Note the team domain, `https://<team>.cloudflareaccess.com` (`SURFACE_ACCESS_TEAM_DOMAIN`).
6. **The service tokens** (Access, Service credentials), each with a Service Auth policy on one
   application only:
   - `surface exporter`: add the policy `exporter`, action Service Auth, include Service Token: this
     token only, to `surface snapshot` and nothing else. Its Client ID and secret go to the Pi as
     `SURFACE_ACCESS_CLIENT_ID` and `SURFACE_ACCESS_CLIENT_SECRET` (the exporter sends them as
     `CF-Access-Client-Id` and `CF-Access-Client-Secret`), and to `SURFACE_PUBLISHER_CLIENT_ID` and
     `SURFACE_PUBLISHER_CLIENT_SECRET` below (the smoke test's proof of the exporter's path); its token
     id (shown with the token) to `SURFACE_EXPORTER_TOKEN_ID`.
   - `surface deploy check`: add the policy `deploy check`, Service Auth, include this token only, to
     `surface build id` and nothing else. Its Client ID and secret go to `SURFACE_CHECK_CLIENT_ID` and
     `SURFACE_CHECK_CLIENT_SECRET`, its token id to `SURFACE_CHECK_TOKEN_ID`. It reads only
     `/build-id.txt` on the custom domain, where the smoke test reads the build id.
   The publisher value: a long random value (`openssl rand -hex 32`), on the Pi as
   `SURFACE_PUBLISHER_TOKEN` and in `SURFACE_PUBLISHER_TOKEN` below.
7. **The rotation record, set idle**: `SURFACE_EXPORTER_ROTATION` is `idle` (The Worker's settings,
   below).
8. **The API tokens** (My Profile, API Tokens, two custom tokens), each with exactly these permissions,
   the one account and the app's zone only, nothing else:
   - `surface deploy` (`CLOUDFLARE_API_TOKEN`): Account, Workers Scripts: Edit; Account, Cloudflare
     Pages: Edit; Zone, Workers Routes: Edit; Zone, Zone: Read.
   - `surface access read` (`CLOUDFLARE_ACCESS_READ_TOKEN`): Account, Access: Apps and Policies: Read
     (reusable policies included); Account, Access: Service Tokens: Read. Read only: the smoke test's
     inventory.
9. **The GitHub environment.** In the repository's Settings, Environments, create `surface-production`,
   deployment branches: selected branches, one rule, the branch `main` (the gate reads this back and
   stops without it). No reviewer rule: `main` is locked so only the owner's Ship tap lands a change in
   it, so a push to `main` is already his approval. Its secrets: `CLOUDFLARE_API_TOKEN`,
   `CLOUDFLARE_ACCESS_READ_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SURFACE_OWNER_EMAIL` (the owner's address,
   the `owner` policy's one email), `SURFACE_PUBLISHER_CLIENT_ID`, `SURFACE_PUBLISHER_CLIENT_SECRET`,
   `SURFACE_PUBLISHER_TOKEN`, `SURFACE_EXPORTER_ROTATION` (`idle`), `SURFACE_CHECK_CLIENT_ID` and
   `SURFACE_CHECK_CLIENT_SECRET` (and `SURFACE_PUBLISHER_TOKEN_PREVIOUS` only during a rotation, Runbook
   below). Its variables: `SURFACE_HOSTNAME`, `SURFACE_ACCESS_TEAM_DOMAIN`, `SURFACE_ACCESS_AUD`,
   `SURFACE_EXPORTER_TOKEN_ID`, `SURFACE_CHECK_TOKEN_ID` and `SURFACE_WORKERS_SUBDOMAIN`. And the
   repository variable `SURFACE_TALK_URL` (the owner's DM link) for the app's talk bar.
10. **The exporter's key.** Make the export key pair on the Pi (`--keygen`), keep the private key there
   only, and add its `surface.pub.entry` line to `surface/public-keys.txt` by a pull request (the
   workflows refuse to run while the file holds no active key). Check with `bun run surface/export
   --key-match --key <dir>/surface.key --pub surface/public-keys.txt`.
11. **Switch it on.** The repository variable `SURFACE_DEPLOY` set to exactly `true`.
12. **The Worker and its secrets, first:** run `surface-secrets` by hand on `main`. With no Worker yet it
   creates it with the code, the two routes and every secret (`wrangler deploy --secrets-file`).
13. **Then the first deploy:** a push to `main` (or a re-run of the `surface` workflow on `main`) deploys
   the code and the app and runs the smoke test. The first deploy has nothing to roll back to: no Pages
   production deployment existed before it, and the only earlier Worker version is the one step 12 made.
   Its failure line says so.

Afterwards, **the owner's own check, by hand** (no job can sign in as him): open the custom hostname in a
fresh browser profile, sign in by PIN, and the app loads its snapshot from `/latest`. Then the first
upload (below).

### First upload, in order

1. **A synthetic snapshot first.** Upload the synthetic record (made-up rows only), so the Worker holds
   a synthetic snapshot, never a real one, until the owner has seen it draw. Run it with a copy of the
   key in a folder of its own (`<dir>/synthetic/surface.key`), so its record of the upload
   (`surface.last-upload.json`, beside the key) stays apart from the real ones. Its dry run prints the
   approval flags:
   `bun run surface/export --record <the synthetic record's checkout> --private-terms surface/export/fixtures/private-terms.txt --config surface/export/fixtures/exporter.json --key <dir>/synthetic/surface.key --dry-run --report <private file>`,
   then the same with `--put https://<custom hostname>/snapshot --approved <file> --approve <digest>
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
   `bun run surface/export --record <record> --private-terms <file> --config <file> --key <dir>/surface.key --put https://<custom hostname>/snapshot --approved <file> --approve <digest> --first-upload --replaces <the synthetic snapshot's id>`,
   with the flags the dry run he read printed, within 24 hours of its `made_at` (after that the approval
   has expired: dry run again). The store holds only the synthetic snapshot, which a first upload may
   replace only when named. It prints `200 stored <time> (snapshot <id>)`; then the owner opens the app.
4. Wiring the record keeper to run the exporter with `--put` after each change to the open list is a
   later change to Cain's App; every `--put` needs an approval digest, so it needs the owner's decision
   first on how later uploads are approved.

**What protects what.** GET `/latest` is protected by Access (the `surface` application: only the owner's
identity gets through) and by the Worker's own check of Access's assertion (the owner's email, below);
the exporter's service token is refused there by both. Nothing of the owner's is served under
`/snapshot`, where Access lets the exporter's token in. The exporter reads only `GET /snapshot/digest`:
the stored snapshot's digest, `seq`, `commit` and `key_id`, no text. The public key gates PUT only: it
proves an upload was signed by the exporter's private key, and does nothing for who can read. The
app's static files on the project's `pages.dev` hosts hold no data (code and public settings only); the
data is only on the Worker's owner route on the custom hostname, behind Access; the `pages.dev` hosts are
behind Access too.

### The Worker's settings

All from the Worker's settings; none is in the code. `STORE_NAME` is the one plain variable, in
`wrangler.toml`; the secrets workflow (`surface-secrets.yml`, run by hand) writes every other one into
the one version it uploads (`--secrets-file`), from the `surface-production` environment (One-time
setup), removes any other, and checks that exact version holds exactly these before deploying it. The
push-to-main deploy never changes them. A change to one of them takes effect only when the secrets
workflow is run.

- `SNAPSHOT_PUBLIC_KEYS`: the key list (The signature, Key lists): `<key id>:<raw
  base64>` entries, comma-separated, `:retired` after a key that may no longer sign (one active key,
  except during a rotation). Never set by hand or in `wrangler.toml`: the secrets workflow puts
  `surface/public-keys.txt`'s list.
- `STORE_NAME` (variable, default `latest`): the store object's name; a new name starts an empty
  store (Recovering, below).
- `ACCESS_TEAM_DOMAIN` (from `SURFACE_ACCESS_TEAM_DOMAIN`):
  `https://<team>.cloudflareaccess.com` (given without
  `https://`, or with `http://`, it is normalised to that form). The Worker fetches the team's
  signing keys from `<team domain>/cdn-cgi/access/certs` (cached ten minutes) and requires the
  assertion's issuer to be the full https form. A key id the fetched set lacks is remembered for a
  minute and refused with 403 without fetching again, so the key set is fetched at most once a
  minute for unknown keys.
- `ACCESS_AUD` (from `SURFACE_ACCESS_AUD`): the audience tags of the `surface` application (in front of
  the owner's `/latest`) and the `surface snapshot` application (in front of the exporter's `/snapshot`),
  comma-separated. The smoke test fails unless it is exactly those two.
- `OWNER_EMAIL` (from `SURFACE_OWNER_EMAIL`): the one identity whose assertion may GET `/latest` (the
  full body) and DELETE it.
- `PUBLISHER_CLIENT_ID` (from `SURFACE_PUBLISHER_CLIENT_ID`): the exporter's service token Client ID;
  Access puts it in the assertion's `common_name`, and only that may PUT (by `common_name` only, never
  `sub`, and never beside an email). It (with the publisher header) may also read `GET
  /snapshot/digest`, and nothing else: Access lets the token through only on the `surface snapshot`
  application's path, and it can't tell methods apart there, so the Worker serves nothing but those two
  under `/snapshot` (and nothing of the owner's at all). The Worker compares the `common_name` in constant time, and refuses with 403
  when it is not a non-empty string.
- `PUBLISHER_TOKEN` (from `SURFACE_PUBLISHER_TOKEN`): the value `--put` sends in `X-Surface-Publisher`
  (the exporter's `SURFACE_PUBLISHER_TOKEN`).
- `PUBLISHER_TOKEN_PREVIOUS` (from `SURFACE_PUBLISHER_TOKEN_PREVIOUS`, only during a rotation): the
  previous publisher value, accepted only while the rotation record's window is open. Absent otherwise:
  the secrets workflow removes it from the Worker once the environment no longer has it.
- `EXPORTER_ROTATION` (from `SURFACE_EXPORTER_ROTATION`; round 1 of pull request 106, fix 2): the
  exporter's rotation record. Exactly `idle` (no previous value accepted; the setup writes it), or the
  ISO time in UTC until which `PUBLISHER_TOKEN_PREVIOUS` is still accepted (`2026-12-08T12:00:00Z`, at
  most 31 days ahead). The current `PUBLISHER_TOKEN` is accepted always, whatever the record says: a
  missing or unreadable record (or a time more than 31 days ahead) only means no previous value is
  accepted, never a 503. The secrets workflow refuses to start with a record that is neither form.
- `APP_ORIGIN`: `https://<SURFACE_HOSTNAME>`, the one Origin the owner's reset is taken from.
- `ATTACH_AUD` is not set: there is no attach application, so `POST /snapshot/attach` answers 404 ("no
  attach application is configured"). The Worker's attach code (a single-use challenge in the Durable
  Object, taken only through an application of exactly that audience) stays, unused.


What it checks. **The identity rules (round 2, fix 7)**, every one read from the verified assertion
(`Cf-Access-Jwt-Assertion`, checked against the team's certs: its signature, `aud` equal to this
application's, `iss` and `exp`), never from a request header such as
`Cf-Access-Authenticated-User-Email`, all in one table (`routeAllows`, review round 1 of pull request
101, item 2): the owner's routes, GET and DELETE `/latest`, take only the owner, the assertion's email
equal to the owner's address, and refuse an assertion with no email (a service token's, whatever its
`common_name`) or with a `common_name`; the exporter's routes, PUT `/snapshot` and its read-back GET
`/snapshot/digest`, take only the exporter's service token by its `common_name` (no email) with the
publisher header (its own token with a missing or wrong value is the Worker's own 401), never the owner; the reset also needs the exact `Origin` and its own header. The
attach's consume side holds no records and keeps its own rule (below). No `Access-Control-Allow-*` header is ever sent and OPTIONS answers 405, so another site's page
can neither make a non-simple request nor read an answer; a cross-site simple request (a form POST) is
405. Tests cover a forged email header, a service token's assertion on GET and on DELETE, and a
cross-site simple request.


- **GET `/latest`** needs a valid `Cf-Access-Jwt-Assertion`: signed by one of the team's keys (RS256; eighth
  round: the key is imported only when its JWK says `kty` RSA and `alg` RS256, else 403),
  for that audience, from that issuer, not expired and not before its start (each with 60 seconds
  of leeway for clock skew), and the owner's email: nobody else, the exporter's service token
  included (review round 1 of the ninth round), gets the full body; they get 403 with nothing of it.
  Anything else, a header or payload that isn't a JSON object included, is 403. Tests refuse a wrong
  `aud`, a wrong `iss`, an expired token and an unknown `kid` by name, on GET and PUT, in Bun and under
  workerd.
- **GET `/snapshot/digest`** (the exporter's read-back after an unresolved upload) needs the same
  assertion check and the two checks a PUT needs (the owner's assertion is refused, 403; the exporter's
  token with a wrong value is 401): the exporter's client
  id read from the verified assertion (never from a request header such as `CF-Access-Client-Id`)
  and the right `X-Surface-Publisher` value. It returns only `{digest, seq, commit, key_id}`: the
  stored snapshot's SHA-256 identity, its revision (`null` without one) and its key id, never any
  text or other field; 404 when nothing is stored. Any other method is 405.
- **PUT `/snapshot`** (the only method `/snapshot` takes; any other is 405) needs the same assertion check
  with the exporter's client id (`common_name` only), the right `X-Surface-Publisher` value (missing or
  wrong, from the exporter's own token: the Worker's own 401), a body of at most 512 KiB counted in bytes (else 413), exactly the
  signed fields and `sig` with version 2, the app and the purpose, a signature that verifies under the
  listed entry its signed `key_id` names, that entry not retired (else 403, one message for both since
  the eighth round, so the answer doesn't say which keys still count), a `made_at` no more than 5 minutes ahead of the Worker's clock and no more than 24
  hours behind it (else 400, saying which), and the store's order (above; else 409), that last check
  and the write being one atomic step in the Durable Object. It stores the signed snapshot and the
  time it received it, and every answer names the snapshot identity it holds (`id`): 200 `{stored,
  id, received_at}` (with `replaced_retired` when it cleared a retired key's snapshot), 200 `{stored,
  id, received_at, already: true}` for the same snapshot again, 409 `{error, id, made_at}`.
- **DELETE `/latest`** (tenth round, follow-up 1: the owner's reset) needs the same assertion
  check and the owner's email (the exporter's credentials are refused), an `Origin` header that is
  exactly `APP_ORIGIN` (the setting the secrets workflow puts, `https://<SURFACE_HOSTNAME>`; blank, the
  reset is off, 503), and `X-Surface-Reset` naming the held snapshot's identity. Under
  the store's lock the held snapshot is removed only when it is that one: another is 409 naming the
  one held (a reset never clears a newer snapshot that landed meanwhile), nothing held is 404, and a
  stored value that doesn't parse is cleared by naming it as 64 zeros. It is the way out of a forged
  high sequence or a far-ahead `made_at` from a key still active, without a deploy.
- **The same revision** (follow-up 1): a snapshot at the held one's seq and commit with other bytes
  is 409, naming whether the policy digest differs (another export policy) or not (only the approved
  time), with one exception: the held snapshot's key is no longer active and the new one's is
  (`replaced_retired`). The store itself refuses a candidate whose own key isn't active.
- A Worker with any Access setting blank refuses every request with 503, naming the blank
  setting. One whose key list doesn't parse or holds no active key is unhealthy: every route answers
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

- **The owner's reset** (tenth round): DELETE `/latest` from his own signed-in session, with
  `X-Surface-Reset` naming the held snapshot's identity (the digest route gives it; 64 zeros for a
  value that doesn't parse) and his own origin. Nothing is deployed.
- **A new store:** set the Worker variable `STORE_NAME` to a new name (`latest-2`, then `latest-3`,
  ...) in `wrangler.toml` by a pull request; the deploy job deploys it from `main`. The old
  object is simply no longer read. (A manual `wrangler deploy` would skip the deploy job's gates, its
  smoke test and its key list, Access settings and routes: deploy from CI only.)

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
3. Once that pull request is in `main`, run `surface-secrets` (the Worker's key list is one of its
   secrets) and let the deploy job run on the push to `main` (the app's build), so both refuse the old
   key: the Worker answers its uploads 403, the app refuses its snapshots.
4. Publish a replacement snapshot with the new key: a dry run with `--key <new dir>/surface.key
   --report <private file>`, read it, then `--put` with its approval. The Worker replaces whatever the old key wrote, however far
   ahead it is dated or numbered (`replaced_retired`).
5. If the upload credentials may be out too, rotate them as well: a new Access service token
   (`SURFACE_ACCESS_CLIENT_ID` and `SURFACE_ACCESS_CLIENT_SECRET` on the Pi, the `exporter` policy
   naming it, `SURFACE_PUBLISHER_CLIENT_ID` and `SURFACE_EXPORTER_TOKEN_ID` in `surface-production`)
   and a new publisher value (`SURFACE_PUBLISHER_TOKEN`, on the Pi and in `surface-production`), with
   `SURFACE_EXPORTER_ROTATION` left `idle` so the old value stops at once, then run `surface-secrets`.

**A planned rotation of the publisher value, without an outage** (fix 2):

1. In `surface-production`, move the current value to `SURFACE_PUBLISHER_TOKEN_PREVIOUS`, put a new one in
   `SURFACE_PUBLISHER_TOKEN`, and set `SURFACE_EXPORTER_ROTATION` to the end of the overlap, in UTC (a day
   ahead is plenty). Run `surface-secrets`: both values are accepted.
2. Put the new value on the Pi (`SURFACE_PUBLISHER_TOKEN`). The exporter's next upload uses it.
3. Once the window has passed the previous value is refused by itself; then tidy up: delete
   `SURFACE_PUBLISHER_TOKEN_PREVIOUS`, set `SURFACE_EXPORTER_ROTATION` back to `idle`, run
   `surface-secrets` (it removes the previous value from the Worker).

Rotating the Access service token's secret with Cloudflare's own grace period works the same way on the
Access side: Cloudflare keeps the previous secret until the time it shows; put the new secret on the Pi
before then.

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
to a new name in `wrangler.toml` and the deploy job from `main`. Wrangler has no command that clears one Durable Object's storage in place; the new
name is the reset (the old object is never read again). Deleting every object of the class is a
migration (`deleted_classes`) and is not needed here. The next valid upload fills the new store; until
then GET answers 404.
