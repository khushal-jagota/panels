#!/bin/sh
# Put a Regular Staff home on a Linux server and reach it over Tailscale.
#
# Run as root, or with sudo, on a Linux x86_64 server with systemd:
#   curl --proto '=https' -fsSL https://raw.githubusercontent.com/regularstaff/regular-staff/main/scripts/regular_staff_server_setup.sh | sudo sh
#
# It does what ops/mac-home/installation.md asks of a person: a `regularstaff` user, the home
# install, git, Tailscale and its sign-in, the trusted ingress settings, and Tailscale Serve.
# It looks at the server first, and changes nothing if a home or something in its way is there.
# A setup that did not finish leaves a note about the home that it made. The next run continues
# only if that note still fits the home.
#
# Lines that start with "regular-staff-setup " report progress to the Mac app.
#   regular-staff-setup step checking|installing|tailscale|serve
#   regular-staff-setup open sign-in|https <address>   (the person must open the address)
#   regular-staff-setup waiting                        (nothing for a person: see --detach)
#   regular-staff-setup home <https origin>            (the address of a home that exists)
#   regular-staff-setup done <https origin>
#   regular-staff-setup refused <name> <sentence>      (only with --detach)
# Without --detach a refusal is one line on stderr, "Regular Staff setup refused: <sentence>".
#
# Options:
#   --detach              First option only. Run as a system job that outlives the connection,
#                         and follow it. A second run joins the job. The Mac app uses this.
#   --time-zone ZONE      IANA time zone for the home. The default is the server's zone.
#   --login-server URL    A self-hosted Tailscale control server, such as Headscale.
#   --owner-login LOGIN   Refuse a Tailscale account other than this login.
#   --tailnet SUFFIX      Refuse a tailnet with another MagicDNS suffix.
set -eu

INSTALLER_URL='https://raw.githubusercontent.com/regularstaff/regular-staff/main/scripts/regular_staff_install.py'
KEEP_RUNNING_URL='https://raw.githubusercontent.com/regularstaff/regular-staff/main/scripts/regular_staff_keep_running.sh'
HOME_USER=regularstaff
HOME_SERVICE=com.regularstaff.home.service
HOME_FOLDER=.local/share/regular-staff-home
EARLIER_USER=panels
EARLIER_FOLDER=.local/share/panels-home
EARLIER_SERVICE=com.panels.home.service
HOME_PORT=8767
JOB=regular-staff-setup.service
RUN=/run/regular-staff-setup
NOTE_FOLDER=/var/lib/regular-staff-setup
NOTE="$NOTE_FOLDER/unfinished"
# The same number as MINIMUM_GLIBC in server/environments/updates/logic/runtime_contract.ts.
MINIMUM_GLIBC=2.39
# A first look, before anything changes. regular_staff_install.py then checks the exact need of the release,
# which was 4.1 GB in December 2026: 11 times the download, and 1 GiB. The rest is for git, cron and Tailscale.
MINIMUM_DISK_MIB=4608
MINIMUM_MEMORY_MIB=1700
WAIT_SECONDS=900
INSTALL_SECONDS=1800
PACKAGES_SECONDS=900
STOP_SECONDS=1200
JOB_SECONDS=7200

