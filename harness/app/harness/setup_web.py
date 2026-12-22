"""The add-on's own settings page, served only through Home Assistant Ingress.

Who can reach it: Supervisor proxies Ingress from 172.30.32.2 and adds
X-Remote-User-Id / -Name / -Display-Name for the logged-in Home Assistant
user, stripping any copies a client sent (supervisor api/ingress.py,
2026.09.3). Anything from another address, or without a user id, gets
403. Ingress does not tell us the user's role, and panel_admin only hides
the sidebar entry, so this page enforces its own rule: the first Home
Assistant user to save settings becomes the only one who can change them.

What it never does: show a key back (only whether each is set, and when),
put a key in a URL, log a request body, or change a key without his tap
while there is an owner (vault.py) -- then a change becomes a pending request
the controller announces to him as a card.
"""
from __future__ import annotations

import hmac
import html
import logging
import queue
import re
import secrets
import threading
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

from .net import REDACT
from .scrub import scrub as scrubbed   # twenty-sixth round: exception text, scrubbed
from .vault import FIELDS, LABELS, TEXT_FIELDS, Vault, VaultError

log = logging.getLogger("harness.web")

INGRESS_PROXY = "172.30.32.2"
MAX_BODY = 16 * 1024


def _e(s) -> str:
    return html.escape(str(s), quote=True)


class SetupApp:
    """Everything the handler needs, shared across request threads."""

    def __init__(self, vault: Vault, status_box: dict, requests: queue.Queue, *,
                 allowed_peers: tuple[str, ...] = (INGRESS_PROXY,), family=None):
        self.vault = vault
        self.family = family          # FamilyInbox, for the "accept a new key" button
        self.status = status_box
        self.requests = requests
        self.allowed_peers = allowed_peers
        self.csrf = secrets.token_urlsafe(24)
        self.lock = threading.Lock()


PAGE = """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Harness</title><style>
body{{font:15px/1.5 system-ui,sans-serif;max-width:640px;margin:24px auto;padding:0 16px;
color:#1b1b1b;background:#fff}}
h1{{font-size:20px}} h2{{font-size:16px;margin-top:28px}}
.ok{{color:#1a7f37}} .no{{color:#b42318}} .muted{{color:#666}}
input[type=password],input[type=text],textarea{{width:100%;padding:8px;box-sizing:border-box;
margin:4px 0 12px;font:inherit}}
button{{padding:8px 14px}} code{{background:#f2f2f2;padding:2px 4px}}
.card{{border:1px solid #ddd;border-radius:8px;padding:12px 16px;margin:12px 0}}
@media (prefers-color-scheme: dark){{body{{background:#111;color:#eee}}
.card{{border-color:#333}} code{{background:#222}} .muted{{color:#aaa}}}}
</style></head><body><h1>Harness</h1>{body}</body></html>"""


def _utc(at: str | None) -> str:
    return _e((at or "")[:16].replace("T", " ")) + " UTC"


def _discord_section(d: dict | None) -> list[str]:
    """The Discord link (held by Cain's add-on) and the mutual watch on Cain (watch.py)."""
    if not d:
        return []
    out = ["<h2>Discord</h2><div class='card'>"]
    link = d.get("link")
    if not d.get("cain_answering"):
        out.append('<div class="no">Discord link: unknown, because Cain isn\'t '
                   "answering (he holds the link)</div>")
    elif link is None:
        out.append('<div class="muted">Discord link: Cain doesn\'t report it yet '
                   "(update Cain)</div>")
    else:
        state = ('<span class="ok">connected</span>' if link.get("connected")
                 else '<span class="no">not connected</span>')
        heard = (f"last heard from Discord {_utc(link['last_heard'])}" if link.get("last_heard")
                 else "nothing heard from Discord since Cain started")
        out.append(f"<div>Discord link: {state} · <span class='muted'>{heard}</span></div>")
    w = d.get("cain")
    if w:
        state = w.get("state")
        checked = f" · checked {_utc(w['checked_at'])}" if w.get("checked_at") else ""
        if state == "up":
            line = f'<span class="ok">answering</span><span class="muted">{checked}</span>'
        elif state == "waiting":
            line = (f'<span class="no">not answering since {_utc(w.get("down_since"))}</span>'
                    f'<span class="muted"> · you\'ll be told in Discord if it lasts '
                    f'{_e(w.get("grace_minutes"))} minutes{checked}</span>')
        elif state == "down":
            line = (f'<span class="no">not answering since {_utc(w.get("down_since"))}</span>'
                    f'<span class="muted"> · you were told {_utc(w.get("alerted_at"))}'
                    f'{checked}</span>')
        elif state == "back":
            line = ('<span class="ok">answering again</span><span class="muted"> · telling '
                    f'you it\'s back{checked}</span>')
        else:
            line = '<span class="muted">not checked yet</span>'
        out.append(f"<div>Watch on Cain: {line}</div>")
    out.append("</div>")
    return out


