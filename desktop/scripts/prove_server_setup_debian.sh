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
  systemd systemd-sysv dbus dbus-user-session libpam-systemd ca-certificates curl python3 sudo \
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
only_earlier_names() {
  if on_server getent passwd regularstaff >/dev/null; then exit 1; fi
  on_server test ! -e /home/regularstaff
  on_server test ! -e /home/panels/.local/share/regular-staff-home
  for unit in home home.machine; do
    on_server systemctl --user -M panels@ is-active "com.panels.$unit.service"
    on_server test ! -e "/home/panels/.config/systemd/user/com.regularstaff.$unit.service"
    test "$(on_server systemctl --user -M panels@ show --property=LoadState --value "com.regularstaff.$unit.service")" = not-found
  done
}
only_earlier_names
echo "The earlier home still answers at 127.0.0.1:8767 on $revision."

echo '--- Move the earlier home to an empty server with the Backups instructions'
projects=http://127.0.0.1:8767/api/projects
project=$(on_server curl -fsS --json '{"name":"Before the move","summary":""}' "$projects" |
  docker exec -i "$server" python3 -c 'import json, sys; print(json.load(sys.stdin)["id"])')
backup_step() {
  on_server sh -ec 'NAME=panels FOLDER=/home/panels/.local/share/panels-home SERVICE=com.panels.home
'"$1"
}
# A person with sudo makes the copy, over an older one that everybody can read.
on_server sh -euc '
  useradd --create-home person
  useradd --create-home other
  chmod 755 /home/person
  echo "person ALL=(ALL) NOPASSWD:ALL" >/etc/sudoers.d/person
  runuser -u person -- touch /home/person/regular-staff.tar
  runuser -u other -- cat /home/person/regular-staff.tar'
docker exec --user person --workdir /home/person "$server" sh -ec 'NAME=panels FOLDER=/home/panels/.local/share/panels-home SERVICE=com.panels.home
sudo systemctl --user -M $NAME@ stop $SERVICE.service $SERVICE.machine.service
sudo install -m 600 -o "$(id -un)" /dev/null regular-staff.tar
sudo tar -C $FOLDER -cf regular-staff.tar .
sudo systemctl --user -M $NAME@ start $SERVICE.service $SERVICE.machine.service'
test "$(on_server stat -c '%a %U' /home/person/regular-staff.tar)" = '600 person'
docker exec --user person "$server" tar -tf /home/person/regular-staff.tar ./data/planner.db
if docker exec --user other "$server" cat /home/person/regular-staff.tar >/dev/null; then exit 1; fi
echo 'Only the person who made the copy can open it.'

server=restored
start_server
on_server sudo useradd --create-home --shell /bin/bash panels
on_server sudo -u panels mkdir -p /home/panels/.local/share/panels-home
set_up
only_earlier_names
docker cp earlier:/home/person/regular-staff.tar - | docker cp - restored:/
backup_step '
sudo systemctl --user -M $NAME@ stop $SERVICE.service $SERVICE.machine.service
sudo mv $FOLDER $FOLDER.new
sudo mkdir -m 700 $FOLDER
sudo tar -C $FOLDER -xpf regular-staff.tar
sudo chown -R $NAME:$NAME $FOLDER
sudo systemctl --user -M $NAME@ daemon-reload
sudo systemctl --user -M $NAME@ start $SERVICE.service $SERVICE.machine.service'

check_restore() {
  on_server curl -fsS --retry 30 --retry-delay 1 --retry-connrefused "$projects?detail=full&id=$project" |
    docker exec -i "$server" python3 -c '
import json, sys
record = json.load(sys.stdin)
assert record["id"] == sys.argv[1] and record["name"] == "Before the move"
' "$project"
  only_earlier_names
  echo 'The restored home returned the original Project.'
}
check_restore
backup_step '
sudo systemctl --user -M $NAME@ stop $SERVICE.service $SERVICE.machine.service
sudo systemctl --user -M $NAME@ start $SERVICE.service $SERVICE.machine.service'
check_restore
echo 'Everything passed.'
