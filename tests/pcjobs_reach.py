"""What the PC worker's Windows tests reach, read from the code, failing closed.

tests/test_security_ci.py (test_everything_the_windows_tests_reach_is_on_the_list) checks that
.github/ci/pcjobs-paths.txt covers everything this finds, starting at cain/tests/pcjobs.test.ts.
Not a test file itself.

It reads TypeScript with a small tokenizer (strings in any quotes, templates, comments and
regular expressions told apart) and follows:
- imports (static, dynamic and require): a relative one is followed, a bun: or node: builtin is
  fine, anything else (a package) is a problem unless the caller allows it by name;
- node:fs (its sync, callback and promise reads, fs.promises included), node:path, node:url and
  node:child_process, however they are bound: import, import * as, a default import, CommonJS
  require (x = require("m"), { a, b: c } = require("m"), x = require("m").f, require("m").f(...)),
  TypeScript's import x = require("m") and await import("m"). Any other require or import of them,
  or one of their functions handed on as a value, is a problem;
- every path built from where a file sits (import.meta.dir, import.meta.url, __dirname, and
  names defined from them, in their scope): join, resolve and dirname on it, new URL relative
  to import.meta.url, a template starting with it. Each must resolve, with literal parts only,
  to a path that exists; a file it reaches is followed, a folder must be covered as a folder;
- every join or resolve on any other base: the base must be one the caller allows, with a
  reason (a temp folder, a path the worker gets at run time), and a name defined from such a join
  carries its base;
- every argument of a read (readFileSync and the other fs reads, Bun.file: the first, a copy's
  first two) and of a spawn (spawn, exec, Bun.spawn, the test rig's sh: all of them, arrays and
  objects opened, the ones held in names too): a literal or a path here is followed, anything else
  is a problem unless the caller allows that argument ("unresolved", with a reason). Names
  defined from literals are followed to where they are read or started, unless assigned again;
- every literal in any quotes that names a folder of this repository or /opt/cain/, or equals a
  path that exists here (a file at the root included): each must exist, or the caller allows it;
- in a shell script, /opt/cain/ paths (Cain's image, cain/rootfs/opt/cain here), relative paths
  (from the script's folder or the repository's root) and words naming a file or folder at the
  root, comments left out; a path built on a variable or a command's output ($DIR/x, ${DIR}/x,
  $(dirname "$0")/x) is a problem unless allowed;
- for each TypeScript file reached, the nearest bunfig.toml, package.json, bun.lock, bun.lockb
  and tsconfig*.json bun would resolve, where they exist, and what each tsconfig extends, in turn;
- always, where they exist: the root's bunfig.toml, package.json, bun.lock and bun.lockb, the root's
  and cain/'s tsconfig.json and .env files (ALWAYS; the list names each whether it exists or not).
Anything it can't resolve is a problem, never dropped.
"""
from __future__ import annotations

import bisect
import functools
import os
import pathlib
import re
from dataclasses import dataclass, field

START = "cain/tests/pcjobs.test.ts"
OPT_IN_REPO = "cain/rootfs/opt/cain"
TOOLCHAIN = ("bunfig.toml", "package.json", "bun.lock", "bun.lockb")
BUILTIN = ("node:", "bun:")
# Files bun loads without any code naming them, listed whether they exist or not, so a pull request
# that creates one runs the tests: the root's toolchain (bun test runs at the root, so these hold even
# where a nearer copy exists), the root's and cain/'s tsconfig.json, and the .env files bun reads.
ENV_FILES = (".env", ".env.test", ".env.local", ".env.test.local")
ALWAYS = (*TOOLCHAIN, "tsconfig.json", "cain/tsconfig.json", *ENV_FILES, *(f"cain/{e}" for e in ENV_FILES))
# node:fs's reads: the sync ones, and the callback and promise ones (the same names in both).
SYNC_READS = {"readFileSync", "readdirSync", "existsSync", "statSync", "lstatSync", "openSync", "realpathSync",
              "opendirSync", "createReadStream", "copyFileSync", "cpSync", "accessSync", "readlinkSync", "watch",
              "watchFile"}
ASYNC_READS = {"readFile", "readdir", "stat", "lstat", "open", "opendir", "access", "copyFile", "cp", "realpath",
               "readlink", "exists"}
SPAWNS = {"spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"}
TRACKED = ("fs", "fs/promises", "path", "path/posix", "path/win32", "url", "child_process")


class ScanError(Exception):
    pass


# ---- tokens ------------------------------------------------------------------------------------

@dataclass
class Tok:
    kind: str                    # id, str, tmpl, num, p (punctuation), re
    text: str                    # as written
    pos: int
    value: str = ""              # str: its value; tmpl: its text when it has no ${}
    parts: list = field(default_factory=list)   # tmpl: str and token lists, in order


_ID = re.compile(r"[A-Za-z_$][\w$]*")
_NUM = re.compile(r"\d[\w.]*")
_PUNCT = re.compile("|".join(re.escape(p) for p in (
    "...", "===", "!==", "**=", "<<=", ">>=", ">>>", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.",
    "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<", ">>", "**")) + "|.", re.S)
_REGEX_AFTER = {"return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else",
                "yield", "await"}
_ESC = {"n": "\n", "t": "\t", "r": "\r", "0": "\0", "b": "\b", "f": "\f", "v": "\v"}


def _unescape(s: str) -> str:
    out, i = [], 0
    while i < len(s):
        if s[i] == "\\" and i + 1 < len(s):
            n = s[i + 1]
            if n == "u" and s[i + 2:i + 3] == "{":
                j = s.index("}", i)
                out.append(chr(int(s[i + 3:j], 16)))
                i = j + 1
            elif n == "u":
                out.append(chr(int(s[i + 2:i + 6], 16)))
                i += 6
            elif n == "x":
                out.append(chr(int(s[i + 2:i + 4], 16)))
                i += 4
            elif n in "\r\n":
                i += 2
            else:
                out.append(_ESC.get(n, n))
                i += 2
        else:
            out.append(s[i])
            i += 1
    return "".join(out)


