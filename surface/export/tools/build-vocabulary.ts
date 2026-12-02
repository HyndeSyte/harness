// Builds export/vocabulary.txt, the lower-case allow list of the unknown-word check (Cain 0.21.0,
// fixes): SCOWL's English word lists at sizes 10, 20 and 35 (the common sizes, ranked by how often a
// word is used), as packaged by the npm package wordlist-english 1.2.1 (MIT; the word lists under
// SCOWL's own permissive licence, kept whole in the file's header). Only all-lower-case a to z words;
// every word that is also a name (names/given-names.txt, names/surnames.txt, either section of
// name-words.txt) and every month and weekday is left out. Prints the name-list words the rule in
// name-words.txt's header sends to its [common] section (the ordinary words of SCOWL's sizes 10 and 20,
// and the size 35 words that are surnames only), for a person to paste. Read only by this script and a
// test; the exporter reads vocabulary.txt.
//   npm pack wordlist-english@1.2.1 && tar xzf wordlist-english-1.2.1.tgz
//   bun surface/export/tools/build-vocabulary.ts <the unpacked package folder>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CALENDAR_WORDS, parseNameWords, parseWordList } from "../lib";

export const VERSION = "1.2.1";
export const INTEGRITY = "sha512-vaiQQiu95UeON0WZFtiTrWfZmIiUd2rhrhMCBeEzwq3oTVzHCX8naGCqv/smSspE9kH2sN+E8lZyV0JZjqSzGw==";
// Given names that are words too but read as a person's name in a task line: left out of [common].
const NICKNAMES = ["ken", "chuck", "cam"];

const pkg = process.argv[2];
if (!pkg) throw new Error("usage: bun surface/export/tools/build-vocabulary.ts <unpacked wordlist-english folder>");
const meta = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
if (meta.name !== "wordlist-english" || meta.version !== VERSION) throw new Error(`need wordlist-english ${VERSION}, got ${meta.name} ${meta.version}`);
const here = join(import.meta.dir, "..");
const words = (f: string) => new Set(parseWordList(readFileSync(join(here, f), "utf8")));
const given = words("names/given-names.txt"), surnames = words("names/surnames.txt");
const nameWords = parseNameWords(readFileSync(join(here, "name-words.txt"), "utf8"));
const size = new Map<string, number>();
for (const dialect of ["english", "american", "british"])
  for (const n of [35, 20, 10])
    for (const w of JSON.parse(readFileSync(join(pkg, `${dialect}-words-${n}.json`), "utf8")) as string[])
      if (/^[a-z]+$/.test(w)) size.set(w, n);
const isName = (w: string) => given.has(w) || surnames.has(w) || nameWords.all.has(w);
const vocabulary = [...size.keys()].filter((w) => !isName(w) && !CALENDAR_WORDS.includes(w)).sort();
const header = [
  "# The lower-case allow list of the unknown-word check (surface/README.md, Unknown words). Built by",
  "# surface/export/tools/build-vocabulary.ts; don't edit by hand.",
  "#",
  "# Source: SCOWL (Spell Checker Oriented Word Lists, http://wordlist.aspell.net/), English, American",
  "# and British words of sizes 10, 20 and 35, as packaged by the npm package wordlist-english",
  `# ${VERSION} (https://registry.npmjs.org/wordlist-english/-/wordlist-english-${VERSION}.tgz, integrity`,
  `# ${INTEGRITY}).`,
  "# Kept: words of lower-case a to z only. Left out: every word that is also a given name or surname",
  "# (names/given-names.txt, names/surnames.txt, name-words.txt) and the months and weekdays.",
  `# ${vocabulary.length} words. Lower case only: a capitalised word is judged by common-words.txt and`,
  "# allow_words, never by this list.",
  "#",
  "# Licence (SCOWL's, as the package's Copyright file gives it):",
  ...readFileSync(join(pkg, "Copyright"), "utf8").replace(/\r\n/g, "\n").trimEnd().split("\n").map((l) => (l ? "#   " + l : "#")),
  "",
];
writeFileSync(join(here, "vocabulary.txt"), header.join("\n") + vocabulary.join("\n") + "\n");
const common = [...size.keys()]
  .filter((w) => (given.has(w) || surnames.has(w)) && !nameWords.all.has(w) && !CALENDAR_WORDS.includes(w) && !NICKNAMES.includes(w))
  .filter((w) => size.get(w)! <= 20 || !given.has(w))
  .sort();
console.error(`wrote ${vocabulary.length} words; ${common.length} name-list words for name-words.txt [common]:`);
console.log(common.join(" "));
