#!/bin/sh
# Put a Regular Staff home on a Linux server and reach it over Tailscale.
#
# Run as root, or with sudo, on a Linux x86_64 server with systemd:
#   curl --proto '=https' -fsSL https://raw.githubusercontent.com/khushal-jagota/panels/main/scripts/panels_server_setup.sh | sudo sh
#
# It does what ops/mac-home/installation.md asks of a person: a `panels` user, the home
# install, Tailscale and its sign-in, the trusted ingress settings, and Tailscale Serve.
# It looks at the server first, and changes nothing if a home or something in its way is there.
# A setup that did not finish leaves a note, and the next run continues from it.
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

INSTALLER_URL='https://raw.githubusercontent.com/khushal-jagota/panels/main/scripts/panels_install.py'
HOME_USER=panels
HOME_SERVICE=com.panels.home.service
HOME_PORT=8767
JOB=regular-staff-setup.service
RUN=/run/regular-staff-setup
NOTE_FOLDER=/var/lib/regular-staff-setup
NOTE="$NOTE_FOLDER/unfinished"
MINIMUM_DISK_MIB=9216
MINIMUM_MEMORY_MIB=1700
WAIT_SECONDS=900
INSTALL_SECONDS=1800
PACKAGES_SECONDS=900
STOP_SECONDS=1200
JOB_SECONDS=7200

# The whole script is one function, so that the shell reads all of it before it starts.
# A command below then cannot read the rest of a piped script as its input.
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
    || fail unsupported "This server is not Linux on x86_64. Regular Staff needs Debian 13 or Ubuntu 24.04 on x86_64."
  [ -r /etc/os-release ] \
    || fail unsupported "This server does not say which Linux it runs. Regular Staff needs Debian 13 or Ubuntu 24.04."
  # Keep this list in step with the platforms of the release's runtime contract.
  os_id=$(. /etc/os-release && echo "${ID:-}")
  os_version=$(. /etc/os-release && echo "${VERSION_ID:-}")
  case "$os_id $os_version" in
    'debian 13' | 'ubuntu 24.04') ;;
    *)
      case "$os_id" in
        debian) os_name=Debian ;;
        ubuntu) os_name=Ubuntu ;;
        *) os_name=$(. /etc/os-release && echo "${NAME:-an unknown Linux}") ;;
      esac
      fail unsupported "This server runs $os_name${os_version:+ $os_version}. Regular Staff needs Debian 13 or Ubuntu 24.04."
      ;;
  esac
  [ "$(id -u)" = 0 ] || fail not-an-administrator "Run this command as root, or with sudo."
  [ -d /run/systemd/system ] || fail unsupported "This server does not run systemd."
  command -v curl >/dev/null || fail unsupported "Install curl, then run this command again."
  command -v python3 >/dev/null || fail unsupported "Install python3, then run this command again."
  # Debian 13 and Ubuntu 24.04 ship a Python that the installer accepts.
  python=$(command -v python3)

  home_dir=$(getent passwd "$HOME_USER" | cut -d: -f6)
  home_dir=${home_dir:-/home/$HOME_USER}
  home_root="$home_dir/.local/share/panels-home"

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
      /bin/sh "$RUN/setup.sh" --job "$@" 9>&-
    exec 9>&-
    follow_job
  fi

  exec 8>"$RUN/lock"
  flock -n 8 || fail busy "Another setup is running on this server."

  work=''
  interrupted=''
  # Root's own files stay in a folder that only root can change. The panels user could
  # otherwise put a link there and have root overwrite a file of its choice.
  root_work="$RUN/private"
  rm -rf -- "$root_work"
  mkdir -m 700 "$root_work"
  cleanup() {
    rm -rf -- "$root_work" "$RUN/open"
    [ -z "$work" ] || rm -rf -- "$work"
    if [ -n "$interrupted" ] && [ "$mode" = job ]; then
      leave_result refused stopped "The setup on the server was stopped before it finished."
    elif [ "$mode" = job ] && [ ! -f "$RUN/result" ]; then
      # The first refusal is the specific one. Later ones only say that an inner step refused.
      reason=$(sed -n 's/^.* setup refused: //p' "$RUN/log" | head -n 1)
      leave_result refused stopped "${reason:-$(tail -n 1 "$RUN/log")}"
    fi
  }
  trap cleanup EXIT
  trap 'interrupted=1; exit 130' INT TERM

  # Only this exact note, from root, lets a run change a home that exists.
  note_text="user=$HOME_USER