def tokenize(src: str, start: int = 0, in_template: bool = False) -> tuple[list[Tok], int]:
    """The tokens of src from start; inside a template's ${, up to the } that closes it."""
    toks: list[Tok] = []
    i, depth, end = start, 0, len(src)

    def regex_ok() -> bool:
        if not toks:
            return True
        t = toks[-1]
        if t.kind == "id":
            return t.text in _REGEX_AFTER
        return t.kind == "p" and t.text not in (")", "]", "}")

    while i < end:
        c = src[i]
        if c in " \t\r\n":
            i += 1
        elif src.startswith("//", i):
            j = src.find("\n", i)
            i = end if j < 0 else j
        elif src.startswith("/*", i):
            j = src.find("*/", i + 2)
            if j < 0:
                raise ScanError(f"an unclosed comment at {i}")
            i = j + 2
        elif c in "\"'":
            j = i + 1
            while j < end and src[j] != c:
                if src[j] == "\n":
                    raise ScanError(f"an unclosed string at {i}")
                j += 2 if src[j] == "\\" else 1
            if j >= end:
                raise ScanError(f"an unclosed string at {i}")
            toks.append(Tok("str", src[i:j + 1], i, _unescape(src[i + 1:j])))
            i = j + 1
        elif c == "`":
            parts, buf, j = [], [], i + 1
            while True:
                if j >= end:
                    raise ScanError(f"an unclosed template at {i}")
                if src[j] == "\\":
                    buf.append(src[j:j + 2])
                    j += 2
                elif src[j] == "`":
                    break
                elif src.startswith("${", j):
                    parts.append(_unescape("".join(buf)))
                    buf = []
                    inner, k = tokenize(src, j + 2, in_template=True)
                    parts.append(inner)
                    j = k + 1
                else:
                    buf.append(src[j])
                    j += 1
            parts.append(_unescape("".join(buf)))
            static = all(isinstance(p, str) for p in parts)
            toks.append(Tok("tmpl", src[i:j + 1], i, "".join(parts) if static else "", parts))
            i = j + 1
        elif c == "/" and regex_ok():
            j, cls = i + 1, False
            while j < end and (cls or src[j] != "/"):
                if src[j] == "\n":
                    raise ScanError(f"an unclosed regular expression at {i}")
                if src[j] == "\\":
                    j += 1
                elif src[j] == "[":
                    cls = True
                elif src[j] == "]":
                    cls = False
                j += 1
            j += 1
            while j < end and src[j].isalnum():
                j += 1
            toks.append(Tok("re", src[i:j], i))
            i = j
        elif m := _ID.match(src, i):
            toks.append(Tok("id", m.group(0), i))
            i = m.end()
        elif m := _NUM.match(src, i):
            toks.append(Tok("num", m.group(0), i))
            i = m.end()
        else:
            if in_template and c == "{":
                depth += 1
            elif in_template and c == "}":
                if depth == 0:
                    return toks, i
                depth -= 1
            p = _PUNCT.match(src, i).group(0)
            toks.append(Tok("p", p, i))
            i += len(p)
    if in_template:
        raise ScanError(f"an unclosed ${{ at {start}")
    return toks, i


def _is(t: Tok | None, *texts: str) -> bool:
    return t is not None and t.kind == "p" and t.text in texts


_PAIRS: dict[int, dict[int, int]] = {}      # id of a token list: each bracket's index to its partner's


def _pairs(toks: list[Tok]) -> dict[int, int]:
    key = id(toks)
    if key not in _PAIRS or _PAIRS[key].get(-1) is not toks:
        m: dict = {-1: toks}
        stack: list[int] = []
        for j, t in enumerate(toks):
            if t.kind != "p":
                continue
            if t.text in ("(", "[", "{"):
                stack.append(j)
            elif t.text in (")", "]", "}"):
                if not stack or {"(": ")", "[": "]", "{": "}"}[toks[stack[-1]].text] != t.text:
                    raise ScanError(f"an unmatched {t.text} at {t.pos}")
                o = stack.pop()
                m[o], m[j] = j, o
        if stack:
            raise ScanError(f"an unclosed {toks[stack[-1]].text} at {toks[stack[-1]].pos}")
        _PAIRS[key] = m
    return _PAIRS[key]


def _close(toks: list[Tok], i: int) -> int:
    """The index of the bracket closing toks[i]."""
    return _pairs(toks)[i]


def _open(toks: list[Tok], i: int) -> int:
    """The index of the bracket opening toks[i]."""
    return _pairs(toks)[i]


def _args(toks: list[Tok], a: int, b: int) -> list[tuple[int, int]]:
    """The comma-separated slices of toks[a:b] at its own depth."""
    out, d, s = [], 0, a
    for j in range(a, b):
        if _is(toks[j], "(", "[", "{"):
            d += 1
        elif _is(toks[j], ")", "]", "}"):
            d -= 1
        elif _is(toks[j], ",") and d == 0:
            out.append((s, j))
            s = j + 1
    if s < b:
        out.append((s, b))
    return out


def _chain(toks: list[Tok], i: int) -> tuple[str | None, int]:
    """A name like a.b!.c or import.meta.dir starting at toks[i], and the index after it."""
    if toks[i].kind != "id":
        return None, i
    parts, j = [toks[i].text], i + 1
    while j + 1 < len(toks):
        if _is(toks[j], "!") and _is(toks[j + 1], ".", "?."):
            j += 1
        elif _is(toks[j], ".", "?.") and toks[j + 1].kind == "id":
            parts.append(toks[j + 1].text)
            j += 2
        else:
            break
    while j < len(toks) and _is(toks[j], "!"):
        j += 1
    return ".".join(parts), j


# ---- one TypeScript file -----------------------------------------------------------------------

@dataclass
class R:
    kind: str                         # anch (a path in the repo), url (a file URL), lit, rt (run time), unres
    path: pathlib.Path | None = None
    text: str = ""                    # lit: the value; rt: the base; unres: why
    via: str = ""                     # rt: "join" when it is the base of a join or resolve (checked as one)
    src: tuple | None = None          # rt: an array or object literal it was defined as (tokens, start, end)


@dataclass
class Event:
    kind: str                         # def, join, use, read, spawn, import, literal
    r: R
    text: str
    line: int


def _norm(base: pathlib.Path, rel: str) -> pathlib.Path:
    return pathlib.Path(os.path.normpath(os.path.join(str(base), rel.replace("\\", "/"))))


