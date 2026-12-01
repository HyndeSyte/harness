# Design: Cain's session, default deny on tools

Status: design only (roadmap item 3). Nothing here is built yet.

Cain's own Claude Code session (the one `cain/rootfs/opt/cain/session.sh` starts, under the
managed settings `cain/rootfs/opt/cain/settings.json`, installed by `c1/lock.sh managed` as
`/etc/claude-code/managed-settings.json`) is not default deny today. It starts with
`claude --permission-mode auto`, allows 12 rules by name (the five `/opt/cain/*.sh` scripts, each
bare and with arguments, and two Discord reads), denies 64 rules by name, and leaves every other
tool to auto mode's classifier.

The goal: the allow list becomes the whole of what runs; anything else is refused at once, never
asked; a CI test fails on any tool the session can reach that the settings neither allow nor deny;
and the start-up already in `c1/lock.sh` checks and repairs the owner and mode of every file the
session's work reads.

The risk this design has to answer: the session runs unattended. A tool that is needed but not
listed must never leave it waiting on a prompt. That has happened: on Nov 16 Claude Code's offer
to set up auto mode sat on his screen from 4:57 to 7:53 AM and nobody was told
(`cain/rootfs/opt/cain/unstick.sh`, header). Default deny is only safe if "not listed" means
"refused with a reason the session can read", never "asked".

Sources for Claude Code's behavior, read Dec 1, 2026: the permission modes, permissions, settings,
settings reference, managed settings, hooks, headless and tools reference pages under
https://code.claude.com/docs/en/. Where they are silent, this says so.

## How an unlisted tool is refused, never asked

- **Mode `dontAsk`.** The docs: "If you set `dontAsk` mode, Claude Code auto-denies every tool call
  that would otherwise prompt you." What still runs without a rule: "File reads inside your
  working directories and pre-approved tools." It is not in the Shift+Tab cycle, so a stray key on
  the panel's terminal can't leave it.
- **Set in two places, since the docs don't rank them.** `session.sh` changes its one line to
  `claude --permission-mode dontAsk --channels ...`, and the managed settings set
  `permissions.defaultMode: "dontAsk"`. The docs rank the flag above a settings file's
  `defaultMode` for the start mode, and say nothing overrides a managed key, but do not say which
  wins between the two; setting both to the same value makes the question moot.
- **`disableAutoMode: "disable"`** (managed) takes auto mode out of the cycle, so Shift+Tab from
  the panel can't put him back in auto mode without a release.
- **Deny rules refuse in every mode**, before the mode is consulted. Every existing deny rule
  stays.
- **Tools that never ask are denied by name when unwanted.** The tools reference marks some
  built-ins as needing no permission (`Agent`, `AskUserQuestion`, `CronCreate`, `ScheduleWakeup`,
  `SendMessage`, `TaskCreate` and others). `dontAsk` doesn't stop those, since they never prompt.
  The ones he must not use go on the deny list by name. `AskUserQuestion` in particular: the docs
  list it among the calls `dontAsk` denies, and it is denied by name as well, because it is exactly
  the on-screen question nobody answers.
- **What the session reads back.** The docs do not say the text a `dontAsk` refusal returns to the
  model. They do say a refused call returns a tool result (the call is denied, not paused), and the
  headless page says that where nobody can approve, "Claude is told that nobody can approve the
  request and not to retry it." His CLAUDE.md gets one line: a refused tool is final; do the job
  another listed way, or say in the record that the tool was refused and what for. That is
  verified once on a real install before the release ships (Rollout).
- **The backstop stays.** `unstick.sh` keeps watching for any dialog and closing it after 5
  minutes, with Dane told after three in an hour. Default deny should leave it nothing to do; it
  stays as the second layer.

`allowManagedPermissionRulesOnly` stays true. The settings reference says it makes Claude Code
ignore `allow`, `ask` and `deny` rules from every other source and `--allowedTools`, hide the
always-allow choices in prompts and stop saving new rules. So the managed file is the one place
the allow list lives, and nothing the session does can widen it.

## How a needed tool that was missed is noticed and added fast

1. **The session says so.** The CLAUDE.md line above: a refusal he can't route around goes into
   the record as a note on the tools item with the tool name and what it was for (one
   `record.sh submit`, a listed command). He tells Dane only if the refusal blocks something Dane
   asked for, as he would any other blocker.
