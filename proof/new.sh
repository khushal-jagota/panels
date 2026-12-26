#!/bin/bash
# Throwaway: a new home of this work, with everything that a person can do to it.
. "$GITHUB_WORKSPACE/proof/lib.sh"; START=$(date '+%Y-%m-%d %H:%M:%S'); A="$PK/A home/keep"; cd "$GW"
public_app; node proof/peer.mjs "$HOME/.local/bin" "$EV" "$GW"
say_ install; dump 0-before; shots_on install; t=$(now)
python3 scripts/panels_install.py home --archive "$A/panels-app.tar.gz" --receipt "$A/mac-home-build.json" --revision "$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["manifest"]["app_sha"])' "$A/mac-home-build.json")"; echo "install rc $?"; perl -e "printf \"install took %.0f s\n\", $(now)-$t"; sleep 15; shots_off; messages
copy_plists 0-installed; for f in "$R/agents/"*.plist; do echo "-- $(basename "$f")"; plutil -p "$f" | sed -n '/ProgramArguments/,/\]/p;/AssociatedBundle/,/\]/p'; done
for f in "$R/app/launcher/Panels TypeScript.app" "$R/machine/runtime/launcher/Panels TypeScript.app"; do codesign --verify --strict -R '=anchor apple generic and certificate leaf[subject.OU] = "FB99BBDJBA"' "$f"; check "signature of the installed program ($(basename "$(dirname "$(dirname "$f")")"))" $? 0; done
launchctl list | grep com.panels; dump 1-installed
say_ memory; for j in $L $L.machine; do P=$(job_pid $j); echo "$j $(ps -o pid=,rss=,command= -p $P | cut -c1-140)"; sudo footprint -p $P 2>/dev/null | grep -iE 'phys_footprint|Footprint:' | head -2; done
sudo launchctl procinfo "$(server_pid)" 2>/dev/null | grep -i responsible; tree "$(job_pid $L.machine)"
say_ 'documents: before the update'; bash proof/documents.sh 1
say_ 'the public app of today'; bash proof/open_app.sh 1
stop_test; end_test program; end_test supervisor "$(supervisor_pid)"; end_test server "$(server_pid)"
say_ 'watchdog and backup jobs'; for n in backup maintenance stall-watchdog; do launchctl kickstart "$D/$L.$n"; done; sleep 12; for n in backup maintenance stall-watchdog; do echo $n; last_end $L.$n; tail -2 "$R/logs/$n.stderr.log" "$R/logs/$n.stdout.log"; done; ls "$R/data/backups" | tail -2
say_ 'update of the home and of the machine code'; feed "$PK/B home/keep" "$PK/B machine/keep"; copy_plists 1-before-update; update update; copy_plists 2-after-update; for f in "$R/agents/"*.plist "$R/data/update-agent/installer.plist"; do echo "-- $(basename "$f")"; plutil -p "$f" | sed -n '/ProgramArguments/,/\]/p;/AssociatedBundle/,/\]/p'; done; launchctl list | grep -i panels; dump 2-updated; messages
for n in '' .backup .maintenance .stall-watchdog; do cmp "$EV/start-files/1-before-update/$L$n.plist" "$R/agents/$L$n.plist"; check "start file $L$n after the update" $? 0; done
say_ 'documents: after the update'; bash proof/documents.sh 2
stop_test; end_test program
say_ 'off and on'; ask() { (cd "$R" && echo "$1" | app/node/bin/node app/server/installation/home_control_main.ts); }
ask '{"command":"list"}'; ask "{\"command\":\"turn_off\",\"root\":\"$R\"}"; launchctl list | grep com.panels; ls "$LA"; dump 3-off; ask '{"command":"list"}'; shots_on on; ask "{\"command\":\"turn_on\",\"root\":\"$R\"}"; sleep 8; shots_off; launchctl list | grep com.panels; ask '{"command":"list"}'; dump 4-on; messages
say_ 'the install command with a home that is there'; python3 scripts/panels_install.py home --archive "$A/panels-app.tar.gz" --receipt "$A/mac-home-build.json" --revision "$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["manifest"]["app_sha"])' "$A/mac-home-build.json")"; echo "rc $?"
say_ 'the switch in Login Items'; bash proof/switch.sh
say_ 'the app goes to the Trash'; messages; pkill -x 'Regular Staff'; sleep 3; mkdir -p "$HOME/.Trash"; mv "$APP" "$HOME/.Trash/"; sleep 5; healthy 5; for n in '' .machine; do launchctl bootout "$D/$L$n"; done; sleep 12; for n in '' .machine; do launchctl bootstrap "$D" "$R/agents/$L$n.plist"; echo "bootstrap rc $?"; done; healthy 90; dump 5-trash
finish
