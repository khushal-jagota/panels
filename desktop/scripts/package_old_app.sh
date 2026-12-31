#!/bin/bash
# Build the last package under the old app ID. It holds the complete new app.
# Usage: package_old_app.sh NEW_APP SIGNING_IDENTITY OUTPUT_FOLDER
set -euo pipefail
new_app=$1 identity=$2 output=$3
here=$(cd "$(dirname "$0")" && pwd)
name=$(defaults read "$new_app/Contents/Info.plist" CFBundleName)
version=$(defaults read "$new_app/Contents/Info.plist" CFBundleShortVersionString)
# Installed apps look for these names. Do not change them.
app="$output/Panels.app" id=com.khushaljagota.panels.desktop
mkdir -p "$app/Contents/"{MacOS,Helpers,Frameworks,Resources}
ditto "$new_app" "$app/Contents/Helpers/$name.app"
# The installer of macOS starts itself again from this path, and then it opens the app.
for part in Squirrel ReactiveObjC Mantle; do
  ditto "$new_app/Contents/Frameworks/$part.framework" "$app/Contents/Frameworks/$part.framework"
done
cp "$new_app/Contents/Resources/icon.icns" "$app/Contents/Resources/"
xcrun clang -arch arm64 -mmacosx-version-min=12.0 -fobjc-arc -Wno-deprecated-declarations \
  -framework AppKit -framework CoreServices -framework Security -framework AVFoundation -framework UserNotifications \
  "$here/../mac/old_app.m" -o "$app/Contents/MacOS/Panels"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>$id</string>
  <key>CFBundleExecutable</key><string>Panels</string>
  <key>CFBundleName</key><string>$name</string>
  <key>CFBundleDisplayName</key><string>$name</string>
  <key>CFBundleIconFile</key><string>icon.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
  <key>PanelsResumesMachineUpdates</key><true/>
</dict></plist>
PLIST
codesign --force --options runtime --timestamp --sign "$identity" "$app"
codesign --verify --deep --strict --verbose=2 "$app"
