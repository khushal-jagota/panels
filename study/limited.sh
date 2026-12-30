#!/bin/bash
# Keep the service names separate from the app and the preview server.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${TMPDIR:?use a private temporary directory}"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
exec systemd-run --user --unit="swift-preview-study-$$" --collect --wait --pipe \
  -p MemoryMax=6G --working-directory="$PWD" --setenv=TMPDIR="$TMPDIR" \
  --setenv=PATH="$PATH" nice -n 15 bash -c '. study/host.sh; exec "$@"' preview "$@"
