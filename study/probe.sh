#!/bin/bash
# Keep the real target separate from the isolated preview. Never link diagnostic modules.
set -euo pipefail
cd "$(dirname "$0")/.."
dest=${PHONE_BUILD:-$PWD/../build-cache/browser}
probe="$dest/probe"
products="$dest/dev/full-swift/scratch/out/Products/Debug-webassembly-wasm32"
mkdir -p "$probe"/{empty,modules}
sdk="$CACHE/sdks/swift-6.4.3-RELEASE_wasm.artifactbundle/swift-6.4.3-RELEASE_wasm/wasm32-unknown-wasip1"
res="$sdk/swift.xctoolchain/usr/lib/swift_static"
flags=(-target wasm32-unknown-wasip1 -sdk "$sdk/WASI.sdk" -resource-dir "$res" -Xcc -resource-dir -Xcc "$res/clang" -module-cache-path "$probe/modules" -swift-version 6 -parse-as-library)
find ios/Panels ios/MessageSending ios/LiveActivity -name '*.swift' | sort > "$probe/files"
grep -hE '^import ' $(cat "$probe/files") | awk '{print $2}' | sort -u > "$probe/imports"
awk '{print "import " $1}' "$probe/imports" > "$probe/Imports.swift"
check() {
    label=$1
    shift
    start=$SECONDS
    if swiftc "${flags[@]}" -module-name Panels -whole-module-optimization -typecheck -Xfrontend -experimental-skip-all-function-bodies -diagnostic-style llvm "$@" >"$probe/$label.log" 2>&1; then
        echo "$label passed"
    else
        echo "$label stopped"
    fi
    echo "$label $((SECONDS-start)) seconds, $(grep -c 'error:' "$probe/$label.log" || true) error lines"
    grep -m3 'error:' "$probe/$label.log" | cut -c1-190 || true
}
[[ -f "$probe/original.log" ]] || check original @"$probe/files"
check imports "$probe/Imports.swift"
if [[ ! -d "$products/SwiftUIWeb.swiftmodule" ]]; then exit 2; fi
flags+=(-Xcc "-fmodule-map-file=$dest/dev/full-swift/scratch/out/Intermediates.noindex/GeneratedModuleMaps-webassembly-wasm32/CSwiftUIWebBrowserIO.modulemap" -I "$products" -module-alias SwiftUI=SwiftUIWeb -module-alias Foundation=WebFoundation)
[[ -f "$probe/mapped.log" ]] || check mapped @"$probe/files"
# Empty modules let the compiler report missing names behind missing imports.
touch "$probe/Empty.swift"
rm -f "$probe/empty/UIKit.swiftmodule"
printf "%s\n" "module UIKit { module UIGestureRecognizerSubclass {} }" > "$probe/empty/module.modulemap"
while read -r name; do
    case "$name" in
      SwiftUI|Foundation|Observation|ActivityKit|UIKit|*.*) continue;;
    esac
    swiftc "${flags[@]}" -emit-module -module-name "$name" "$probe/Empty.swift" -o "$probe/empty/$name.swiftmodule"
done < "$probe/imports"
swiftc "${flags[@]}" -emit-module -module-name ActivityKit study/browser/Sources/ActivityKit/Activity.swift -o "$probe/empty/ActivityKit.swiftmodule"
check deeper -I "$probe/empty" @"$probe/files"
