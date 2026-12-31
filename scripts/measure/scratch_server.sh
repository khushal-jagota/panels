#!/bin/bash
# Scratch server for measuring: a copy of the live database, served by the code of a checkout, on a private port.
# Live is only read (SQLite online backup). Nothing here writes to live or touches its port.
# The server and the schema step run under `env -i` with an allowlist, so no variable of the calling shell
# (REGULAR_STAFF_APP_ROOT, REGULAR_STAFF_SERVER_URL, REGULAR_STAFF_EXECUTOR_*, REGULAR_STAFF_LAUNCH_TOKEN, ...) can reach them, now or later.
# After the copy, the checkout's schema steps run on the copy, so a branch with newer steps starts on live data.
#   scratch_server.sh start ROOT PORT [CHECKOUT]   ROOT must not exist. CHECKOUT defaults to this repository. Needs `npm ci` in CHECKOUT/server.
#   scratch_server.sh stop ROOT                    Stops the exact PID that start recorded in ROOT/server.pid.
# Then: REGULAR_STAFF_URL=http://127.0.0.1:PORT node probe.cjs ...
set -eu
here=$(cd "$(dirname "$0")" && pwd)
cmd=${1:?start|stop}; R=${2:?ROOT}
case "$cmd" in
start)
  PORT=${3:?PORT}; CK=$(cd "${4:-$here/../..}" && pwd)
  [ "$PORT" != 8767 ] || { echo "never the live port" >&2; exit 2; }
  [ -z "$(ss -ltnH "sport = :$PORT")" ] || { echo "port $PORT is already in use" >&2; exit 2; }
  [ ! -e "$R" ] || { echo "$R exists" >&2; exit 2; }
  mkdir -p "$R"; R=$(cd "$R" && pwd)
  env -i PATH="$PATH" python3 -I "$here/../release-prep/copy_and_sanitize.py" "$R" "$R/copy-evidence.json" >/dev/null
  mkdir -p "$R/home/.codex" "$R/home/.claude" "$R/home/.gemini" "$R/scratch" "$R/workspace" "$R/s" "$R/tmp" "$R/data/logs" "$R/data/files"
  printf 'port: %s\ntick_seconds: 60\ndispatch_enabled: false\nnotifications_enabled: false\nboundary_hour: 5\n' "$PORT" > "$R/config.yaml"
  cd "$CK/server"
  env -i PATH="$PATH" HOME="$R/home" TMPDIR="$R/tmp" node environments/updates/schema_step_main.ts "$R/data/planner.db" backup >"$R/schema-steps.json" \
    || { echo "schema steps failed on the copy; see $R/schema-steps.json" >&2; exit 1; }
  env -i PATH="$PATH" \
  HOME="$R/home" TMPDIR="$R/tmp" CODEX_HOME="$R/home/.codex" CLAUDE_CONFIG_DIR="$R/home/.claude" GEMINI_HOME="$R/home/.gemini" \
  REGULAR_STAFF_CONFIG_PATH="$R/config.yaml" REGULAR_STAFF_DB_PATH="$R/data/planner.db" REGULAR_STAFF_PORT="$PORT" \
  REGULAR_STAFF_DISPATCH_ENABLED=false REGULAR_STAFF_NOTIFICATIONS_ENABLED=false \
  REGULAR_STAFF_LOGS_DIR="$R/data/logs" REGULAR_STAFF_BACKUP_DIR="$R/data/backups" \
  REGULAR_STAFF_DISPATCHER_LOCK_PATH="$R/data/dispatcher.lock" \
  REGULAR_STAFF_SERVER_CONTROL_SOCKET="$R/s/c.sock" REGULAR_STAFF_SERVER_LIFECYCLE_LEASE_PATH="$R/s/lease.lock" \
  REGULAR_STAFF_WORKSPACE_ROOT="$R/workspace" REGULAR_STAFF_TICKET_SCRATCH_ROOT="$R/scratch" REGULAR_STAFF_TICKET_SCRATCH_DATABASE="$R/data/planner.db" \
  REGULAR_STAFF_CREDENTIAL_KEY_PATH="$R/data/credential-secrets/key" \
  setsid node main.ts >"$R/server.log" 2>&1 </dev/null &
  echo $! > "$R/server.pid"
  for _ in $(seq 60); do curl -fsS "http://127.0.0.1:$PORT/api/meta" >/dev/null 2>&1 && { echo "up pid $(cat "$R/server.pid") http://127.0.0.1:$PORT"; exit 0; }; sleep 1; done
  echo "server did not answer; see $R/server.log" >&2; exit 1 ;;
stop)
  pid=$(cat "$R/server.pid"); kill "$pid"; echo "stopped $pid" ;;
esac
