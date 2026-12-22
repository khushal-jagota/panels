#!/bin/bash
# Usage: ios/scripts/with-simulator.sh <simulator UDID> <command> [args...]
# Start the simulator, run the command, and shut the simulator down, also after a failure,
# Ctrl-C or a stop signal. A simulator that is already booted belongs to somebody else: use
# it and leave it booted. The exit code is that of the command.
set -euo pipefail
[ $# -ge 2 ] || { echo "Usage: $0 <simulator UDID> <command> [args...]" >&2; exit 64; }
device=$1
shift
devices=$(xcrun simctl list devices)
if grep -qF "($device) (Booted)" <<<"$devices"; then exec "$@"; fi

# A second Ctrl-C must not stop the shutdown.
trap 'trap "" HUP INT TERM; xcrun simctl shutdown "$device"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
xcrun simctl boot "$device"
xcrun simctl bootstatus "$device" >/dev/null
"$@"
