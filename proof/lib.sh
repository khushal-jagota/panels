# Throwaway helpers for the proof on a GitHub Mac.
set -u; EV="$RUNNER_TEMP/mac"; mkdir -p "$EV/shots"; exec > >(tee "$EV/log.txt") 2>&1; sw_vers
GW="$GITHUB_WORKSPACE"; PK="$RUNNER_TEMP/packages"; X="$RUNNER_TEMP/x"; mkdir -p "$X"; D="gui/$(id -u)"; L=com.panels.home; PORT=8767; URL="http://127.0.0.1:$PORT"
R="$HOME/Library/Application Support/PanelsHome"; LA="$HOME/Library/LaunchAgents"; APP="/Applications/Regular Staff.app"
now() { perl -MTime::HiRes=time -e 'printf "%.2f", time'; }
limit() { perl -e 'alarm shift; exec @ARGV' "$@"; }
say_() { echo; echo "##### $* ($(date +%H:%M:%S))"; }
check() { if [ "$2" = "$3" ]; then echo "PASS $1: $2"; else echo "FAIL $1: got [$2], expected [$3]"; fi; }
shots_on() { ( i=0; while :; do screencapture -x -t jpg "$EV/shots/$1-$(printf %03d $i).jpg"; i=$((i+1)); sleep 2; done ) & SHOTS=$!; }
shots_off() { kill $SHOTS 2>/dev/null; wait $SHOTS 2>/dev/null; }
cat > "$X/scroll.swift" <<'C'
import CoreGraphics
import Foundation
let p = CGPoint(x: 620, y: 500)
CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
for _ in 0..<(Int(CommandLine.arguments.dropFirst().first ?? "40")!) { CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: -120, wheel2: 0, wheel3: 0)?.post(tap: .cghidEventTap); usleep(30000) }
C
swiftc "$X/scroll.swift" -o "$X/scroll" 2>/dev/null; swiftc "$GW/proof/row.swift" -o "$X/row" 2>/dev/null
dump() { sleep 8; echo "=== login items: $1"; sudo sfltool dumpbtm > "$EV/btm-$1.txt" 2>&1
  awk '/^ *#[0-9]+:/{if(b ~ /com\.panels|panels-|khushaljagota|FB99/)print b; b=""} {b=b"\n"$0} END{if(b ~ /com\.panels|panels-|khushaljagota|FB99/)print b}' "$EV/btm-$1.txt" | grep -E '^ *(#|Name|Developer|Type|Disposition|Identifier|Parent|Executable)' 
  open "x-apple.systempreferences:com.apple.LoginItems-Settings.extension"; sleep 8; screencapture -x "$EV/settings-$1-top.png"; limit 40 "$X/row" look 'Regular Staff'; "$X/scroll" 3; sleep 2; screencapture -x "$EV/settings-$1-end.png"; killall 'System Settings' 2>/dev/null; sleep 1; }
