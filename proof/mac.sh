#!/bin/bash
# Throwaway: which start files does macOS show with the name of the app?
set -u; EV="$RUNNER_TEMP/mac"; mkdir -p "$EV"; exec > >(tee "$EV/log.txt") 2>&1; sw_vers
curl -fsSL https://github.com/khushal-jagota/panels/releases/latest/download/Panels-mac-arm64.dmg -o "$RUNNER_TEMP/a.dmg"; hdiutil attach -quiet -nobrowse -mountpoint "$RUNNER_TEMP/m" "$RUNNER_TEMP/a.dmg"
cp -R "$RUNNER_TEMP/m/"*.app /Applications/; APP="/Applications/Regular Staff.app"; ls "$APP/Contents/MacOS" "$APP/Contents/Helpers"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP"
W="$HOME/Library/Application Support/TestHome"; mkdir -p "$W" "$HOME/Library/LaunchAgents"; printf '#!/bin/sh\nexec sleep 100000\n' > "$W/panels"; chmod 755 "$W/panels"
D="gui/$(id -u)"; B=/usr/libexec/PlistBuddy
job() { # label, associated yes/no, program and arguments
  l="$1"; a="$2"; shift 2; p="$HOME/Library/LaunchAgents/$l.plist"; rm -f "$p"
  $B -c "Add :Label string $l" -c 'Add :RunAtLoad bool true' -c 'Add :ProgramArguments array' "$p" >/dev/null
  i=0; for x in "$@"; do $B -c "Add :ProgramArguments:$i string $x" "$p"; i=$((i+1)); done
  [ "$a" = yes ] && $B -c 'Add :AssociatedBundleIdentifiers array' -c 'Add :AssociatedBundleIdentifiers:0 string com.khushaljagota.panels.desktop' "$p"
  launchctl bootstrap "$D" "$p"; }
cat > "$RUNNER_TEMP/scroll.swift" <<'S'
import CoreGraphics
import Foundation
let p = CGPoint(x: 620, y: 500)
CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
for _ in 0..<30 { CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: -120, wheel2: 0, wheel3: 0)?.post(tap: .cghidEventTap); usleep(30000) }
S
swiftc "$RUNNER_TEMP/scroll.swift" -o "$RUNNER_TEMP/scroll"
dump() { sleep 12; echo "=== $1"; sudo sfltool dumpbtm > "$EV/btm-$1.txt" 2>&1
  awk '/^ *#[0-9]+:/{if(b ~ /test\.|khushaljagota/)print b; b=""} {b=b"\n"$0} END{if(b ~ /test\.|khushaljagota/)print b}' "$EV/btm-$1.txt" | grep -vE 'UUID|Generation|^$'
  open "x-apple.systempreferences:com.apple.LoginItems-Settings.extension"; sleep 7; "$RUNNER_TEMP/scroll"; sleep 2; screencapture -x "$EV/settings-$1.png"; killall 'System Settings'; sleep 2; }
echo "-- 1: as people have it now, two scripts and one sh, no app line"
job test.old.one no "$W/panels"; job test.old.two no "$W/panels"; job test.old.sh no /bin/sh -c "exec sleep 100000"; dump 1-old
echo "-- 2: new names, with the app line"
for l in one two sh; do launchctl bootout "$D/test.old.$l"; rm "$HOME/Library/LaunchAgents/test.old.$l.plist"; done
job test.new.one yes "$W/panels"; job test.new.two yes "$W/panels"; job test.new.sh yes /bin/sh -c "exec sleep 100000"; dump 2-new-names
echo "-- 3: a program that our app's team signed"
job test.signed.line yes "$APP/Contents/Helpers/rename-app"; job test.signed.plain no "$APP/Contents/Helpers/rename-app"; dump 3-signed
echo "-- 4: the same names again, with the app line, after the background service starts again"
job test.back.one no "$W/panels"; sleep 8; launchctl bootout "$D/test.back.one"; job test.back.one yes "$W/panels"; sleep 5; sudo killall backgroundtaskmanagementd BackgroundTaskManagementAgent; dump 4-service-restart
echo "-- 5: clean list, as a first install after a reset"
sudo sfltool resetbtm; sleep 5; for p in "$HOME"/Library/LaunchAgents/test.*.plist; do launchctl bootout "$D/$(basename "$p" .plist)"; launchctl bootstrap "$D" "$p"; done; dump 5-reset
echo "-- 6: the app goes to the Trash"; mkdir -p "$HOME/.Trash"; mv "$APP" "$HOME/.Trash/"; dump 6-trash; launchctl list | grep test
