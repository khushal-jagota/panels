#!/bin/bash
# Turns the row off as a person does, looks at the jobs, and turns it on again.
EV="$RUNNER_TEMP/mac"; limit() { perl -e 'alarm shift; exec @ARGV' "$@"; }; D="gui/$(id -u)"; R="$HOME/Library/Application Support/PanelsHome"; ALL="com.panels.home com.panels.home.machine com.panels.home.backup com.panels.home.maintenance com.panels.home.stall-watchdog"
look() { sleep "${2:-1}"; echo "-- $1"; for l in $ALL; do echo "$l: $(launchctl print "$D/$l" 2>/dev/null | awk -F' = ' '/^\tstate/{s=$2} /^\tpid/{p=$2} END{print (s==""?"no job":s), p}')"; done; launchctl print-disabled "$D" | grep -i panels; sudo sfltool dumpbtm | awk '/Disposition:/{d=$0} /Identifier: 8.com.panels/{print d, $2}'; curl -s -m 2 -o /dev/null -w 'home answers %{http_code}\n' http://127.0.0.1:8767/api/health; screencapture -x "$EV/switch-$1.png"; }
again() { for l in $ALL; do launchctl bootout "$D/$l" 2>/dev/null; done; sleep 12; for l in $ALL; do launchctl bootstrap "$D" "$R/agents/$l.plist" 2>&1 | head -1; echo "start $l rc ${PIPESTATUS[0]}"; done; }
ask() { (cd "$R" && echo "$1" | app/node/bin/node app/server/installation/home_control_main.ts 2>/dev/null); }
press() { limit 60 "$RUNNER_TEMP/x/row" press 'Regular Staff' 826 655; }
open "x-apple.systempreferences:com.apple.LoginItems-Settings.extension"; sleep 8; look before
echo '== press off'; press; look off 8; look off-later 25
echo '== as at the next login: every job starts again'; again; look off-login 15
echo '== home_control with the switch off'; ask '{"command":"list"}'; ask "{\"command\":\"turn_on\",\"root\":\"$R\"}"; look off-turn-on 10
echo '== press on'; press; look on 25
echo '== as at the next login: every job starts again'; again; look on-login 25; ask '{"command":"list"}'; killall 'System Settings'
