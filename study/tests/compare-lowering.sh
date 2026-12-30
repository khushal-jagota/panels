#!/bin/bash
# Run with study/limited.sh on a checked, warm workspace.
set -eu
out=$(realpath ../build-cache/browser)
probe=$(mktemp -d "$(realpath ../build-cache)/delta-test.XXXXXX")
mkdir -p "$probe"
cp -RT "$out/consumer" "$probe/input"
cp -RT "$out/quick-cache" "$probe/cache"
export SWIFTUIWEB_MODULE_ALIASES=1
args=(--apply --development-exports --root "$probe/input" --product Regular --lower-codable --workspace "$probe/out" --report "$probe/quick.json" --cache "$probe/cache" --full-swift)
run() {
 time python3 -B study/changed.py "${args[@]}" >"$probe/run.log"
 tail -1 "$probe/run.log"
}
verify() {
 study/lower.py "${args[@]/$probe\/out/$probe/full}" >"$probe/check.log"
 diff -qr "$probe/full/Sources" "$probe/out/Sources"
}
run
diff -qr "$out/quick/Sources" "$probe/out/Sources"
sed -i 's/"Appearance"/"Preferences"/' "$probe/input/Sources/Regular/SettingsPlaces.swift"
run
verify
sed -i 's/var titleColor = RegularStaffTheme.text/var titleColor = RegularStaffTheme.accent/' "$probe/input/Sources/Regular/SettingsRows.swift"
run
verify
sed -i 's/@State private var showingServer/@State private var counter = 0\n    @State private var showingServer/' "$probe/input/Sources/Regular/SettingsPlaces.swift"
run
verify
echo '@Observable final class NewModel {}' >> "$probe/input/Sources/Regular/SettingsPlaces.swift"
run
verify
echo OK
