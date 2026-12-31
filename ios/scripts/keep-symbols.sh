#!/bin/bash
# Keep the symbols of a release archive on this Mac, so that crash reports from an iPhone can be read.
# Usage: keep-symbols.sh <RegularStaff.xcarchive>
set -euo pipefail
archive=${1:?Usage: keep-symbols.sh <RegularStaff.xcarchive>}
store=${REGULAR_STAFF_SYMBOLS_DIR:-$HOME/Library/Developer/RegularStaff/iphone-symbols}

value() { plutil -extract "ApplicationProperties.$1" raw "$archive/Info.plist"; }
name="$(value CFBundleShortVersionString)-$(value CFBundleVersion)"
uuids() { xcrun dwarfdump --uuid "$@" | awk '{ print $2 }' | sort; }

kept=$(uuids "$archive"/dSYMs/*.dSYM)
for bundle in "$archive"/Products/Applications/*.app "$archive"/Products/Applications/*.app/PlugIns/*.appex; do
  [ -d "$bundle" ] || continue
  program="$bundle/$(plutil -extract CFBundleExecutable raw "$bundle/Info.plist")"
  for uuid in $(uuids "$program"); do
    grep -qx "$uuid" <<<"$kept" || { echo "No symbols for $(basename "$bundle") ($uuid)" >&2; exit 1; }
  done
done

mkdir -p "$store"
chmod 700 "$store"
if [ -e "$store/$name" ]; then
  [ "$(uuids "$store/$name"/*.dSYM)" = "$kept" ] || { echo "Other symbols are already kept for $name" >&2; exit 1; }
  echo "Already kept: $store/$name"
  exit
fi
partial=$(mktemp -d "$store/.partial.XXXXXX")
trap 'rm -rf "$partial"' EXIT
cp -R "$archive"/dSYMs/*.dSYM "$partial/"
mv "$partial" "$store/$name"
# A TestFlight build stops after 90 days.
find "$store" -mindepth 1 -maxdepth 1 -type d -name '*-*' -mtime +90 -exec rm -rf {} +
echo "Kept: $store/$name"
