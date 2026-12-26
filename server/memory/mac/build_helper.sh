#!/usr/bin/env bash
# Builds GBrain Helper from an unchanged checkout of GBrain and signs it. It installs nothing.
#   build_helper.sh GBRAIN_CHECKOUT OUTPUT_FOLDER SIGNING_IDENTITY
# The bundle is the one that GBrain's own apple/helper/scripts/install.sh makes. That script also
# installs the app, starts it and makes a new identity on each Mac.
set -euo pipefail

source="$1/apple/helper"
app="$2/GBrain Helper.app"
identity="$3"
id=io.gbrain.apple-helper
program=gbrain-apple-helper
reader="$app/Contents/Helpers/gbrain-attachment-reader"

build=(swift build -c release --package-path "$source" --scratch-path "$2/build")
"${build[@]}"
built="$("${build[@]}" --show-bin-path)/$program"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Helpers" "$app/Contents/Library/LaunchAgents"
cp "$built" "$app/Contents/MacOS/$program"
cp "$built" "$reader"
cp "$source/Bundle/Info.plist" "$app/Contents/Info.plist"
cp "$source/Bundle/$id.plist" "$app/Contents/Library/LaunchAgents/$id.plist"

sign=(codesign --force --options runtime --timestamp --sign "$identity")
# The copy that reads attachments has its own name and none of the rights of the app.
"${sign[@]}" --identifier "$id.attachment-reader" "$reader"
"${sign[@]}" --entitlements "$source/Bundle/$program.entitlements" "$app"
codesign --verify --deep --strict --verbose=2 "$app"
