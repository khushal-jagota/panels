#!/bin/bash
# Throwaway: a home of the public release gets update $1 (B: with this work, S: without).
. "$GITHUB_WORKSPACE/proof/lib.sh"; START=$(date '+%Y-%m-%d %H:%M:%S'); cd "$GW"; T=server-e35f1ec530e22355489e7fed12e1de57b5ea9b18-51267867523-1; SHA=e35f1ec530e22355489e7fed12e1de57b5ea9b18
mkdir -p "$X/p"; gh release download -R khushal-jagota/panels "$T" -p mac-home.zip -p mac-home-build.zip -D "$X/p"; (cd "$X/p" && unzip -qo mac-home.zip && unzip -qo mac-home-build.zip; ls); curl -fsSL "https://raw.githubusercontent.com/khushal-jagota/panels/$SHA/scripts/panels_install.py" -o "$X/p/panels_install.py"
public_app; say_ install; shots_on install; python3 "$X/p/panels_install.py" home --archive "$X/p/panels-app.tar.gz" --receipt "$X/p/mac-home-build.json" --revision $SHA; echo "install rc $?"; sleep 12; shots_off; copy_plists 0-installed; dump 1-installed; messages
stop_test; end_test supervisor "$(supervisor_pid)"; end_test server "$(server_pid)"
say_ "update to $1"; feed "$PK/$1 home/keep" "$PK/$1 machine/keep"; copy_plists 1-before-update; update update; copy_plists 2-after-update; dump 2-updated; messages
for n in '' .backup .maintenance .stall-watchdog; do cmp "$EV/start-files/1-before-update/$L$n.plist" "$R/agents/$L$n.plist"; check "start file $L$n byte for byte" $? 0; done; grep -l khushaljagota "$R/agents/"*.plist "$R/data/update-agent/installer.plist"; ls "$LA"
stop_test; finish
