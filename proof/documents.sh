#!/bin/bash
# The home and then an agent read a file in Documents. $1 names the round.
N=$1; EV="$RUNNER_TEMP/mac"; URL=http://127.0.0.1:8767; echo 'words in Documents' > "$HOME/Documents/proof.txt"; W="$RUNNER_TEMP/agent-folder"; mkdir -p "$W"
limit() { perl -e 'alarm shift; exec @ARGV' "$@"; }
tcc() { for db in "$HOME/Library/Application Support/com.apple.TCC/TCC.db" "/Library/Application Support/com.apple.TCC/TCC.db"; do sudo sqlite3 "$db" "select service,client,client_type,auth_value,auth_reason from access where client like '%anels%' or service like '%Documents%'"; done; }
question() { sleep 7; screencapture -x "$EV/documents-$N-$1.png"
  limit 25 osascript -e 'tell application "System Events" to tell process "UserNotificationCenter" to get value of static texts of window 1' ; limit 25 osascript -e 'tell application "System Events" to tell process "UserNotificationCenter" to click button "Allow" of window 1' || limit 25 osascript -e 'tell application "System Events" to tell process "UserNotificationCenter" to get name of buttons of window 1'; sleep 2; screencapture -x "$EV/documents-$N-$1-after.png"; }
T0=$(date '+%Y-%m-%d %H:%M:%S'); csrutil status; echo '-- known before'; tcc
S=$(lsof -nP -tiTCP:8767 -sTCP:LISTEN); echo '-- the home reads'; kill -USR1 "$S"; sleep 2; limit 60 node "$GITHUB_WORKSPACE/proof/in_home.mjs" & J=$!; question home; wait $J
echo '-- an agent reads'; limit 100 node "$GITHUB_WORKSPACE/proof/turn.mjs" "$GITHUB_WORKSPACE" $URL "$W" > "$EV/turn-$N.txt" 2>&1 & J=$!; question agent; wait $J; tail -3 "$EV/turn-$N.txt"; cat "$EV/documents-agent.txt"
echo '-- known after'; tcc
echo '-- what the permission service wrote'; limit 60 log show --start "$T0" --info --debug --style compact --predicate 'process == "tccd"' > "$EV/tccd-$N.txt" 2>&1; grep -iE 'Documents|SystemPolicyAllFiles' "$EV/tccd-$N.txt" | grep -iE 'panels|node|codex|AUTHREQ' | cut -c1-600 | head -30; wc -l < "$EV/tccd-$N.txt"
