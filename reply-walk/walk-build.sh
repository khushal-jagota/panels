#!/bin/zsh
T="${PWD:h}"; cd "$T/build-cache/walk/src"
XCODE_XCCONFIG_FILE="$T/xcode-compilation-cache.xcconfig" xcodebuild -project ios/Panels.xcodeproj -scheme PanelsReview -configuration Debug \
 -destination "platform=iOS Simulator,id=$(cat "$T/build-cache/sim-udid")" -derivedDataPath "$T/build-cache/DD-walk" CODE_SIGNING_ALLOWED=NO APNS_REGISTRATION_ENABLED=YES build-for-testing > "$T/build-cache/logs/walk-build.log" 2>&1
echo "walk-build exit=$?"; grep -E 'error:' "$T/build-cache/logs/walk-build.log" | head