def render_page(app: SetupApp, user_id: str, user_name: str, flash: str = "") -> str:
    v = app.vault
    st = app.status
    setup = v.setup_user()
    may_edit = setup is None or setup.get("id") == user_id
    owner = v.owner()
    keys = v.key_status()
    parts = []
    if flash:
        parts.append(f'<p class="card">{_e(flash)}</p>')
    parts.append('<div class="card">')
    parts.append(f"<div>Stage <b>{_e(st.get('stage', '?'))}</b> · "
                 f"{'stopped' if st.get('paused') else 'running'}</div>")
    if owner:
        parts.append(f'<div class="ok">Key changes need your tap on a card (owner since '
                     f'{_e(owner["paired_at"][:10])}).</div>')
    if st.get("last_poll"):
        parts.append(f'<div class="muted">Last contact with Cain: {_e(st["last_poll"][:19])}'
                     ' UTC</div>')
    for note in st.get("notes") or []:
        parts.append(f'<div class="no">⚠ {_e(note)}</div>')
    mig = st.get("migration") or {}
    if mig.get("waiting"):
        # Twelfth round: the ledger waiting for its move is never silent.
        parts.append(f'<div class="no">⚠ Records not moved to this update yet: {_e(mig.get("why", ""))}. Calendar '
                     f'changes wait. The message with Run check: {_e(mig.get("notice", "none"))}.</div>')
    if mig.get("degraded"):
        # Thirteenth round: a start without its records moved (or opened) is said, never a dead App.
        parts.append(f'<div class="no">⚠ Running degraded: {_e(mig.get("why", ""))}.</div>')
    if mig.get("restore_staged"):
        parts.append('<div class="no">⚠ A restore is staged: restart the App now to put the records back. Nothing '
                     'new is taken until then.</div>')
    if mig.get("fenced"):
        # Fifteenth round: the loop still beats while fenced; this line is redrawn by it, so a stale time here means
        # the loop has stopped, not that a restore waits.
        parts.append(f'<div class="muted">Fenced for the staged restore. The loop last beat at '
                     f'{_e(str(mig.get("fenced_beat", ""))[:19])} UTC; run time {_e(mig.get("run_time_s", 0))} s. '
                     'The clock check still runs.</div>')
    if mig.get("lock_wait"):
        parts.append(f'<div class="no">⚠ Waiting for a restore being staged beside the records (harness.lock is '
                     f'held) since {_e(str(mig.get("lock_wait_since", ""))[:19])} UTC; it is tried again every '
                     f'{_e(mig.get("lock_retry_s", ""))} s and Harness starts normally once it is free.</div>')
    for f in mig.get("files") or []:
        parts.append(f'<div class="muted">Beside the records: {_e(f)}</div>')
    if mig.get("marker_unwritten"):
        # Sixteenth round: the swap's refusal couldn't be written into its marker.
        parts.append(f'<div class="no">⚠ The restore swap\'s refusal couldn\'t be written into its marker '
                     f'({_e(mig["marker_unwritten"])}); the files in the way are listed above.</div>')
    if mig.get("degraded") and mig.get("note") == "not delivered":
        parts.append(f'<div class="no">⚠ Note not delivered: the message telling you Harness started degraded '
                     f'didn\'t reach Cain\'s link after {_e(mig.get("note_tries", 0))} tries.</div>')
    if st.get("mail_skip_problem"):
        parts.append(f'<div class="no">⚠ mail_skip.json is ignored: {_e(st["mail_skip_problem"])}. Only the built-in '
                     'kinds are skipped.</div>')
    if st.get("unshown"):
        # 0.24.7: requests whose card couldn't be shown with his words, kept unapproved for Cain to bring back.
        parts.append(f'<div class="no">⚠ Requests whose card couldn\'t be shown with your words: '
                     f'{_e(st["unshown"])}. Each is kept, unapproved, for Cain to bring back.</div>')
    if st.get("owner_unreachable"):
        # Round 1 of #117's review: of those, the ones whose plain line to him was refused for good or aged out.
        parts.append(f'<div class="no">⚠ owner_unreachable: {_e(st["owner_unreachable"])}. The line saying a '
                     'request couldn\'t be shown didn\'t reach you either.</div>')
    kept = st.get("mail_keeper") or {}
    if kept.get("mode") == "shadow":  # counts only: no email is named
        n = {k: v for k, v in (kept.get("today") or {}).items() if isinstance(v, int)}
        parts.append('<div class="muted">Mail filing (watching only), of the new mail judged and looked at today: '
                     f'{_e(n.get("would", 0))} it would file, '
                     f'{_e(n.get("stays", 0))} it would leave in your inbox'
                     + (f', {_e(n["unclear"])} left there because Gmail gave no whole answer' if n.get("unclear") else "")
                     + '.</div>')
        if kept.get("stuck"):
            parts.append(f'<div class="no">⚠ {_e(kept["stuck"])}</div>')
    judged = st.get("mail_judge") or {}
    if judged.get("on") or judged.get("outcomes") or judged.get("unanswered"):
        # Counts and times only: what each email was judged to ask of him, and what the signs he left say of those
        # calls. No email is named. What stopped it is said, so "on" never stands for a trial that isn't running.
        from .mail_judge import KINDS, OUTCOMES, STOPPED
        calls, held, tally = judged.get("outcomes") or {}, judged.get("verdicts") or {}, judged.get("tally") or {}
        said = {"acted": "you replied to it or starred it", "date_found": "a date was found in it",
                "untouched": "untouched", "acted_before": "already replied to or starred when judged",
                "gone": "no longer in the inbox", "left": "left alone", "lost": "the mailbox was rebuilt",
                "expired": "not checked in time"}

        def fixed(v, known) -> str:
            """Only through a fixed list: a kind mail_judge accepts, an outcome, a reason the page has words for.
            Anything else kept in the tally (or brought in by a later version) shows as "other", never as itself."""
            return v if isinstance(v, str) and v in known else "other"

        def when(v) -> str:
            return f'{_e(str(v)[:16].replace("T", " "))} UTC' if v else "not yet"

        def money(v) -> str:
            """Dollars with cents: "$5.00", never "$5.0"."""
            try:
                return _e(f"${float(v or 0):.2f}")
            except (TypeError, ValueError):
                return "$0.00"

        unanswered = judged.get("unanswered", 0)      # passed over after unusable answers: no call, never checked
        parts.append(f'<div class="muted">Mail trial (read only{"" if judged.get("on") else ", off"}): '
                     f'{_e(sum(calls.values()))} judged: {_e(calls.get("needs_you", 0))} need you, '
                     f'{_e(calls.get("calendar", 0))} for the calendar, {_e(calls.get("file", 0))} to file, '
                     f'{_e(calls.get("leave", 0))} left alone.'
                     + (f' {_e(unanswered)} passed over: Claude\'s answer couldn\'t be used three reads in a row.'
                        if unanswered else '') + '</div>')
        parts.append(f'<div class="muted">Checked {_e(sum(held.values()))} after three days against the signs you '
                     f'left (a reply or star after the call, or a date found in it). Signs are hints, '
                     f'not proof: {_e(held.get("fits", 0))} for the call, {_e(held.get("against", 0))} against it, '
                     f'{_e(held.get("unsure", 0))} with no sign either way. {_e(judged.get("pending", 0))} waiting '
                     f'to be checked.</div>')
        parts.append(f'<div class="muted">Last good read of the mailbox: {when(judged.get("read_ok"))}. Last '
                     f'check: {when(judged.get("scored"))}. {money(judged.get("spent_usd"))} spent and '
                     f'{money(judged.get("held_usd"))} set aside for charges that can\'t be known, of '
                     f'{money(judged.get("limit_usd"))} this month.</div>')
        stopped = judged.get("stopped") or {}
        if judged.get("on") and stopped.get("why"):
            parts.append(f'<div class="no">⚠ The mail trial isn\'t judging since {when(stopped.get("since"))}: '
                         f'{_e(fixed(stopped["why"], set(STOPPED.values())))}.</div>')
        lines: dict = {}
        none: dict = {}
        for name, n in tally.items():
            outcome, kind, verdict, why = (str(name).split("|") + [""] * 4)[:4]
            outcome, kind, why = fixed(outcome, OUTCOMES), fixed(kind, KINDS), said.get(fixed(why, said), "other")
            n = n if isinstance(n, int) and not isinstance(n, bool) else 0
            if verdict in ("fits", "against"):
                line = (verdict, outcome, kind, why)
                lines[line] = lines.get(line, 0) + n
            elif verdict == "unsure":
                none[why] = none.get(why, 0) + n
        for (verdict, outcome, kind, why), n in sorted(lines.items()):
            parts.append(f'<div class="muted">· {"for" if verdict == "fits" else "against"} the call '
                         f'{_e(outcome)} ({_e(kind)}), {_e(why)}: {_e(n)}</div>')
        if none:
            parts.append('<div class="muted">· no sign either way: '
                         + ", ".join(f'{_e(w)} {_e(n)}' for w, n in sorted(none.items())) + '</div>')
    skipped = st.get("mail_skipped") or {}
    if skipped.get("count"):
        parts.append(f'<div class="muted">Mail skipped by kind: {_e(skipped["count"])} so far.</div>')
        for r in skipped.get("recent") or []:
            parts.append(f'<div class="muted">· {_e(r.get("sender", ""))}: {_e(r.get("subject", ""))} '
                         f'({_e(r.get("rule", ""))})</div>')
    stall = mig.get("pruning_stalled") or {}
    if stall:
        held = (f' by the record {_e(stall.get("kind", ""))} (#{_e(stall.get("event"))}) stamped '
                f'{_e(str(stall.get("at", ""))[:19])} UTC' if stall.get("event") is not None else "")
        parts.append(f'<div class="no">⚠ Old backups aren\'t pruned: {_e(stall.get("why", ""))}{held}.</div>')
    for left in st.get("test_events_left") or []:
        # Fourteenth round: the conformance item's test event (1 Jan 2001), retried at every start until gone.
        parts.append(f'<div class="no">⚠ A Harness write test event is still on Family (from smoke run '
                     f'{_e(left.get("run", ""))}, at {_e(left.get("href", ""))}); its removal is retried at every '
                     f'start ({_e(left.get("tries", 0))} so far). It is safe to delete by hand.</div>')
    parts.append("</div>")

    parts.extend(_discord_section(st.get("discord")))

    cals = st.get("calendar") or []
    if cals:
        parts.append("<h2>Calendars</h2><div class='card'>")
        for c in cals:
            when = (f'<span class="ok">read {_e(c["ok_at"][:16].replace("T", " "))} UTC</span>'
                    if c.get("ok_at") else '<span class="no">not read yet</span>')
            err = (f' <span class="muted">(last problem: {_e(c["error"])})</span>'
                   if c.get("error") else "")
            parts.append(f"<div>{_e(c['label'])}: {when}{err}</div>")
        parts.append("</div>")
    fam = st.get("family")
    if fam is not None:
        parts.append("<h2>Family calendar (from Home Assistant)</h2><div class='card'>")
        if fam.get("received_at"):
            ok = fam.get("ok")
            parts.append(f'<div class="{"ok" if ok else "no"}">last push '
                         f'{_e(fam["received_at"][:16].replace("T", " "))} UTC · '
                         f'{_e(fam.get("events", 0))} event(s)'
                         f'{"" if ok else " · Home Assistant could not read it"}</div>')
        else:
            parts.append('<div class="no">no push from Home Assistant yet</div>')
        if fam.get("rejected_at"):
            parts.append(f'<div class="muted">last refused push '
                         f'{_e(fam["rejected_at"][:16].replace("T", " "))} UTC: '
                         f'{_e(fam.get("rejected") or "")}</div>')
        if fam.get("key_pinned_at"):
            parts.append(f'<div class="muted">key pinned '
                         f'{_e(fam["key_pinned_at"][:10])} (Reset forgets it)</div>')
        elif fam.get("armed"):
            parts.append('<div class="muted">no key yet; the next push from Home Assistant '
                         'sets it</div>')
        elif may_edit:
            parts.append('<div class="muted">no key yet, and not accepting one.</div>'
                         '<form method="post" action="arm">'
                         f'<input type="hidden" name="csrf" value="{_e(app.csrf)}">'
                         '<button>Accept a key from Home Assistant (30 minutes)</button></form>')
        parts.append("</div>")
    last = st.get("last_digest") or {}
    if last.get("text"):
        how = "sent" if last.get("sent") else "not sent: recorded only, before launch"
        parts.append(f"<h2>Last digest</h2><div class='card'><div class='muted'>"
                     f"{_e((last.get('at') or '')[:16].replace('T', ' '))} UTC · {how}</div>"
                     f"<pre style='white-space:pre-wrap;font:inherit'>"
                     f"{_e(html.unescape(re.sub(r'</?[bi]>', '', last['text'])))}</pre>"
                     "</div>")
    shadow = st.get("meaning_shadow")
    if shadow:
        # Template lines with cleaned titles (meaning.py), escaped again here.
        lines = [shadow.get("summary") or ""] + list(shadow.get("diffs") or [])
        parts.append(f"<h2>Family meaning (shadow)</h2><div class='card'><div class='muted'>"
                     f"{_e((shadow.get('at') or '')[:16].replace('T', ' '))} UTC · writes no calendar"
                     f" · ${_e(shadow.get('spent_month_usd', 0))} of ${_e(shadow.get('limit_usd', 0))}"
                     f" this month</div><pre style='white-space:pre-wrap;font:inherit'>"
                     f"{_e(chr(10).join(lines))}</pre></div>")

    parts.append("<h2>Keys</h2><div class='card'>")
    for f in FIELDS:
        when = keys.get(f)
        mark = (f'<span class="ok">set {_e(when[:10])}</span>' if when
                else '<span class="no">not set</span>')
        parts.append(f"<div>{_e(LABELS[f])}: {mark}</div>")
    parts.append("</div>")

    if not may_edit:
        parts.append(f'<p class="muted">Only {_e(setup.get("name", "the person who set this up"))}'
                     " can change settings here.</p>")
        return PAGE.format(body="".join(parts))

    pending = v.pending()
    if pending:
        parts.append(f'<p class="card">Waiting for your tap on its card: replace the '
                     f'{_e(LABELS.get(pending["field"], pending["field"]))}.</p>')
    note = ("A change here is sent to you as a card, and only your tap applies it."
            if owner else "Paste each key once. They are stored only on this Pi.")
    parts.append(f"<h2>{'Replace a key' if owner else 'Enter keys'}</h2>"
                 f'<p class="muted">{note}</p>'
                 f'<form method="post" action="save" autocomplete="off">'
                 f'<input type="hidden" name="csrf" value="{_e(app.csrf)}">')
    for f in FIELDS:
        if f in TEXT_FIELDS:
            parts.append(f'<label>{_e(LABELS[f])}<textarea name="{f}" rows="6" '
                         f'autocomplete="off" spellcheck="false"></textarea></label>')
        else:
            parts.append(f'<label>{_e(LABELS[f])}<input type="password" name="{f}" '
                         f'autocomplete="off" spellcheck="false"></label>')
    parts.append("<button>Save</button></form>")

    if owner or any(keys.values()):
        parts.append('<h2>Start over</h2><form method="post" action="reset">'
                     f'<input type="hidden" name="csrf" value="{_e(app.csrf)}">'
                     '<p class="muted">Forgets the keys and the owner. Your record (the '
                     'ledger) stays. Type RESET to confirm.</p>'
                     '<input type="text" name="confirm" autocomplete="off">'
                     '<button>Reset</button></form>')
    return PAGE.format(body="".join(parts))


