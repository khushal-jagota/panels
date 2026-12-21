#!/bin/sh
# Put a Regular Staff home on a Linux server and reach it over Tailscale.
#
# Run as root, or with sudo, on a Linux x86_64 server with systemd:
#   curl --proto '=https' -fsSL https://raw.githubusercontent.com/khushal-jagota/panels/main/scripts/panels_server_setup.sh | sudo sh
#
# It does what ops/mac-home/installation.md asks of a person: a `panels` user, the home
# install, Tailscale and its sign-in, the trusted ingress settings, and Tailscale Serve.
# A step that is already done is skipped, so the command can run again after a failure.
#
# Lines that start with "regular-staff-setup " report progress to the Mac app. A refusal is one
# line on stderr, "Regular Staff setup refused: " and a sentence that a screen can show.
#   regular-staff-setup step checking|installing|tailscale|serve
#   regular-staff-setup open sign-in|https <address>   (the person must open the address)
#   regular-staff-setup done <https origin>
#
# Options:
#   --time-zone ZONE      IANA time zone for the home. The default is the server's zone.
#   --login-server URL    A self-hosted Tailscale control server, such as Headscale.
set -eu

INSTALLER_URL='https://raw.githubusercontent.com/khushal-jagota/panels/main/scripts/panels_install.py'
HOME_USER=panels
HOME_SERVICE=com.panels.home.service
HOME_PORT=8767
WAIT_SECONDS=900

