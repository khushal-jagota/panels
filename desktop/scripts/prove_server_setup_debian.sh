#!/bin/bash
# Runs the setup on an empty Debian 13 with systemd, in a container on a throwaway runner, as far
# as the download of Tailscale. Real: the setup script, the public release, systemd and apt.
# prove_server_setup.mjs proves the rest on Ubuntu 24.04.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo 'This proof needs a throwaway hosted runner'; exit 1; }
cd "$(dirname "$0")/../.."

# What Debian's cloud image has and its container image does not. Neither has git.
docker build --quiet --tag debian-server - <<'IMAGE'
FROM debian:13
RUN apt-get update && apt-get install --yes --no-install-recommends \
  systemd systemd-sysv dbus dbus-user-session libpam-systemd ca-certificates curl python3 \
  && rm -rf /var/lib/apt/lists/*
CMD ["/sbin/init"]
IMAGE
# Tailscale's download fails here, so the setup ends after its package step.
on_server() { docker exec "$server" "$@"; }
start_server() {
  docker run --detach --name "$server" --privileged --cgroupns=private --tmpfs /run \
    --add-host tailscale.com:127.0.0.1 debian-server
  docker cp scripts/panels_server_setup.sh "$server":/srv/setup.sh
  on_server sh -c 'until systemctl is-system-running | grep -qE "running|degraded"; do sleep 1; done'
}
server=server
start_server
if on_server sh -c 'command -v git'; then echo 'git is already there'; exit 1; fi

set_up() {
  if on_server sh "${1:-/srv/setup.sh}" --time-zone Europe/Berlin >setup.log 2>&1; then cat setup.log; exit 1; fi
  cat setup.log
  grep -q "^Regular Staff setup refused: Tailscale's own install script did not download" setup.log
}
echo '--- The first run installs git'
set_up
grep -qx 'Install git.' setup.log
echo "--- The home's account clones over HTTPS, with the PATH of its machine service"
on_server sh -euc '
  pid=$(systemctl --user -M regularstaff@ show --property=MainPID --value com.regularstaff.home.machine.service)
  path=$(tr "\0" "\n" <"/proc/$pid/environ" | sed -n "s/^PATH=//p")
  as_service() { runuser -u regularstaff -- env -i -C /home/regularstaff HOME=/home/regularstaff PATH="$path" "$@"; }
  as_service git --version
  as_service git clone --quiet https://github.com/octocat/Hello-World.git cloned
  test -f /home/regularstaff/cloned/README
  test -z "$(dpkg --audit)"'
echo '--- The next run continues and leaves git alone'
set_up
grep -q '^Continue a setup' setup.log
if grep -q '^Install git' setup.log; then exit 1; fi
revision=$(on_server python3 -c 'import json; print(json.load(open("/home/regularstaff/.local/share/regular-staff-home/app/manifest.json"))["app_sha"])')
[[ "$revision" =~ ^[0-9a-f]{40}$ ]]

echo '--- The new setup leaves a server installed under the earlier names alone'
server=earlier
start_server
# Use the same public release as the first container. Only the defaults of the
# fixture change. The second invocation uses the unmodified candidate script.
sed -e 's/^HOME_USER=.*/HOME_USER=panels/' \
    -e 's/^HOME_FOLDER=.*/HOME_FOLDER=.local\/share\/panels-home/' \
    -e 's/^HOME_SERVICE=.*/HOME_SERVICE=com.panels.home.service/' \
    -e "s/\.py\" home --root/.py\" home --revision $revision --root/" \
    scripts/panels_server_setup.sh > earlier.sh
docker cp earlier.sh "$server":/srv/earlier.sh
set_up /srv/earlier.sh
# The container deliberately blocks Tailscale. Leave a standalone home with no
# outstanding server setup to resume.
on_server rm /var/lib/regular-staff-setup/unfinished
old=/home/panels/.local/share/panels-home
home_state() {
  on_server stat -c '%d:%i' "$old" "$old/data/planner.db" || return 1
  on_server systemctl --user -M panels@ is-active com.panels.home.service || return 1
  on_server systemctl --user -M panels@ show --property=MainPID --value com.panels.home.service || return 1
  on_server python3 -c '
import json, sys, urllib.request
address = "http://127.0.0.1:8767/api/health?expected_sha=" + sys.argv[1]
with urllib.request.urlopen(address, timeout=10) as response:
    health = json.load(response)
    assert response.url == address and health["ready"] and health["app_sha"] == sys.argv[1]
print(address)
' "$revision"
}
before=$(home_state)
if on_server sh /srv/setup.sh >setup.log 2>&1; then exit 1; fi
grep -Fq "already on this server, in $old. Nothing was changed." setup.log
after=$(home_state)
test "$before" = "$after"
if on_server getent passwd regularstaff >/dev/null; then exit 1; fi
on_server test ! -e /home/regularstaff
on_server test ! -e /home/panels/.local/share/regular-staff-home
on_server test ! -e /home/panels/.config/systemd/user/com.regularstaff.home.service
test "$(on_server systemctl --user -M panels@ show --property=LoadState --value com.regularstaff.home.service)" = not-found
echo "The earlier home still answers at 127.0.0.1:8767 on $revision."
echo 'Everything passed.'