folder=$home_root"
  unfinished=''
  if [ -d "$NOTE_FOLDER" ] && [ ! -L "$NOTE_FOLDER" ] && [ -f "$NOTE" ] && [ ! -L "$NOTE" ] \
    && [ "$(stat -c '%u %a' "$NOTE_FOLDER")" = '0 700' ] && [ "$(stat -c '%u %a' "$NOTE")" = '0 600' ] \
    && [ "$(cat "$NOTE")" = "$note_text" ]; then
    unfinished=1
    echo "Continue a setup that did not finish."
  fi

  # A path for each home on the server. Each home has a stall watchdog, wherever its folder is.
  homes() {
    getent passwd | cut -d: -f1,6 | while IFS=: read -r account folder; do
      if [ -z "$folder" ] || [ "$folder" = / ]; then continue; fi
      if [ -n "$unfinished" ] && [ "$account" = "$HOME_USER" ]; then continue; fi
      for path in "$folder/.local/share/panels-home" "$folder"/.config/systemd/user/*.stall-watchdog.service; do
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
  if [ ! -e "$home_root" ]; then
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

  # The first change.
  mkdir -p -m 700 "$NOTE_FOLDER"
  (umask 077 && echo "$note_text" >"$NOTE.new" && mv "$NOTE.new" "$NOTE")

  # Give the person the address in a log, once. The address must not reach the job's own log.
  show_address() {
    # Tailscale puts the address on the line after "To authenticate, visit:" or "To enable,
    # visit:". Other addresses in its output, such as Serve's own, are not for the person.
    address=$(awk '/visit:/ { seen = 1; next }
      seen && match($0, /https?:\/\/[^[:space:]]+/) { print substr($0, RSTART, RLENGTH); exit }' "$2")
    if [ -z "$address" ] || [ "$address" = "$shown_address" ]; then return; fi
    shown_address=$address
    if [ "$mode" = job ]; then
      echo "open $1 $address" >"$RUN/open.new"
      mv "$RUN/open.new" "$RUN/open"
    else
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
      fail stopped "Tailscale stopped: $(tail -n 1 "$log.clean")"
    fi
  }
  not_confirmed() {
    fail not-confirmed-in-time "Tailscale waited $WAIT_SECONDS seconds for its address to be opened. Run this command again."
  }

  cd /
  # The account that runs the home. Lingering keeps its services up without a login.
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
  # Work on disk, in the home account. Debian 13 keeps /tmp in memory, at half the RAM, and the
  # release download alone needs about 2 GB.
  work=$(as_home mktemp -d "$home_dir/.panels-setup.XXXXXX")

  report step installing
  if [ -e "$home_root" ]; then
    as_home systemctl --user is-active --quiet "$HOME_SERVICE" \
      || fail home-not-running "Regular Staff in $home_root is not running. An earlier install may not have finished. Start it, or remove that folder, then run this command again."
    echo "Regular Staff is already installed in $home_root."
  else
    as_home curl --disable --fail --silent --show-error --location --proto '=https' \
      --proto-redir '=https' --max-time 120 --output "$work/panels_install.py" "$INSTALLER_URL"
    # --foreground lets Ctrl-C in a terminal reach the installer.
    set -- timeout --foreground --kill-after=600 "$INSTALL_SECONDS" \
      "$python" "$work/panels_install.py" home
    if [ -n "$time_zone" ]; then set -- "$@" --time-zone "$time_zone"; fi
    as_home env TMPDIR="$work" "$@"
  fi

  report step tailscale
  # Ends when no package tool holds a lock. A new server updates itself for some minutes.
  wait_for_packages() {
    if command -v cloud-init >/dev/null; then
      timeout "$PACKAGES_SECONDS" cloud-init status --wait >/dev/null 2>&1 || true
    fi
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
  if ! command -v tailscale >/dev/null; then
    echo "Install Tailscale with Tailscale's own script."
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
      --max-time 120 --output "$root_work/tailscale.sh" https://tailscale.com/install.sh \
      || fail tailscale-not-installed "Tailscale's own install script did not download."
    [ -s "$root_work/tailscale.sh" ] && sh -n "$root_work/tailscale.sh" \
      || fail tailscale-not-installed "Tailscale's own install script did not download completely."
    echo "DPkg::Lock::Timeout \"$PACKAGES_SECONDS\";" >"$root_work/apt.conf"
    for attempt in 1 2; do
      wait_for_packages \
        || fail tailscale-not-installed "This server is still updating itself."
      # A stop must not break a package install in the middle, so it waits for the end.
      if (
        trap '' INT TERM
        APT_CONFIG="$root_work/apt.conf" DEBIAN_FRONTEND=noninteractive "$python" -c '
import subprocess, sys
sys.exit(subprocess.call(sys.argv[2:], timeout=int(sys.argv[1])))
' "$PACKAGES_SECONDS" sh "$root_work/tailscale.sh"
      ); then break; fi
      echo "Tailscale's own install script failed on try $attempt."
    done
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
  # The login that approved this server becomes the home's owner, and the server's name is
  # its address. From now on only that Tailscale login is the owner, also on loopback.
  # The status arrives on stdin, so root writes nothing into the panels user's folders.
  settings_program=$(cat <<'EOF'
import json, os, sys
settings_path = sys.argv[1]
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
with open(settings_path + ".new", "w") as file:
    file.write(json.dumps(settings) + "\n")
os.chmod(settings_path + ".new", 0o600)
os.replace(settings_path + ".new", settings_path)
print(login)
print(origin)
EOF
)
  tailscale status --json \
    | as_home "$python" -c "$settings_program" "$home_root/data/config.yaml" >"$root_work/identity"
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
  rm -f "$NOTE"
  if [ "$mode" = job ]; then leave_result done "$origin"; else report done "$origin"; fi
}

main "$@"
