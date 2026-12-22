"""A small IMAP server for tests/test_mail_keeper.py: Gmail's labels over a real socket, so the keeper's own
imaplib session is what speaks. It keeps every command it was sent and names any outside the keeper's allowlist
(violations): the keeper only reads, so anything that could change mail is one. It can also misbehave on
purpose: refuse a search, add records nobody asked for, answer with half a record. All names are invented."""
import re
import socketserver
import threading
from datetime import datetime

MARKS = "(UID X-GM-MSGID X-GM-THRID X-GM-LABELS INTERNALDATE)"
HEAD = "(UID BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (MESSAGE-ID FROM DATE LIST-UNSUBSCRIBE LIST-ID LIST-POST PRECEDENCE)])"
BOX = r'"\[Gmail\]/[A-Za-z ]+"'
# The whole allowlist. Nothing here can change mail: mailboxes are opened with EXAMINE, and both FETCHes peek.
ALLOWED = [r"CAPABILITY", r'LOGIN \S+ "?[a-z]+"?', r"LOGOUT", r'LIST "" "?\*"?', r"EXAMINE (INBOX|" + BOX + ")",
           r"UID SEARCH [^\r\n]+", r"UID FETCH \d+ " + re.escape(MARKS), r"UID FETCH \d+ " + re.escape(HEAD)]


class Mail:
    def __init__(self, n, sender="deals@shop.example", bulk=True, calendar=False, ics=False, thrid=None,
                 day="2026-10-21", labels=("\\Inbox", "\\Important"), sender_line=None, extra=""):
        self.msgid, self.thrid, self.inbox_uid, self.all_uid = 1000 + n, thrid or 2000 + n, n, 500 + n
        self.labels, self.day, self.first = set(labels), day, set(labels)
        self.mid = f"<{n}@shop.example>"
        d = datetime.strptime(day, "%Y-%m-%d")
        self.came = f"{d:%d-%b-%Y} 12:00:00 +0000"     # Gmail's INTERNALDATE: when it arrived
        self.head = (f"Message-ID: {self.mid}\r\n{sender_line or f'From: Example Store <{sender}>'}\r\n{extra}"
                     f"Date: {d:%a, %d %b %Y} 12:00:00 +0000\r\n"
                     + ("List-Unsubscribe: <https://shop.example/u>\r\n" if bulk else "") + "\r\n").encode()
        text = '("TEXT" "PLAIN" NIL NIL NIL "7BIT" 10 1)'
        # A file name that poses as Gmail's ids and as another UID: read only as a quoted word.
        other = '("APPLICATION" "PDF" ("NAME" "UID 77 X-GM-MSGID 4242 X-GM-THRID 4242.pdf") NIL NIL "BASE64" 10)'
        self.shape = (f'({text}("TEXT" "CALENDAR" NIL NIL NIL "7BIT" 10 1) "MIXED")' if calendar else
                      f'({text}("APPLICATION" "OCTET-STREAM" ("NAME" "visit.ics") NIL NIL "BASE64" 10) "MIXED")'
                      if ics else f'({text}{other} "MIXED")')


class State:
    def __init__(self, mails, sent=()):
        self.mails = list(mails)
        self.sent = list(sent)        # his sent mail: {"thrid", "names": every address on or in it, "days": its age}
        self.commands, self.violations, self.validity, self.next = [], [], "7", 1
        self.all = ['"[Gmail]/All Mail"']         # the mailboxes marked \All
        self.search_refused = False        # Gmail refuses its own search words
        self.inbox_sees_all = False   # the inbox still lists mail whose \\Inbox label is gone
        self.noise = False            # an unasked FETCH record before each answer
        self.no_search = ""           # searches holding this text are answered OK with no SEARCH line at all
        self.odd = {}                 # inbox number -> "head": its header FETCH has no header text; "none": that FETCH
                                      # has no line at all; "all": every FETCH of it; "drop": the line ends at it
        self.rebuilt = {}             # mailbox -> from which opening of it on (1 is the first) it says UIDVALIDITY 8
        self.no_next = False          # a mailbox opens without saying UIDNEXT
        self.no_examine = ""          # this mailbox's EXAMINE is answered NO
        self.no_login = False         # the password is turned down
        self.stall = None             # an Event: until it is set a search gets a line now and then, never its answer
        self.closed = 0               # connections that have ended
        self.bare = ""                # "first": a bare flag update for the same email before each answer;
                                      # "only": that and no answer

    def of(self, n):
        return next(m for m in self.mails if m.inbox_uid == n)

    def stream(self, *verbs):
        return [c for c in self.commands if c.split()[0] in verbs or c.startswith(tuple("UID " + v for v in verbs))]


def _labels(labels):
    return " ".join('"' + x.replace("\\", "\\\\") + '"' for x in sorted(labels))


