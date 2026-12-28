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
docker run --detach --name server --privileged --cgroupns=private --tmpfs /run \
  --add-host tailscale.com:127.0.0.1 debian-server
docker cp scripts/panels_server_setup.sh server:/srv/setup.sh
on_server() { docker exec server "$@"; }
on_server sh -c 'until systemctl is-system-running | grep -qE "running|degraded"; do sleep 1; done'
if on_server sh -c 'command -v git'; then echo 'git is already there'; exit 1; fi

set_up() {
  if on_server sh /srv/setup.sh --time-zone Europe/Berlin >setup.log 2>&1; then cat setup.log; exit 1; fi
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
echo 'Everything passed.'