2. **Root sees it without him.** The run script's existing 10-second loop (the one that calls
   `unstick.sh`) already reads his screen. The implementation adds a scan of the newest lines of
   his session transcript (under `/data/cain/.claude/projects/`, read with `owned.ts`, which
   refuses symlinks and files not his) for refused tool results, and puts one line per tool per
   day into `/data/relay.queue`: "Your session refused <tool> (not on your list) at <time>. If you
   need it, it's a Build item." No new service, no new message to Dane.
3. **Adding it is an ordinary Build.** Cain offers the Build item as a Start ask in the usual way.
   The change is one line in `settings.json` and one in the inventory fixture; the CI test below
   holds the two together. Then the usual Ship. No new approval: it is the same Start and Ship
   taps every change already takes.
4. **Nothing hangs meanwhile.** The refusal is immediate, so the session goes on with the rest of
   its work; the worst case is one task done the long way or reported as blocked, not a frozen
   session.

The `PermissionDenied` hook would be the natural place for step 2, but the docs describe it for
auto mode's denials only, not `dontAsk`. Open question 3.

## 1. Inventory

What the session can reach today and what its work uses, from the repository. "Used by" points at
where the use is written down. Decision: **allow**, **read-only allow** (allowed, reads only),
**deny** (named in `deny`), **scoped allow** (allowed for the paths or commands given).

### Built-in tools

The names are the tools reference's list. Glob and Grep are absent by default on Linux per the
docs; they are listed anyway so the test covers them if a version brings them.

| Tool | Used for (where) | Decision |
|---|---|---|
| `Read` | the record copy `/data/record` (CLAUDE.md, Your record), his DM's chat id in `/data/trust/cards.json`, App lines in `/data/work/from-app`, `/data/review-guard.log`, Discord attachments in `/data/discord/inbox` | read-only allow, as `Read(//data/record/**)`, `Read(//data/trust/**)`, `Read(//data/work/**)`, `Read(//data/review-*)`, `Read(//data/gate/**)`, `Read(//data/discord/inbox/**)`, `Read(//data/pc-jobs/**)`, `Read(//data/pc-jobs-outcomes/**)`, `Read(//data/record-outcomes/**)`, `Read(//data/record-holds.json)`, `Read(//data/session.log)`, `Read(//tmp/**)`. The existing `Read` denies (`options.json`, `link`, `codex`) stay and win. |
| `Grep`, `Glob` | searching the record before creating a note ("look for an existing one by title and aliases") | read-only allow, same paths as `Read` |
| `Write`, `Edit` | temp files for record requests, review briefs and PC jobs (CLAUDE.md: "to a temp file"); `/data/jobs/<session>` markers; `/data/work/alarms-checked`; `/data/review-private-terms.txt` | scoped allow: `Edit(//tmp/**)`, `Edit(//data/work/**)`, `Edit(//data/jobs/**)`, `Edit(//data/review-private-terms.txt)`. Edit rules cover every file-editing tool. The existing `Edit` denies stay. |
| `Bash` | the five scripts: `keeper.sh`, `handover.sh`, `record.sh`, `review.sh`, `pcjobs.sh` (all their subcommands are named in CLAUDE.md); `touch` and delete of `/data/jobs/<file>` (Cloud jobs: "touch the file so it stays", "delete its /data/jobs file") | scoped allow: the 10 existing script rules, plus `Bash(touch /data/jobs/*)` and `Bash(rm /data/jobs/*)`. Claude Code's built-in read-only commands (`ls`, `cat` and the rest) run without a rule under the docs; anything else is refused. |
| `RemoteTrigger` | Build and Ship runs: `run`, `list_runs`, `get_run_log` (CLAUDE.md, Cloud jobs) | allow; its `PreToolUse` hook (`hooks/remote-trigger.ts`) stays the gate on what a run may be |
| `WebSearch`, `WebFetch` | research ("Reading and researching don't" need his go; Check-ins step 2) | read-only allow (open question 2 on narrowing `WebFetch`) |
| `ToolSearch` | loading the claude.ai connectors' tools, which are deferred | allow |
| `WaitForMcpServers` | connectors still starting after a restart | allow |
| `ListMcpResourcesTool`, `ReadMcpResourceTool` | reading a connector's resources | read-only allow |
| `TaskCreate`, `TaskGet`, `TaskList`, `TaskUpdate`, `TaskStop`, `TodoWrite` | his own working list in long work | allow (no effect outside the session) |
| `Agent` | a subagent for a long read; it runs under the same rules | allow |
| `AskUserQuestion` | none: he asks Dane only in Discord (CLAUDE.md, Your own user) | deny (the on-screen question nobody answers) |
| `EnterPlanMode`, `ExitPlanMode` | none; plan approval is an on-screen wait | deny |
| `CronCreate`, `CronDelete`, `CronList`, `ScheduleWakeup`, `Monitor` | none; check-ins and the job checks come from the App | deny |
| `PushNotification`, `SendUserFile`, `Artifact`, `Workflow`, `SendMessage`, `ListAgents` | none; Dane hears from him only through Discord and the link | deny |
| `Skill` | none; the Discord plugin's skills change its access file, which is root's | deny |
| `EnterWorktree`, `ExitWorktree`, `NotebookEdit`, `PowerShell`, `LSP`, `REPL` | none | deny |
| `EndConversation`, `ReportFindings`, `SendFeedback`, `ShareOnboardingGuide`, `propose_skills`, `SuggestPluginInstall`, `SuggestSkills`, `SearchPlugins`, `SearchSkills`, `ListPlugins`, `ListSkills`, `SubagentHandback` | none | deny |