# The whole script is one function, so the shell reads all of it before any command can consume
# the piped script.
main() {
  exec </dev/null
  mode=terminal
  case "${1:-}" in
    --detach) mode=detach; shift ;;
    --job) mode=job; shift ;;
  esac
  options=$(printf '%s\n' "$@")

  report() {
    echo "regular-staff-setup $*"
  }
  # The job leaves its result in a file, for whoever follows it now or asks later.
  leave_result() {
    echo "regular-staff-setup $*" >"$RUN/result.new"
    mv "$RUN/result.new" "$RUN/result"
  }
  fail() {
    name=$1; shift
    case "$mode" in
      terminal) echo "Regular Staff setup refused: $*" >&2 ;;
      detach) report refused "$name" "$*" ;;
      job) leave_result refused "$name" "$*" ;;
    esac
    exit 1
  }

  time_zone=''
  login_server=''
  owner_login=''
  tailnet=''
  read_options() {
    while [ $# -gt 0 ]; do
      case "$1" in
        --time-zone) time_zone="${2:?--time-zone needs a value}"; shift 2 ;;
        --login-server) login_server="${2:?--login-server needs a value}"; shift 2 ;;
        --owner-login) owner_login="${2:?--owner-login needs a value}"; shift 2 ;;
        --tailnet) tailnet="${2:?--tailnet needs a value}"; shift 2 ;;
        *) echo "Regular Staff setup refused: unknown option $1" >&2; exit 2 ;;
      esac
    done
  }
  read_options "$@"

  # Check the server before anything on it changes.
  [ "$mode" = detach ] || report step checking
  [ "$(uname -s)" = Linux ] && [ "$(uname -m)" = x86_64 ] \
    || fail unsupported "This server is not Linux on x86_64, which Regular Staff needs."
  # The release checks this again, but only after this script made an account.
  glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null) \
    || fail unsupported "This server does not have the C library that Regular Staff needs: glibc $MINIMUM_GLIBC or newer."
  glibc=${glibc#glibc }
  [ "$(printf '%s\n' "$MINIMUM_GLIBC" "$glibc" | sort -V | head -n 1)" = "$MINIMUM_GLIBC" ] \
    || fail unsupported "The C library of this server is too old: glibc $glibc. Regular Staff needs glibc $MINIMUM_GLIBC or newer."
  [ "$(id -u)" = 0 ] || fail not-an-administrator "Regular Staff can only be set up as root, or with sudo."
  [ -d /run/systemd/system ] || fail unsupported "This server does not run systemd."
  command -v curl >/dev/null || fail unsupported "This server has no curl. Install it first."
  command -v python3 >/dev/null || fail unsupported "This server has no python3. Install it first."
  python=$(command -v python3)
  # The same rule as the start of regular_staff_install.py.
  "$python" -c 'import sys, tarfile; sys.exit(sys.version_info < (3, 11) or not hasattr(tarfile, "data_filter"))' \
    || fail unsupported "The python3 of this server is too old. Regular Staff needs Python 3.11.8 or newer."
  # Where this script cannot install them itself, a late refusal leaves half a setup.
  if ! command -v apt-get >/dev/null; then
    missing=''
    command -v git >/dev/null || missing=git
    command -v crontab >/dev/null || missing="${missing:+$missing and no }cron"
    if [ -n "$missing" ] && command -v dnf >/dev/null; then
      fail unsupported "This server has no $missing. Install git and cron there first: sudo dnf install git cronie && sudo systemctl enable --now crond"
    fi
    [ -z "$missing" ] || fail unsupported "This server has no $missing. Install git and cron first."
  fi

  home_dir=$(getent passwd "$HOME_USER" | cut -d: -f6)
  home_dir=${home_dir:-/home/$HOME_USER}
  home_root="$home_dir/$HOME_FOLDER"
  mark=installation-unfinished.json
  broken_install() {
    [ -d "$1" ] && [ ! -L "$1" ] || return 1
    [ -f "$1/$mark" ] || [ -z "$(ls -A "$1" | grep -vxF "$mark.new")" ]
  }
  # Only an existing installation can select a different account or folder.
  for account in "$HOME_USER" "$EARLIER_USER"; do
    directory=$(getent passwd "$account" | cut -d: -f6)
    [ -n "$directory" ] || continue
    for name in "$HOME_FOLDER" "$EARLIER_FOLDER"; do
      candidate="$directory/$name"
      [ -d "$candidate" ] && [ ! -L "$candidate" ] || continue
      if [ "$candidate" = "$home_root" ]; then continue; fi
      if [ -e "$home_root" ] || [ -L "$home_root" ]; then
        fail home-exists "Setup found both $home_root and $candidate. Check which home you want to use before trying again."
      fi
      if [ -f "$candidate/data/planner.db" ] || broken_install "$candidate"; then
        HOME_USER=$account
        home_dir=$directory
        home_root=$candidate
        if [ "$name" = "$EARLIER_FOLDER" ]; then HOME_SERVICE=$EARLIER_SERVICE; fi
      fi
    done
  done

  tailscale_state() {
    tailscale status --json 2>/dev/null | "$python" -c 'import json, sys; print(json.load(sys.stdin).get("BackendState", ""))' 2>/dev/null || true
  }
  # Prints "ok <origin>", "tagged" or "other". A tagged device has no person to own the home.
  tailscale_account() {
    tailscale status --json | "$python" -c '
import json, sys
login, tailnet = sys.argv[1:]
status = json.load(sys.stdin)
me = status["Self"]
name = me["DNSName"].rstrip(".")
if me.get("Tags"):
    print("tagged")
elif login and status["User"][str(me["UserID"])]["LoginName"] != login:
    print("other")
elif tailnet and status["CurrentTailnet"]["MagicDNSSuffix"].rstrip(".") != tailnet:
    print("other")
else:
    print("ok https://" + name)
' "$owner_login" "$tailnet"
  }

  mkdir -p -m 700 "$RUN"

  # Print what the job writes, until it ends. The job never writes to the connection, so
  # a lost connection stops only this part.
  follow_job() {
    shown=0
    opened=''
    while :; do
      state=$(systemctl show --property=ActiveState --value "$JOB")
      total=$(wc -l <"$RUN/log")
      if [ "$total" -gt "$shown" ]; then
        sed -n "$((shown + 1)),${total}p" "$RUN/log"
        shown=$total
      fi
      address=$(cat "$RUN/open" 2>/dev/null || true)
      if [ -n "$address" ] && [ "$address" != "$opened" ]; then
        report "$address"
        opened=$address
      fi
      case "$state" in active | activating | deactivating) sleep 1 ;; *) break ;; esac
    done
    [ -f "$RUN/result" ] || fail stopped "The setup on the server ended before it finished."
    cat "$RUN/result"
    grep -q '^regular-staff-setup done ' "$RUN/result" || exit 1
    exit 0
  }

  if [ "$mode" = detach ]; then
    exec 9>"$RUN/start.lock"
    flock -w 60 9 || fail busy "Another setup is running on this server."
    # The Mac app cancels in this order: it closes the connection's channel, takes this lock,
    # then stops the job. A write to the closed channel ends this process, so no job starts.
    report waiting
    same_options=''
    if [ -f "$RUN/options" ] && [ "$(cat "$RUN/options")" = "$options" ]; then same_options=1; fi
    waited=0
    while :; do
      case "$(systemctl show --property=ActiveState --value "$JOB")" in
        active | activating)
          [ -n "$same_options" ] || fail busy "Another setup is running on this server."
          exec 9>&-
          follow_job
          ;;
        deactivating)
          report waiting
          [ "$waited" -lt "$STOP_SECONDS" ] || fail busy "Another setup is still stopping on this server."
          sleep 1
          waited=$((waited + 1))
          ;;
        *) break ;;
      esac
    done
    if [ -f "$RUN/result" ]; then
      # The last setup finished while nobody was connected.
      if [ -n "$same_options" ] && [ -e "$home_root" ] \
        && grep -q '^regular-staff-setup done ' "$RUN/result" \
        && [ "$(tailscale_state)" = Running ] \
        && [ "$(tailscale_account)" = "ok $(cut -d' ' -f3 "$RUN/result")" ]; then
        cat "$RUN/result"
        exit 0
      fi
      echo "The last setup ended with: $(cut -d' ' -f2- "$RUN/result")"
    fi
    # A setup in a terminal holds this lock. Nothing of a setup that runs is touched.
    exec 8>"$RUN/lock"
    flock -n 8 || fail busy "Another setup is running on this server."
    rm -rf -- "$RUN/result" "$RUN/open" "$RUN/private" "$RUN/log"
    cp -- "$0" "$RUN/setup.sh"
    echo "$options" >"$RUN/options"
    (umask 077 && : >"$RUN/log")
    report waiting
    systemd-run --quiet --collect --unit="$JOB" --description='Regular Staff setup' \
      --property=Type=exec --property=KillMode=control-group \
      --property=RuntimeMaxSec="$JOB_SECONDS" --property=TimeoutStopSec="$STOP_SECONDS" \
      --property=StandardOutput="append:$RUN/log" --property=StandardError="append:$RUN/log" \
      --property=ExecStopPost="-/bin/rm -rf $RUN/open $RUN/private" \
      /bin/sh "$RUN/setup.sh" --job "$@" 8>&- 9>&-
    exec 8>&- 9>&-
    follow_job
  fi

  # The start of a job holds this lock until the job runs, so the job waits for a moment.
  exec 8>"$RUN/lock"
  if [ "$mode" = job ]; then lock_seconds=30; else lock_seconds=0; fi
  flock -w "$lock_seconds" 8 || fail busy "Another setup is running on this server."

  work=''
  pid=''
  interrupted=''
  installing=''
  # Root's own files stay in a folder that only root can change. The panels user could
  # otherwise put a link there and have root overwrite a file of its choice.
  # A terminal has its own folder, because the end of a job always deletes the job's folder.
  if [ "$mode" = job ]; then root_work="$RUN/private"; else root_work="$RUN/terminal"; fi
  rm -rf -- "$root_work"
  mkdir -m 700 "$root_work"
  cleanup() {
    trap '' HUP INT TERM
    [ -z "$pid" ] || kill "$pid" 2>/dev/null || true
    [ -z "$installing" ] || wait "$pid" 2>/dev/null || true
    # A stop can meet the installer after the home is ready. This run started without a home, and
    # it still holds the lock, so the home is its own. A refusal of the installer leaves no home.
    if [ -n "$installing" ] && [ -n "$interrupted" ] \
      && as_home systemctl --user is-active --quiet "$HOME_SERVICE"; then
      note_new_home || true
    fi
    rm -rf -- "$root_work"
    [ "$mode" = terminal ] || rm -f "$RUN/open"
    [ -z "$work" ] || rm -rf -- "$work"
    if [ "$mode" = job ] && grep -q '^regular-staff-setup done ' "$RUN/result" 2>/dev/null; then
      :
    elif [ -n "$interrupted" ] && [ "$mode" = job ]; then
      leave_result refused stopped "The setup on the server was stopped before it finished."
    elif [ "$mode" = job ] && [ ! -f "$RUN/result" ]; then
      # The first refusal is the specific one. Later ones only say that an inner step refused.
      reason=$(sed -n 's/^.* setup refused: //p' "$RUN/log" | head -n 1)
      leave_result refused stopped "${reason:-$(tail -n 1 "$RUN/log")}"
    fi
  }
  trap cleanup EXIT
  # The shell acts on a signal after the command that runs, so the installer first comes to its end.
  trap 'interrupted=1; exit 130' HUP INT TERM

  # Says "free", "ours" or "taken" for port 443, which the home needs. Funnel would open the
  # home to the internet, so it counts as taken.
  serve_use() {
    tailscale serve status --json >"$root_work/serve" || return
    "$python" -c '
import json, sys
config = json.load(open(sys.argv[1])) or {}
ours = {"/": {"Proxy": "http://127.0.0.1:" + sys.argv[2]}}
for part in [config, *(config.get("Foreground") or {}).values()]:
    tcp = (part.get("TCP") or {}).get("443")
    sites = [site for name, site in (part.get("Web") or {}).items() if name.endswith(":443")]
    funnel = [on for name, on in (part.get("AllowFunnel") or {}).items() if name.endswith(":443") and on]
    if tcp not in (None, {"HTTPS": True}) or funnel or any(site.get("Handlers") != ours for site in sites):
        print("taken")
        sys.exit()
print("ours" if any(name.endswith(":443") for name in config.get("Web") or {}) else "free")
' "$root_work/serve" "$HOME_PORT"
  }

  # The note says which home this setup made, and which settings it left there. Only a note that
  # fits the home exactly lets a run change it. The birth time tells a new folder from an old one.
  home_identity() {
    TZ=UTC stat -c '%i %w' "$home_root"
  }
  settings_hash() {
    sha256sum <"$home_root/data/config.yaml" | cut -d' ' -f1
  }
  # Usage: write_note HOME SETTINGS...  HOME is "none" before the install.
  write_note() {
    (
      umask 077
      echo "user=$HOME_USER"
      echo "folder=$home_root"
      echo "home=$1"
      shift
      for hash in "$@"; do echo "settings=$hash"; done
    ) >"$root_work/note"
    mkdir -p -m 700 "$NOTE_FOLDER"
    (umask 077 && cp "$root_work/note" "$NOTE.new" && sync "$NOTE.new" \
      && mv "$NOTE.new" "$NOTE" && sync "$NOTE_FOLDER")
  }
  note_new_home() {
    write_note "$(home_identity)" "$(settings_hash)"
  }
  # The installer takes its mark away just before the home can start, and a power loss can follow
  # at once. So the note gets the name of the home while the mark is still there.
  note_marked_home() {
    noted=''
    while kill -0 $$ 2>/dev/null; do
      if [ -f "$home_root/$mark" ] && [ -s "$home_root/data/config.yaml" ] \
        && found="$(home_identity) $(settings_hash)" && [ "$found" != "$noted" ]; then
        if note_new_home; then noted=$found; fi
      fi
      sleep 0.2
    done
  }
  note_fits() {
    [ -d "$NOTE_FOLDER" ] && [ ! -L "$NOTE_FOLDER" ] && [ -f "$NOTE" ] && [ ! -L "$NOTE" ] || return 1
    [ "$(stat -c '%u %a' "$NOTE_FOLDER")" = '0 700' ] && [ "$(stat -c '%u %a' "$NOTE")" = '0 600' ] || return 1
    [ "$(sed -n 1p "$NOTE")" = "user=$HOME_USER" ] && [ "$(sed -n 2p "$NOTE")" = "folder=$home_root" ] || return 1
    identity=$(home_identity) && hash=$(settings_hash) || return 1
    # A file system without birth times gives "-", which says nothing.
    case "$identity" in *' -') return 1 ;; esac
    grep -qxF "home=$identity" "$NOTE" && grep -qxF "settings=$hash" "$NOTE" || return 1
    # Serve is the last step. If it already leads to the home, the home is finished.
    if command -v tailscale >/dev/null; then
      case "$(serve_use)" in free | taken) ;; *) return 1 ;; esac
    fi
  }
  # An install that broke off left its mark, or nothing yet. Its home never started. The installer
  # looks at the folder again, and refuses if an install still works or if the folder holds work.
  broken_off=''
  if broken_install "$home_root"; then
    broken_off=1
    echo "Remove what an install that broke off left."
  fi
  unfinished=''
  if [ -e "$home_root" ] && [ -z "$broken_off" ] && note_fits; then
    unfinished=1
    echo "Continue a setup that did not finish."
  fi

  # A path for each home on the server. Each home has a stall watchdog, wherever its folder is.
  homes() {
    getent passwd | cut -d: -f6 | sort -u | while read -r folder; do
      if [ -z "$folder" ] || [ "$folder" = / ]; then continue; fi
      for path in "$folder/$HOME_FOLDER" "$folder/$EARLIER_FOLDER" "$folder"/.config/systemd/user/*.stall-watchdog.service; do
        if [ -n "$unfinished$broken_off" ]; then
          case "$path" in
            "$home_root" | "$home_dir/.config/systemd/user/${HOME_SERVICE%.service}.stall-watchdog.service") continue ;;
          esac
        fi
        if [ -e "$path" ] || [ -L "$path" ]; then echo "$path"; fi
      done
    done
  }
  found=$(homes | head -n 1)
  if [ -n "$found" ]; then
    # Its address helps only a person on the same Tailscale account.
    if [ "$(tailscale_state)" = Running ]; then
      account=$(tailscale_account)
      if [ "${account%% *}" = ok ] && "$python" -c '
import json, sys
settings = json.load(open(sys.argv[1] + "/data/config.yaml"))
sys.exit(settings.get("trusted_ingress_canonical_origin") != sys.argv[2])
' "$found" "${account#ok }" 2>/dev/null; then
        report home "${account#ok }"
      fi
    fi
    fail home-exists "Regular Staff is already on this server, in $found. Nothing was changed."
  fi
  if [ ! -e "$home_root" ] || [ -n "$broken_off" ]; then
    "$python" -c '
import socket, sys
with socket.socket() as listener:
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        listener.bind(("127.0.0.1", int(sys.argv[1])))
        listener.listen()
    except OSError:
        sys.exit(1)
' "$HOME_PORT" || fail port-in-use "Another program on this server uses port $HOME_PORT, which Regular Staff needs."
    disk_folder=$home_dir
    while [ ! -d "$disk_folder" ]; do disk_folder=$(dirname "$disk_folder"); done
    disk_mib=$(df --output=avail -B1M "$disk_folder" | tail -n 1 | tr -d ' ')
    [ "$disk_mib" -ge "$MINIMUM_DISK_MIB" ] \
      || fail too-small "This server has $disk_mib MB of free disk. Regular Staff needs $MINIMUM_DISK_MIB MB."
    memory_mib=$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo)
    [ "$memory_mib" -ge "$MINIMUM_MEMORY_MIB" ] \
      || fail too-small "This server has $memory_mib MB of memory. Regular Staff needs $MINIMUM_MEMORY_MIB MB."
  fi
  require_free_serve() {
    case "$(serve_use)" in
      free | ours) ;;
      taken) fail serve-in-use "Tailscale on this server already shares something else at the address that Regular Staff needs. Nothing was replaced." ;;
      *) fail stopped "Tailscale did not say what it shares on this server." ;;
    esac
  }
  require_right_account() {
    case "$(tailscale_account)" in
      ok\ *) ;;
      tagged) fail other-account "This server is in Tailscale as a tagged device, so no person owns it." ;;
      *) fail other-account "This server is in Tailscale with another account than this Mac." ;;
    esac
  }
  if [ "$(tailscale_state)" = Running ]; then
    require_right_account
    require_free_serve
  fi

  # The first change. A home that appears without its name in the note is never changed.
  [ -n "$unfinished" ] || write_note none

  # Give the person the address in a log, once. The address must not reach the job's own log.
  show_address() {
    # Tailscale puts the address on the line after "To authenticate, visit:" or "To enable,
    # visit:"; other addresses are not for the person.
    address=$(awk '/visit:/ { seen = 1; next }
      seen && match($0, /https?:\/\/[^[:space:]]+/) { print substr($0, RSTART, RLENGTH); exit }' "$2")
    if [ -z "$address" ] || [ "$address" = "$shown_address" ]; then return; fi
    shown_address=$address
    if [ "$mode" = job ]; then
      echo "open $1 $address" >"$RUN/open.new"
      mv "$RUN/open.new" "$RUN/open"
    else
      # A person reads this mode, and the report line below is for a program.
      case "$1" in
        sign-in) echo "Open this address in your browser, to add this server to your Tailscale:" ;;
        https) echo "Open this address in your browser, to turn on HTTPS in Tailscale:" ;;
      esac
      echo "  $address"
      report open "$1" "$address"
    fi
  }
  shown_address=''
  # Run a command that can print an address the person must open, then waits for them.
  # Usage: wait_for_address KIND COMMAND...  Its limit covers all calls since waited=0.
  waited=0
  wait_for_address() {
    kind=$1; shift
    log="$root_work/$kind.log"
    "$@" >"$log" 2>&1 &
    pid=$!
    while kill -0 "$pid" 2>/dev/null; do
      show_address "$kind" "$log"
      if [ "$waited" -ge "$WAIT_SECONDS" ]; then
        kill "$pid" 2>/dev/null || true
        not_confirmed
      fi
      sleep 1
      waited=$((waited + 1))
    done
    show_address "$kind" "$log"
    if ! wait "$pid"; then
      sed 's#https\{0,1\}://[^[:space:]]*#(address)#g' "$log" >"$log.clean"
      cat "$log.clean" >&2
      pid=''
      fail stopped "Tailscale stopped: $(tail -n 1 "$log.clean")"
    fi
    pid=''
  }
  not_confirmed() {
    fail not-confirmed-in-time "Tailscale waited $WAIT_SECONDS seconds for its address to be opened."
  }

  cd /
  # Lingering keeps the home account's services up without a login.
  if ! id "$HOME_USER" >/dev/null 2>&1; then
    echo "Make the $HOME_USER user."
    useradd --create-home --home-dir "$home_dir" --shell /bin/bash "$HOME_USER"
  fi
  home_uid=$(id -u "$HOME_USER")
  home_gid=$(id -g "$HOME_USER")
  loginctl enable-linger "$HOME_USER"
  systemctl start "user@$home_uid.service"
  # setpriv becomes the command. runuser stays as a parent, and kills the installer two
  # seconds after a stop, before the installer can undo its work.
  as_home() {
    setpriv --reuid "$home_uid" --regid "$home_gid" --init-groups \
      env -i HOME="$home_dir" USER="$HOME_USER" LOGNAME="$HOME_USER" \
      PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 XDG_RUNTIME_DIR="/run/user/$home_uid" \
      DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$home_uid/bus" "$@"
  }
  # Debian 13 keeps /tmp in memory, at half the RAM, which can be too small for the install.
  work=$(as_home mktemp -d "$home_dir/.panels-setup.XXXXXX")

  # The home also works without this protection, so a failure does not stop the setup.
  if curl --disable --fail --silent --show-error --location --proto '=https' \
    --proto-redir '=https' --max-time 120 --output "$root_work/keep_running.sh" \
    "$KEEP_RUNNING_URL"; then
    sh "$root_work/keep_running.sh" --no-packages "$HOME_USER" || true
  fi

  report step installing
  if [ -e "$home_root" ] && [ -z "$broken_off" ]; then
    if grep -qs finish_setup "$home_root/app/server/installation/home_control.ts"; then
      # Earlier releases repair only their original default service. A running home
      # already has its start file, so let it find and start the remaining parts.
      action=finish_setup
      if as_home systemctl --user is-active --quiet "$HOME_SERVICE"; then action=turn_on; fi
      answer=$(printf '{"command":"%s","root":"%s","port":%s}\n' "$action" "$home_root" "$HOME_PORT" \
        | as_home "$home_root/app/node/bin/node" --disable-warning=ExperimentalWarning \
          "$home_root/app/server/installation/home_control_main.ts" | tail -n 1)
      case "$answer" in
        *'"answer":"on"'*) ;;
        *)
          reason=$(echo "$answer" | "$python" -c 'import json, sys; print(json.load(sys.stdin)["reason"])' 2>/dev/null) \
            || reason="Regular Staff in $home_root did not answer. Try again."
          fail home-not-running "$reason"
          ;;
      esac
    else
      as_home systemctl --user is-active --quiet "$HOME_SERVICE" \
        || fail home-not-running "Regular Staff in $home_root is not running. Start it, then try again."
    fi
    echo "Regular Staff is already installed in $home_root."
  else
    as_home curl --disable --fail --silent --show-error --location --proto '=https' \
      --proto-redir '=https' --max-time 120 --output "$work/regular_staff_install.py" "$INSTALLER_URL"
    # The public installer can still have the defaults of the previous release.
    set -- "$python" "$work/regular_staff_install.py" home --root "$home_root" --service "${HOME_SERVICE%.service}"
    if [ -n "$broken_off" ]; then set -- "$@" --remove-unfinished; fi
    if [ -n "$time_zone" ]; then set -- "$@" --time-zone "$time_zone"; fi
    # `timeout` passes on the end of a terminal, and the installer cannot undo its work after that.
    # Ctrl-C and a stop reach the installer itself, so this program only waits for it.
    install_program='
import signal, subprocess, sys
signal.signal(signal.SIGHUP, signal.SIG_IGN)
for number in (signal.SIGINT, signal.SIGTERM):
    signal.signal(number, lambda *_: None)
installer = subprocess.Popen(sys.argv[2:])
try:
    sys.exit(installer.wait(int(sys.argv[1])))
except subprocess.TimeoutExpired:
    installer.terminate()
try:
    installer.wait(600)
except subprocess.TimeoutExpired:
    installer.kill()
sys.exit("Regular Staff setup refused: The install did not end in time.")
'
    note_marked_home 8>&- &
    pid=$!
    installing=1
    as_home env TMPDIR="$work" "$python" -c "$install_program" "$INSTALL_SECONDS" "$@" || {
      status=$?
      # regular_staff_install.py keeps this status for GitHub's hourly limit. No home exists yet.
      [ "$status" != 75 ] \
        || fail download-limit "GitHub stopped the download, because this server's network asked too often. Try again in an hour."
      exit "$status"
    }
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    pid=''
    note_new_home
    installing=''
  fi

  # Ends when no package tool holds a lock. A new server updates itself for some minutes.
  first_updates_ended=''
  wait_for_packages() {
    if [ -z "$first_updates_ended" ] && command -v cloud-init >/dev/null; then
      timeout "$PACKAGES_SECONDS" cloud-init status --wait >/dev/null 2>&1 || true
    fi
    first_updates_ended=1
    "$python" -c '
import fcntl, sys, time
deadline = time.monotonic() + int(sys.argv[1])
def held(path):
    try:
        with open(path, "r+b") as file:
            fcntl.lockf(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except FileNotFoundError:
        return False
    except (BlockingIOError, PermissionError):
        return True
    return False
while any([held(path) for path in sys.argv[2:]]):
    if time.monotonic() > deadline:
        sys.exit(1)
    time.sleep(2)
' "$PACKAGES_SECONDS" /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock \
      /var/lib/apt/lists/lock /var/cache/apt/archives/lock
  }
  # Usage: install_packages RESULT WHAT COMMAND...  The caller checks what the command installed.
  install_packages() {
    result=$1; what=$2; shift 2
    echo "DPkg::Lock::Timeout \"$PACKAGES_SECONDS\";" >"$root_work/apt.conf"
    for attempt in 1 2; do
      wait_for_packages \
        || fail "$result" "This server is still updating itself."
      # A stop must not break a package install in the middle, so it waits for the end. After a
      # power loss in the middle, apt refuses all work until dpkg finishes what it started.
      if (
        trap '' HUP INT TERM
        export APT_CONFIG="$root_work/apt.conf" DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
        "$python" -c '
import subprocess, sys
sys.exit(subprocess.call(sys.argv[2:], timeout=int(sys.argv[1])))
' "$PACKAGES_SECONDS" sh -c 'dpkg --force-confold --configure -a || true; exec "$@"' sh "$@"
      ); then break; fi
      echo "$what failed on try $attempt."
    done
  }

  # A Ticket with a repository needs git. The home's account and its service's PATH decide,
  # not root's. A git that is there but does not run counts as missing.
  service_path=$(as_home systemctl --user show --property=Environment --value "$HOME_SERVICE" \
    | tr ' ' '\n' | sed -n 's/^PATH=//p')
  service_path=${service_path:-/usr/local/bin:/usr/bin:/bin}
  git_runs() {
    as_home env PATH="$service_path" git --version >/dev/null 2>&1
  }
  if ! git_runs; then
    echo "Install git."
    # An empty server has no package lists yet. --reinstall also repairs a git that does not run.
    # "|| exit" keeps this shell as the parent, so that the time limit never kills apt itself.
    install_packages git-not-installed "The install of git" \
      sh -c 'apt-get update --quiet; apt-get install --yes --quiet --reinstall git || exit 1'
    if ! git_runs; then
      broken_git=$(as_home env PATH="$service_path" sh -c 'command -v git' || true)
      fail git-not-installed "The packages of this server did not give a git that runs.${broken_git:+ The git in $broken_git does not run.}"
    fi
  fi

  # The machine code uses cron to start the home's services again after a forced end.
  if ! command -v crontab >/dev/null; then
    echo "Install cron."
    install_packages cron-not-installed "The install of cron" \
      sh -c 'apt-get update --quiet; apt-get install --yes --quiet --no-install-recommends cron || exit 1'
    systemctl enable --now cron || echo "cron does not run. The setup goes on without it."
  fi

  report step tailscale
  if ! command -v tailscale >/dev/null; then
    echo "Install Tailscale with Tailscale's own script."
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
      --max-time 120 --output "$root_work/tailscale.sh" https://tailscale.com/install.sh \
      || fail tailscale-not-installed "Tailscale's own install script did not download."
    [ -s "$root_work/tailscale.sh" ] && sh -n "$root_work/tailscale.sh" \
      || fail tailscale-not-installed "Tailscale's own install script did not download completely."
    install_packages tailscale-not-installed "Tailscale's own install script" \
      sh "$root_work/tailscale.sh"
    command -v tailscale >/dev/null \
      || fail tailscale-not-installed "Tailscale's own install script failed."
  fi
  # Tailscale needs a moment after its start to know whether it is signed in.
  waited=0
  while :; do
    state_before=$(tailscale_state)
    case "$state_before" in '' | NoState | Starting) ;; *) break ;; esac
    [ "$waited" -lt 30 ] || break
    sleep 1
    waited=$((waited + 1))
  done
  if [ "$state_before" != Running ]; then
    set -- tailscale up --timeout "$((WAIT_SECONDS + 60))s"
    if [ -n "$login_server" ]; then set -- "$@" --login-server "$login_server"; fi
    waited=0
    wait_for_address sign-in "$@"
    rm -f "$RUN/open"
    [ "$(tailscale_state)" = Running ] || fail stopped "Tailscale is not running after sign-in."
    case "$(tailscale_account)" in
      ok\ *) ;;
      *)
        # Undo only this run's own sign-in, so that the next try can sign in again. A server
        # that was already signed in stays signed in.
        case "$state_before" in
          NeedsLogin) timeout 60 tailscale logout || true ;;
          Stopped) timeout 60 tailscale down || true ;;
        esac
        fail other-account "The Tailscale sign-in used another account than this Mac, or a tagged device."
        ;;
    esac
  fi
  require_right_account
  require_free_serve
  # The status arrives on stdin, so root writes nothing into the service user's folders.
  settings_program=$(cat <<'EOF'
import hashlib, json, os, sys
action, settings_path = sys.argv[1:]
status = json.load(sys.stdin)
me = status["Self"]
login = status["User"][str(me["UserID"])]["LoginName"]
origin = "https://" + me["DNSName"].rstrip(".")
with open(settings_path) as file:
    settings = json.load(file)
settings.update(
    trusted_ingress_provider="tailscale",
    trusted_ingress_allowed_login=login,
    trusted_ingress_canonical_origin=origin,
)
text = json.dumps(settings) + "\n"
if action == "write":
    with open(settings_path + ".new", "w") as file:
        file.write(text)
    os.chmod(settings_path + ".new", 0o600)
    os.replace(settings_path + ".new", settings_path)
print(login)
print(origin)
print(hashlib.sha256(text.encode()).hexdigest())
EOF
)
  tailscale status --json >"$root_work/status"
  as_home "$python" -c "$settings_program" plan "$home_root/data/config.yaml" \
    <"$root_work/status" >"$root_work/identity"
  # The note names the new settings before they exist, so a stop in between leaves no doubt.
  write_note "$(home_identity)" "$(settings_hash)" "$(sed -n 3p "$root_work/identity")"
  as_home "$python" -c "$settings_program" write "$home_root/data/config.yaml" \
    <"$root_work/status" >"$root_work/identity"
  owner_login=$(sed -n 1p "$root_work/identity")
  origin=$(sed -n 2p "$root_work/identity")
  echo "The owner is $owner_login. The address is $origin."
  as_home systemctl --user restart "$HOME_SERVICE"
  # The owner-only route must refuse a loopback caller once the settings apply. The owner's empty
  # request also gets HTTP 400, so only the name of the error tells the two apart.
  waited=0
  while :; do
    answer=$(curl --silent --max-time 10 --header 'Content-Type: application/json' --data '{}' \
      "http://127.0.0.1:$HOME_PORT/api/machines/join-command" || true)
    [ -z "$answer" ] || break
    [ "$waited" -lt 300 ] || fail stopped "The home did not answer on port $HOME_PORT after its restart."
    sleep 2
    waited=$((waited + 2))
  done
  case "$answer" in
    *'"code":"agent_forbidden"'*) ;;
    *) fail stopped "The home still treats loopback callers as the owner. Serve stays off." ;;
  esac

  report step serve
  # Tailscale can print the address that turns HTTPS on, and end without turning Serve on.
  waited=0
  while [ "$(serve_use)" != ours ]; do
    wait_for_address https tailscale serve --bg "http://127.0.0.1:$HOME_PORT"
    [ "$(serve_use)" != ours ] || break
    [ "$waited" -lt "$WAIT_SECONDS" ] || not_confirmed
    sleep 5
    waited=$((waited + 5))
  done
  rm -f "$RUN/open"
  if [ "$mode" = job ]; then leave_result done "$origin"; else report done "$origin"; fi
  rm -f "$NOTE"
}

main "$@"