class TsFile:
    ANCHOR_DIR = {"import.meta.dir", "import.meta.dirname", "__dirname"}
    ANCHOR_FILE = {"import.meta.path", "import.meta.filename", "__filename"}

    def __init__(self, root: pathlib.Path, rel: str, text: str):
        self.root, self.rel, self.src, self.file = root, rel, text, root / rel
        self.top, _ = tokenize(text)
        self.defs: dict[str, list[tuple[int, int, R]]] = {}
        self.consumed: set[int] = set()
        self.events: list[Event] = []
        self.blocks: list[tuple[int, int]] = []
        stack = []
        for t in self.top:
            if _is(t, "{"):
                stack.append(t.pos)
            elif _is(t, "}") and stack:
                self.blocks.append((stack.pop(), t.pos))
        self.blocks.sort()
        self._starts = [b[0] for b in self.blocks]
        self._lines = [m.start() for m in re.finditer("\n", text)]
        self.path_f, self.dir_f, self.url_f, self.read_f, self.spawn_f = set(), set(), set(), {"Bun.file"}, \
            {"Bun.spawn", "Bun.spawnSync"}
        self.spaces: set[str] = set()                   # names of a whole tracked module (fs, fs.promises, ...)
        self.inline: dict[int, tuple[str, str, int]] = {}   # require("m").f(: (m, f, index of its "(")
        self.bound: set[int] = set()                    # requires of a tracked module bound to names
        self.required: set[str] = set()                 # the names they're bound to
        self.import_spans: list[tuple[int, int]] = []   # import statements, from "import" to the module's name
        self._imports()
        self._requires()
        # Names assigned again after their declaration (x = ..., x += ...): a literal they were
        # declared with isn't what they hold everywhere, so they don't resolve to it.
        self.assigned: dict[str, list[int]] = {}
        for k, tok in enumerate(self.top):
            if tok.kind == "id" and k + 1 < len(self.top) and _is(self.top[k + 1], "=", "+=", "??=", "||=", "&&=") \
                    and not (k and (_is(self.top[k - 1], ".", "?.") or self.top[k - 1].text in ("const", "let", "var"))):
                self.assigned.setdefault(tok.text, []).append(tok.pos)

    # -- what each name means here
    def _bind(self, mod: str, imported: str, local: str):
        """local names this module's export imported ("*" for the whole module)."""
        mod = mod.removeprefix("node:")
        if mod in ("path", "path/posix", "path/win32"):
            if imported in ("*", "win32", "posix"):
                self.path_f |= {f"{local}.join", f"{local}.resolve"}
                self.dir_f.add(f"{local}.dirname")
                self.spaces.add(local)
            elif imported in ("join", "resolve"):
                self.path_f.add(local)
            elif imported == "dirname":
                self.dir_f.add(local)
        elif mod == "url":
            if imported == "*":
                self.url_f.add(f"{local}.fileURLToPath")
                self.spaces.add(local)
            elif imported == "fileURLToPath":
                self.url_f.add(local)
        elif mod == "fs":
            if imported == "*":
                self.read_f |= {f"{local}.{r}" for r in SYNC_READS | ASYNC_READS}
                self.read_f |= {f"{local}.promises.{r}" for r in ASYNC_READS}
                self.spaces |= {local, f"{local}.promises"}
            elif imported == "promises":
                self.read_f |= {f"{local}.{r}" for r in ASYNC_READS}
                self.spaces.add(local)
            elif imported in SYNC_READS | ASYNC_READS:
                self.read_f.add(local)
        elif mod == "fs/promises":
            if imported == "*":
                self.read_f |= {f"{local}.{r}" for r in ASYNC_READS}
                self.spaces.add(local)
            elif imported in ASYNC_READS:
                self.read_f.add(local)
        elif mod == "child_process":
            if imported == "*":
                self.spawn_f |= {f"{local}.{s}" for s in SPAWNS}
                self.spaces.add(local)
            elif imported in SPAWNS:
                self.spawn_f.add(local)

    def _module_call(self, mod: str, fn: str) -> str | None:
        """What calling export fn of mod is: read, spawn, path, or None."""
        mod = mod.removeprefix("node:")
        if mod in ("fs", "fs/promises") and fn in SYNC_READS | ASYNC_READS:
            return "read"
        if mod == "child_process" and fn in SPAWNS:
            return "spawn"
        if mod.startswith("path") and fn in ("join", "resolve", "dirname") or mod == "url" and fn == "fileURLToPath":
            return "path"
        return None

    def _requires(self):
        """CommonJS and TypeScript's require of the tracked modules, and await import() of them, bound to
        names: x = require("m"), { a, b: c } = require("m"), x = require("m").f, import x = require("m").
        The positions of the require or import it follows; any other of a tracked module is a problem."""
        t = self.top
        for i, tok in enumerate(t):
            if tok.kind != "id" or tok.text not in ("require", "import") or (i and _is(t[i - 1], ".", "?.")):
                continue
            if not (i + 3 < len(t) and _is(t[i + 1], "(") and t[i + 2].kind == "str" and _is(t[i + 3], ")")):
                continue
            mod = t[i + 2].value
            if mod.removeprefix("node:") not in TRACKED:
                continue
            k = i - 1
            if k >= 0 and t[k].kind == "id" and t[k].text == "await" and tok.text == "import":
                k -= 1
            elif tok.text != "require":
                continue
            after = i + 4
            if after < len(t) and _is(t[after], ".") and after + 1 < len(t) and t[after + 1].kind == "id":
                fn = t[after + 1].text
                if after + 2 < len(t) and _is(t[after + 2], "("):
                    self.inline[tok.pos] = (mod, fn, after + 2)       # require("m").f(...), checked where called
                    continue
                if k >= 1 and _is(t[k], "=") and t[k - 1].kind == "id":
                    self._bind(mod, fn, t[k - 1].text)              # x = require("m").f
                    self.required.add(t[k - 1].text)
                    self.import_spans.append((t[k - 1].pos, t[k - 1].pos))
                    self.bound.add(tok.pos)
                continue
            if after < len(t) and not _is(t[after], ";", ",", ")") and t[after].kind != "id":
                continue
            if k >= 1 and _is(t[k], "=") and t[k - 1].kind == "id":
                self._bind(mod, "*", t[k - 1].text)                   # x = require("m"), import x = require("m")
                self.required.add(t[k - 1].text)
                self.import_spans.append((t[k - 1].pos, t[k - 1].pos))
                self.bound.add(tok.pos)
            elif k >= 1 and _is(t[k], "=") and _is(t[k - 1], "}"):
                o = _open(t, k - 1)
                for a, b in _args(t, o + 1, k - 1):
                    ids = [x for x in t[a:b] if x.kind == "id"]
                    if len(ids) == 1 and b - a == 1:
                        self._bind(mod, ids[0].text, ids[0].text)
                        self.required.add(ids[0].text)
                    elif len(ids) == 2 and b - a == 3 and _is(t[a + 1], ":"):
                        self._bind(mod, ids[0].text, ids[1].text)
                        self.required.add(ids[1].text)
                    else:
                        break
                else:
                    self.bound.add(tok.pos)
                    self.import_spans.append((t[o].pos, t[k - 1].pos))

    def _imports(self):
        """The node:path, node:url, node:fs and node:child_process functions this file imports, by
        their local names; the test rig's sh counts as a spawn."""
        t = self.top
        for i, tok in enumerate(t):
            if tok.kind != "id" or tok.text != "import" or (i and _is(t[i - 1], ".")):
                continue
            j = i + 1
            if j < len(t) and t[j].kind == "id" and t[j].text == "type":
                continue
            if j + 1 < len(t) and t[j].kind == "id" and _is(t[j + 1], "="):
                continue                                             # import x = require("m"): _requires
            names: list[tuple[str, str]] = []           # (imported, local); "*" for a namespace or default
            while j < len(t) and not (t[j].kind == "id" and t[j].text == "from") and t[j].kind != "str":
                if t[j].kind == "id" and t[j].text == "type":
                    j += 2 if j + 1 < len(t) and t[j + 1].kind == "id" and not _is(t[j + 2], ",", "}") else 1
                    continue
                if _is(t[j], "{"):
                    k = _close(t, j)
                    for a, b in _args(t, j + 1, k):
                        ids = [x.text for x in t[a:b] if x.kind == "id" and x.text != "type"]
                        if len(ids) == 3 and ids[1] == "as":
                            names.append((ids[0], ids[2]))
                        elif len(ids) == 1:
                            names.append((ids[0], ids[0]))
                    j = k + 1
                    continue
                if _is(t[j], "*") and j + 2 < len(t) and t[j + 1].text == "as":
                    names.append(("*", t[j + 2].text))
                    j += 3
                    continue
                if t[j].kind == "id":
                    names.append(("*", t[j].text))
                j += 1
            if j < len(t) and t[j].kind == "id" and t[j].text == "from":
                j += 1
            if j >= len(t) or t[j].kind != "str":
                continue
            self.import_spans.append((tok.pos, t[j].pos))
            for imported, local in names:
                if t[j].value.startswith(".") and imported == "sh":
                    self.spawn_f.add(local)
                else:
                    self._bind(t[j].value, imported, local)

    def line(self, pos: int) -> int:
        return bisect.bisect_left(self._lines, pos) + 1

    def _block_end(self, pos: int) -> int:
        """The end of the innermost block holding pos (blocks nest, so the latest start holding it)."""
        for k in range(bisect.bisect_left(self._starts, pos) - 1, -1, -1):
            if self.blocks[k][1] > pos:
                return self.blocks[k][1]
        return len(self.src)

    def _define(self, name: str, start: int, end: int, r: R):
        self.defs.setdefault(name, []).append((start, end, r))

    def lookup(self, name: str, pos: int) -> R | None:
        best = None
        for s, e, r in self.defs.get(name, ()):
            if s <= pos <= e and (best is None or s >= best[0]):
                best = (s, e, r)
        return best[2] if best else None

    def _fn(self, name: str, pos: int, kinds: set[str]) -> bool:
        """name is one of these imported functions here, not a local name over it."""
        head = name.split(".")[0]
        return name in kinds and (head in self.required or self.lookup(head, pos) is None)

    def anchored(self, name: str, pos: int) -> bool:
        if name in self.ANCHOR_DIR or name in self.ANCHOR_FILE or name == "import.meta.url":
            return True
        r = self.lookup(name.split(".")[0], pos)
        return r is not None and r.kind in ("anch", "url")

    def _has_anchor(self, toks: list[Tok], a: int, b: int) -> bool:
        for j in range(a, b):
            t = toks[j]
            if t.kind == "id" and not (j and _is(toks[j - 1], ".", "?.")) and self.anchored(_chain(toks, j)[0], t.pos):
                return True
            if t.kind == "tmpl" and any(isinstance(p, list) and self._has_anchor(p, 0, len(p)) for p in t.parts):
                return True
        return False

    def _text(self, toks: list[Tok], a: int, b: int) -> str:
        if a >= b:
            return ""
        return re.sub(r"\s+", " ", self.src[toks[a].pos:toks[b - 1].pos + len(toks[b - 1].text)]).strip()

    def _consume(self, toks: list[Tok], a: int, b: int):
        self.consumed.update(t.pos for t in toks[a:b])

    # -- parameters, so a local name over an import or a path isn't taken for it
    def _params(self, toks: list[Tok]):
        for k, t in enumerate(toks):
            if _is(t, "=>"):
                if k and _is(toks[k - 1], ")"):
                    a, b = _open(toks, k - 1), k - 1
                elif k and toks[k - 1].kind == "id":
                    a, b = k - 2, k
                else:
                    continue
                if k + 1 < len(toks) and _is(toks[k + 1], "{"):
                    end = toks[_close(toks, k + 1)].pos
                else:
                    end, d = len(self.src), 0
                    for x in toks[k + 1:]:
                        if _is(x, "(", "[", "{"):
                            d += 1
                        elif _is(x, ")", "]", "}"):
                            if d == 0:
                                end = x.pos
                                break
                            d -= 1
                        elif _is(x, ";", ",") and d == 0:
                            end = x.pos
                            break
            elif t.kind == "id" and t.text == "function":
                j = k + 1
                if j < len(toks) and toks[j].kind == "id":
                    j += 1
                if j >= len(toks) or not _is(toks[j], "("):
                    continue
                a, b = j, _close(toks, j)
                m = b + 1
                while m < len(toks) and not _is(toks[m], "{"):
                    m += 1
                if m >= len(toks):
                    continue
                end = toks[_close(toks, m)].pos
            else:
                continue
            d = 0
            for j in range(a + 1, b):
                if _is(toks[j], "(", "[", "{", "<"):
                    d += 1
                elif _is(toks[j], ")", "]", "}", ">"):
                    d -= 1
                elif d == 0 and toks[j].kind == "id" and (j == a + 1 or _is(toks[j - 1], ",", "...")) \
                        and (j + 1 >= len(toks) or _is(toks[j + 1], ",", ")", ":", "=", "?", "=>")):
                    self._define(toks[j].text, toks[j].pos, end, R("rt", text=toks[j].text))

    # -- what an expression is
    def eval(self, toks: list[Tok], a: int, b: int) -> R:
        while b - a >= 2 and _is(toks[a], "(") and _close(toks, a) == b - 1:
            a, b = a + 1, b - 1
        while b > a and _is(toks[b - 1], "!"):
            b -= 1
        d = 0
        for j in range(a, b):
            if _is(toks[j], "(", "[", "{"):
                d += 1
            elif _is(toks[j], ")", "]", "}"):
                d -= 1
            elif d == 0 and j > a and toks[j].kind == "id" and toks[j].text in ("as", "satisfies"):
                b = j
                break
        if a >= b:
            return R("rt")
        t = toks[a]
        if b - a == 1 and (t.kind == "num" or t.kind == "id" and t.text in ("true", "false", "null", "undefined")):
            return R("lit", text=t.text)
        if b - a == 1 and t.kind == "str":
            self._consume(toks, a, b)
            return R("lit", text=t.value)
        if b - a == 1 and t.kind == "tmpl":
            if all(isinstance(p, str) for p in t.parts):
                self._consume(toks, a, b)
                return R("lit", text=t.value)
            return self._tmpl(t)
        if t.kind == "id" and t.text == "new" and b - a >= 4 and toks[a + 1].text == "URL" and _is(toks[a + 2], "(") \
                and _close(toks, a + 2) == b - 1:
            return self._call("new URL", toks, a, a + 2, b)
        name, j = _chain(toks, a)
        if name is not None and j == b:
            return self._name(name, toks, a, b)
        if name is not None and j < b and _is(toks[j], "(") and _close(toks, j) == b - 1:
            return self._call(name, toks, a, j, b)
        return R("rt", text=self._text(toks, a, b))      # a path inside is checked where it is named

    def _name(self, name: str, toks: list[Tok], a: int, b: int) -> R:
        if name in self.ANCHOR_DIR:
            self._consume(toks, a, b)
            return R("anch", self.file.parent)
        if name in self.ANCHOR_FILE:
            self._consume(toks, a, b)
            return R("anch", self.file)
        if name == "import.meta.url":
            self._consume(toks, a, b)
            return R("url", self.file)
        head = name.split(".")[0]
        r = self.lookup(head, toks[a].pos)
        if r is not None and r.kind in ("anch", "url"):
            self._consume(toks, a, b)
            return r if name == head else R("unres", text=f"{name}, a property of a path")
        if r is not None and name == head and (r.kind == "lit" or r.via == "join") \
                and not self._reassigned(head, toks[a].pos):
            return r              # a name defined from a literal, or from a join on a base checked as one: that
        return R("rt", text=name)

    def _reassigned(self, name: str, pos: int) -> bool:
        """name, defined where pos sees it, is assigned again in that scope."""
        best = None
        for s, e, _ in self.defs.get(name, ()):
            if s <= pos <= e and (best is None or s >= best[0]):
                best = (s, e)
        return best is not None and any(best[0] < p <= best[1] and p not in self.consumed
                                        for p in self.assigned.get(name, ()))

    def _tmpl(self, t: Tok) -> R:
        vals = [p if isinstance(p, str) else self.eval(p, 0, len(p)) for p in t.parts]
        if all(isinstance(v, str) or v.kind == "lit" for v in vals):
            return R("lit", text="".join(v if isinstance(v, str) else v.text for v in vals))
        if len(t.parts) > 1 and t.parts[0] == "":
            first = t.parts[1]
            r = self.eval(first, 0, len(first))
            rest = t.parts[2:]
            if r.kind in ("anch", "url"):
                self.consumed.add(t.pos)
                if all(isinstance(p, str) for p in rest):
                    return R("anch", pathlib.Path(os.path.normpath(str(r.path) + "".join(rest))))
                return R("unres", text="a template on a path with a part that isn't literal")
            if r.kind == "unres":
                return r
            return R("rt", text=r.text)
        return R("rt", text=re.sub(r"\s+", " ", t.text))

    def _call(self, name: str, toks: list[Tok], a: int, lp: int, b: int) -> R:
        pos = toks[a].pos
        args = _args(toks, lp + 1, b - 1)
        if self._fn(name, pos, self.path_f):
            if not args:
                return R("rt", text=f"{name}()")
            self._consume(toks, a, lp + 1)
            first, rest = self.eval(toks, *args[0]), [self.eval(toks, *x) for x in args[1:]]
            if first.kind == "url":
                return R("unres", text=f"{name} on a file URL")
            if first.kind == "anch" or (first.kind == "lit" and not first.text.startswith("/")):
                if not all(r.kind == "lit" for r in rest):
                    return R("unres", text=f"{name} on a path with a part that isn't a literal")
                path = first.path if first.kind == "anch" else _norm(self.root, first.text)
                for r in rest:
                    if r.text.startswith("/"):
                        return R("unres", text=f"{name} on a path with an absolute part")
                    path = _norm(path, r.text)
                return R("anch", path)
            if first.kind == "lit":
                return R("lit", text="/".join([first.text] + [r.text for r in rest]))
            if any(r.kind in ("anch", "url", "unres") for r in rest):
                return R("unres", text=f"{name} with a path in a later part")
            return R("rt", text=first.text, via="join") if first.kind == "rt" else first
        if self._fn(name, pos, self.dir_f) or self._fn(name, pos, self.url_f):
            if len(args) != 1:
                return R("rt", text=self._text(toks, a, b))
            self._consume(toks, a, lp + 1)
            r = self.eval(toks, *args[0])
            if name in self.url_f:
                return R("anch", r.path) if r.kind == "url" else r
            if r.kind == "anch":
                return R("anch", r.path.parent)
            if r.kind == "lit":
                return R("lit", text=os.path.dirname(r.text))
            return r
        if name == "new URL" and len(args) == 2:
            base = self.eval(toks, *args[1])
            if base.kind == "url":
                self._consume(toks, a, lp + 1)
                r = self.eval(toks, *args[0])
                if r.kind == "lit":
                    return R("url", _norm(base.path.parent, r.text))
                return R("unres", text="new URL on this file with a part that isn't a literal")
            if base.kind in ("anch", "unres"):
                return R("unres", text="new URL on a path")
        return R("rt", text=self._text(toks, a, b))       # a path inside is checked where it is named

    # -- the walk
    def scan(self) -> TsFile:
        self._params(self.top)
        self._walk(self.top)
        lits = []

        def collect(toks):
            for t in toks:
                if t.kind == "str":
                    lits.append((t, t.value))
                elif t.kind == "tmpl":
                    for p in t.parts:
                        if isinstance(p, str):
                            lits.append((t, p))
                        else:
                            collect(p)
        collect(self.top)
        tops = tuple(f"{p.name}/" for p in self.root.iterdir() if p.is_dir() and p.name != ".git")
        for t, v in lits:
            if v.startswith(tops) or v.startswith("/opt/cain/") or _in_repo(self.root, v):
                self.events.append(Event("literal", R("lit", text=v), t.text[:160], self.line(t.pos)))
        return self

    def _walk(self, toks: list[Tok]):
        i = 0
        while i < len(toks):
            t = toks[i]
            if t.pos in self.consumed:
                i += 1
                continue
            prev = toks[i - 1] if i else None
            if t.kind == "id" and t.text in ("const", "let", "var") and i + 1 < len(toks) and toks[i + 1].kind == "id":
                self._declare(toks, i + 1)
                i += 1
                continue
            if t.kind == "tmpl":
                if len(t.parts) > 1 and t.parts[0] == "" and self._has_anchor(t.parts[1], 0, len(t.parts[1])):
                    self.events.append(Event("use", self._tmpl(t), t.text[:160], self.line(t.pos)))
                for p in t.parts:
                    if isinstance(p, list):
                        self._walk(p)
                i += 1
                continue
            if t.kind != "id" or _is(prev, ".", "?."):
                i += 1
                continue
            if toks is self.top and t.text not in ("import", "from") and any(s <= t.pos <= e for s, e in self.import_spans):
                i += 1
                continue
            if t.pos in self.inline:
                mod, fn, lp = self.inline[t.pos]
                kind = self._module_call(mod, fn)
                close = _close(toks, lp)
                if kind in ("read", "spawn"):
                    self._call_args(kind, toks, lp, close)
                elif kind == "path":
                    self.events.append(Event("use", R("unres", text="a path function called on require() itself"),
                                             self._text(toks, i, close + 1), self.line(t.pos)))
                i = lp
                continue
            if t.text in ("import", "require") and i + 3 < len(toks) and _is(toks[i + 1], "(") \
                    and toks[i + 2].kind == "str" and toks[i + 2].value.removeprefix("node:") in TRACKED \
                    and t.pos not in self.bound:
                close = _close(toks, i + 1)
                self.events.append(Event("import", R("unres", text=f"a {t.text} of {toks[i + 2].value} the scan doesn't "
                                                                   "follow to what it reads, starts or joins"),
                                         self._text(toks, i, close + 1), self.line(t.pos)))
                i = close + 1
                continue
            if t.text in ("import", "require") and i + 1 < len(toks) and _is(toks[i + 1], "("):
                close = _close(toks, i + 1)
                args = _args(toks, i + 2, close)
                r = self.eval(toks, *args[0]) if args else R("rt")
                if r.kind != "lit":
                    r = R("unres", text=f"{t.text}() of something that isn't a literal")
                self.events.append(Event("import", r, self._text(toks, i, close + 1), self.line(t.pos)))
                i += 2
                continue
            if (t.text == "import" and i + 1 < len(toks) and toks[i + 1].kind == "str") or \
                    (t.text == "from" and i + 1 < len(toks) and toks[i + 1].kind == "str"):
                self.events.append(Event("import", R("lit", text=toks[i + 1].value), toks[i + 1].text, self.line(t.pos)))
                self.consumed.add(toks[i + 1].pos)
                i += 2
                continue
            if t.text == "new" and i + 2 < len(toks) and toks[i + 1].text == "URL" and _is(toks[i + 2], "("):
                close = _close(toks, i + 2)
                self.events.append(Event("use", self.eval(toks, i, close + 1), self._text(toks, i, close + 1),
                                         self.line(t.pos)))
                i += 1
                continue
            name, j = _chain(toks, i)
            if self.anchored(name, t.pos):
                r = self._name(name, toks, i, j)
                if j < len(toks) and (_is(toks[j], ".", "?.", "[", "(", "+", "+=") or toks[j].kind == "tmpl"):
                    r = R("unres", text=f"{name} used in an expression the scan doesn't follow")
                self.events.append(Event("use", r, name, self.line(t.pos)))
                i = j
                continue
            if j < len(toks) and _is(toks[j], "("):
                close = _close(toks, j)
                if self._fn(name, t.pos, self.path_f | self.dir_f | self.url_f):
                    kind = "join" if name in self.path_f else "use"
                    self.events.append(Event(kind, self.eval(toks, i, close + 1), self._text(toks, i, close + 1),
                                             self.line(t.pos)))
                elif self._fn(name, t.pos, self.read_f):
                    self._call_args("read", toks, j, close, name)
                elif self._fn(name, t.pos, self.spawn_f):
                    self._call_args("spawn", toks, j, close, name)
                i += 1
                continue
            if self._fn(name, t.pos, self.read_f | self.spawn_f | self.path_f | self.dir_f | self.url_f | self.spaces):
                self.events.append(Event("use", R("unres", text=f"{name} passed as a value, where the scan can't see "
                                                                "what it reads, starts or joins"),
                                         name, self.line(t.pos)))
                i = j
                continue
            i += 1

    def _declare(self, toks: list[Tok], j: int):
        while j < len(toks) and toks[j].kind == "id":
            name_tok, k, d = toks[j], j + 1, 0
            while k < len(toks) and not (d == 0 and _is(toks[k], "=", ",", ";")):
                if _is(toks[k], "(", "[", "{", "<"):
                    d += 1
                elif _is(toks[k], ")", "]", "}", ">"):
                    d -= 1
                    if d < 0:
                        break
                k += 1
            if k >= len(toks) or not _is(toks[k], "="):
                return
            e, d = k + 1, 0
            while e < len(toks):
                if _is(toks[e], "(", "[", "{"):
                    d += 1
                elif _is(toks[e], ")", "]", "}"):
                    if d == 0:
                        break
                    d -= 1
                elif _is(toks[e], ",", ";") and d == 0:
                    break
                e += 1
            self.consumed.add(name_tok.pos)
            r = self.eval(toks, k + 1, e)
            if k + 1 < e and _is(toks[k + 1], "[", "{") and _close(toks, k + 1) == e - 1:
                r = R("rt", text=r.text, src=(toks, k + 1, e))
            self._define(name_tok.text, name_tok.pos, self._block_end(name_tok.pos), r)
            self.events.append(Event("def", r, self._text(toks, k + 1, e)[:160], self.line(name_tok.pos)))
            if e < len(toks) and _is(toks[e], ",") and e + 1 < len(toks) and toks[e + 1].kind == "id":
                j = e + 1
            else:
                return

    def _call_args(self, kind: str, toks: list[Tok], lp: int, close: int, name: str = ""):
        """Every argument of an fs read (its first, a copy's first two) or a spawn (all of them), arrays
        and objects opened: each is an event, whatever it resolves to, so one the scan can't resolve is a
        problem unless allowed, never dropped."""
        args = _args(toks, lp + 1, close)
        if kind == "read":
            args = args[:2 if name.split(".")[-1] in ("copyFileSync", "cpSync", "copyFile", "cp") else 1]
        for ea, eb in (leaf for a, b in args for leaf in self._leaves(toks, a, b)):
            r = self.eval(toks, ea, eb)
            self.events.append(Event(kind, r, self._text(toks, ea, eb)[:160], self.line(toks[ea].pos)))

    def _leaves(self, toks: list[Tok], a: int, b: int):
        """The values in toks[a:b]: an array's elements and an object's property values, opened in
        turn; a spread's operand; anything else as it is."""
        if a >= b:
            return
        if _is(toks[a], "...") and a + 1 < b:
            yield from self._leaves(toks, a + 1, b)
        elif _is(toks[a], "[") and _close(toks, a) == b - 1:
            for x in _args(toks, a + 1, b - 1):
                yield from self._leaves(toks, *x)
        elif _is(toks[a], "{") and _close(toks, a) == b - 1:
            for pa, pb in _args(toks, a + 1, b - 1):
                if _is(toks[pa], "..."):
                    yield from self._leaves(toks, pa, pb)
                elif pb - pa == 1 and toks[pa].kind == "id":
                    yield (pa, pb)                                  # { cwd }: the name's value
                elif pb - pa >= 3 and _is(toks[pa + 1], ":"):
                    yield from self._leaves(toks, pa + 2, pb)
                else:
                    yield (pa, pb)                                  # a computed key or a method: as it is
        elif b - a == 1 and toks[a].kind == "id" and self._held(toks[a]) is not None:
            yield from self._leaves(*self._held(toks[a]))     # an array or object held in a name: opened
        else:
            yield (a, b)

    def _held(self, t: Tok):
        """The array or object literal the name t was defined as, where it isn't assigned again."""
        r = self.lookup(t.text, t.pos)
        if r is None or r.src is None or self._reassigned(t.text, t.pos):
            return None
        return r.src