public_app() { curl -fsSL https://github.com/khushal-jagota/panels/releases/latest/download/Panels-mac-arm64.dmg -o "$X/a.dmg"; hdiutil attach -quiet -nobrowse -mountpoint "$X/m" "$X/a.dmg"; cp -R "$X/m/"*.app /Applications/; hdiutil detach -quiet "$X/m"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP"; defaults read "$APP/Contents/Info" CFBundleShortVersionString; spctl --assess --type execute -vv "$APP"; }
healthy() { # wait seconds
  t=$(now); until curl -sS -m 2 "$URL/api/health" 2>/dev/null | grep -q '"ready"'; do sleep 0.3; [ "$(perl -e "print(($(now)-$t)>$1?1:0)")" = 1 ] && { echo "FAIL not healthy after $1 s"; return 1; }; done; perl -e "printf \"healthy after %.1f s\n\", $(now)-$t"; }
job_pid() { launchctl print "$D/$1" 2>/dev/null | awk '/^\tpid = /{print $3}'; }
listener() { lsof -nP -tiTCP:$PORT -sTCP:LISTEN 2>/dev/null | tr '\n' ' ' | sed 's/ $//'; }
tree() { ps -axo pid,ppid,pgid,rss,command | awk -v root="$1" 'NR>1{p[$1]=$2; l[$1]=$0} END{for(i in l){j=i; while(j>1&&j!=root)j=p[j]; if(j==root)print l[i]}}' | sort -n | cut -c1-230; }
pids_of() { tree "$1" | awk '{print $1}'; }
alive() { for p in "$@"; do ps -o pid= -p "$p"; done | tr -d ' ' | tr '\n' ' '; }
last_end() { launchctl print "$D/$1" 2>/dev/null | grep -E '^\t(state|runs|last exit code|last terminating signal|immediate reason)'; }
copy_plists() { mkdir -p "$EV/start-files/$1"; cp "$R/agents/"*.plist "$EV/start-files/$1/"; [ -f "$R/data/update-agent/installer.plist" ] && cp "$R/data/update-agent/installer.plist" "$EV/start-files/$1/installer.plist"; }
stop_test() {
  say_ "stop: bootout of the home"; P=$(job_pid $L); K=$(pids_of $P); tree $P; ls -la "$R/data/" | grep planner; t=$(now); launchctl bootout "$D/$L"; echo "bootout rc $?"
  while launchctl print "$D/$L" >/dev/null 2>&1 || [ -n "$(alive $K)" ]; do sleep 0.1; [ "$(perl -e "print(($(now)-$t)>100?1:0)")" = 1 ] && break; done; perl -e "printf \"stopped after %.1f s\n\", $(now)-$t"
  check 'processes of the home after the stop' "$(alive $K)" ''; check 'files that an open database leaves' "$(ls "$R/data/" | grep -E 'planner.db-(wal|shm)' | tr '\n' ' ')" ''
  sqlite3 "$R/data/planner.db" 'pragma integrity_check' | head -2; tail -5 "$R/logs/home.stderr.log"
  launchctl bootstrap "$D" "$R/agents/$L.plist"; healthy 90; }
end_test() { # name, which process: launcher|supervisor|server
  say_ "SIGKILL of the $1"; P=$(job_pid $L); K=$(pids_of $P); tree $P; case $1 in program) V=$P;; supervisor) V=$2;; server) V=$2;; esac; S1=$(wc -c < "$R/logs/home.stderr.log"); O1=$(wc -c < "$R/logs/home.stdout.log")
  t=$(now); kill -KILL $V; while [ -n "$(alive $K)" ]; do sleep 0.05; [ "$(perl -e "print(($(now)-$t)>60?1:0)")" = 1 ] && break; done; perl -e "printf \"all old processes gone after %.2f s\n\", $(now)-$t"; check 'old processes that go on' "$(alive $K)" ''
  sleep 1; last_end $L; healthy 90; perl -e "printf \"home back %.1f s after the kill\n\", $(now)-$t"; last_end $L; N=$(job_pid $L); tree $N; check 'servers on the port' "$(listener | wc -w | tr -d ' ')" 1; case " $(pids_of $N | tr '\n' ' ') " in *" $(listener) "*) echo 'PASS the server belongs to the new job';; *) echo 'FAIL the server is not of the new job';; esac
  echo "log bytes added: home.stderr $(( $(wc -c < "$R/logs/home.stderr.log") - S1 )), home.stdout $(( $(wc -c < "$R/logs/home.stdout.log") - O1 ))"; }
server_pid() { listener; }
supervisor_pid() { ps -o ppid= -p "$(listener)" | tr -d ' '; }
feed() { # home package, machine package
  FD="$RUNNER_TEMP/feed"; python3 "$GW/proof/feed.py" "$1" "$2" "$FD" "$GW" || return 1
  python3 "$GW/server/environments/release/testing/qualification_feed.py" "$FD" > "$FD/port" & FEEDER=$!; sleep 3; python3 "$GW/proof/use_feed.py" "$R/agents/$L.plist" "$FD" "$L"; healthy 90; }
update() { shots_on "$1"; (cd "$GW" && node proof/update.mjs "$URL" "$FD/publication.json"); echo "update rc $?"; sleep 6; shots_off; python3 - "$R/data/update-attempt.json" <<'C'
import json,sys
a=json.load(open(sys.argv[1])); print(a['state'], a.get('detail'), list(a['steps']))
C
}
messages() { limit 60 log show --start "$START" --info --style compact --predicate 'process == "BackgroundTaskManagementAgent" AND eventMessage CONTAINS "Adding notification request"' | grep -c 'Adding notification' | sed 's/^/messages of macOS until now: /'; }
finish() { grep -hE '^(#####|messages of)' "$EV/log.txt" | grep -B1 messages; limit 100 log show --start "$START" --info --style compact --predicate 'process == "BackgroundTaskManagementAgent" OR process == "backgroundtaskmanagementd" OR subsystem == "com.apple.backgroundtaskmanagement"' > "$EV/btm-system-log.txt" 2>&1; mkdir -p "$EV/logs"; cp "$R/logs/"* "$EV/logs/" 2>/dev/null; cp "$R/data/update-attempt.json" "$EV/" 2>/dev/null; grep -n 'Home updates are unavailable' "$R/logs/"*.log | tail -3; rm -f "$EV/logs/"*token*; echo; grep -c '^PASS' "$EV/log.txt"; grep '^FAIL' "$EV/log.txt"; true; }
