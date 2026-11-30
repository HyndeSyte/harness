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
Worker's deploy (`surface/deploy/deploy.ts`) sends it as `SNAPSHOT_PUBLIC_KEYS`; `wrangler.toml` sets no
list of its own and no repository variable holds one. CI's key list check (`surface/check-keys.ts`, in
`surface-bun`) fails when the file isn't a key list, when `wrangler.toml` sets the variable, or when the
workflow stops wiring both from the file; both deploy jobs refuse to run while the file holds no active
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

- `EXPO_PUBLIC_SURFACE_SNAPSHOT_URL`: where the snapshot is read. Default `/snapshot`, the
  Worker's route on the app's own hostname. Dev sets `/snapshot.json`.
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
bun test surface/export surface/worker surface/app/scripts surface/deploy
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
exactly as the trusted deploy job bundles it (`surface/deploy/deploy.ts`, Bun's bundler), run by Miniflare (pinned, with its own lockfile) in workerd, the runtime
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

**Tenth round's tests** (`export/tenth.test.ts`, `deploy/deploy.test.ts`, and new cases in
`worker/worker.test.ts` and the workerd suite): the git hardening (a graft file, a replace ref, each
flag, each attribute, an untracked open list, a link in the tree, the caller's `GIT_DIR`); the
denylist, the parsed dates and the normal-form walk; `--first-upload` and `--replaces`; the policy
digest and the re-check after reading; the read-back's exits 3 and 4 and the digest's exact schema;
the same revision replaced only from a retired key by an active one, the store refusing an inactive
candidate, the owner's reset (refused for the publisher, without the exact Origin or the header, or
naming another snapshot); the digest's keys exactly the four in a bounded body; a table of routes,
methods and path variants the publisher reaches, none returning anything of the body; the unhealthy
Worker; and the deploy's scripts against Cloudflare's API in memory: the setup made from nothing and a
second run writing nothing, its refusals, the tokens minted for the hour and their scopes, the sealed
box, the Pi's publisher step (its secrets made there, none logged), and each smoke check.
Round 1 of the review adds: the account-owned mint with each permission group found at its own scope
(and none or two there failing); the Pi's token Access service tokens only, for 15 minutes; the deploy
box opening only with the deploy secret, in its own run and attempt; the workflow's split read from
`surface.yml` (the setup token only in jobs that install nothing, the deploy job without it and
installing wrangler only from its lockfile, the cleanup always and on its own); the read back failing on
each mismatch, partial setup and unreadable answer; the strict anonymous verdicts (a 302 to another
application's login, the Worker's or Pages' 403, a 404 and a 5xx each failing); the Pi's backup gate;
the attach run and `finish`; a CNAME Pages made itself; and in the Worker's suite `/snapshot` and
`/snapshot/digest` with and without a query string, and every other path under the route 404.

**Two mandatory gates.** The idempotence test (`export/idempotence.test.ts`: sanitise on its own
output, every field and three policies, over the fixture and strict corpora) and the strict-mode
corpus (`export/corpus.test.ts`) also run in the required `bun` job of `.github/workflows/tests.yml`,
so no merge passes without them; `export/gates.test.ts` fails if that step goes or stops naming both.

`--put` tests need the exporter's code committed (An upload needs a revision): with an edit to
`export/lib.ts` not committed they fail with "the exporter's code ... has changes not committed".
Editing a test or a fixture doesn't count.

`.github/workflows/surface.yml` runs them on every pull request and every push to `main`: the Bun suites
(the deploy's scripts, its bundler and the workflow's lint included), the Worker config check, the cast
check and the key list check (`surface-bun`), the workerd suite (`surface-workerd`), and the app
(`surface-app`: the SDK 58 set, checked offline against expo's own `bundledNativeModules.json`, the
app's tests and typecheck). Then the web app's build twice, on two runners, from source and the
vendored packages with nothing installed (`surface-web`, `surface-web-check`), and their match
(`surface-web-match`); and the Expo/Metro export as an advisory comparison (`surface-metro`), whose
checks (`app/scripts/check-dist.mjs`) fail if a page has an inline script, if `_headers`' policy lacks
`script-src 'self'` alone, `connect-src 'self'` or `'none'` for `frame-ancestors`, `form-action`,
`base-uri` or `object-src`, or if a snapshot is in it. **The web build is synthetic only:** the app's
code and its public settings (the key list and the talk link), no record and no snapshot. The Worker
check fails if `wrangler.toml` doesn't set both `workers_dev = false` and `preview_urls = false`, lacks
the Durable Object binding and its migration, or configures a KV namespace
(`worker/check-wrangler.ts`). The jobs with a Cloudflare token run only on `main`, once
`SURFACE_HOSTNAME` is set (Deploy).
**The workflow's lint** (`surface/deploy/workflow.test.ts`): no job holding a Cloudflare token, and
neither web build job, installs or runs npm code, wrangler, npx or bunx, and each bun there is `bun
--no-install --config=surface/deploy/pinned.bunfig.toml surface/deploy/*.ts`; no deploy source starts a
process but the bundler's `git ls-files`; the two web build jobs have no environment and no
credential, run the same steps and give only their digest, and a third job needs them to agree; the
Metro export is advisory (nothing needs it); the deploy job takes only the two digests from them; no
job downloads an artifact; one concurrency group serializes every run on `main`; every job has
`contents: read` at most, checks out `github.sha` only without keeping credentials, restores no cache
and uses only three pinned actions, each pinned by its commit; the cleanup takes everything only from
the deploy job's outputs and deletes nothing; only the attach job ends with an always() step, deleting
exactly its own step's ids, and no clean-leftovers input or job exists; the Pi's box key is read only on the protected environment; the attach is
one run with no proof input; no job writes to GitHub (`contents: read` everywhere, no `checks: write`,
no record artifact: review round 1 of pull request 98). **Review round 1 of pull request 97's tests** (`deploy/build.test.ts`, new
cases in `deploy/deploy.test.ts` and `worker/worker.test.ts`) pin each fix with a case that fails
without it: a symbolic link, a tsconfig `paths` alias and a relative path out of the allowed folders, a
preload, a vendored file changed without its manifest, each Pages control file and a dangling link; a
preflight hole, a failing live probe (since review round 1 of pull request 98: stopped by name, the
live and the previous good ids named, nothing put back), a deployment's host open at the cleanup; `workers.dev` with no API state though 1042
answers, `previews_enabled` true, a probe that flips between its two checks, an upload answering
another name; an unknown migration tag, a moved namespace; the attach's
replay, two completions at once, an expired challenge, the wrong audience, the job without the Pi, a
wrong secret, and the exporter's policy set to Allow.
**Review round 1 of pull request 101's tests** (`deploy/round1.test.ts`, with items 2 and 7 in
`worker/worker.test.ts` and the workerd suite) pin each item with a case that fails without it: a secret
the upload doesn't carry, dropped anyway, failing the run by name, and every live binding type sent in
`keep_bindings`; a valid service-token assertion refused on every data route, the exporter's id in `sub`
or beside an email refused on its publish route; Pages waited for until its latest stage reports success
and it is canonical, a failed stage or a deployment that never becomes canonical failing by name, and a
project whose production branch isn't `main` deployed to it; a route entry reporting previews on set off,
one that stays on failing the run; a listed production domain, the random wildcard host and the oldest
deployment's hash host each probed; the rollback ids read before the first write and named on any
failure, and a Worker rollback said to be impossible on a first deploy or across a migration;
`Cache-Control` on 200, 304, 401, 403 and HEAD from one wrapper.
**The simple deploy's tests** (`deploy/simple.test.ts`, with cases in `deploy/deploy.test.ts`,
`deploy/workflow.test.ts` and `worker/worker.test.ts`) pin each item with a case that fails without it:
two script uploads on a first deploy (the placeholder, then the app) and one later, no version upload,
no percentage deployment and no override; every target but the surface's own Worker and project refused
before anything is sent; a binding the live script has and the upload wouldn't carry refused, the
attach's secrets kept across an upload; Pages sent to the project's production branch and a preview
answer failing the run; previews turned on between runs set off again before the upload, and a Workers
custom domain or another route on the script stopping it; the smoke test's wrong-audience requests (no
credential sent), every listed host and alias (an old deployment's open host failing it), the app's
login page, and a failure naming the previous ids, or nothing to go back to on a first deploy; no
service token or throwaway Access object made by a deploy; `Cache-Control: private, no-store` on every
Worker answer; the attach's grace refusal saying to run it again once the grace ends; the always() step
deleting only this attempt's own policy (first) and token, refusing another attempt's or another name,
and refusing every other kind; leftovers reported, never deleted; the Worker digest mismatch refusing
before anything is sent, and the bytes Cloudflare got; Access objects with extra unknown fields and
another order compared equal, a named field not. Review round 2 of pull request 98's cases for the
attach (the candidate changed right after the exporter policy's write, a missing `enabled`, a policy
slipped onto the publish application, the prover's headers, an assertion from the challenge's own
second) stand as they were.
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

Not deployed yet. The Cloudflare account exists (free plan); the domain doesn't yet. Tenth round: the
deploy is scripted (`surface/deploy/`), so what was a checklist of dashboard steps is three things the
owner does on his phone and a run of the surface workflow. Round 2 of its review (below) took npm code
away from every job that holds a Cloudflare token: the uploads go straight through Cloudflare's API from
this repository's own code, and wrangler is for local development and the workerd tests only. The
fixes held over from its round 3 (the change after pull request 94) take npm code away from the Worker
too (the trusted job bundles it from its own checkout), check the web export against a second clean
build and the committed content rules, keep the canary off the live app and script, probe the real
deployment live, take the inventory before the setup writes anything, and have the Pi prove it holds
its service token's secret before the token is attached. Review round 1 of pull request 97 makes each
fail closed: nothing serves before Access covers it, a failed live probe rolls the deploy back,
`workers.dev` is judged by the API, the attach completes only on a single-use receipt only the Pi can
make, the web app is bundled in the trusted job from vendored, pinned packages, and the first deploy on
an account checks live what only the fake had shown. Review round 2 of pull request 97 removes what
could still move under a failure: no ordinary deploy changes the Durable Object's migrations (so a
rollback always works), every failure after the real upload ends in one closing fallback, the attach's
challenge lives in the Durable Object (the live Worker never changes during an attach), the cleanup
deletes only exact ids the run recorded, a changed object is restored and read back, the live gate also
runs the recovery path on throwaways, and the browser bundle is pinned to a reviewed digest. Review
round 3 of pull request 97 closes what a failure could still leave open: a rollback never depends on
deleting the failed Pages deployment (Pages won't delete the latest on a branch; it stays as named
residue under Access), the closing closes the Worker itself (its `workers.dev` and previews off, then a
committed closed Worker answering 503 everywhere, then the route), a restore or a route removal touches
only what this run wrote and still reads as written, the attach checks every field of the candidate and
its own application's baseline, the closed files are pinned by their own digest, the live gate covers a
first upload's closing and the attach's two audiences, the run's record survives a dead runner (a check
run written through GitHub's API before each next write), and the browser code's pins have a code owner.
Review round 1 of pull request 98 stops building recovery machinery and removes it: the automatic
rollback, the closing, the closed page and Worker, the restore of changed objects and the record outside
the runner are gone. A failed deploy stops and fails by name, naming what is live and the previous good
Pages deployment and Worker version for a one-tap rollback in Cloudflare's dashboard (below); the setup
only creates or verifies; the cleanup finds what a run made by reading Cloudflare back for the run's own
names. Review round 2 of pull request 98 added checks of a new Worker version at 0% before it took
traffic, a canary, a live self-test on throwaway names and a cleanup that deleted by recorded ids.