### The Discord plugin's tools

From the broker's own list (`cain/rootfs/opt/cain/discord/broker.ts`, `TOOLS`): the broker refuses
any other name.

| Tool | Used for | Decision |
|---|---|---|
| `mcp__plugin_discord_discord__reply` | every answer to Dane, the hourly `probe answered` | allow (today left to auto mode; the broker's message gate stays the check on what goes out) |
| `mcp__plugin_discord_discord__edit_message` | fixing his own reply | allow (same gate) |
| `mcp__plugin_discord_discord__react` | acknowledging a message | allow |
| `mcp__plugin_discord_discord__fetch_messages` | reading the chat when a send's outcome is unknown | allow (allowed today) |
| `mcp__plugin_discord_discord__download_attachment` | files Dane sends | allow (allowed today) |

`cain/tests/settings.test.ts` today asserts the three Discord writes are *not* in `allow`
("the only Discord tools allowed are those two reads"). Under `dontAsk` that would refuse every
reply, so the implementation changes that test with the settings, in the same pull request. That
is the single most important line of the change.

### MCP servers allowed by `allowedMcpServers`

Two entries (`tools/mcp-allowlist.ts`): the Discord bridge's `serverCommand` (above) and
`{ "serverUrl": "https://*" }`, which lets every claude.ai connector load. No other local server
can load (`allowManagedMcpServersOnly`, `strictPluginOnlyCustomization`, `disableSideloadFlags`).

### The claude.ai connectors

`cain/docs/connector-check.md` says the account has 18 connectors. The repository names ten
servers and some of their tools; it holds no full tool list for any of them (the connector check
records server names only, on the Pi). So the table gives what the repository shows, and the rest
comes from the capture in section 3, not from a guess.

| Connector | Used for (where) | Tools named in the repo | Decision |
|---|---|---|---|
| Gmail | reading his mail, mail dates for the calendar | `send_message`, `reply`, `forward` (denied) | reads: read-only allow from the capture; the three stay denied |
| Google Calendar | reading his calendars, the morning digest | `create_event`, `update_event`, `delete_event`, `respond_to_event` (denied) | reads allowed from the capture; the four stay denied |
| Notion | reading | `notion-calendar-create-events`, `-update-events`, `-cancel-events` (denied) | reads allowed from the capture; the three stay denied |
| Slack | reading | `slack_send_message`, `slack_schedule_message` (denied) | reads allowed from the capture; the two stay denied |
| GitHub | reading the record and pull requests (a head sha before a Ship card) | `create_or_update_file`, `push_files`, `delete_file`, `create_branch`, `merge_pull_request` (denied) | reads allowed from the capture; the five stay denied |
| Microsoft 365 | reading Outlook mail and calendar, OneDrive | reads: `outlook_email_search`, `outlook_calendar_search`, `read_resource`, `sharepoint_search`, `sharepoint_folder_search`, `search_people` (settings.test.ts); 32 writes denied | read-only allow the six by name; the 32 stay denied |
| Home Assistant, read-write (`HASS_MCP`) | none: denied whole | (whole server) | deny stays |
| Home Assistant, read-only | the alarm read-back (`input_datetime.cain_alarms_checked`), the update entity before a Ship card | server name not in the repo | reads allowed from the capture |
| Canva, Claude Docs | none found in CLAUDE.md or the docs | none | deny whole server (`mcp__claude_ai_Canva`, `mcp__claude_ai_Claude_Docs`), confirmed against the capture's server names |
| the other 8 | not named in the repo | none | from the capture: each tool allowed only if it reads and his work uses it; the rest denied by name |

## 2. The proposed settings

Only Claude Code's own settings. Every existing deny rule stays, word for word, and so does every
managed-only and lock setting: `allowManagedHooksOnly`, `allowManagedPermissionRulesOnly`,
`allowManagedMcpServersOnly`, `allowedMcpServers`, `disableSideloadFlags`,
`strictPluginOnlyCustomization`, `strictKnownMarketplaces`, `enabledPlugins`,
`syncClaudeAiPlugins`, `skillOverrides`, `promptSuggestionEnabled`, `statusLine`, the
`RemoteTrigger` hook, and `permissions.disableBypassPermissionsMode`.

Added:

```json
"permissions": {
  "defaultMode": "dontAsk",
  "allow": [ "...the 12 rules as they are...",
    "mcp__plugin_discord_discord__reply",
    "mcp__plugin_discord_discord__edit_message",
    "mcp__plugin_discord_discord__react",
    "Bash(touch /data/jobs/*)", "Bash(rm /data/jobs/*)",
    "Read(//data/record/**)", "Read(//data/trust/**)", "Read(//data/work/**)", "...the other Read paths in the table...",
    "Grep", "Glob",
    "Edit(//tmp/**)", "Edit(//data/work/**)", "Edit(//data/jobs/**)", "Edit(//data/review-private-terms.txt)",
    "RemoteTrigger", "WebSearch", "WebFetch", "ToolSearch", "WaitForMcpServers",
    "ListMcpResourcesTool", "ReadMcpResourceTool",
    "TaskCreate", "TaskGet", "TaskList", "TaskUpdate", "TaskStop", "TodoWrite", "Agent",
    "...each connector read tool by full name, from the capture..."
  ],
  "deny": [ "...the 64 rules as they are...", "...the built-ins marked deny above...",
    "mcp__claude_ai_Canva", "mcp__claude_ai_Claude_Docs", "...connector writes from the capture..." ],
  "disableBypassPermissionsMode": "disable"
},
"disableAutoMode": "disable"
```

and `session.sh` starts `claude --permission-mode dontAsk`. Rules stay exact names: no
`mcp__<server>__*` allow (the existing test "no allow entry is a wildcard over an MCP server"
stays), so a tool a connector adds later is refused until it is listed.

Two changes outside the settings ride with it, both small and both forced by the mode:

- `prompt-state.sh` recognizes his input box by its footer, which today must read `? for
  shortcuts` or `auto mode on` after the two-arrow mark. Under `dontAsk` the footer names the new
  mode instead, and without this every check-in would see a screen it doesn't know and type
  nothing. The footer match widens to the two-arrow mark followed by any mode name and `on`.
- His CLAUDE.md gains the one line on refusals (above), and its "No one is at your screen" bullet
  stays as is.

The legacy settings (`cain/rootfs/opt/cain/legacy/settings.json`, the old way as root, only used
before or after a failed switch) are out of scope; see open question 5.

## 3. The CI test

A new `cain/tests/tools-default-deny.test.ts`, run by the existing `bun` job.

**What is reachable.** A fixture, `cain/tests/fixtures/reachable-tools.json`, checked in:

- `builtin`: the built-in tool names of the Claude Code version the image pins, from the tools
  reference.
- `discord`: not stored; read from `TOOLS` in `discord/broker.ts`, so the two can't drift.
- `connectors`: per claude.ai server, its tool names, with the date and Claude Code version of
  the capture.

**How the connector list is captured and kept current.** CI can't see the connectors (no
signed-in account; `connector-check.md`). The connector check, which Cain already runs on the Pi
for every pull request that changes the managed settings, gains a step: start
`claude -p --output-format stream-json` under the candidate settings with a prompt that ends at
once, read the `system/init` event, and compare its tool names with the fixture. A difference
fails the check and prints the fixture lines to change. The PC worker already reads its session's
tools from this init event (`cain/docs/pc-jobs.md`, `tool_inventory`), so the repository has the
reading. The docs say the event reports "tools" but don't document the field's name; the PC
worker's working reading is the evidence, and open question 1 covers it failing.

