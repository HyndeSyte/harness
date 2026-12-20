#!/bin/bash
# Cain's way to change the record. The record keeper (record/main.ts) is its one
# writer; this hands it requests and reports what happened to them.
#   record.sh sha <path>        blob sha of a file as the keeper's copy has it ("new" if absent)
#   record.sh rowsha <item>     base for a row edit of state/PENDING.md: sha1 of that open row's line
#   record.sh holds             who holds which item, as the keeper last pushed it (state/holds.json)
#   record.sh notes [<item>|-] [<since>]
#                               notes filed on an item, oldest first, one table row each
#                               (| when | from | note |). With no item (or -): every item's notes
#                               but those someone other than Cain holds, each line led by its item.
#                               <since>: only notes after that time (any ISO form or offset).
#   record.sh submit <file>     queue a request (JSON, see CLAUDE.md); prints its id
#   record.sh status <id>       done / conflict / rejected / refused / relayed, or "waiting"
#   record.sh overdue           the overdue count: missed commitments (not items), open and closed items
#                               alike, as the keeper worked it out at the end of its last round and wrote it
#                               into its status (/data/record-holds.json, "overdue"); never from the working
#                               copy. Marked stale while rounds fail; before the first count, from the last
#                               pushed revision. One line per missed one after the count.
#   record.sh migrate-dry-run   what the commitments migration would write for every open item (its first
#                               commitment, from the row's own date and next step), both files read from one
#                               record revision (HEAD), which it names; writes nothing.
# Commitments (docs/design/nothing-stalls.md, part 1) change only through the keeper's ops, in a request:
#   {"op": "commit", "item": "P33", "step": {"type": "gate-closed|owner-answer|outcome-recorded", "text": "...",
#     "gate": "P12" (gate-closed: an open item), "question": "Q2" (owner-answer: required, never a K id)}, "due": "YYYY-MM-DD",
#     "waits": "owner|assistant", "redates": "K3", "reason": "..." (a re-date only)}
#   {"op": "keep", "item": "P33", "commitment": "K3", "evidence": {"type": "gate-closed"}
#     | {"type": "owner-answer", "message": "<his answered ask's Discord id>"}
#     | {"type": "owner-tap", "message": "<the ask, question K3, he tapped Done on>"}}
#     (an outcome-recorded step, and the keeper's own "name the next step", are kept only by owner-tap)
#   Waiting on a third party (part 2, record/waiting.ts; nothing here sends mail):
#   {"op": "hand", "item": "P33", "party": "<who>", "request": "<mail log id of the approved message>", "chase": "2026-12-26"}
#   {"op": "nudge", "item": "P33", "dep": "D1", "draft": "<mail log draft id>"}   its status names the ask to show: "show ask D1.1"
#   {"op": "replies", "item": "P33", "dep": "D1"}                                 record what he is shown of their replies (the same)
#   then ask him exactly what `record.sh ask-text P33 D1 D1.1` prints (words and buttons), with question = that snapshot id;
#   a tap on an ask with other words or buttons is not used. Each tap not used is relayed to Cain on its own line
#   ("... his tap on message <id> was not used: <why>; show ask <id> again"), and kept as "unused" in the status.
#   {"op": "tap", "item": "P33", "dep": "D1", "message": "<the ask he tapped>"}   Approve, Send anyway, Seen, This is the answer, ...
#   a chase is kept with {"type": "ask-sent", "message": "<the ask>"} and "next": "<the next chase date>"
#   {"op": "commit-release", "item": "P33", "commitment": "K3", "tap": "<the ask, question K3, he tapped Release it on>"}
set -u
dir="${RECORD_DIR:-/data/record}"
queue="${RECORD_QUEUE:-/data/record-queue}"
outcomes="${RECORD_OUTCOMES:-/data/record-outcomes}"
ref="origin/${RECORD_BRANCH:-main}"
upper() { printf '%s' "$1" | tr '[:lower:]' '[:upper:]'; }
case "${1:-}" in
  sha)
    f="$dir/${2:?path}"
    if [ -f "$f" ]; then git hash-object "$f"; else echo new; fi ;;
  rowsha)
    item=$(upper "${2:?item}")
    # The row whose first cell is the item, in the table under "## Open"; exactly one.
    line=$(awk -v id="$item" '
      { sub(/\r$/, "") }
      /^## / { open = (tolower($0) ~ /^##[ \t]+open[ \t]*$/); next }
      open && /^\|/ { s = $0; sub(/^\|/, "", s); split(s, c, "|"); gsub(/^[ \t]+|[ \t]+$/, "", c[1]); if (c[1] == id) { print; n++ } }
      END { if (n != 1) exit 1 }' "$dir/state/PENDING.md" 2>/dev/null) || { echo "no single open row $item" >&2; exit 1; }
    printf '%s' "$line" | sha1sum | cut -c1-40 ;;
  holds)
    git -C "$dir" show "$ref:state/holds.json" 2>/dev/null || echo '{}' ;;
  notes)
    item="${2:-}"; since="${3:-}"
    if [ -n "$since" ]; then
      since=$(date -u -d "$since" +%Y-%m-%dT%H:%M:%S.%3NZ 2>/dev/null) || { echo "not a time: $3" >&2; exit 2; }
    fi
    # One item's notes, each line led by $2: as the keeper pushed them, or the copy here.
    note_rows() {
      { git -C "$dir" show "$ref:state/notes/$1.md" 2>/dev/null || cat "$dir/state/notes/$1.md" 2>/dev/null; } \
        | tr -d '\r' | awk -F'|' -v since="$since" -v lead="$2" '/^\|[ \t]*[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T/ {
            w = $2; gsub(/^[ \t]+|[ \t]+$/, "", w); if (since == "" || w > since) print lead $0 }'
    }
    if [ -n "$item" ] && [ "$item" != "-" ]; then
      item=$(upper "$item")
      case "$item" in [!A-Z0-9]*|*[!A-Z0-9._-]*) echo "not an item id: $2" >&2; exit 2 ;; esac
      note_rows "$item" ""
    else
      # Items someone other than Cain holds are theirs to read.
      others=$({ git -C "$dir" show "$ref:state/holds.json" 2>/dev/null || cat "$dir/state/holds.json" 2>/dev/null || echo '{}'; } \
        | jq -r 'to_entries[] | select(.value.holder != "cain") | .key') || { echo "couldn't read the holds" >&2; exit 1; }
      for i in $({ git -C "$dir" ls-tree --name-only "$ref" state/notes/ 2>/dev/null || ls "$dir/state/notes" 2>/dev/null; } \
          | sed -n 's#^\(state/notes/\)\{0,1\}\([A-Z0-9][A-Z0-9._-]*\)\.md$#\2#p'); do
        printf '%s\n' "$others" | grep -qxF "$i" && continue
        note_rows "$i" "$i "
      done
    fi ;;
  submit)
    src="${2:?file}"
    id=$(jq -er '.id' "$src" 2>/dev/null) || { echo "not a request: needs JSON with an id" >&2; exit 2; }
    jq -e '.from and .kind and .summary' "$src" >/dev/null 2>&1 || { echo "a request needs from, kind and summary" >&2; exit 2; }
    mkdir -p "$queue"
    name="$(date -u +%Y%m%dT%H%M%S)-$(printf '%s' "$id" | tr -c 'A-Za-z0-9._:-' '_').json"
    cp "$src" "$queue/.$name" && mv "$queue/.$name" "$queue/$name"
    echo "$id" ;;
  status)
    id="${2:?id}"
    f="$outcomes/$(printf '%s' "$id" | tr -c 'A-Za-z0-9._:-' '_').json"
    if [ -f "$f" ]; then jq -r '"\(.state)\(if .reason then ": " + .reason else "" end)"' "$f"; else echo waiting; fi ;;
  overdue|migrate-dry-run)
    RECORD_DIR="$dir" exec bun "${CAIN_RECORD_MAIN:-/opt/cain/record/main.ts}" "$1" ;;
  ask-text)
    RECORD_DIR="$dir" exec bun "${CAIN_RECORD_MAIN:-/opt/cain/record/main.ts}" ask-text "$(upper "${2:?item}")" "${3:?dep}" "${4:?snapshot}" ;;
  *) echo "usage: record.sh sha <path> | rowsha <item> | holds | notes [<item>|-] [<since>] | submit <file> | status <id> | overdue | migrate-dry-run | ask-text <item> <dep> <snapshot>" >&2; exit 2 ;;
esac
