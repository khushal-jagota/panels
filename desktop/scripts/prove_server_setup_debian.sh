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
  docker cp scripts/regular_staff_server_setup.sh "$server":/srv/setup.sh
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
    scripts/regular_staff_server_setup.sh > earlier.sh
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

echo '--- Read the commands of the Backups page'
guide=$(mktemp -d)
python3 - "$guide" <<'PYTHON'
import pathlib, re, sys, textwrap
page = pathlib.Path("web/site/docs/backups.md").read_text()
blocks = [textwrap.dedent(block) for block in re.findall(r"^ *```sh\n(.*?)^ *```$", page, re.M | re.S)]
start = "sudo systemctl --user -M $NAME@ start $SERVICE.service "
expected = [
    ("regularstaff-names", "NAME=regularstaff "), ("names", "NAME=panels "),
    ("backup", 'echo "The copy is complete."'), ("start-again", start),
    ("keep-names", "sudo useradd --create-home --shell /bin/bash panels\n"),
    ("copy", "COPY=regular-staff-backup.tar.gz\n"), ("earlier-copy", "COPY=regular-staff.tar\n"),
    ("restore", 'echo "Your folder is in place, and Regular Staff is still stopped."'),
    ("explain-takeover", " --live-stopped\n"), ("confirm-takeover", " --live-stopped --yes\n"),
    ("start", start), ("go-back", 'echo "The folder from before is back."'),
    ("stop-again", "sudo systemctl --user -M $NAME@ stop "),
]
assert len(blocks) == len(expected), f"The page has {len(blocks)} command blocks, not {len(expected)}"
for block, (name, text) in zip(blocks, expected):
    assert text in block, f"The page changed at the block for {name}"
    pathlib.Path(sys.argv[1], name).write_text(block)
PYTHON

# Pastes blocks of the page into one window of an ordinary account with sudo.
in_window() {
  local folder=$1 block commands=
  shift
  for block; do commands+=$(cat "$guide/$block")$'\n'; done
  docker exec --user person --workdir "$folder" "$server" bash -ec "$commands" 2>&1
}
window_refuses() {
  local expected=$1
  shift
  if in_window "$@" >window.log; then cat window.log; exit 1; fi
  cat window.log
  grep -Fq "$expected" window.log
}
window_completes() {
  local expected=$1
  shift
  in_window "$@" | tee window.log
  grep -Fq "$expected" window.log
}
add_person() {
  on_server useradd --create-home person
  on_server sh -c 'echo "person ALL=(ALL) NOPASSWD:ALL" >/etc/sudoers.d/person'
}
units_are() {
  local unit
  for unit in service machine.service backup.timer maintenance.timer stall-watchdog.timer; do
    [[ "$(on_server systemctl --user -M panels@ show --property=ActiveState --value "com.panels.home.$unit")" =~ ^($1)$ ]]
  done
}
folders_beside() { on_server sh -c 'ls -d "$1".*-* 2>/dev/null || true' sh "$old"; }

projects=http://127.0.0.1:8767/api/projects
create_project() {
  on_server curl -fsS --json "{\"name\":\"$1\",\"summary\":\"\"}" "$projects" |
    docker exec -i "$server" python3 -c 'import json, sys; print(json.load(sys.stdin)["id"])'
}
check_project() {
  on_server curl -fsS --retry 30 --retry-delay 1 --retry-connrefused "$projects?detail=full&id=$1" |
    docker exec -i "$server" python3 -c '
import json, sys
record = json.load(sys.stdin)
assert record["id"] == sys.argv[1] and record["name"] == sys.argv[2]
' "$1" "$2"
}
only_first_project='
import json, sys
ids = [project["id"] for project in json.load(sys.stdin)["projects"]]
assert sys.argv[1] in ids and sys.argv[2] not in ids, ids
'

echo '--- A backup that fails keeps the last good copy'
project=$(create_project 'Before the move')
on_server runuser -u panels -- sh -c 'mkdir -p "$1/data/files"; echo "An invented note" >"$1/data/files/note.txt"' sh "$old"
add_person
on_server useradd --create-home other
on_server chmod 755 /home/person
backup=regular-staff-backup.tar.gz
on_server runuser -u person -- mkdir /home/person/full
on_server mount -t tmpfs -o size=8m tmpfs /home/person/full
on_server chown person: /home/person/full
for folder in /home/person /home/person/full; do
  on_server runuser -u person -- sh -c 'echo "The last good copy" >"$1"' sh "$folder/$backup"
done
last_copy_is_kept() {
  test "$(on_server cat "$1/$backup")" = 'The last good copy'
  test "$(on_server find "$1" -maxdepth 1 -name 'regular-staff-backup.*')" = "$1/$backup"
  if grep -Fq 'The copy is complete.' window.log; then exit 1; fi
  units_are active
  check_project "$project" 'Before the move'
}
window_refuses 'No space left on device' /home/person/full names backup
last_copy_is_kept /home/person/full
on_server runuser -u panels -- touch "$old/data/unfinished-restore.json"
window_refuses 'A restore of this home did not finish.' /home/person names backup
on_server rm "$old/data/unfinished-restore.json"
last_copy_is_kept /home/person