**The simple deploy** (this change, which holds the surface work of pull requests 94, 97 and 98) removes
that machinery. The Worker's bundle is uploaded as the script itself and so deployed at 100% at once,
through this repository's own uploader, with its full metadata (every binding kept, its secrets kept,
its Durable Object namespace kept; an upload that would drop one is refused before it is sent). The web
build goes straight to the Pages project's production branch, and the answer must say production. Only
the surface's own Worker script and Pages project are ever uploaded to; any other name is refused.
Before each deploy, every run, the Worker's `workers.dev` and preview URLs are set off and read back,
and no Workers custom domain or other route may serve it. After each deploy a smoke test runs with no
credential that can read records. No version upload, no version-override check, no canary, no live
self-test, no check token, no clean-leftovers run. The only thing any run deletes is the attach's own
throwaway service token and its Service Auth policy (policy first). The owner's steps are unchanged.

**What this gives up.** Nothing is tested before it takes traffic. A bad deploy is live from its upload
until the smoke test fails, a few minutes at most; then the run stops and names, by id, the previous
Pages deployment and Worker version, which the owner can put back with one tap each in Cloudflare's
dashboard while Cloudflare still keeps them (on a first deploy the run says there is nothing to go back
to). Nothing puts them back on its own. The records stay safe in that window for the reason below.