def _in_repo(root: pathlib.Path, v: str) -> bool:
    """v names a file or folder of the repository from its root (a file at the root included)."""
    v = v.strip()
    if not v or len(v) > 200 or "\0" in v or v.startswith(("/", "\\")) or re.match(r"^[A-Za-z]:", v):
        return False
    n = os.path.normpath(v.replace("\\", "/"))
    if n in (".", "..") or n.startswith("../") or n == ".git" or n.startswith(".git/"):
        return False
    return _exists(root, n)


@functools.lru_cache(maxsize=4096)
def _exists(root: pathlib.Path, n: str) -> bool:
    try:
        return (root / n).exists()
    except (OSError, ValueError):
        return False


@functools.lru_cache(maxsize=64)
def _scanned(root: pathlib.Path, rel: str, text: str) -> TsFile:
    return TsFile(root, rel, text).scan()


# ---- the whole reach ---------------------------------------------------------------------------

_SH_PATH = re.compile(r"(?<![\w.])(/opt/cain/[\w./-]+)|(?<![\w$./-])((?:\.\.?/)?(?:[\w.][\w.-]*/)+[\w.-]+)")
_RELATIVE_ARG = re.compile(r"^(?:\.\.?/|[\w.-]+/)[\w./-]*$")
# A path built on a variable or a command's output: $DIR/x, ${DIR}/x, $(dirname "$0")/x.
_SH_VAR_PATH = re.compile(r"\$(?:\{[^}]*\}|\w+|\((?:[^()]|\([^()]*\))*\))/[^\s\"';|&<>()]*")
_SH_WORD = re.compile(r"(?<![\w$./{-])[\w.][\w.-]*(?![\w./-])")


