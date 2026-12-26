#!/bin/bash
# Throwaway: a new home, then a real restart of this Mac. $1: is the switch of the row on or off?
. "$GITHUB_WORKSPACE/proof/lib.sh"; START=$(date '+%Y-%m-%d %H:%M:%S'); A="$PK/A home/keep"; cd "$GW"; MODE=$1; ALL="$L $L.machine $L.backup $L.maintenance $L.stall-watchdog"
public_app; node proof/peer.mjs "$HOME/.local/bin" "$EV" "$GW"
python3 scripts/panels_install.py home --archive "$A/panels-app.tar.gz" --receipt "$A/mac-home-build.json" --revision "$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["manifest"]["app_sha"])' "$A/mac-home-build.json")"; echo "install rc $?"; sleep 15
cat > "$X/look.sh" <<'S'
D=gui/501; echo "-- $1 $(date '+%H:%M:%S'), Mac started $(sysctl -n kern.boottime | sed 's/.*} //'), on screen: $(stat -f %Su /dev/console)"
for l in com.panels.home com.panels.home.machine com.panels.home.backup com.panels.home.maintenance com.panels.home.stall-watchdog; do echo "$l: $(launchctl print "$D/$l" 2>/dev/null | awk -F' = ' '/^\tstate/{s=$2} /^\tpid/{p=$2} END{print (s==""?"no job":s), p}')"; done
sfltool dumpbtm | awk '/Disposition:/{d=$0} /Identifier: 8.com.panels/{print d, $2}'; curl -s -m 2 -o /dev/null -w 'home answers %{http_code}\n' http://127.0.0.1:8767/api/health
S
look() { sudo bash "$X/look.sh" "$1"; screencapture -x "$EV/$MODE-$1.png"; }
panel() { open "x-apple.systempreferences:com.apple.LoginItems-Settings.extension"; sleep 8; }
say_ 'the public app of today'; [ "$MODE" = on ] && { bash proof/open_app.sh 1; pkill -x 'Regular Staff'; }
look start
if [ "$MODE" = off ]; then
  feed "$PK/B home/keep" "$PK/B machine/keep"; panel; say_ 'off, then on, and nothing else'; "$X/row" press 'Regular Staff' 826 655; sleep 8; look off; "$X/row" press 'Regular Staff' 826 655; for s in 5 60; do sleep $s; look "on-after-$s"; done
  for l in $ALL; do launchctl print "$D/$l" | grep -E '^\t(path|program|working)'; done; echo 'updates unavailable:'; grep -c 'Home updates are unavailable' "$R/logs/home.stderr.log"; messages
  say_ 'update after the switch started the jobs'; update update; look updated; messages
  "$X/row" press 'Regular Staff' 826 655; sleep 8; "$X/row" press 'Regular Staff' 826 655; sleep 15
  say_ 'home_control after the switch started the jobs'; for c in list turn_off list turn_on list; do (cd "$R" && echo "{\"command\":\"$c\"$([ $c != list ] && echo ",\"root\":\"$R\"")}" | app/node/bin/node app/server/installation/home_control_main.ts 2>/dev/null | cut -c1-260); done; sleep 8; look turned-on
  say_ 'off before the restart'; "$X/row" press 'Regular Staff' 826 655; sleep 8; look off-again; killall 'System Settings'
fi
# After the restart nobody is here. A job of the system writes down what it sees and sends it.
sudo mkdir -p /var/proof; sudo cp "$X/look.sh" "$X/row" /var/proof/; printf '%s' "$GH_TOKEN" | sudo tee /var/proof/t >/dev/null; sudo chmod 700 /var/proof; sudo chmod 600 /var/proof/t
sudo tee /var/proof/after.sh >/dev/null <<S
#!/bin/bash
exec > /var/proof/out.txt 2>&1; N=0
send() { N=\$((N+1)); python3 -I - "\$N" <<'P'
import base64,json,sys,urllib.request
body=json.dumps({'message':'result','branch':'$GITHUB_REF_NAME','content':base64.b64encode(open('/var/proof/out.txt','rb').read()).decode()}).encode()
r=urllib.request.Request('https://api.github.com/repos/$GITHUB_REPOSITORY/contents/after-login/$MODE-$RUNNER_ARCH-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-'+sys.argv[1]+'.txt',data=body,method='PUT',headers={'Authorization':'Bearer '+open('/var/proof/t').read().strip(),'Accept':'application/vnd.github+json'})
urllib.request.urlopen(r,timeout=30)
P
}
sw_vers -productVersion; for i in \$(seq 60); do [ "\$(stat -f %Su /dev/console)" = runner ] && break; sleep 3; done; sleep 60; bash /var/proof/look.sh after-login; send
as() { launchctl asuser 501 sudo -u runner HOME=/Users/runner "\$@"; }
if [ $MODE = off ]; then cd "$R"; as bash -c 'echo "{\"command\":\"list\"}" | app/node/bin/node app/server/installation/home_control_main.ts 2>&1 | tail -1 | cut -c1-260'
 as bash -c 'echo "{\"command\":\"turn_on\",\"root\":\"$R\"}" | app/node/bin/node app/server/installation/home_control_main.ts 2>&1 | tail -1 | cut -c1-260'; sleep 10; bash /var/proof/look.sh turned-on-after-login; send
 cp /var/proof/row /Users/Shared/row; chmod 755 /Users/Shared/row; as open 'x-apple.systempreferences:com.apple.LoginItems-Settings.extension'; sleep 12; as /Users/Shared/row press 'Regular Staff' 826 655; sleep 15; bash /var/proof/look.sh switch-on-after-login; send; fi
S
sudo tee /Library/LaunchDaemons/proof.login.plist >/dev/null <<'S'
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>proof.login</string><key>ProgramArguments</key><array><string>/bin/bash</string><string>/var/proof/after.sh</string></array><key>RunAtLoad</key><true/></dict></plist>
S
finish; defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser
