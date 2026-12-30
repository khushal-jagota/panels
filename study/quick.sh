#!/bin/bash
set -euo pipefail
out=$1
tree=$out/quick
dev=$out/dev/full-swift
products=$dev/scratch/out/Products/Debug-webassembly-wasm32
sdk="$CACHE/sdks/swift-6.4.3-RELEASE_wasm.artifactbundle/swift-6.4.3-RELEASE_wasm/wasm32-unknown-wasip1"
res="$sdk/swift.xctoolchain/usr/lib/swift_static"
if [[ "$2" != quick-check && "$2" != quick-candidates ]]; then
    lower=(study/lower.py)
    if [[ "$2" == quick-link || "$2" == quick-prepare ]]; then lower=(python3 -B study/changed.py); fi
    "${lower[@]}" --apply --development-exports --root "$out/consumer" --product Regular --lower-codable --workspace "$tree" --report "$out/quick.json" --cache "$out/quick-cache" --full-swift > "$out/quick.log"
fi
digest=$out/consumer/Sources/CPreviewDigest
mkdir -p "$out/cdigest"
printf 'module CPreviewDigest { umbrella "%s/include" export * }\n' "$digest" > "$out/cdigest/module.modulemap.next"
if ! cmp -s "$out/cdigest/module.modulemap.next" "$out/cdigest/module.modulemap"; then
    mv "$out/cdigest/module.modulemap.next" "$out/cdigest/module.modulemap"
fi
for source in sha-256 Inflate inflate inffast inftrees zutil adler32 crc32; do
if [[ $2 == quick-link && ( ! -s "$out/cdigest/$source.o" || $digest/$source.c -nt "$out/cdigest/$source.o" ) ]]; then
    clang --target=wasm32-unknown-wasip1 --sysroot="$sdk/WASI.sdk" -O2 -I"$digest/include" -c "$digest/$source.c" -o "$out/cdigest/$source.o"
fi
done
flags=(-I "$out/cdigest" -target wasm32-unknown-wasip1 -sdk "$sdk/WASI.sdk" -resource-dir "$res" -Xcc -resource-dir -Xcc "$res/clang" -module-cache-path "$out/probe/modules" -swift-version 5 -enable-bare-slash-regex -parse-as-library -module-name Regular -DSWIFT_PACKAGE -DDEBUG -Xfrontend -disable-dynamic-actor-isolation -Xfrontend -disable-actor-data-race-checks -Xcc "-fmodule-map-file=$dev/scratch/out/Intermediates.noindex/GeneratedModuleMaps-webassembly-wasm32/CSwiftUIWebBrowserIO.modulemap" -I "$products" -module-alias UserNotifications=SwiftUIWebUserNotifications -module-alias AVKit=SwiftUIWebAVKit -module-alias Charts=SwiftUIWebCharts -module-alias SwiftUI=SwiftUIWeb -module-alias Foundation=WebFoundation -module-alias UniformTypeIdentifiers=SwiftUIWebUniformTypeIdentifiers -diagnostic-style llvm -Xfrontend -solver-expression-time-threshold=2000)
if [[ "$2" == quick-candidates ]]; then
    src=()
    while IFS= read -r name; do
        if [[ "$name" == +* ]]; then src+=(-primary-file); name=${name:1}; fi
        src+=("$tree/Sources/Regular/$name")
    done < "$out/check-inputs"
    if [[ -n "${PHONE_DECLARATIONS:-}" ]]; then src+=(-experimental-skip-all-function-bodies); fi
    exec swiftc -frontend -typecheck "${flags[@]//-Xfrontend/-disable-llvm-verify}" "${src[@]}"
fi
if [[ "$2" == quick-discover || "$2" == quick-prepare ]]; then exit 0; fi
if [[ "$2" == quick-folder ]]; then
    src=()
    for file in "$tree"/Sources/Regular/*.swift; do
        if grep -Fq "/${file##*/}" "${PHONE_PRIMARY:-$out/more/primary}"; then src+=(-primary-file); fi
        src+=("$file")
    done
    exec swiftc -frontend -typecheck "${flags[@]//-Xfrontend/-disable-llvm-verify}" -I "${PHONE_MODULES:-$out/more/modules}" "${src[@]}"
fi
if [[ "$2" == quick-link ]]; then exec python3 study/relink.py "$out" "${flags[@]}"; fi
if [[ "$2" == quick-part ]]; then
    src=()
    for file in "$tree"/Sources/Regular/*.swift; do
        case "${file##*/}" in UsageView.swift|UsageModels.swift|VPS*.swift|Update*.swift|Devices*.swift|Schedule*.swift|FormattedText*.swift|ConnectionIcons.swift|FeltAvatarView.swift|StaffView.swift|AgentProgramsSection.swift|LaunchModelSheet.swift|ModelChoiceSections.swift|Load.swift|ScreenState.swift|RingSpinner.swift|PictureViewer.swift|ArtifactImageView.swift|Picture*.swift|ArtifactMarkdown*.swift|PageChartPresentation.swift|ReviewView.swift|ReviewStyle.swift|ReviewMessageCard.swift|ConversationComposer.swift|WorkerType*.swift|SettingsView.swift|SettingsPlaces.swift|PageContracts.swift|ConversationModelSheet.swift) ;; *) src+=(-primary-file);; esac
        src+=("$file")
    done
    exec swiftc -frontend -typecheck "${flags[@]//-Xfrontend/-disable-llvm-verify}" "${src[@]}"
fi
swiftc "${flags[@]}" -typecheck -whole-module-optimization "$tree"/Sources/Regular/*.swift