**What fails.** For every reachable name: it must match an `allow` rule or a `deny` rule (exact
name, a whole-server deny such as `mcp__claude_ai_HASS_MCP`, or a path or command rule's tool
name). A reachable tool that matches neither fails the test, naming it and asking for a decision.
Also:

- `defaultMode` is `dontAsk`, `disableAutoMode` is `disable`, and `session.sh` starts
  `--permission-mode dontAsk` (no `auto` anywhere on that line).
- No tool is both allowed and denied.
- Every allow rule names something reachable (a stale allow is a finding).
- The existing deny rules are all still there (a copy of today's 64 in the test).
- `AskUserQuestion`, `EnterPlanMode` and `ExitPlanMode` are denied (the on-screen waits).

**Between captures.** A connector that adds a tool between releases makes it reachable but
unlisted. It is refused (`dontAsk`, no wildcard allow), so it is safe, and the next connector
check flags it.

## 4. The start-up owner and mode check

`c1/lock.sh data` already sets owners and modes under `/data` at every start of the new way, and
`lock.sh verify` already proves uid 1000 can read nothing section 3.2 doesn't give him. The check
reuses both; no new service.

**The change.** The `own` calls in `lock.sh data` move into one table, `c1/owners.tsv` (path,
owner:group, mode, kind), and `own` becomes: stat first; if it matches, nothing; if not, repair it
and log one line, `[c1] lock: repaired <path>: was <owner:group mode>, now <owner:group mode>`;
die only if the repair fails (as today). A repair is not an alarm: the line goes to the App's log,
and the security watch's line on the next check-in counts repairs since the last one, so a repair
that recurs at every start is visible.

**The table.** What his jobs read or write, from CLAUDE.md, `lock.sh` and `c1/contract.ts`
(`ROOT_FOR_HIM`):

| Path | Owner | Mode | Read by |
|---|---|---|---|
| `/data` | root:root | 0711 | pass-through only |
| `/data/cain` | cain:cain | 0700 | his home, his session transcript |
| `/data/work`, `/data/work/from-app` | cain:cain | 0700 | his project folder; the App's long lines |
| `/data/trust` | root:root | 0755 | |
| `/data/trust/cards.json` | root:cain | 0640 | his DM's chat id |
| `/data/record` (tree) | root:cain | g+rX, g-w, o-rwx, dirs setgid | the record copy |
| `/data/record-holds.json` | root:cain | 0640 | `record.sh holds` |
| `/data/record-queue`, `/data/review-inbox`, `/data/jobs`, `/data/pc-jobs-queue` | root:cain | 2770 | his requests in, job markers |
| `/data/record-outcomes`, `/data/review-queue`, `/data/gate`, `/data/pc-jobs-outcomes` (and files in them) | root:cain | 2750 (files 0640) | outcomes, gate reports |
| `/data/review-spend.json`, `review-health.json`, `review-rounds.json`, `review-settings.json`, `review-grants.json`, `review-guard.log` | root:cain | 0640 | `review.sh spend`, `guard`, `health` |
| `/data/review-useful.jsonl`, `review-private-terms.txt`, `session.log` | root:cain | 0660 | he writes and reads |
| `/data/discord` | root:discord | 0751 | pass-through to the inbox |
| `/data/discord/inbox` | discord:cain | 2750 | attachments |
| `/data/pc-jobs` (tree) | root:cain | 2750, g+rX | `pcjobs.sh list`, `result` |
| `/data/pc-jobs-reuse-used.jsonl.told.json` | root:cain | 0640 | `pcjobs.sh` notices |
| `/data/options.json` | root:root | 0600 | never him |
| `/data/link`, `/data/codex`, `/data/c1`, `/data/probe`, `/data/.claude` | root:root | 0700 | never him |
| `/run/cain` | root:cain | 0710 | pass-through |
| `/run/cain/keys`, `keys/cain.key`, `keys/handover.key` | root:cain | 0750, 0640 | `keeper.sh` (`lock.sh run` already) |
| `/etc/claude-code`, `managed-settings.json`, `CLAUDE.md` | root:root | 0755, 0644 | his rules (`lock.sh managed` already, checked by hash) |
| `/opt/cain` and everything under it | root:root | dirs 0755, scripts 0755, other files 0644, nothing group or other writable | the five scripts his allow rules name, the hooks, the bridge |

`/opt/cain` is new to the check. It is the image's, so drift there means something is wrong, not
untidy: the check repairs `go-w` and the owner, logs it, and `lock.sh verify` then fails the start
if anything under it is still writable by uid 1000, since an allowed script he could rewrite would
make the allow list meaningless.

The CI test from section 3 also reads `owners.tsv` and fails if a path in an allow rule's
`Read(...)` or `Edit(...)` has no row, or a row's path is something `ROOT_FOR_HIM` doesn't give him.

## 5. Rollout

- **One change, one Cain release** (minor step): `settings.json`, `session.sh`, `prompt-state.sh`,
  his CLAUDE.md line, `lock.sh` and `owners.tsv`, the connector check's tools step, the fixture, and
  the tests. Built and shipped the usual way.
- **Before the Ship card** (Cain, on the Pi, as for every settings change): the connector check
  with its new tools step must pass at the pull request's head. As part of it, one run of the
  candidate settings under `claude -p` asks for an unlisted tool and must show it refused with no
  prompt, which also records the text the session reads back. Nothing in it is Dane's.
- **After the install**: the run script's usual check of his session, and the first check-in typing
  into a `ready` screen, show the footer change worked. A screen the App doesn't know is already
  reported by `watch.sh`.
- **Rollback**: the previous `settings.json` and `session.sh`. Since `lock.sh managed` installs the
  image's file at every start, rollback is installing the previous Cain version (Keeper's rollback,
  or a Build that reverts the change). If the session is found refused on something it needs, the
  faster fix is usually adding that one tool (section "noticed and added fast"); a full rollback is
  for the case where the refusals are many or the screen check fails.

