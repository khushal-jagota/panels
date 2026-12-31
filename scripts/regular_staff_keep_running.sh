#!/bin/sh
# Protect Regular Staff on Linux from a program that ends the service manager of its user.
# Run as root, or with sudo, and name the user that runs Regular Staff:
#   curl --proto '=https' -fsSL https://raw.githubusercontent.com/regularstaff/regular-staff/main/scripts/regular_staff_keep_running.sh | sudo sh -s -- USER
#
# The home and the machine code run under the manager `systemd --user`. Each program of the same
# user can end it with a plain `kill`. After this, the manager ignores that and `systemctl --user
# exit`. A stop by the computer itself, such as a shutdown, still ends all services cleanly.
# Nothing restarts. After a forced end, a line in /etc/cron.d starts the manager again. The machine
# code does that with the user's own crontab too, but that cannot help while the user is logged in.
# This script installs cron if it is missing.
#
# Options, before the user:
#   --no-packages   Do not install cron.
#   --remove        Undo the protection. Cron stays.
set -eu

# The whole script is one function, so the shell reads all of it before any command runs.
main() {
  fail() { echo "Regular Staff protection refused: $*" >&2; exit 1; }
  packages=1 remove=''
  while :; do
    case "${1:-}" in
      --no-packages) packages=''; shift ;;
      --remove) remove=1; shift ;;
      *) break ;;
    esac
  done
  [ $# = 1 ] || fail "Name the user that runs Regular Staff."
  [ "$(id -u)" = 0 ] || fail "Run it as root, or with sudo."
  [ -d /run/systemd/system ] || fail "This computer does not use systemd."
  uid=$(id -u "$1") && gid=$(id -g "$1") || fail "There is no user $1."
  account_home=$(getent passwd "$uid" | cut -d: -f6)
  manager="user@$uid.service"
  folder="/etc/systemd/system/$manager.d"
  file="$folder/regular-staff.conf"
  comeback="/etc/cron.d/regular-staff-$uid"
  setpriv=$(command -v setpriv) || fail "The program setpriv is missing."
  mask="$account_home/.config/systemd/user/exit.target"
  as_user() {
    "$setpriv" --reuid "$uid" --regid "$gid" --init-groups env -i HOME="$account_home" \
      PATH=/usr/bin:/bin XDG_RUNTIME_DIR="/run/user/$uid" "$@"
  }
  reload_manager() {
    if systemctl is-active --quiet "$manager"; then as_user systemctl --user daemon-reload; fi
  }
  masked() { [ "$(as_user readlink "$mask" || true)" = /dev/null ]; }

  # The mask without the file makes each shutdown slow and unclean, so the mask goes first here
  # and comes last below.
  if [ -n "$remove" ]; then
    if masked; then as_user rm "$mask"; reload_manager; fi
    rm -f "$file" "$comeback"
    rmdir "$folder" 2>/dev/null || true
    systemctl daemon-reload
    echo "The protection of $1 is gone."
    return
  fi

  if as_user test -e "$mask" && ! masked; then fail "$mask exists and is not from Regular Staff."; fi
  mkdir -p "$folder"
  # Without the + signs a stop hangs: each command would open a login session while logind closes
  # the sessions of the user.
  cat >"$file.new" <<UNIT
# Made by Regular Staff: scripts/regular_staff_keep_running.sh
[Service]
ExecStop=+$setpriv --reuid $uid --regid $gid --init-groups /usr/bin/env XDG_RUNTIME_DIR=/run/user/$uid systemctl --user start --no-block --job-mode=replace-irreversibly systemd-exit.service
ExecStop=+/bin/sh -c 'while kill -0 \$MAINPID 2>/dev/null; do sleep 0.1; done'
UNIT
  chmod 644 "$file.new"
  mv "$file.new" "$file"
  systemctl daemon-reload
  systemctl show --property=ExecStop "$manager" | grep -q systemd-exit.service \
    || fail "systemd did not read $file."
  if ! masked; then
    as_user mkdir -p "${mask%/*}"
    as_user ln -s /dev/null "$mask"
  fi
  reload_manager
  # Without lingering, the manager ends at each logout, and that is right. While a login is open, the
  # socket of the old bus stays, and on Ubuntu 24.04 the new manager then waits for it forever.
  mkdir -p /etc/cron.d
  cat >"$comeback" <<CRON
# Made by Regular Staff: scripts/regular_staff_keep_running.sh
PATH=/usr/sbin:/usr/bin:/sbin:/bin
* * * * * root test -e '/var/lib/systemd/linger/$(id -un "$uid")' && case \$(systemctl show --property=ActiveState --value $manager) in inactive|failed) rm -f /run/user/$uid/bus; systemctl start $manager;; esac >/dev/null 2>&1
CRON
  chmod 644 "$comeback"
  echo "A plain kill no longer ends the services of $1."

  if [ -n "$packages" ] && ! command -v crontab >/dev/null; then
    command -v apt-get >/dev/null || fail "Install cron yourself. The protection is on."
    export DEBIAN_FRONTEND=noninteractive
    # Debian also recommends a mail server for cron. Nobody asked for one.
    apt-get update -qq && apt-get install -y -qq --no-install-recommends cron \
      || fail "cron did not install. The protection is on."
    # A container image can forbid that a new package starts its service.
    systemctl enable --now cron
  fi
}
main "$@" </dev/null
