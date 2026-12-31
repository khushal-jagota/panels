#!/bin/sh
# The old name of regular_staff_server_setup.sh. Old guides still name this file, so it starts the new one.
set -eu

main() {
  file=$(mktemp)
  trap 'rm -f "$file"' EXIT
  curl --proto '=https' -fsSL https://raw.githubusercontent.com/regularstaff/regular-staff/main/scripts/regular_staff_server_setup.sh -o "$file"
  status=0
  sh "$file" "$@" || status=$?
  exit "$status"
}

main "$@"