## 6. Open questions

1. **If `system/init` doesn't carry tool names for the interactive session's connectors.** Gives:
   a captured, exact connector list. Costs, if it fails: the fixture falls back to the tools the
   session actually called (from transcripts) plus the deny names, so the test still catches
   unlisted *used* tools but not unused reachable ones until one is called and refused.
2. **Narrow `WebFetch` to domains.** Gives: a smaller channel for anything read to leave by URL.
   Costs: research breaks on every new site until listed, which is a refusal and a Build each
   time; the store reader already shows how much upkeep a host list takes. Recommendation: leave it
   whole for now; the existing write denies and his own-user wall are the boundary.
3. **A `PermissionDenied` or `PermissionRequest` hook for step 2.** Gives: a precise refusal log
   without reading transcripts, and a second guarantee that no prompt is ever shown (a
   `PermissionRequest` hook can deny with a `message`). Costs: a new managed hook to keep, and the
   docs describe `PermissionDenied` for auto mode only, so it may never fire under `dontAsk`.
   Worth a test on the Pi before choosing it over the transcript scan.
4. **`Bash(rm /data/jobs/*)` versus a script op.** Gives: no Bash rule with a path wildcard. Costs:
   a change to `keeper.sh`, which this job leaves alone. The rule is bounded by his own user's
   rights on `/data/jobs` (2770 root:cain) whatever path it is given.
5. **The legacy (old way) settings.** Gives: the same default deny if he ever runs as root again.
   Costs: a second settings file to keep in step for a path used only on a failed switch, which
   `lock.sh old` checks by hash against 0.11.0's file. Recommendation: leave it as is.
6. **Read-only Bash outside his folders.** The docs let Claude Code's built-in read-only commands
   run without a rule but say reads outside the working directories still need permission; it's
   unclear whether `Read(...)` rules cover `cat` of `/data/record`. Gives, if they don't: an extra
   `permissions.additionalDirectories` list (the record, trust, gate) in the managed file. Costs:
   none beyond the list. The Pi run in Rollout answers it.
