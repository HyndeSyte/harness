#!/bin/bash
# Send the owner a Discord DM from Cain's bot, without Claude: used when Claude
# itself can't run (its sign-in expired). Text is the first argument; a second argument "quiet" (Cain
# 0.27.2) sends it without a push to his phone.
# The token never reaches the log or a command line.
set -u
# Where the token and the allowlist are: the run script says (C1 moved them to root's places).
token_file="${TOKEN_FILE:-/data/link/discord.env}"
access_file="${ACCESS_FILE:-/data/discord/access.json}"
token=$(sed -n 's/^DISCORD_BOT_TOKEN=//p' "$token_file" 2>/dev/null | head -n 1)
owner=$(jq -r '.allowFrom[0] // empty' "$access_file" 2>/dev/null)
[ -n "$token" ] && [ -n "$owner" ] || { echo "alert: no token or no paired owner" >&2; exit 1; }
api=https://discord.com/api/v10
# The header goes in a private file, so the token stays off curl's command line.
umask 077
hdr=$(mktemp)
trap 'rm -f "$hdr"' EXIT
printf 'Authorization: Bot %s\nContent-Type: application/json\n' "$token" > "$hdr"
unset token
auth=(-H "@$hdr")
channel=$(curl -fsS -m 20 "${auth[@]}" -d "$(jq -nc --arg r "$owner" '{recipient_id: $r}')" \
  "$api/users/@me/channels" | jq -r '.id // empty') || true
[ -n "$channel" ] || { echo "alert: could not open the DM" >&2; exit 1; }
# Flags: 4 hides link previews; 4096 (Cain 0.27.2) is Discord's silent message, in his DM with no push.
flags=4; [ "${2:-}" = quiet ] && flags=4100
# (0.27.2, round 1, 3) A send that ran out of time exits 28, curl's own code: Discord may have posted it, so
# notice.sh doesn't send that text again at once. Any other failure exits 1.
rc=0
curl -fsS -m 20 -o /dev/null "${auth[@]}" -d "$(jq -nc --arg c "$1" --argjson f "$flags" '{content: $c, flags: $f}')" \
  "$api/channels/$channel/messages" || rc=$?
[ "$rc" = 0 ] && exit 0
if [ "$rc" = 28 ]; then echo "alert: send timed out, it may have gone" >&2; exit 28; fi
echo "alert: send failed" >&2; exit 1
