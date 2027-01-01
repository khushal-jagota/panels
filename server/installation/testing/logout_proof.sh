#!/bin/bash
# Test branch only. A real logout of the person on this Mac, and what our home does at the next login.
# A program of the system does the work, because the logout can end this shell.
set -uo pipefail
OUT=$1; MODE=$2; ME=$(id -un); ID=$(id -u); mkdir -p "$OUT"
if [ "$MODE" = facts ]; then
  {
    sw_vers
    echo "session of this shell: $(launchctl managername)"
    echo "parents of this shell:"; p=$$
    while [ "$p" -gt 0 ]; do ps -o pid=,ppid=,user=,comm= -p "$p"; p=$(ps -o ppid= -p "$p" | tr -d ' '); [ -n "$p" ] || break; done
    echo "at the screen: $(stat -f %Su /dev/console)"
    echo "logs in by itself: $(sudo defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser 2>&1 | tail -1)"
    echo "file for that login: $(sudo test -e /etc/kcpassword && echo yes || echo no)"
    pgrep -lf loginwindow
  } > "$OUT/facts.txt" 2>&1
  cat "$OUT/facts.txt"; exit 0
fi
cat > "$OUT/work.sh" <<'W'
#!/bin/bash
OUT=$1; ME=$2; ID=$3; HOME_=$(dscl . -read /Users/$ME NFSHomeDirectory | awk '{print $2}')
say(){ echo "$(date -u +%H:%M:%S) $*" >> "$OUT/logout.txt"; }
ours(){ launchctl print gui/$ID 2>/dev/null | grep -E '^\s+[0-9]+ .*com\.(panels|regularstaff)\.' | awk '{print $1, $3}' | sort -k2; }
state(){ say "$1. Session: $(launchctl print gui/$ID >/dev/null 2>&1 && echo yes || echo no). At the screen: $(stat -f %Su /dev/console). loginwindow: $(pgrep -x loginwindow | tr '\n' ' ')"
  ours >> "$OUT/logout.txt"
  for d in PanelsHome RegularStaff; do f="$HOME_/Library/Application Support/$d"; [ -L "$f" ] && say "$d: a link" || { [ -d "$f" ] && say "$d: a folder" || say "$d: not there"; }; done
  cksum "$HOME_/Library/Application Support/RegularStaff.move/report.txt" >> "$OUT/logout.txt" 2>&1; }
came_back(){ for n in $(seq 1 "$1"); do
    if [ -n "$(ours)" ] && [ "$(stat -f %Su /dev/console)" = "$ME" ]; then return 0; fi; sleep 5; done; return 1; }
ended(){ for n in $(seq 1 24); do [ "$(stat -f %Su /dev/console)" != "$ME" ] || ! launchctl print gui/$ID >/dev/null 2>&1 && return 0; sleep 5; done; return 1; }
state "Before the logout"
OLD=$(pgrep -x loginwindow | head -1)
say "Asks macOS for a logout, as the menu does"
launchctl asuser $ID sudo -u $ME osascript -e 'tell application "loginwindow" to «event aevtrlgo»' >> "$OUT/logout.txt" 2>&1
if ! ended; then say "That did not end the session. Ends loginwindow"; kill "$OLD"; ended && say "The session ended" || say "The session did not end"; fi
state "After the logout"
if ! came_back 24; then
  say "Nobody logged in. Starts loginwindow again"
  launchctl kickstart -k system/com.apple.loginwindow >> "$OUT/logout.txt" 2>&1
  came_back 24 || say "Nobody logged in after that either"
fi
sleep 60
state "At the end"
echo done > "$OUT/end"
W
chmod 755 "$OUT/work.sh"
cat > "$OUT/job.plist" <<P
<?xml version="1.0"?><plist version="1.0"><dict><key>Label</key><string>com.example.logout-proof</string>
<key>ProgramArguments</key><array><string>/bin/bash</string><string>$OUT/work.sh</string><string>$OUT</string><string>$ME</string><string>$ID</string></array>
<key>RunAtLoad</key><true/></dict></plist>
P
sudo cp "$OUT/job.plist" /Library/LaunchDaemons/com.example.logout-proof.plist
sudo chown root:wheel /Library/LaunchDaemons/com.example.logout-proof.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/com.example.logout-proof.plist
for n in $(seq 1 180); do [ -e "$OUT/end" ] && break; sleep 5; done
cat "$OUT/logout.txt"