@dataclass
class Reach:
    files: set[str] = field(default_factory=set)        # files reached, from the repository's root
    dirs: set[str] = field(default_factory=set)         # folders read, from the repository's root
    problems: list[str] = field(default_factory=list)
    used: set[tuple[str, str]] = field(default_factory=set)   # allowances used: (list, key)


def scan(root: pathlib.Path, allow: dict, texts: dict[str, str] | None = None, start: str = START) -> Reach:
    """Everything start reaches under root. allow holds the caller's allowances by key: "bases"
    (join and resolve bases that aren't files here), "unresolved" ((file, source) pairs), "literals"
    (strings that look like paths and aren't), "bare" (package imports). texts overrides files' text."""
    texts = texts or {}
    out, queue, seen = Reach(files={start}), [start], set()

    def rel_of(p: pathlib.Path) -> str | None:
        try:
            return p.relative_to(root).as_posix()
        except ValueError:
            return None

    def read(rel: str) -> str:
        return texts[rel] if rel in texts else (root / rel).read_text(encoding="utf-8")

    def problem(where: str, what: str):
        out.problems.append(f"{where}: {what}")

    def reach_path(p: pathlib.Path, where: str, how: str, ctx: str):
        rel = rel_of(p)
        if rel is None:
            problem(where, f"{how} leaves the repository ({p})")
            return
        if not p.exists() and rel not in texts:
            problem(where, f"{how} names {rel or '.'}, which doesn't exist")
            return
        if ctx == "def":
            return
        if p.is_dir():
            out.dirs.add(rel)
        else:
            out.files.add(rel)
            if rel not in seen:
                queue.append(rel)

    def allowed(kind: str, key) -> bool:
        if key in allow.get(kind, {}):
            out.used.add((kind, key))
            return True
        return False

    def literal(v: str, where: str, how: str, f_dir: pathlib.Path | None = None):
        if allowed("literals", v):
            return
        if v.startswith("/opt/cain/"):
            reach_path(root / OPT_IN_REPO / v[len("/opt/cain/"):], where, how, "use")
        elif v.startswith(("./", "../")) and f_dir is not None and (f_dir / v).exists():
            reach_path(_norm(f_dir, v), where, how, "use")
        else:
            reach_path(_norm(root, v), where, how, "use")

    tsconfigs: set[str] = set()             # files reached as what a tsconfig extends

    def tsconfig_extends(rel: str):
        """What a tsconfig extends, followed in turn (each reached file is queued like any other)."""
        try:
            toks, _ = tokenize(read(rel))
        except (ScanError, OSError, UnicodeDecodeError) as e:
            problem(rel, f"can't read the tsconfig ({type(e).__name__})")
            return
        d = 0
        for k, t in enumerate(toks):
            if _is(t, "{", "["):
                d += 1
            elif _is(t, "}", "]"):
                d -= 1
            elif d == 1 and t.kind == "str" and t.value == "extends" and k + 2 < len(toks) and _is(toks[k + 1], ":"):
                v = toks[k + 2]
                vals = [v] if v.kind == "str" else [x for x in toks[k + 3:_close(toks, k + 2)] if x.kind == "str"] \
                    if _is(v, "[") else []
                if not vals:
                    problem(rel, "its extends isn't a string or a list of them")
                for x in vals:
                    e = x.value
                    if e.startswith(("./", "../", "/")):
                        p = _norm((root / rel).parent, e)
                        if not p.exists() and rel_of(p) not in texts and not e.endswith(".json"):
                            p = pathlib.Path(f"{p}.json")
                        if rel_of(p) is not None:
                            tsconfigs.add(rel_of(p))
                        reach_path(p, rel, f"its extends {e!r}", "use")
                    elif not allowed("bare", e):
                        problem(rel, f"its extends {e!r} is a package")

    for name in ALWAYS:                    # what bun loads without being named, where it exists now
        if (root / name).is_file() or name in texts:
            reach_path(root / name, name, f"{name}, which bun loads by itself", "use")

    while queue:
        rel = queue.pop()
        if rel in seen:
            continue
        seen.add(rel)
        path = root / rel
        if rel.endswith(".sh"):
            text = "\n".join(re.sub(r"(^|\s)#.*$", "", ln) for ln in read(rel).splitlines())
            for m in _SH_PATH.finditer(text):
                v = m.group(1) or m.group(2)
                where = f"{rel}:{text.count(chr(10), 0, m.start()) + 1}"
                if v.startswith("/opt/cain/") or allowed("literals", v):
                    literal(v, where, f"the path {v}")
                elif (path.parent / v).exists():
                    reach_path(_norm(path.parent, v), where, f"the path {v}", "use")
                else:
                    reach_path(_norm(root, v), where, f"the path {v}", "use")
            for m in _SH_VAR_PATH.finditer(text):
                where = f"{rel}:{text.count(chr(10), 0, m.start()) + 1}"
                if not allowed("unresolved", (rel, m.group(0))):
                    problem(where, f"the path {m.group(0)} is built on a variable or a command's output, "
                                   "which the scan can't follow")
            for m in _SH_WORD.finditer(text):          # a word naming a file or folder at the root
                v = m.group(0)
                if "/" not in v and _in_repo(root, v) and not allowed("literals", v):
                    where = f"{rel}:{text.count(chr(10), 0, m.start()) + 1}"
                    reach_path(root / v, where, f"the name {v}", "use")
            continue
        if rel in tsconfigs or pathlib.PurePosixPath(rel).name.startswith("tsconfig") and rel.endswith(".json"):
            tsconfig_extends(rel)
            continue
        if not rel.endswith((".ts", ".js", ".mjs", ".cjs", ".tsx")):
            continue
        try:
            f = _scanned(root, rel, read(rel))
        except ScanError as e:
            problem(rel, f"can't read the code ({e})")
            continue
        # The toolchain bun resolves for this file: the nearest of each, where there is one.
        d = path.parent
        found: set[str] = set()
        while True:
            for name in TOOLCHAIN:
                if name not in found and (d / name).is_file():
                    found.add(name)
                    reach_path(d / name, rel, f"the {name} bun reads", "use")
            if "tsconfig" not in found:
                tsc = sorted(d.glob("tsconfig*.json"))
                if tsc:
                    found.add("tsconfig")
                    for p in tsc:
                        reach_path(p, rel, f"the {p.name} bun reads", "use")
            if d == root or root not in d.parents:
                break
            d = d.parent
        for e in f.events:
            where = f"{rel}:{e.line}"
            r = e.r
            if e.kind == "import":
                if r.kind == "unres":
                    if not allowed("unresolved", (rel, e.text)):
                        problem(where, f"{e.text}: {r.text}")
                elif r.text.startswith(BUILTIN):
                    pass
                elif r.text.startswith(("./", "../")):
                    p = _norm(path.parent, r.text)
                    cands = [p] + [pathlib.Path(f"{p}{x}") for x in (".ts", ".tsx", ".js", "/index.ts", "/index.js")]
                    hit = next((c for c in cands if c.is_file() or rel_of(c) in texts), None)
                    if hit is None:
                        problem(where, f"the import {r.text} doesn't resolve")
                    else:
                        reach_path(hit, where, f"the import {r.text}", "use")
                elif not allowed("bare", r.text):
                    problem(where, f"the import {r.text} is a package, not a bun: or node: builtin")
                continue
            if r.kind in ("anch", "url"):
                reach_path(r.path, where, e.text, "def" if e.kind == "def" else "use")
            elif r.kind == "unres":
                if not allowed("unresolved", (rel, e.text)):
                    problem(where, f"{e.text}: {r.text}")
            elif r.kind == "rt" and (e.kind == "join" or r.via == "join"):
                if not allowed("bases", r.text):
                    problem(where, f"{e.text}: a join or resolve on {r.text!r}, which the scan can't follow")
            elif r.kind == "rt" and e.kind in ("read", "spawn"):
                if not allowed("unresolved", (rel, e.text)):
                    problem(where, f"{e.text}: an argument of a {'read' if e.kind == 'read' else 'spawn'} that "
                                   "isn't a literal or a path the scan resolves")
            elif e.kind == "literal":
                literal(r.text, where, f"the literal {r.text!r}")
            elif e.kind == "read" and r.kind == "lit":
                if not r.text.startswith("/") or r.text.startswith("/opt/cain/"):
                    literal(r.text, where, f"the literal {r.text!r}", path.parent)
            elif e.kind == "spawn" and r.kind == "lit":
                if r.text.startswith("/opt/cain/") or _RELATIVE_ARG.match(r.text):
                    literal(r.text, where, f"the literal {r.text!r}", path.parent)
    return out
