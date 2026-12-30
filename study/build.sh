#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
out=${PHONE_BUILD:-$root/../build-cache/browser}
framework="$root/.study-tools/swiftuiweb"
export SWIFTUIWEB_PACKAGE_ROOT="$out/consumer"
export SWIFTUIWEB_BUILD_ROOT="$out/build"
export SWIFTUIWEB_DEV_CACHE="$out/dev"
export SWIFTUIWEB_MODULE_ALIASES=1
export SWIFTUIWEB_PRODUCT=Regular SWIFTUIWEB_DEV_PROFILE=fast CONFIGURATION=debug BUILD_ONLY=1
export SWIFTUIWEB_SWIFT="$(command -v swift)"
export SWIFTUIWEB_EXTRA_BUILD_FLAGS="-j 2 --swift-sdks-path $CACHE/sdks"
export SWIFTUIWEB_LOWERING_TOOL="$root/study/lower.py"
export SWIFTUIWEB_TOOLCHAIN_RESOLVED=1 WASM_SDK=swift-6.4.3-RELEASE_wasm
export SWIFTUIWEB_SKIP_TOOLCHAIN_REPORT=1
# Check exactly the snapshot we just linked, even if a new save arrived meanwhile.
if [[ ${1:-} == quick-check ]]; then exec bash study/quick.sh "$out" "$1"; fi
mkdir -p "$SWIFTUIWEB_PACKAGE_ROOT"
rm -rf "$SWIFTUIWEB_PACKAGE_ROOT/Sources"
cp -R "${PHONE_SUPPORT:-study/browser}"/. "$SWIFTUIWEB_PACKAGE_ROOT/"
# Use the same portable C dependency for SwiftPM and incremental builds.
digest="$root/.study-tools/sha-2"
[[ $(git -C "$digest" rev-parse HEAD) == 565f65009bdd98267361b17d50cddd7c9beb3e6c ]]
git -C "$digest" diff --quiet HEAD -- sha-256.c sha-256.h
mkdir -p "$SWIFTUIWEB_PACKAGE_ROOT/Sources/CPreviewDigest/include"
cp "$digest/sha-256.h" "$SWIFTUIWEB_PACKAGE_ROOT/Sources/CPreviewDigest/include/"
cp "$digest/sha-256.c" "$SWIFTUIWEB_PACKAGE_ROOT/Sources/CPreviewDigest/"
python3 -B study/markers.py "$SWIFTUIWEB_PACKAGE_ROOT/Sources/Regular"
app="${PHONE_APP:-$root}"
python3 -B study/page_resources.py "$app" "$SWIFTUIWEB_PACKAGE_ROOT/Sources/Regular/PreviewBundle.swift"
if [[ -n "${PHONE_TARGET:-}" ]]; then
    while IFS= read -r path; do
        src="$app/$path"
        if [[ -n "${PHONE_EDITS:-}" && -f "$PHONE_EDITS/${src##*/}" ]]; then src=$PHONE_EDITS/${src##*/}; fi
        cp "$src" "$SWIFTUIWEB_PACKAGE_ROOT/Sources/Regular/"
    done < "$PHONE_TARGET"
else
cp "$app"/ios/LiveActivity/*.swift "$SWIFTUIWEB_PACKAGE_ROOT/Sources/Regular/"
cd "$app"/ios/Panels/Features
for src in $(cat "${PHONE_FILES:-$root/study/files}"); do
    if [[ -n "${PHONE_EDITS:-}" && -f "$PHONE_EDITS/${src##*/}" ]]; then src=$PHONE_EDITS/${src##*/}; fi
    cp "$src" "$SWIFTUIWEB_PACKAGE_ROOT/Sources/Regular/"
done
fi
cd "$root"
if [[ ${1:-} == quick* ]]; then exec bash study/quick.sh "$out" "$1"; fi
exec bash "$framework/Tools/run-browser-embedded.sh" Regular
