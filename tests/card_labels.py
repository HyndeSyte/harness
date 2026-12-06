"""Cain 0.27.5, round 1 of review: every button label the calendar specialist can put on a card, read from its own
card builders (harness/app/harness/*.py) by walking their syntax, never retyped, with what each button does: the choice
kind its nonce was minted with (choices.mint(kind=...)), or "approval" for an Approve or Decline
(approvals.callback_data). tests/test_card_role.py proves from this which labels only ever sit on a receipt's buttons.

A label is a string, or ("pattern", regex) for one built from an f-string, or ("call", name) for one a function of
the builder's own makes. Anything the walk can't resolve is "?", and the test refuses it, so a new builder the walk
can't read fails until it can.
"""
from __future__ import annotations

import ast
import pathlib
import re

SRC = pathlib.Path(__file__).resolve().parents[1] / "harness" / "app" / "harness"
UNKNOWN = "?"
_DEPTH = 24


class _Code:
    def __init__(self) -> None:
        self.modules: dict[str, ast.Module] = {}
        self.parents: dict[ast.AST, ast.AST] = {}
        self.funcs: dict[str, list[tuple[str, ast.FunctionDef]]] = {}
        self.calls: dict[str, list[ast.Call]] = {}
        for p in sorted(SRC.glob("*.py")):
            tree = ast.parse(p.read_text(), filename=p.name)
            self.modules[p.name] = tree
            for n in ast.walk(tree):
                for c in ast.iter_child_nodes(n):
                    self.parents[c] = n
                if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    self.funcs.setdefault(n.name, []).append((p.name, n))
                if isinstance(n, ast.Call):
                    self.calls.setdefault(_call_name(n), []).append(n)
        self.root_of = {}
        for name, tree in self.modules.items():
            for n in ast.walk(tree):
                self.root_of[n] = name

    def scope(self, node: ast.AST):
        n = node
        while n in self.parents:
            n = self.parents[n]
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
                return n
        return None

    def module_of(self, node: ast.AST) -> str:
        return self.root_of[node]


def _call_name(c: ast.Call) -> str:
    f = c.func
    return f.attr if isinstance(f, ast.Attribute) else getattr(f, "id", "")