echo '--- A complete backup replaces a copy that everybody could read'
on_server runuser -u other -- cat "/home/person/$backup"
window_completes 'The copy is complete.' /home/person names backup
units_are active
check_project "$project" 'Before the move'
test "$(on_server stat -c '%a %U' "/home/person/$backup")" = '600 person'
docker exec --user person "$server" tar -tzf "/home/person/$backup" \
  ./data/planner.db ./data/files/note.txt ./app/bin/panels-launcher
if docker exec --user other "$server" cat "/home/person/$backup" >/dev/null; then exit 1; fi
echo 'Only the person who made the copy can open it.'
checksum=$(on_server sha256sum "/home/person/$backup")
docker cp "$server:/home/person/$backup" "$guide/$backup"
docker stop "$server"

echo '--- Move the earlier home to an empty server with the Backups instructions'
server=restored
start_server
add_person
in_window /home/person keep-names
set_up
only_earlier_names
on_server runuser -u person -- mkdir /home/person/damaged /home/person/small /home/person/unfinished
docker cp "$guide/$backup" "$server:/home/person/$backup"
# A file under the earlier name, which the person does not choose.
on_server sh -c 'echo "Not a copy" >/home/person/regular-staff.tar'
on_server sh -euc '
  cd /home/person
  head -c 10000000 "$1" >"damaged/$1"
  mkdir -p tree/data tree/app/bin
  echo invented >tree/data/planner.db
  install -m 755 /dev/null tree/app/bin/panels-launcher
  tar -C tree -czf "small/$1" .
  touch tree/data/unfinished-restore.json
  tar -C tree -czf "unfinished/$1" .
  chown -R person: .' sh "$backup"

echo '--- A copy that is damaged or not complete changes nothing'
before=$(home_state)
not_in_place='The copy was not put in place. The folder from before is still there.'
window_refuses "$not_in_place" /home/person/damaged names copy restore
window_refuses 'This copy holds a restore that did not finish.' /home/person/unfinished names copy restore
test "$before" = "$(home_state)"
test -z "$(folders_beside)"

echo '--- A replacement that fails starts the folder from before again'
folder_before=$(on_server stat -c '%d:%i' "$old")
# The folder cannot be renamed while it is a mount point.
on_server mount --bind "$old" "$old"
window_refuses "$not_in_place" /home/person/small names copy restore
on_server umount --lazy "$old"
units_are active
on_server curl -fsS --retry 30 --retry-delay 1 --retry-connrefused --output /dev/null "$projects?detail=summary"
test "$(on_server stat -c '%d:%i' "$old")" = "$folder_before"
test -z "$(folders_beside)"

echo '--- The checked copy replaces the folder, and the home waits for its takeover'
window_completes 'Your folder is in place, and Regular Staff is still stopped.' /home/person names copy restore
grep -Fqx "This uses the file $backup." window.log
rollback=$(folders_beside)
[[ "$rollback" =~ ^"$old".before-[0-9]{8}-[0-9]{6}$ ]]
test "$(on_server stat -c '%d:%i' "$rollback")" = "$folder_before"
test "$(on_server sha256sum "/home/person/$backup")" = "$checksum"
test "$(on_server cat "$old/data/files/note.txt")" = 'An invented note'
test -z "$(on_server find "$old" ! -user panels -print -quit)"
units_are 'inactive|failed'
window_refuses "$not_in_place" /home/person/damaged names copy restore
units_are 'inactive|failed'
# The watchdog timer runs every 30 seconds, so a timer that was left on shows here.
sleep 35
units_are 'inactive|failed'
take_over_and_start() {
  local database
  database=$(on_server sha256sum "$old/data/planner.db")
  window_refuses 'Nothing changed. This makes the home in this folder the one that its machines accept.' \
    /home/person names explain-takeover
  test "$(on_server sha256sum "$old/data/planner.db")" = "$database"
  window_completes 'This is the home now' /home/person names confirm-takeover
  units_are 'inactive|failed'
  in_window /home/person names start
}
take_over_and_start

check_restore() {
  check_project "$project" 'Before the move'
  units_are active
  only_earlier_names
  echo 'The restored home returned the original Project.'
}
check_restore
on_server systemctl --user -M panels@ stop com.panels.home.service com.panels.home.machine.service
in_window /home/person names start-again
check_restore

echo '--- A copy from an earlier version of the page, and the way back'
later_project=$(create_project 'After the move')
# The earlier page made the same archive without compression.
on_server runuser -u person -- sh -euc 'cd; gunzip -c "$1" >regular-staff.tar' sh "$backup"
window_completes 'This uses the file regular-staff.tar.' /home/person names earlier-copy restore
units_are 'inactive|failed'
take_over_and_start
check_restore
on_server curl -fsS "$projects?detail=full" | docker exec -i "$server" python3 -c "$only_first_project" "$project" "$later_project"
window_completes 'The folder from before is back.' /home/person names go-back
in_window /home/person names stop-again
units_are 'inactive|failed'
take_over_and_start
check_restore
check_project "$later_project" 'After the move'
echo 'Everything passed.'
