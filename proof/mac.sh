#!/bin/bash
# Throwaway: what macOS shows for the released home, and with the name of its app in each job.
set -u; EV="$RUNNER_TEMP/mac"; mkdir -p "$EV"; L="$EV/log.txt"; exec > >(tee "$L") 2>&1
R=https://github.com/khushal-jagota/panels/releases/latest/download
curl -fsSL "$R/Panels-mac-arm64.dmg" -o "$RUNNER_TEMP/a.dmg"; hdiutil attach -quiet -nobrowse -mountpoint "$RUNNER_TEMP/m" "$RUNNER_TEMP/a.dmg"
ls "$RUNNER_TEMP/m"; cp -R "$RUNNER_TEMP/m/"*.app /Applications/; APP=$(ls -d /Applications/Regular\ Staff.app /Applications/Panels.app 2>/dev/null | head -1); echo "app $APP"
spctl --assess --type execute -vv "$APP"; codesign -dv "$APP" 2>&1 | grep -E 'Identifier|TeamIdentifier'
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP"
python3 -u scripts/panels_install.py home; echo "install rc $?"
H="$HOME/Library/Application Support/PanelsHome"; ls "$H/agents"
file "$H/app/bin/panels" "$H/machine/runtime/"* 2>/dev/null | cut -c1-200; codesign -dv "$H/app/node/bin/node" 2>&1 | grep -E 'Identifier|Authority|Team'
for f in "$H"/agents/*.plist; do echo "$(basename "$f"): $(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$f")"; done
dump() { echo "=== items: $1"; sudo sfltool dumpbtm > "$EV/btm-$1.txt" 2>&1; grep -nE 'Name:|Developer Name|Identifier:|Associated|Parent|Disposition|Type:|Bundle' "$EV/btm-$1.txt" | grep -v 'com.apple' | head -120
  open "x-apple.systempreferences:com.apple.LoginItems-Settings.extension"; sleep 8; screencapture -x "$EV/settings-$1.png"; killall 'System Settings'; sleep 2; }
answers() { curl -s -o /dev/null -w '%{http_code}\n' --max-time 5 http://127.0.0.1:8767/api/meta; }
reload() { D="gui/$(id -u)"; for f in "$H"/agents/*.plist; do launchctl bootout "$D/$(basename "$f" .plist)" 2>/dev/null; done; sleep 12; for f in "$H"/agents/*.plist; do launchctl bootstrap "$D" "$f" || echo "bootstrap failed $f"; done; sleep 25; }
answers; dump before
for f in "$H"/agents/*.plist; do /usr/libexec/PlistBuddy -c 'Add :AssociatedBundleIdentifiers array' -c 'Add :AssociatedBundleIdentifiers:0 string com.khushaljagota.panels.desktop' "$f"; done
reload; answers; dump named-in-place
echo "-- the same jobs with the login links made new, as an update or a first install writes them"
for f in "$H"/agents/*.plist; do l="$HOME/Library/LaunchAgents/$(basename "$f")"; rm -f "$l"; done; sleep 5
for f in "$H"/agents/*.plist; do ln -s "$f" "$HOME/Library/LaunchAgents/$(basename "$f")"; done
reload; answers; dump named-new-links
echo "-- the app goes to the Trash while the home runs"
mkdir -p "$HOME/.Trash"; mv "$APP" "$HOME/.Trash/"; sleep 10; answers; dump app-in-trash