class Walk:
    def __init__(self) -> None:
        self.code = _Code()
        self._memo: dict = {}
        self._busy: set = set()
        self._cycles = 0

    # -- values ---------------------------------------------------------------------------------------------------
    # A value is a str, ("pattern", re), ("call", name), ("mint", kind), ("cb", kind), ("tup", (vals, ...)),
    # ("seq", vals) or UNKNOWN; vals is a frozenset of values.
    def values(self, e: ast.AST, depth: int = 0) -> frozenset:
        if depth > _DEPTH:
            self._cycles += 1
            return frozenset({UNKNOWN})
        key = id(e)
        if key in self._memo:
            return self._memo[key]
        if key in self._busy:                           # a cycle reads as unknown, and nothing under it is kept
            self._cycles += 1
            return frozenset({UNKNOWN})
        self._busy.add(key)
        seen = self._cycles
        try:
            got = self._values(e, depth)
        finally:
            self._busy.discard(key)
        if self._cycles == seen:
            self._memo[key] = got
        return got

    def _values(self, e: ast.AST, depth: int) -> frozenset:
        d = depth + 1
        if isinstance(e, ast.Constant):
            return frozenset({e.value}) if isinstance(e.value, str) else frozenset({UNKNOWN})
        if isinstance(e, ast.JoinedStr):
            parts = []
            for v in e.values:
                parts.append(re.escape(v.value) if isinstance(v, ast.Constant) else ".+")
            return frozenset({("pattern", "".join(parts))})
        if isinstance(e, ast.IfExp):
            return self.values(e.body, d) | self.values(e.orelse, d)
        if isinstance(e, ast.BoolOp):
            out = frozenset()
            for v in e.values:
                out |= self.values(v, d)
            return out
        if isinstance(e, (ast.Tuple,)):
            return frozenset({("tup", tuple(self.values(x, d) for x in e.elts))})
        if isinstance(e, (ast.List, ast.Set)):
            inner = frozenset()
            for x in e.elts:
                inner |= self.values(x, d)
            return frozenset({("seq", inner)})
        if isinstance(e, (ast.ListComp, ast.GeneratorExp, ast.SetComp)):
            return frozenset({("seq", self.values(e.elt, d))})
        if isinstance(e, ast.Subscript):
            return self._elements(self.values(e.value, d))
        if isinstance(e, ast.BinOp) and isinstance(e.op, ast.Add):
            left, right = self.values(e.left, d), self.values(e.right, d)
            if all(isinstance(v, tuple) and v[0] == "seq" for v in left | right):
                inner = frozenset()
                for v in left | right:
                    inner |= v[1]
                return frozenset({("seq", inner)})
            return frozenset({UNKNOWN})
        if isinstance(e, ast.Call):
            name = _call_name(e)
            if name == "mint":
                kw = next((k.value for k in e.keywords if k.arg == "kind"), None)
                return frozenset({("mint", k) for k in self.values(kw, d)}) if kw is not None else frozenset({UNKNOWN})
            if name == "callback_data":
                owner = e.func.value.id if isinstance(e.func, ast.Attribute) and isinstance(e.func.value, ast.Name) else ""
                if owner == "approvals" or (not owner and self.code.module_of(e) == "approvals.py"):
                    return frozenset({("cb", "approval")})
                arg = e.args[0] if e.args else None
                if arg is None:
                    return frozenset({("cb", UNKNOWN)})
                out = set()
                for v in self.values(arg, d):
                    out.add(("cb", v[1]) if isinstance(v, tuple) and v[0] == "mint" else ("cb", UNKNOWN))
                return frozenset(out)
            if name == "zip":
                cols = [self._elements(self.values(a, d)) for a in e.args]
                return frozenset({("seq", frozenset({("tup", tuple(cols))}))})
            if name in ("list", "tuple", "sorted", "reversed"):
                return self.values(e.args[0], d) if e.args else frozenset({UNKNOWN})
            if name in self.code.funcs:
                return frozenset({("call", name)})
            return frozenset({UNKNOWN})
        if isinstance(e, ast.Name):
            return self._name(e, d)
        if isinstance(e, ast.Attribute) and isinstance(e.value, ast.Name):
            # a module's constant: render.X, choices.X
            mod = self.code.modules.get(e.value.id + ".py")
            if mod is not None:
                return self._module_const(mod, e.attr, d)
        return frozenset({UNKNOWN})

    def _elements(self, vals: frozenset) -> frozenset:
        out = set()
        for v in vals:
            if isinstance(v, tuple) and v[0] == "seq":
                out |= v[1]
            elif isinstance(v, tuple) and v[0] == "tup":
                for part in v[1]:
                    out |= part
            else:
                out.add(UNKNOWN)
        return frozenset(out) or frozenset({UNKNOWN})

    def _module_const(self, mod: ast.Module, name: str, d: int) -> frozenset:
        out = frozenset()
        for n in mod.body:
            if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == name for t in n.targets):
                out |= self.values(n.value, d)
            if isinstance(n, ast.AnnAssign) and isinstance(n.target, ast.Name) and n.target.id == name and n.value:
                out |= self.values(n.value, d)
        return out

    def _bind(self, target: ast.AST, vals: frozenset, name: str) -> frozenset | None:
        """What `name` gets when `vals` are assigned to `target` (None: target doesn't bind it)."""
        if isinstance(target, ast.Name):
            return vals if target.id == name else None
        if isinstance(target, (ast.Tuple, ast.List)):
            for i, t in enumerate(target.elts):
                parts = set()
                for v in vals:
                    if isinstance(v, tuple) and v[0] == "tup" and i < len(v[1]):
                        parts |= v[1][i]
                    else:
                        parts.add(UNKNOWN)
                got = self._bind(t, frozenset(parts), name)
                if got is not None:
                    return got
        return None

    def _name(self, e: ast.Name, d: int) -> frozenset:
        name = e.id
        fn = self.code.scope(e)
        out: set = set()
        found = False
        # comprehensions enclosing this use bind first
        n = e
        while n in self.code.parents:
            n = self.code.parents[n]
            if isinstance(n, (ast.ListComp, ast.GeneratorExp, ast.SetComp, ast.DictComp)):
                for g in n.generators:
                    got = self._bind(g.target, self._elements(self.values(g.iter, d)), name)
                    if got is not None:
                        return got
            if n is fn:
                break
        body = fn if fn is not None else None
        nodes = ast.walk(body) if body is not None else []
        for n in nodes:
            if isinstance(n, ast.Assign):
                for t in n.targets:
                    got = self._bind(t, self.values(n.value, d), name) if self._binds(t, name) else None
                    if got is not None:
                        out |= got
                        found = True
            elif isinstance(n, (ast.For, ast.AsyncFor)) and self._binds(n.target, name):
                got = self._bind(n.target, self._elements(self.values(n.iter, d)), name)
                if got is not None:
                    out |= got
                    found = True
            elif isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "append" \
                    and isinstance(n.func.value, ast.Name) and n.func.value.id == name and n.args:
                out.add(("seq", self.values(n.args[0], d)))
                found = True
        if found:
            # an empty list later appended to is the appends alone
            return frozenset(v for v in out if v != ("seq", frozenset())) or frozenset(out)
        if isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            params = fn.args.posonlyargs + fn.args.args + fn.args.kwonlyargs
            if any(a.arg == name for a in params):
                return self._param(fn, name, d)
        mod = self.code.modules[self.code.module_of(e)]
        got = self._module_const(mod, name, d)
        return got or frozenset({UNKNOWN})

    @staticmethod
    def _binds(target: ast.AST, name: str) -> bool:
        return any(isinstance(x, ast.Name) and x.id == name for x in ast.walk(target))

    def _param(self, fn: ast.FunctionDef, name: str, d: int) -> frozenset:
        """A parameter: its default, and every value a caller anywhere passes for it."""
        out: set = set()
        pos = fn.args.posonlyargs + fn.args.args
        defaults = dict(zip([a.arg for a in pos][len(pos) - len(fn.args.defaults):], fn.args.defaults))
        defaults.update({a.arg: dv for a, dv in zip(fn.args.kwonlyargs, fn.args.kw_defaults) if dv is not None})
        if name in defaults:
            out |= self.values(defaults[name], d)
        index = [a.arg for a in pos].index(name) if name in [a.arg for a in pos] else None
        method = bool(pos) and pos[0].arg in ("self", "cls")
        for c in self.code.calls.get(fn.name, []):
            if True:
                kw = next((k.value for k in c.keywords if k.arg == name), None)
                if kw is not None:
                    out |= self.values(kw, d)
                elif index is not None:
                    i = index - (1 if method and isinstance(c.func, ast.Attribute) else 0)
                    if 0 <= i < len(c.args):
                        out |= self.values(c.args[i], d)
        return frozenset(out) or frozenset({UNKNOWN})

    # -- buttons --------------------------------------------------------------------------------------------------
    def buttons(self) -> list[dict]:
        """Every (label, callback) pair in a builder: where, the labels it can carry, the kinds behind it."""
        found = []
        for mod, tree in self.code.modules.items():
            for n in ast.walk(tree):
                if not isinstance(n, ast.Tuple) or len(n.elts) < 2:
                    continue
                second = n.elts[1]
                if not (isinstance(second, ast.Name) or (isinstance(second, ast.Call)
                                                          and _call_name(second) == "callback_data")):
                    continue
                cb = {v for v in self.values(n.elts[1]) if isinstance(v, tuple) and v[0] == "cb"}
                if not cb:
                    continue
                labels = self.values(n.elts[0])
                found.append({"where": f"{mod}:{n.lineno}", "builder": f"{mod}:{self.builder(n)}", "labels": labels,
                              "kinds": {v[1] for v in cb}})
        return found

    def builder(self, node: ast.AST) -> str:
        """Harness 0.27.2: the function that builds a button, by its qualified name (Class.method, or outer.inner for a
        nested function), or "<module>" at the top level."""
        names = []
        n = node
        while n in self.code.parents:
            n = self.code.parents[n]
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                names.append(n.name)
        return ".".join(reversed(names)) or "<module>"


def toggle_labels() -> set[str]:
    """The toggle row's labels, as discord_chat._rows adds it to every card with buttons."""
    tree = Walk().code.modules["discord_chat.py"]
    fn = next(n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == "_rows")
    return {n.elts[0].value for n in ast.walk(fn) if isinstance(n, ast.Tuple) and len(n.elts) == 2
            and isinstance(n.elts[0], ast.Constant) and isinstance(n.elts[0].value, str)}