**Why the records stay safe without automatic recovery** (review round 1 of pull request 98; the simple
deploy relies on it for the window above). Every data route is decided by the Worker itself: it checks Access's signed assertion on every request (`GET
/snapshot` the owner's email, `GET /snapshot/digest` the owner or the exporter, `PUT` the exporter,
`DELETE` the owner) and serves nothing without it. So a failed deploy left live (a Pages build that
didn't pass the smoke test, a Worker whose `workers.dev` didn't read back off) can show an empty shell or
the Worker's own refusal, never a record, and the owner puts the previous ones back by hand when he
chooses. Every Worker answer carries `Cache-Control: private, no-store`, so no cache on the way keeps a
record, and the Worker never uses the Cache API (`caches.default` or any other) or a cache-enabled
subrequest for a data route (review round 2 of pull request 101, item 4; a test fails if one is added). A failed Pages deployment stays as named residue under Access (`*.<project>.pages.dev`).

**The trust boundary.** The trusted deploy job (and the cleanup and attach jobs beside it) holds the
owner's setup token, which can edit Access, tokens and scripts on the account: it is inside the
boundary, and nothing in this pipeline guards against it. The attach's possession proof guards against
attaching a stale, rotated or wrong candidate service token, not a leaked one (whoever holds a token's
current secret can prove with it), and not against the trusted job itself. The web
app build holds no records: records reach the browser only from the Worker, which checks Access's
signed assertion on every data route itself (`GET /snapshot` the owner's email, `GET /snapshot/digest`
the owner or the exporter, `PUT` the exporter, `DELETE` the owner), so a Pages host briefly served
without Access (a misconfiguration, a slow propagation) shows an empty shell, never data.

**The owner's steps, all from his iPhone:**

1. Buy the domain on Cloudflare Registrar (Cloudflare's site, Domain Registration, Register Domains),
   in the same account. Its zone is made and active with it.
2. One Cloudflare token and two GitHub secrets:
   - In the Cloudflare dashboard: Manage Account, Account API Tokens, Create Token, Create Custom
     Token, with exactly the permissions in "The setup token" below, this account only, no IP filter,
     no end date (or a long one).
   - In GitHub (the repository's Settings, Environments, `surface-cloudflare`, Add environment secret):
     `CLOUDFLARE_SETUP_TOKEN` (that token) and `SURFACE_OWNER_EMAIL` (the email he signs in to the app
     with: the one identity Access lets in, and the Worker's `OWNER_EMAIL`; an account token can't read a
     user's email, so it is set here once).
3. Open the app's hostname once and sign in with the one-time PIN Access mails him (a 30-day session).

Everything else is Cain's (an agent never sees a secret value): the `surface-cloudflare` environment and
its branch rule (main only), its variable `SURFACE_PI_BOX_KEY` (an environment variable, never a
repository one: round 2, fix 5), the repository variable `SURFACE_HOSTNAME` (the one configured value:
the app's hostname, for example `surface.<domain>`), the Pi steps, the key-list pull request, and every
check below. The talk link is no variable any more: it is committed in `surface/app/web.pin.json` with
the reviewed web build's digest (review round 2, item 7), so changing it is a pull request. Before Zero Trust is first set up on an account Cloudflare may ask
for its plan to be picked once; if the setup's API call is refused, its message says so, and that one
tap (Zero Trust, the Free plan) is the owner's too.

The Worker runs as a route on the app's own Pages hostname, so the app reads `/snapshot` from its
own origin: `connect-src 'self'` holds and there is no CORS. Cloudflare attaches Worker routes only
to a hostname in a zone on the account, so the Pages project is given a custom hostname in such a
zone and that hostname carries the route (`<hostname>/snapshot*`, so a request with a query string
reaches the Worker too; the Worker answers only exactly `/snapshot` and `/snapshot/digest`, and every
other path under the pattern is its own 404, fetching nothing from the origin: round 2, fix 8). The
Worker has no `workers.dev` host and no preview URLs (`wrangler.toml`, checked in CI; set off through
the API before every upload and read back; checked on the live account after every deploy).

### The setup token

One account-owned custom token, made by the owner, held only as the `surface-cloudflare` environment's
secret, which GitHub hands only to jobs running on `main`. Its permissions, as the dashboard's token
page names them (the API's names, which the code uses, in brackets):

- Account: Account API Tokens, Edit [Account API Tokens Write] (to mint the deploy's one narrow token
  and the Pi's, through `POST /accounts/<id>/tokens`, so every minted token stays in this account, and
  to list and revoke them); Cloudflare Pages, Edit [Pages Write]; Workers Scripts, Edit [Workers Scripts
  Write]; Access: Apps and Policies, Edit [Access: Apps and Policies Write]; Access: Service Tokens,
  Edit [Access: Service Tokens Write]; Access: Organizations, Identity Providers, and Groups, Edit
  [Access: Organizations, Identity Providers, and Groups Write]; Account Settings, Read [Account
  Settings Read].
- Zone (the domain's zone): Zone, Read [Zone Read]; DNS, Edit [DNS Write]; Workers Routes, Edit
  [Workers Routes Write].
- No user permissions.

A token can grant only what its maker's token holds, so the minted ones are within these. The deploy's
narrow token is Pages Write and Workers Scripts Write on the account, Workers Routes Write and Zone Read
on the zone, for the hour; the Pi's is Access: Service Tokens Write alone, for 15 minutes.

Only this repository's own scripts (`surface/deploy/*.ts`, no third-party code) ever run with a
Cloudflare token, under the pinned Bun with nothing installed, macros off and the empty pinned config
(`bun --no-install --no-macros --config=surface/deploy/pinned.bunfig.toml`). One concurrency group serializes every run
on `main` (deploys, their cleanups, attaches), never cancelled in progress (a newer run waiting replaces
an older one still waiting, as GitHub does). No npm code runs in
any job that holds one (round 2, fix 1), and `surface/deploy/workflow.test.ts` fails CI if one would.

### What runs where

Review round 1 of pull request 97 reworked this, and review round 2 tightened it; each change is named
by its item number there ("round 2, item N" for the second).

- **`surface-web`** and **`surface-web-check`** (no Cloudflare credentials, no environment, two runners
  that share nothing, the same steps, which the workflow's lint keeps the same): each bundles the web
  app from source with this repository's own bundler (`deploy/build.ts web-digest`), under the pinned
  Bun with nothing installed, macros off and the empty pinned config, checks its sha256 digest against
  the reviewed one committed in `app/web.pin.json` (round 2, item 7), and gives it. No artifact leaves.
  **`surface-web-match`** fails unless the two digests agree, on a pull request too, so two Linux
  runners have built the same bytes before anything reaches `main` (item 9).
- **`surface-metro`** (advisory only, item 5): the Expo/Metro export from the committed lockfile and its
  checks, as a comparison. Nothing needs it and its bytes go nowhere.
- **`surface-deploy`** (environment `surface-cloudflare`, this repository's code only, nothing
  installed, `bun --no-install --no-macros --config=surface/deploy/pinned.bunfig.toml`): `deploy.ts
  deploy`, one process, in this order, stopping at the first failure:
  1. **The run's own conditions** (item 6): no symbolic link under `surface/` (tracked, by `git ls-files
     -s` mode 120000, or on disk), no `bunfig.toml` anywhere in the checkout or the working folder that
     preloads code, the pinned config empty, no preload in Bun's arguments and no `BUN_OPTIONS`, and
     `--no-macros` on the process (round 2, item 7: every bundle is also built with Bun.build's
     `macros: false`, so a macro import fails the build instead of running code at bundle time).
  2. **Both bundles, here, from this checkout** (items 5 and 6). The Worker from `src/index.ts`; the
     web app from `app/web/entry.tsx` (the screen Expo Router shows at `/`, inside its safe-area
     provider, started by React Native for Web), its packages only from `app/vendor`, every file there
     pinned by sha256 in `app/vendor.manifest.json` (17 packages, 302 files: React, React DOM,
     React Native for Web and its helpers, the safe-area context, the two noble libraries). The
     bundler resolves every import itself, never through Bun's resolver, so no tsconfig `paths` alias,
     package field or `node_modules` lookup takes part: a relative import by its path, a package only
     through the manifest's map (the Worker may import none). Every resolved path is made real
     (`realpath`) before it is compared with the allowed folders, any symbolic link on the way refuses,
     and after the bundle the build's own list of inputs is read back: each input's real path must be
     under the allowed folders, outside any `node_modules`, and one the bundler resolved. The vendored
     folder must match its manifest exactly first (a file changed, added or removed without it stops
     the build; so does an install script in a vendored `package.json`, which keeps only its name,
     version, module type and `sideEffects`). The web build is the page (`app/web/index.html`, no
     inline script), the one script, the icon and the committed `_headers`, built with the committed
     key list and the talk link from `app/web.pin.json`; its digest must equal the reviewed one pinned
     there (round 2, item 7: any other bytes are refused) and both build runners'.
  3. **The web build's rules** (item 4): plain static files of a fixed list of types (html, js, css,
     png, ico, svg, json, txt, woff2), no Pages control file anywhere (`_worker.js`, `_worker.bundle`,
     `functions/`, `_routes.json`, `_redirects`, as a file or a folder), no symbolic link (a dangling one
     too), the committed `_headers` byte for byte with its strict policy (`script-src 'self'` alone,
     `connect-src 'self'`, `frame-ancestors`, `form-action`, `base-uri` and `object-src` each `'none'`,
     no `unsafe-inline` or `unsafe-eval` for scripts), no inline script, no snapshot.
  4. **The account's inventory**, before the setup writes anything (each Pages deployment with every
     host it answers on, old ones included). An attach's leftovers, if any, are named in the log; they
     never stop a deploy and no run deletes them. Then **the exporter's service token, read again**
     (review round 2 of pull request 101, item 5): the attach's guard holds only at the moment of its
     reads, so every deploy run reads the token the `surface exporter` policy names, by id, before any
     write, and stops by name if a rotation grace period is running (its previous secret still accepted
     until `previous_client_secret_expires_at`) or if its state can't be read (the policy not naming
     exactly one token, the token not reading back, its grace field unreadable, the read refused). Run
     the deploy again once the grace period ends. Before the first attach there is no exporter policy:
     the run says so and goes on.
  5. **The setup** (`setup.ts`) only creates or verifies (review round 1 of pull request 98, item 2):
     each object missing is made and named in the log; each one there is read and compared with what the
     setup wants, and it never edits an existing Access object: one that differs stops the run, named
     with the fields that differ, and nothing is changed (set it as this README says in the Zero Trust
     dashboard, or remove it, then run again). There is no record outside Cloudflare: no record file,
     no run artifact, no check run, and no job holds `checks: write`. The exporter's policy, where there
     is one, must be Service Auth: one set to Allow is refused by name (Access ignores a service token on
     a plain Allow policy, item 3). The setup makes a fourth application, `surface attach`, on exactly
     `<hostname>/snapshot/attach`, the owner's policy only (round 2, item 3: the attach's own path).
  6. **Access read back**, nothing minted on any mismatch, with the coverage checked whole (item 1a):
     the surface's applications must cover the custom host, the bare production `<project>.pages.dev`
     as well as `*.<project>.pages.dev` (every preview, branch alias and deployment hash host; the
     wildcard does not cover the bare host, so the `surface pages.dev` application names both, and an
     application with the wildcard alone stops the run), the publish paths,
     the attach path and the Worker's route. (The Worker's own `workers.dev` and preview flags are left
     to step 9, which sets them.)
  7. **The preflight** (item 1b): anonymous probes before any upload: the custom host's paths (the
     attach path among them), the production `pages.dev` host and a fresh random preview host
     (`preflight-<random>.<project>.pages.dev`), each needing Access's challenge. Any failure stops the
     run here, before any token or upload.
  8. **One narrow token** minted for the hour, named for the run and attempt, revoked in a `finally`.
  9. **`workers.dev` and previews off, every run, before the upload** (the simple deploy, item 3):
     `wrangler.toml` must say `workers_dev = false` and `preview_urls = false` (the deploy reads it and
     refuses anything else), the upload's metadata may carry no `workers.dev` or preview setting, and the
     script's subdomain is set to `enabled: false, previews_enabled: false` and read back. Every Workers
     custom-domain and route entry for the script is read too (review round 1 of pull request 101, item
     4): a preview setting on an entry that isn't `false` is set off on that entry and read back, and an
     entry still reporting previews on fails the run by name, nothing uploaded. No Workers
     custom domain may serve the script and no route on the zone may name it but its one pattern
     (either would be another way in for previews): one that does stops the run, nothing uploaded. On a
     first deploy there is no script to set yet, so it is first made as the **inert placeholder**
     (committed code: it answers 503 to everything and touches no data) with the store's initial
     migration, then set off as above, and its route made.
  10. **What is live, kept, before any write** (review round 1 of pull request 101, item 6): right after
      the inventory, before the setup's first write, the project's canonical production deployment and
      the Worker's deployed version (its one deployment at 100%) and migration tag, in the job's outputs
      (`kept_pages`, `kept_worker`), for the failure message.
  11. **No Durable Object migration in an ordinary deploy** (round 2, item 1), so the owner's one-tap
      rollback to the previous version can work (Cloudflare refuses a Worker rollback across a
      migration; the fake models it). `wrangler.toml` holds exactly the store's initial migration, which
      only the first deploy's placeholder sends; every later upload sends none, leaving the live tag as
      it is, and the live tag must be that initial one. The exact upload metadata is checked before it is
      sent (only the known keys, the store's binding exactly `wrangler.toml`'s, no class deleted, renamed
      or transferred, no secret but the owner's email, migrations as above); anything else is refused
      before the upload. Changing migrations is out of this pipeline entirely.
  12. **The web build straight to production** (the simple deploy, item 2): one Direct Upload deployment
      to the project's own configured production branch, read from the API, never a hardcoded name (the
      setup only gives a new project `main` as its first value); the answer must say `production` (a
      preview answer fails the run). Then the run waits (review round 1 of pull request 101, item 3) until
      the deployment's latest stage reports success and the project's canonical production deployment is
      this one; a stage that reports anything else, or still waiting after five minutes, fails by name.
      Only to the `surface` project.
  13. **The Worker at 100%** (the simple deploy, item 1; review round 2 of pull request 98, item 5). The
      uploader computes the sha256 of the exact module bytes it is about to send, compares it with the
      digest both build runners gave for the same bundle (`build.ts web-digest` gives `worker_sha256`
      beside `web_sha256`; `surface-web-match` needs the two runners to agree), refuses on a mismatch, and
      sends those same bytes as the script itself (`PUT .../workers/scripts/surface-snapshot`), with the
      full metadata as before: the store's binding, `wrangler.toml`'s variables and the deploy's own, the
      owner's email as a secret, and every binding type the live script has kept (`keep_bindings`: secrets
      always, and each type the script's settings list, so a secret or binding set outside the pipeline is
      never dropped; review round 1 of pull request 101, item 1). Before it is sent (review round 2 of
      pull request 101, item 2), the script's bindings are read from its settings with each one's type,
      name and target (the Durable Object class and namespace, a KV namespace, a bucket, a database, a
      service, a variable's text); the upload is refused, nothing sent, if any live binding is of a type
      this deploy can't keep and compare (it keeps `secret_text`, `plain_text`, `json`,
      `durable_object_namespace`, `kv_namespace`, `r2_bucket`, `d1`, `service`, `queue` and
      `analytics_engine`), if a name would collide (two live bindings, or two sent, under one name, or a
      name sent with another type than the live one's), or if one would be dropped; the store's binding
      stays on the same class, so its namespace stays. After it, the settings are read back and compared
      by type, name and target, not names only: every binding the script had and the upload didn't send
      must be there with the target it had, every one the upload sent with the target it sent (the
      store's on the namespace it had), and anything missing or pointed elsewhere fails the run naming it.
      **Secrets:** their names must all survive the upload; their values are kept by Cloudflare from the deployed script, not re-sent (the
      upload names `secret_text` in `keep_bindings` and carries no secret but `OWNER_EMAIL`, the one the
      deploy owns), and a value can't be read back, so the check is by name and type. Only to the
      `surface-snapshot` script. It is live at 100% as it lands.
  14. **Read back**: the deployed settings (`ATTACH_AUD` and `OWNER_EMAIL` among them), the migration tag
      unchanged, the store binding on the same namespace as before.
  15. **The smoke test** (`smoke.ts`; the simple deploy, item 4), with no credential that can read
      records: the Pages deployment reads back production with its build finished and is the project's
      live one; anonymous requests to the custom host's paths, the bare `<project>.pages.dev` host, the
      project's production domains (every domain the project lists, the custom domain among them), a
      random host under the `*.<project>.pages.dev` wildcard (`smoke-<random>`), the new deployment's
      own hash URL (read by its id, so it is probed even before the list shows it), and every deployment
      URL and every alias, branch aliases included, on every page of the paginated deployment list (review
      round 2 of pull request 101, item 1: all of them, not a sample) each get Access's challenge for the
      application covering them; each data route with its method (`GET`, `PUT` and `DELETE /snapshot`,
      `GET /snapshot/digest`, `POST /snapshot/attach`) asked anonymously and with a wrong-audience
      assertion and cookie (unsigned, naming another application's audience: no credential at all) gets
      Access's challenge, never an answer (review round 2, item 3); the app's page loads (the custom
      host's challenge leads to this team's Access login, which answers 200 with a page); the Worker's
      `workers.dev`, previews and every version URL off (below); and Access read back again. **The
      smoke test holds no credential that can read a record** and checks nothing as the owner: The owner's own sign-in is the acceptance check (he opens the app and signs in with his
      one-time PIN; nothing automated stands in for it).
  16. **A failure stops the deploy by name.** Nothing is rolled back, closed, restored or deleted. The run
      reads what is live again and fails with one message: what failed; which Pages deployment and
      Worker version are live now; and the previous Pages deployment and Worker version, by id, that may
      be put back with one tap each in Cloudflare's dashboard while Cloudflare still keeps them (Pages:
      Deployments, "Rollback to this deployment"; the Worker: Deployments, deploy that version), recorded
      before any write, so a failure anywhere after the inventory names them. It says plainly when a
      Worker rollback is not possible: on a first deploy (nothing to go back to), or when a Durable Object
      migration lies between the kept version and what is live (Cloudflare refuses a rollback across one).
      The records stay safe meanwhile, as above.
  **`workers.dev`, previews and version URLs, decided by the API** (item 2; review round 1 of pull
  request 98, item 4): Cloudflare documents error 1042 for more than a disabled `workers.dev` URL (a
  same-zone Worker fetch, a name with no Worker at all), so the answer proves nothing alone. The script's
  subdomain setting read back (`GET .../workers/scripts/<name>/subdomain`) is the gate: `enabled` turns
  the `workers.dev` host off, and `previews_enabled` turns off preview URLs, version URLs among them; a
  script with no setting there fails. The probe's host is built from what the API read (the script's
  name, the account's subdomain from `GET /workers/subdomain`), never from config; the script's
  `workers.dev` host, every version URL the API lists (`<first 8 of the version id>-<script>.<subdomain>.workers.dev`,
  from `GET .../workers/scripts/<name>/versions`, read only), each listed alias and the live version's
  own are each probed anonymously, twice with a short wait between, and must be refused with 1042. A
  script whose versions or live version can't be read fails: no stand-in host is probed in their place.
  Run by hand with `pi_box`, it then mints the Pi's token and seals it to the Pi.
- **`surface-cleanup`** (environment `surface-cloudflare`, always once the deploy job ran, nothing
  downloaded): it deletes nothing. An attach's leftovers (an Access policy or service token named
  `surface attach-consumer run <id> attempt <n>`, any run's) are reported by id only; they expired with
  their 35 minutes, and the owner may delete them by hand. A failed run's production deployment is named
  as residue under Access (never deleted). Then the account listed again and compared with the
  inventory, with the plan's standing rules (Access covering everything above, the exporter's policy
  Service Auth); every Pages deployment's hosts and aliases, old ones included, probed for Access's
  challenge; then Access, the CNAME and the Worker read back again; then, after a deploy that passed,
  GitHub's required checks (`smoke.ts required-checks`).
- **`surface-attach`** (environment `surface-cloudflare`, by hand with `exporter_client_id` and
  `pi_token_id`, nothing installed, one run that waits up to 30 minutes; item 3, round 2 item 3, review
  round 1 of pull request 98 item 3). The job holds the setup token, inside the trust boundary above.
  What the check guards against is attaching a stale, rotated or wrong token, not a leaked one: whoever
  holds the candidate's current secret can prove with it. The check is a fresh, single-use receipt only
  Access can let the Pi make, everything on the `surface attach` application:
  - bound to the expected account and the candidate's immutable token id (the simple deploy, item 6):
    the one account the setup token sees (it must see exactly one), holding the app's zone and the Pi's
    token; the service token looked up once by its client id and checked against the Pi's token (as
    before), and from then on every read and write names its token id, and each read must still give
    that client id. Its state read: it must read `enabled: true`; its `client_id`,
    `client_secret_version`, `updated_at` and `expires_at` must all be there;
    `previous_client_secret_expires_at` null or absent means never rotated. While it is present and in
    the future the candidate still accepts its previous secret, and the attach refuses, saying to run
    the attach again once the grace period ends;
  - the setup, which only creates or verifies (an Access object that differs stops the run, unchanged);
  - a random 256-bit nonce and a random challenge id made in the run, the nonce kept only in its memory;
  - the run's own throwaway service token (`surface attach-consumer run <id> attempt <n>`, its secret
    only in the run, masked), made for 35 minutes (the shortest that covers the attach's 30-minute bound
    and its close; one that would outlive that is refused), and one Service Auth policy of its own
    naming exactly that token and the candidate. The `surface attach` application must read exactly the owner's policy alone first;
    anything else refuses and nothing is made. The run's policy is then added after the owner's, the
    application read first and compared (anything else there refuses, nothing written) and read back
    after. The publish application is not touched before the receipt is consumed;
  - the challenge opened in the Durable Object, `POST /snapshot/attach` (op `open`: the challenge id,
    the nonce's sha256, the candidate's client id, the creation time and the expiry, at most 30
    minutes), as the throwaway token: no Worker secret or variable changes, so the live Worker version
    stays the same throughout. The Worker takes that path only with an assertion of exactly the attach
    application's audience (`ATTACH_AUD`, a plain variable the deploy sets), refuses those assertions on
    every other route, and keeps one open challenge at a time;
  - **on the Pi, `pi.ts prove`** while the run waits: `POST /snapshot/attach`, op `prove`, with the
    pending service token, through the attach application (the run's policy names it). The Worker takes
    the prove only when the assertion verifies, its `aud` is exactly the attach application's audience,
    its `common_name` equals the candidate's client id the challenge names (with no email), and it was
    issued in or after the second the challenge was created in (review round 2 of pull request 98, item
    4: the challenge is single use, so the same second is safe) and within the last five minutes; the
    Durable Object records a receipt once (a second prove gets nothing). The answer names the current
    challenge id, which `prove` prints: it must be the one in the attach run's log;
  - the run completes only by consuming that receipt, atomically, for its own nonce and challenge id (op
    `consume`, as its throwaway token): a nonce whose hash isn't the challenge's, another challenge id or
    another consumer finds nothing, and a receipt is consumed once (two at once: one wins);
  - at once, the throwaway things turned off: the challenge closed (op `close`), the run's own policy
    taken off the attach application (only its own id; the rest as read) and deleted, the throwaway
    token deleted, each read back gone. Then the candidate's state is read again and must equal the first
    read in every field, the grace included, and read `enabled: true`: a rotate-then-prove never attaches;
  - only then the `surface exporter` Service Auth policy pointed at the candidate: made and added after
    the owner's on the publish application when there is none (the application read first and compared),
    or, when there is one naming exactly one other token, moved to the candidate; its include names only
    the candidate. Review round 2 of pull request 98, item 4: immediately after that write the candidate
    is read a third time, and if anything changed (its id, its secret's version, `enabled`, which must be
    there and `true`, or the previous secret's expiry) the candidate is taken back off the policy (a policy
    the run made is taken off the publish application and deleted; one it moved names the token it named
    before again) and the run stops by name. The publish application's whole policy set (the application's
    own named fields, and each policy it carries by id, name and named fields) is read before the write
    and after it: after, it must be exactly the owner's policy as it was, then the exporter's naming the
    candidate only. Then the policy is read back on the publish application alone. **This guard is
    point-in-time**: it shows the candidate unchanged at those reads, not that it stays so after the run
    (a later rotation or a leak is outside it, as the trust boundary above says). Then the Worker's `PUBLISHER_CLIENT_ID` and `PUBLISHER_TOKEN`, the publisher value
    sealed to the Pi's box key (the artifact `surface-publisher-box`, a day), older exporter tokens
    deleted, and Access read back and the full Access and `workers.dev` probe set run;
  - on any failure the run stops and fails by name, saying what it left (for one, the exporter policy
    already moved with the Worker's publisher secrets unchanged, so the candidate can't publish: run the
    attach again). Nothing is restored: the run only ever takes its own policy and token back off (and,
    above, the candidate off the exporter policy). Its own throwaway token and policy are held by their
    exact ids as each create returns (the ledger, written to the step's outputs), and the job's
    `if: always()` step deletes exactly those ids, the run's own policy (taken off the attach application
    first) before its token, each only when it reads back named for this attempt. That is the only
    delete in the pipeline: never a deployment, a script, a project, an Access application, a DNS record
    or a route. The Pi's token is revoked whatever happened.
- **On the Pi** `pi.ts prove` sends no cookies (`credentials: "omit"`), only the service token's two
  headers.
- **On the Pi** (`surface/deploy/pi.ts`), as before; `prove` records the receipt above and prints the
  challenge id it answered, to compare with the attach run's log.

**The web app's build, and what it closes** (item 5; round 2, item 7). The web app is served on the
origin where the owner is signed in, so script in it would run in his Access session. No npm build tool
decides those bytes: the trusted job bundles them itself from this repository's source and the vendored
packages, each file of which is pinned by sha256 in a committed manifest and reviewed like code (a change
to `app/vendor` without its manifest fails CI's lint and stops the build), with macros off everywhere.
And the whole web build is pinned to a reviewed digest committed in `app/web.pin.json`: the build jobs
and the deploy refuse any other bytes. A pull request that changes the vendored folder, its manifest or
that digest (so any change to the browser code, its packages, the key list or the talk link) must say
"Browser code changed" in its description (`check_pr.py` enforces it once it runs from `main`), so the
owner's Ship tap is the approval of exactly that code. `app/scripts/vendor.ts` remakes the folder by hand
from `node_modules` and checks that the bundle from `app/vendor` reads exactly the same modules, byte
for byte. A malicious package version can still be vendored, but only through a pull request whose
manifest diff names each changed file and says "Browser code changed", never silently through an
install. No content policy can block top-level navigation (the page can still send the browser
elsewhere), so that residual rests on the reviewed vendor diff and the Ship tap.

**The sealed boxes.** The owner's token never leaves the `surface-cloudflare` jobs, and nothing passes
between jobs sealed any more (round 2, fix 1c: the deploy-key job and its box are gone; the trusted job
uploads with its own token). What still travels sealed goes to and from the Pi: an ephemeral X25519
key, HKDF-SHA256, AES-256-GCM (`box.ts`), each box saying what it holds.
- To the Pi: a token for 15 minutes allowed only Access service tokens, sealed to the Pi's own key
  (the environment variable `SURFACE_PI_BOX_KEY` holds the public half; the private half was made on
  the Pi and stays there), an artifact for a day.
- Back to the Pi: the publisher value, sealed by the attach run to the same Pi key. The attach run
  makes it because only a token with Workers access can set the Worker's `PUBLISHER_TOKEN`; it travels
  to the Pi only sealed. The shared secret is kept: `GET /snapshot/digest` has no signature to check,
  and the publisher header is its second factor beside the service token.
Cain carries each box (`gh run download`, then over ssh's standard input to `pi.ts`); whoever carries
it sees ciphertext only.

### The checklist, in order

1. **This change lands** (a Ship tap). Nothing runs on Cloudflare yet: every Cloudflare job waits for
   `SURFACE_HOSTNAME`.
2. **The Pi, once.** First a Cain change adds the three surface lines to his `backup_exclude`
   (`surface/box.key*`, `surface/keys/surface.key*`, `surface/publisher.env*`) and is installed: until
   then `pi.ts init` refuses. Cain clones this repository to `/data/surface/harness` in Cain's App
   container and runs `pi.ts init` (in an empty folder: it makes fresh keys only). He creates the
   `surface-cloudflare` environment (only `main`) and sets its variable `SURFACE_PI_BOX_KEY` to the box
   key it printed, and opens a pull request putting the exporter's key-list entry on its own line in
   `surface/public-keys.txt` (the one list the Worker's deploy and the app's build both read; the
   deploy refuses to run until it holds an active key); `bun run surface/export --key-match --key
   /data/surface/keys/surface.key --pub surface/public-keys.txt` must say it is listed and active. That
   pull request lands by a Ship tap.
3. **The owner's steps 1 and 2** (the domain, the token and two secrets). Cain sets `SURFACE_HOSTNAME`
   and runs the surface workflow on `main` with `pi_box` on. The first run may
   stop at "the Pages custom domain is not active yet" (nothing deployed, nothing served): run it again a
   few minutes later. Until the attach run the Worker answers 503 to everything (its publisher secrets
   are blank) and no upload can pass Access (no exporter policy).
4. **The Pi's publisher step** (within 15 minutes of that run): `gh run download <run> -n surface-pi-box`,
   then `pi.ts publisher < surface-pi-box.json` on the Pi, which prints the client id and the Pi token's
   id. Then the surface workflow by hand with `exporter_client_id` and `pi_token_id` set to those two
   (the attach run), and while it waits (its log says when, with the challenge id), `pi.ts prove` on the
   Pi, which prints the challenge id it answered: the two must be the same. The run completes on its own; then `gh run download <that run> -n surface-publisher-box` and `pi.ts finish <
   surface-publisher-box.json` on the Pi. All of it is Cain's; the owner does nothing here. Then a run of
   the surface workflow on `main`. After `finish` the Pi has no box key: `pi.ts new-box` makes a new one
   (and a new `SURFACE_PI_BOX_KEY`) before any later publisher step.
5. **Smoke test.** The deploy job's own smoke test (step 15 above), the cleanup job, and on the Pi
   `pi.ts smoke --empty-ok`.
   - Each probe must get Access's challenge for the application covering it (fix 2 of round 1: a 302 to
     this team's login whose `kid` is that application's audience, or a 403 Access itself served); a 403
     from the Worker or Pages, a 404, a 5xx after its retries, a 200 or another redirect fails. The
     Worker's `workers.dev` setting must read back off through the API (the gate), and its
     `workers.dev` host and every version URL must then give Cloudflare's error 1042, twice; no answer
     fails.
   - The live account, the same read back as before the deploy, with the Worker now required.
   - **Follow-up 7:** GitHub's rules for `main` list `bun`, `pytest` and `pr` as required checks from
     GitHub Actions (so the idempotence and corpus gates in the `bun` job bind every merge).
   - **Follow-up 12, on the Pi:** with the service token and the publisher header, GET `/snapshot` is
     the Worker's own 403 ("not the owner", never a redirect, never a body), GET `/snapshot/digest`
     is 200 with exactly the digest's four fields (404 before anything is stored, with `--empty-ok`),
     and `/` holds nothing of a snapshot (there, the hostname's application refuses the token).
   Stop if any check fails, and put the previous Pages deployment and Worker version back with one tap
   (the failure message names them) or fix forward; no record upload until all pass.
6. **A synthetic snapshot.** `pi.ts synthetic` on the Pi: the synthetic record (made-up rows only,
   `export/fixtures/synthetic`) as a git checkout with an upstream beside it, its dry run with the
   fixture config and terms (committed in this repository), and its upload with exactly that dry run's
   approval, `--first-upload` into the empty store. Then `pi.ts smoke` (the digest now 200) and the
   surface workflow again; and Cain opens the hostname in a fresh browser profile, signs in by PIN
   (the code from the owner's mail, his own rule: codes are Cain's to enter) and sees the two rows.
7. **Dry run on the real record, read by the owner.** On the Pi, with the owner's private terms
   file and config:
      `bun run surface/export --record <record> --private-terms <file> --config <file> --key <dir>/surface.key --dry-run --report <private file outside any repository>`
   (or `--report` alone, for `~/surface-dry-run.private.txt`). The owner reads the snapshot it
   prints, the threads per area, and the private report file (the capitalised words replaced, the
   unknown words, and the lower-case words that are also names) before the first upload, and adds
   terms, names, areas and allowed words until nothing on it should stay home and `--strict` passes
   (every unknown word now fails it, in any field), committing each change to the config and terms
   files (ninth round: an input not committed means no revision, so no approval); then deletes the
   report file (the signed-bytes file beside it stays until the upload). The dry run's last line on
   stderr, and the report's second line, give the approval flags for exactly the bytes he read. **Dry-run output, the report file above all, is never relayed anywhere**: no chat, no
   Discord, no record item, no pull request, no job report, no agent; it is read on the Pi only.
   Nothing real is uploaded until he says so.
8. **The first real `--put`** (the publish runbook). On the Pi, with `publisher.env`'s four variables set:
      `bun run surface/export --record <record> --private-terms <file> --config <file> --key <dir>/surface.key --put https://<custom hostname>/snapshot --approved <file> --approve <digest>`,
   with the flags the dry run he read printed, within 24 hours of its `made_at` (after that the approval
   has expired: dry run again). This first one adds `--first-upload --replaces <the synthetic
   snapshot's identity>` (`pi.ts synthetic` printed it): this machine has no record of a real upload
   yet (the synthetic step keeps its own apart, in `/data/surface/synthetic/uploaded.json`), and the
   store holds only the synthetic snapshot, which a first upload may replace only when named. It first runs `git fetch` in the record checkout (ninth round): if the
   fetch fails it stops with exit 2, nothing sent (check the Pi's network and the record's remote, then
   run it again); if the fetch shows the checkout behind its upstream, it stops the same way ("not at
   its upstream branch's tip": pull, dry run again and read it). It refuses too when the commit of the
   last stored upload (`surface.last-upload.json` beside the key) is not an ancestor of this one. If
   anything else changed since the dry run, it stops with exit 2 and nothing sent: dry run again and
   read it. It prints `200 stored <time> (snapshot <id>)`; then the owner opens the app.
9. Wire the record keeper to run the exporter with `--put` after each change to the open list (a
   later change to Cain's App, not this one). Every `--put` needs an approval digest now, so this
   step needs the owner's decision first on how later uploads are approved.

**What protects what.** GET `/snapshot` is protected by Access (only the owner's identity gets
through) and by the Worker's own check of Access's assertion (the owner's email, below); the
exporter's service token is refused there. The exporter reads only `GET /snapshot/digest`: the
stored snapshot's digest, `seq`, `commit` and `key_id`, no text. The public
key gates PUT only: it proves an upload was signed by the exporter's private key, and does nothing
for who can read. DELETE `/snapshot` (the owner's reset) needs the owner's identity, the held
snapshot's identity in `X-Surface-Reset` and an exact `Origin`.

### Deploy follow-ups

To settle before or during the deploy, beside the checklist above:

- **One public key, checked, and the rotation path.** `--key-match` (step 2) checks the exporter's
  key is in `surface/public-keys.txt`, the one list the Worker and the app both take theirs from (ninth
  round), and both verify under the entry a snapshot's signed `key_id` names. To rotate: make the new
  pair (`--keygen` into a new folder), add its `surface.pub.entry` beside the old key in the file and
  deploy (the Worker and Pages), check with `--key-match` against the new key, copy
  `surface.last-upload.json` from the old key's folder into the new one (it holds only the last
  commit, its seq and its identity; tenth round: without it a `--put` needs `--first-upload` and an
  empty store), switch the exporter to the new private key and upload, then mark the old entry
  `:retired` in the file (or remove it), deploy, and delete the old private key. Tests cover each step,
  including the old key refused once retired or removed.
- **A stolen key.** Mark its entry `:retired` in `surface/public-keys.txt` and deploy: the Worker refuses its
  uploads, the app refuses its snapshots, and whatever it stored, however far ahead dated or
  numbered, is replaced by the next valid upload (follow-up 1: even at the same seq and commit, the one
  way past the one-snapshot-per-revision rule, and only from an active key).
- **The public key gates PUT only, and a Worker without one is unhealthy.** Without a usable
  `SNAPSHOT_PUBLIC_KEYS` (malformed, or no active key) the Worker answers every route 503 naming it
  (tenth round, follow-up 5: GET and the digest included, so a deploy that lost its keys shows at
  once), and the post-deploy check compares the deployed list with the file. GET serves what it
  holds; a snapshot held under a key since retired is refused by the app until replaced. Follow-up 5
  asked to consider base64 for `--var`: not taken. The list is plain base64 entries with colons and
  commas, and the post-deploy check reads back what was deployed and compares it with the file byte
  for byte, which catches any mangling `--var` could do; one format stays one format.
- **An equal `made_at` is accepted** when neither snapshot carries a revision: a PUT whose `made_at`
  equals the stored one replaces it; only an older one is 409. With revisions, one snapshot per
  revision (the store's order, step 4).
- **workers.dev and previews, on the account.** The `workers_dev` and `preview_urls` checks in CI
  read only `wrangler.toml`; the smoke test reads the live script's setting through the API, where the
  dashboard can turn either on whatever the file says, and probes the host itself.
- **Review round 1 of pull request 101, against the live API.** Checked only against the fake built from
  Cloudflare's documentation: that `keep_bindings` takes non-secret binding types (`kv_namespace`,
  `plain_text`, `durable_object_namespace`) beside `secret_text` and keeps what the upload doesn't carry;
  that a Pages project's `domains` list holds its production domains; that the deployment's
  `latest_stage` moves through a pending status to `success`. Cloudflare documents no preview setting
  on a Workers route or custom-domain entry, so the per-entry check (item 4) writes only when an entry
  reports one that isn't `false`; on today's API it reads and finds none, and the script-level
  `previews_enabled: false` with the refusal of any custom domain or extra route stays the guard.
- **The digest route's residual exposure (follow-up 11).** GET `/snapshot/digest` answers, to the
  exporter's credentials (the service token and the publisher header, both on the Pi only) and to the
  owner, four values: the snapshot's identity (the SHA-256 of its signed bytes), the record's commit
  hash and its seq (the record's count of commits), and the key id (public anyway, in
  `surface/public-keys.txt`). None of them is text from the record. What they do give whoever holds
  both credentials: how many commits the record has (its pace of change), and the ability to confirm
  a guess, a whole snapshot's exact signed bytes or a commit hash, which is only possible with that
  snapshot or that commit already in hand. Kept as is: the read-back (follow-up 8) and the first
  upload's empty-store check (follow-up 4) need the identity and the seq, and a match or no-match
  answer would confirm guesses all the same.
- **Piece two's writes.** Every write route added in piece two needs a custom header plus an exact
  `Origin` check, beside Access (the owner's reset, tenth round, is the first: `X-Surface-Reset` and
  `Origin`).

### The Worker's settings

All from Worker variables and secrets; none is in the code.

- `SNAPSHOT_PUBLIC_KEYS` (variable): the key list (The signature, Key lists): `<key id>:<raw
  base64>` entries, comma-separated, `:retired` after a key that may no longer sign (one active key,
  except during a rotation). Ninth round: never set by hand or in `wrangler.toml`; the deploy job
  (`deploy.ts`) sends `surface/public-keys.txt`'s list as a binding of the Worker's upload.
- `STORE_NAME` (variable, default `latest`): the store object's name; a new name starts an empty
  store (Recovering, below).
- `ACCESS_TEAM_DOMAIN` (variable, passed by the deploy job from the setup, never in `wrangler.toml`):
  `https://<team>.cloudflareaccess.com` (given without
  `https://`, or with `http://`, it is normalised to that form). The Worker fetches the team's
  signing keys from `<team domain>/cdn-cgi/access/certs` (cached ten minutes) and requires the
  assertion's issuer to be the full https form. A key id the fetched set lacks is remembered for a
  minute and refused with 403 without fetching again, so the key set is fetched at most once a
  minute for unknown keys.
- `ACCESS_AUD` (variable, passed by the deploy job from the setup): the audience tag of the `surface
  publish` application, the one that decides `/snapshot` and `/snapshot/digest` (comma-separated if more
  than one).
- `OWNER_EMAIL` (secret, set by the deploy job through the API, from `SURFACE_OWNER_EMAIL`): the one identity
  whose assertion may GET `/snapshot` (the full body) and DELETE it.
- `PUBLISHER_CLIENT_ID` (secret, set by the attach run from the id `pi.ts publisher` printed): the exporter's service token
  Client ID; Access puts it in the assertion's `common_name`, and only that may PUT (review round 1 of
  pull request 101, item 2: by `common_name` only, never `sub`, and never beside an email). It (with the publisher header) may also read `GET /snapshot/digest`, and never GET
  `/snapshot`: Access lets the token through only on the `surface publish` application's two paths
  (round 2, fix 5), and it can't tell methods apart there, so the Worker refuses it everywhere but
  those two, and the Pi's smoke test proves that live (Deploy, step 5). The Worker
  compares the `common_name` in constant time, and refuses with 403 when it is not a non-empty string.
- `PUBLISHER_TOKEN` (secret, made and set by the attach run, sealed to the Pi): the value `--put` sends in
  `X-Surface-Publisher` (the exporter's `SURFACE_PUBLISHER_TOKEN`).
- `ATTACH_AUD` (a variable, set by the deploy job from the setup; review round 2 of pull request 97,
  item 3): the `surface attach` application's audience tag. No attach secret exists any more: the
  challenge lives in the Durable Object, so the live Worker version never changes during an attach.
  `POST /snapshot/attach` (the one other path the Worker answers, POST only) takes only a verified
  assertion of exactly that audience naming a service token and no email, issued in the last five
  minutes, never the exporter's own token: op `open` (a challenge id, the nonce's sha256, the
  candidate's client id, a creation time within a minute of the Worker's clock, an expiry at most 30
  minutes after it; one open challenge at a time, 409 otherwise), op `consume` (the challenge id and the
  nonce, by the same token that opened it: 200 with the challenge id, the client id and `iat`, 404 with
  no receipt yet, 409 once used, 410 expired, 403 for another nonce, challenge or token), op `close`, and
  (review round 1 of pull request 98, item 3) op `prove`, the Pi's: taken only when the assertion's
  `common_name` equals the open challenge's candidate client id, its `aud` is exactly `ATTACH_AUD`, it
  carries no email and it was issued in or after the second the challenge was created in (review round 2
  of pull request 98, item 4: the challenge is single use) and within the last five minutes; it records the receipt once (200 `{recorded, challenge}`, then 409), 410 when
  expired, 404 when no challenge is open. The path answers before the check for blank settings (on a
  first attach the publisher secrets are still blank). The old prove on `GET /snapshot/digest` with
  `X-Surface-Attach: prove` is gone: that request is the usual digest route. Every other route refuses an
  assertion of the attach application's audience.

What it checks. **The identity rules (round 2, fix 7)**, every one read from the verified assertion
(`Cf-Access-Jwt-Assertion`, checked against the team's certs: its signature, `aud` equal to this
application's, `iss` and `exp`), never from a request header such as
`Cf-Access-Authenticated-User-Email`, all in one table (`routeAllows`, review round 1 of pull request
101, item 2): a data route takes only the owner, the assertion's email equal to the owner's address, and
refuses an assertion with no email (a service token's, whatever its `common_name`) or with a
`common_name`; the exporter's publish route, PUT `/snapshot`, takes only the exporter's service token by
its `common_name` (no email) with the publisher header, and its read-back, GET `/snapshot/digest`, the
owner or the exporter the same way; the reset also needs the exact `Origin` and its own header. The
attach's consume side holds no records and keeps its own rule (below). No `Access-Control-Allow-*` header is ever sent and OPTIONS answers 405, so another site's page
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
  signed fields and `sig` with version 2, the app and the purpose, a signature that verifies under the
  listed entry its signed `key_id` names, that entry not retired (else 403, one message for both since
  the eighth round, so the answer doesn't say which keys still count), a `made_at` no more than 5 minutes ahead of the Worker's clock and no more than 24
  hours behind it (else 400, saying which), and the store's order (above; else 409), that last check
  and the write being one atomic step in the Durable Object. It stores the signed snapshot and the
  time it received it, and every answer names the snapshot identity it holds (`id`): 200 `{stored,
  id, received_at}` (with `replaced_retired` when it cleared a retired key's snapshot), 200 `{stored,
  id, received_at, already: true}` for the same snapshot again, 409 `{error, id, made_at}`.
- **DELETE `/snapshot`** (tenth round, follow-up 1: the owner's reset) needs the same assertion
  check and the owner's email (the exporter's credentials are refused), an `Origin` header that is
  exactly `APP_ORIGIN` (the variable the deploy job passes, `https://<SURFACE_HOSTNAME>`; blank, the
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

- **The owner's reset** (tenth round): DELETE `/snapshot` from his own signed-in session, with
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

1. Make a new key pair on a clean machine: `bun run surface/export --keygen <new dir>` (on the Pi,
   `pi.ts init --dir <new folder>`), and copy `surface.last-upload.json` beside it (it holds no secret).
2. Retire the old key in the key list (ninth round: one file, `surface/public-keys.txt`, which the
   Worker's `SNAPSHOT_PUBLIC_KEYS` and the app's `EXPO_PUBLIC_SURFACE_PUBLIC_KEY` both come from):
   change the old entry to `<old id>:<old key>:retired` and add the new entry, by a pull request. Check
   with `--key-match --key <new dir>/surface.key --pub surface/public-keys.txt` (exit 0).
3. Redeploy the Worker and Pages (Deploy, above: a push to `main` with the deploy jobs on), so both
   refuse the old key: the Worker answers its uploads 403, the app refuses its snapshots.
4. Publish a replacement snapshot with the new key: a dry run with `--key <new dir>/surface.key
   --report <private file>`, read it, then `--put` with its approval. The Worker replaces whatever the old key wrote, however far
   ahead it is dated or numbered (`replaced_retired`).
5. If the upload credentials may be out too, rotate them as well: a new Access service token
   (`SURFACE_ACCESS_CLIENT_ID`, `SURFACE_ACCESS_CLIENT_SECRET`, and the Worker's `PUBLISHER_CLIENT_ID`)
   and a new `PUBLISHER_TOKEN` (`SURFACE_PUBLISHER_TOKEN` on the exporter's side): `pi.ts init` (a new box
   key, if `finish` deleted the last), the surface workflow by hand with `pi_box`, then `pi.ts publisher
   --rotate` on the Pi, the attach run with the new ids (which moves the exporter's policy to the new
   token, sets a new publisher value and deletes the old token), then `pi.ts finish`.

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
