# Sourced in the guest, or with ROOT set to a mounted guest. $1 is the folder with the files.
src=$1 r=${ROOT:-}
install -d -o 1000 -g 1000 $r/home/tester/Downloads $r/home/tester/.config $r/home/tester/.local $r/home/tester/.local/bin
install -d -o 1000 -g 1000 -m700 $r/home/tester/.codex $r/home/tester/.test-agent
install -o 1000 -g 1000 -m755 $src/codex $r/home/tester/.local/bin/codex
install -o 1000 -g 1000 -m644 $src/scripted_app_server.ts $r/home/tester/.test-agent/
echo '{"tokens":{"account_id":"test-agent"},"last_refresh":"test"}' > $r/home/tester/.codex/auth.json
chown 1000:1000 $r/home/tester/.codex/auth.json; chmod 600 $r/home/tester/.codex/auth.json
echo yes > $r/home/tester/.config/gnome-initial-setup-done; chown 1000:1000 $r/home/tester/.config/gnome-initial-setup-done
install -m755 $src/observe $r/opt/observe
printf '[Unit]\nAfter=multi-user.target\n[Service]\nExecStart=/opt/observe\n[Install]\nWantedBy=graphical.target\n' > $r/etc/systemd/system/observe.service