def make_handler(app: SetupApp):
    class Handler(BaseHTTPRequestHandler):
        server_version = "harness"
        sys_version = ""

        def log_message(self, fmt, *args):     # paths only, redacted, no bodies
            log.debug("web %s", REDACT(self.path.split("?", 1)[0]))

        def _who(self) -> tuple[str, str] | None:
            if self.client_address[0] not in app.allowed_peers:
                return None
            uid = self.headers.get("X-Remote-User-Id", "").strip()
            if not uid:
                return None
            name = (self.headers.get("X-Remote-User-Display-Name")
                    or self.headers.get("X-Remote-User-Name") or "a Home Assistant user")
            return uid, name.strip()[:80]

        def _send(self, status: int, body: str = "", location: str | None = None):
            data = body.encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy",
                             "default-src 'none'; style-src 'unsafe-inline'; "
                             "form-action 'self'; frame-ancestors 'self'; base-uri 'none'")
            if location:
                self.send_header("Location", location)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            if data:
                self.wfile.write(data)

        def do_GET(self):
            who = self._who()
            if who is None:
                return self._send(HTTPStatus.FORBIDDEN, "Forbidden")
            path = self.path.split("?", 1)[0].rstrip("/").rsplit("/", 1)[-1]
            if path not in ("", "index.html"):
                return self._send(HTTPStatus.NOT_FOUND, "Not found")
            flash = ""
            if "?" in self.path:
                flash = parse_qs(self.path.split("?", 1)[1]).get("m", [""])[0][:200]
            return self._send(HTTPStatus.OK, render_page(app, who[0], who[1], flash))

        def do_POST(self):
            who = self._who()
            if who is None:
                return self._send(HTTPStatus.FORBIDDEN, "Forbidden")
            try:
                n = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                n = 0
            if n <= 0 or n > MAX_BODY:
                return self._send(HTTPStatus.BAD_REQUEST, "Bad request")
            form = {k: v[0] for k, v in parse_qs(self.rfile.read(n).decode("utf-8", "replace"),
                                                keep_blank_values=True).items()}
            if not hmac.compare_digest(form.get("csrf", ""), app.csrf):
                return self._send(HTTPStatus.FORBIDDEN, "This page was out of date, so nothing was saved.")
            uid, name = who
            if not app.vault.claim_setup_user(uid, name):
                return self._send(HTTPStatus.FORBIDDEN, "Only the person who set this up can "
                                                        "change it.")
            action = self.path.split("?", 1)[0].rstrip("/").rsplit("/", 1)[-1]
            msg = getattr(self, f"_post_{action}", self._post_unknown)(form, name)
            from urllib.parse import quote
            return self._send(HTTPStatus.SEE_OTHER, "", location=f"./?m={quote(msg)}")

        def _post_unknown(self, form, name):
            return "Unknown action."

        def _post_save(self, form, name):
            v = app.vault
            paired = v.owner() is not None
            entered = [f for f in FIELDS if form.get(f, "").strip()]
            if not entered:
                return "Nothing entered."
            if paired and len(entered) > 1:
                return "Replace one key at a time. Nothing was changed."
            done, errors = [], []
            for f in entered:
                try:
                    if paired:
                        v.request_change(f, form[f], by=name)
                        done.append(f"{LABELS[f]}: sent to you as a card for your approval")
                    else:
                        v.set_key(f, form[f], by=name)
                        done.append(f"{LABELS[f]} saved")
                except VaultError as e:
                    errors.append(scrubbed(e))
            return "; ".join(done + errors)

        def _post_arm(self, form, name):
            if app.family is None:
                return "There is no Family calendar listener."
            if app.family.status().get("key_pinned_at"):
                return "A key is already set. Reset forgets it."
            app.family.arm()
            log.info("family: accepting a new key for 30 minutes (from the add-on page)")
            return "The next push from Home Assistant in the next 30 minutes sets the key."

        def _post_reset(self, form, name):
            if form.get("confirm", "").strip() != "RESET":
                return "Not reset: type RESET to confirm."
            app.requests.put({"type": "reset", "by": name})
            return "Reset requested. Reload in a few seconds."

    return Handler


def serve(app: SetupApp, host: str = "0.0.0.0", port: int = 8099) -> ThreadingHTTPServer:
    httpd = ThreadingHTTPServer((host, port), make_handler(app))
    httpd.daemon_threads = True
    t = threading.Thread(target=httpd.serve_forever, name="setup-web", daemon=True)
    t.start()
    return httpd