# The whole script is one function, so that the shell reads all of it before it starts.
# A command below then cannot read the rest of a piped script as its input.
main() {
  exec </dev/null
  time_zone=''
  login_server=''
  while [ $# -gt 0 ]; do
    case "$1" in
      --time-zone) time_zone="${2:?--time-zone needs a value}"; shift 2 ;;
      --login-server) login_server="${2:?--login-server needs a value}"; shift 2 ;;
      *) echo "Regular Staff setup refused: unknown option $1" >&2; exit 2 ;;
    esac
  done

  fail() {
    echo "Regular Staff setup refused: $*" >&2
    exit 1
  }
  report() {
    echo "regular-staff-setup $*"
  }

  # Check the server before anything on it changes.
  report step checking
  [ "$(uname -s)" = Linux ] && [ "$(uname -m)" = x86_64 ] \
    || fail "This server is not Linux on x86_64. Regular Staff needs Debian 13 or Ubuntu 24.04 on x86_64."
  [ -r /etc/os-release ] \
    || fail "This server does not say which Linux it runs. Regular Staff needs Debian 13 or Ubuntu 24.04."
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
      fail "This server runs $os_name${os_version:+ $os_version}. Regular Staff needs Debian 13 or Ubuntu 24.04."
      ;;
  esac
  [ "$(id -u)" = 0 ] || fail "Run this command as root, or with sudo."
  [ -d /run/systemd/system ] || fail "This server does not run systemd."
  command -v curl >/dev/null || fail "Install curl, then run this command again."
  command -v python3 >/dev/null || fail "Install python3, then run this command again."

  work=''
  # Root's own files stay in a folder that only root can change. The panels user could
  # otherwise put a link there and have root overwrite a file of its choice.
  root_work=$(mktemp -d)
  cleanup() {
    rm -rf -- "$root_work"
    [ -z "$work" ] || rm -rf -- "$work"
  }
  trap cleanup EXIT
  trap 'exit 130' INT TERM

  # A process that prints an address the person must open, then waits for them.
  # Usage: wait_for_address KIND COMMAND...  The command's output goes to the log.
  wait_for_address() {
    kind=$1; shift
    log="$root_work/$kind.log"
    "$@" >"$log" 2>&1 &
    pid=$!
    shown=''
    waited=0
    while kill -0 "$pid" 2>/dev/null; do
      if [ -z "$shown" ]; then
        # Tailscale puts the address on the line after "To authenticate, visit:" or "To enable,
        # visit:". Other addresses in its output, such as Serve's own, are not for the person.
        address=$(awk '/visit:/ { seen = 1; next }
          seen && match($0, /https?:\/\/[^[:space:]]+/) { print substr($0, RSTART, RLENGTH); exit }' "$log")
        if [ -n "$address" ]; then
          report open "$kind" "$address"
          shown=1
        fi
      fi
      if [ "$waited" -ge "$WAIT_SECONDS" ]; then
        kill "$pid" 2>/dev/null || true
        fail "Tailscale waited $WAIT_SECONDS seconds for its address to be opened. Run this command again."
      fi
      sleep 1
      waited=$((waited + 1))
    done
    if ! wait "$pid"; then
      cat "$log" >&2
      fail "Tailscale stopped: $(tail -n 1 "$log")"
    fi
  }

  # The account that runs the home. Lingering keeps its services up without a login.
  if ! id "$HOME_USER" >/dev/null 2>&1; then
    echo "Make the $HOME_USER user."
    useradd --create-home --shell /bin/bash "$HOME_USER"
  fi
  home_uid=$(id -u "$HOME_USER")
  home_dir=$(getent passwd "$HOME_USER" | cut -d: -f6)
  home_root="$home_dir/.local/share/panels-home"
  loginctl enable-linger "$HOME_USER"
  systemctl start "user@$home_uid.service"
  as_home() {
    runuser -u "$HOME_USER" -- env -i HOME="$home_dir" USER="$HOME_USER" LOGNAME="$HOME_USER" \
      PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 XDG_RUNTIME_DIR="/run/user/$home_uid" \
      DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$home_uid/bus" "$@"
  }
  # Work on disk, in the home account. Debian 13 keeps /tmp in memory, at half the RAM, and the
  # release download alone needs about 2 GB.
  work=$(as_home mktemp -d "$home_dir/.panels-setup.XXXXXX")

  # Debian 13 and Ubuntu 24.04 ship a Python that the installer accepts.
  python=$(command -v python3)

  report step installing
  if [ -e "$home_root" ]; then
    as_home systemctl --user is-active --quiet "$HOME_SERVICE" \
      || fail "Regular Staff in $home_root is not running. An earlier install may not have finished. Start it, or remove that folder, then run this command again."
    echo "Regular Staff is already installed in $home_root."
  else
    as_home curl --disable --fail --silent --show-error --location --proto '=https' \
      --proto-redir '=https' --output "$work/panels_install.py" "$INSTALLER_URL"
    if [ -n "$time_zone" ]; then
      as_home env TMPDIR="$work" "$python" "$work/panels_install.py" home --time-zone "$time_zone"
    else
      as_home env TMPDIR="$work" "$python" "$work/panels_install.py" home
    fi
  fi

  report step tailscale
  if ! command -v tailscale >/dev/null; then
    echo "Install Tailscale with Tailscale's own script."
    curl -fsSL https://tailscale.com/install.sh | sh
  fi
  tailscale_state() {
    tailscale status --json 2>/dev/null | "$python" -c 'import json, sys; print(json.load(sys.stdin).get("BackendState", ""))' || true
  }
  if [ "$(tailscale_state)" != Running ]; then
    if [ -n "$login_server" ]; then
      wait_for_address sign-in tailscale up --login-server "$login_server" --timeout "${WAIT_SECONDS}s"
    else
      wait_for_address sign-in tailscale up --timeout "${WAIT_SECONDS}s"
    fi
  fi
  [ "$(tailscale_state)" = Running ] || fail "Tailscale is not running after sign-in."
  # The login that approved this server becomes the home's owner, and the server's name is
  # its address. From now on only that Tailscale login is the owner, also on loopback.
  # The status arrives on stdin, so root writes nothing into the panels user's folders.
  settings_program=$(cat <<'EOF'
import json, os, sys
settings_path = sys.argv[1]
status = json.load(sys.stdin)
me = status["Self"]
if me.get("Tags"):
    sys.exit(
        "Regular Staff setup refused: this server joined Tailscale as a tagged device, so no "
        "person owns it. Run tailscale logout, then run this command again and sign in as the owner."
    )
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
  # The owner-only route must refuse a loopback caller once the settings apply.
  waited=0
  while :; do
    code=$(curl --silent --output /dev/null --write-out '%{http_code}' \
      --header 'Content-Type: application/json' --data '{}' \
      "http://127.0.0.1:$HOME_PORT/api/machines/join-command" || true)
    [ "$code" = 000 ] || break
    [ "$waited" -lt 300 ] || fail "The home did not answer on port $HOME_PORT after its restart."
    sleep 2
    waited=$((waited + 2))
  done
  [ "$code" = 403 ] || fail "The home still treats loopback callers as the owner (HTTP $code). Serve stays off."

  report step serve
  wait_for_address https tailscale serve --bg "http://127.0.0.1:$HOME_PORT"
  report done "$origin"
}

main "$@"