class Handler(socketserver.StreamRequestHandler):
    def send(self, text):
        self.wfile.write(text if isinstance(text, bytes) else text.encode())

    def handle(self):
        try:
            self.talk()
        except OSError:
            pass                      # the keeper cut the line
        self.server.state.closed += 1

    def talk(self):
        st, box = self.server.state, None
        self.send("* OK ready\r\n")
        for raw in self.rfile:
            tag, _, cmd = raw.decode().strip().partition(" ")
            st.commands.append(cmd if not cmd.startswith("LOGIN") else "LOGIN")
            if not any(re.fullmatch(r, cmd) for r in ALLOWED):
                st.violations.append(cmd)
                self.send(f"{tag} BAD not allowed\r\n")
                continue
            verb = cmd.split()[0] if not cmd.startswith("UID") else cmd.split()[1]
            if verb == "LOGIN" and st.no_login:
                self.send(f"{tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n")
                continue
            for _ in range(100 if verb == "SEARCH" and st.stall is not None else 0):
                if st.stall.wait(0.2):
                    break
                self.send("* OK still looking\r\n")
            if verb == "CAPABILITY":
                self.send("* CAPABILITY IMAP4rev1\r\n")
            elif verb == "LIST":
                self.send('* LIST (\\HasNoChildren) "/" "INBOX"\r\n'
                          + "".join(f'* LIST (\\HasNoChildren \\All) "/" {name}\r\n' for name in st.all))
            elif verb == "EXAMINE":
                box = cmd.split(" ", 1)[1]
                if box != "INBOX" and box not in st.all or box == st.no_examine:
                    self.send(f"{tag} NO no such mailbox\r\n")
                    continue
                new = box in st.rebuilt and st.commands.count(cmd) >= st.rebuilt[box]
                self.send(f"* OK [UIDVALIDITY {8 if new else st.validity}] ok\r\n"
                          + ("" if st.no_next else f"* OK [UIDNEXT {st.next}] ok\r\n"))
            elif verb == "SEARCH":
                if st.search_refused and "X-GM-RAW" in cmd:
                    self.send(f"{tag} BAD could not parse\r\n")
                    continue
                if st.no_search and st.no_search in cmd.lower():
                    self.send(f"{tag} OK done\r\n")
                    continue
                self.send("* SEARCH " + " ".join(map(str, self.search(st, box, cmd[11:]))) + "\r\n")
            elif verb == "FETCH":
                m = self.find(st, box, int(cmd.split()[2]))
                odd, asks_head = st.odd.get(m.inbox_uid) if m else None, "BODYSTRUCTURE" in cmd
                if odd == "drop":
                    return
                if odd == "all" or odd == "none" and asks_head:
                    m = None
                if st.noise:
                    self.send('* 9 FETCH (UID 999 X-GM-MSGID 4242 X-GM-THRID 4242 X-GM-LABELS ("Taxes"))\r\n')
                if m is not None and st.bare:
                    self.send(f"* 1 FETCH (UID {cmd.split()[2]} FLAGS (\\Seen))\r\n")
                if m is not None and st.bare != "only":
                    shown = m.labels - ({"\\Inbox"} if box == "INBOX" else set())
                    uid = m.inbox_uid if box == "INBOX" else m.all_uid
                    if asks_head and odd == "head":
                        self.send(f"* 1 FETCH (UID {uid} BODYSTRUCTURE {m.shape})\r\n")
                    elif asks_head:
                        self.send(f"* 1 FETCH (UID {uid} BODYSTRUCTURE {m.shape} BODY[HEADER.FIELDS (MESSAGE-ID FROM "
                                  f"DATE LIST-UNSUBSCRIBE LIST-ID LIST-POST PRECEDENCE)] {{{len(m.head)}}}\r\n")
                        self.send(m.head + b")\r\n")
                    else:
                        self.send(f"* 1 FETCH (UID {uid} X-GM-MSGID {m.msgid} X-GM-THRID {m.thrid} X-GM-LABELS "
                                  f'({_labels(shown)}) INTERNALDATE "{m.came}")\r\n')
            elif verb == "LOGOUT":
                self.send(f"* BYE\r\n{tag} OK\r\n")
                return
            self.send(f"{tag} OK done\r\n")

    @staticmethod
    def find(st, box, uid):
        if box == "INBOX":
            return next((m for m in st.mails if m.inbox_uid == uid and ("\\Inbox" in m.labels or st.inbox_sees_all)), None)
        return next((m for m in st.mails if m.all_uid == uid), None)

    @staticmethod
    def search(st, box, q):
        day = lambda s: datetime.strptime(s, "%d-%b-%Y").strftime("%Y-%m-%d")   # noqa: E731
        if m := re.fullmatch(r"UID (\d+)", q):
            return [int(m.group(1))] if Handler.find(st, box, int(m.group(1))) else []
        if m := re.fullmatch(r"X-GM-MSGID (\d+)", q):
            return [x.all_uid for x in st.mails if x.msgid == int(m.group(1))]
        if m := re.fullmatch(r'X-GM-THRID (\d+) X-GM-RAW "in:sent"', q):
            return [900] if any(s.get("thrid") == int(m.group(1)) for s in st.sent) else []
        if m := re.fullmatch(r'X-GM-RAW "in:sent newer_than:(\d+)d \{to:\\"([^\s"]+)\\" cc:\\"\2\\" bcc:\\"\2\\" \\"\2\\"\}"', q):
            return [901] if any(s.get("days", 1) <= int(m.group(1)) and m.group(2) in s.get("names", "")
                                for s in st.sent) else []
        if m := re.fullmatch(r"SINCE (\S+) BEFORE (\S+)", q):
            return [x.inbox_uid for x in st.mails if "\\Inbox" in x.labels and day(m.group(1)) <= x.day < day(m.group(2))]
        st.violations.append("SEARCH " + q)
        return []


class Server:
    def __init__(self, mails, sent=()):
        self.state = State(mails, sent)
        self.tcp = socketserver.ThreadingTCPServer(("127.0.0.1", 0), Handler)
        self.tcp.daemon_threads = True
        self.tcp.state = self.state
        threading.Thread(target=self.tcp.serve_forever, daemon=True).start()
        self.port = self.tcp.server_address[1]

    def close(self):
        self.tcp.shutdown()
        self.tcp.server_close()
