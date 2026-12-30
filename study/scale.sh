#!/bin/bash
# Keep framework binaries, build flags and the browser constant for each trial.
set -euo pipefail
out=$(realpath ../build-cache)
rev=c42d8df28
export PHONE_BUILD="$out/scale49"
mkdir -p "$PHONE_BUILD"
git archive "$rev" study/browser study/files | tar -xf - -C "$PHONE_BUILD"
export PHONE_FILES="$PHONE_BUILD/study/files"
export PHONE_SUPPORT="$PHONE_BUILD/study/browser"
# The current lowering pass needs its number formatter even in the old fixture.
sed -n '/^enum PreviewNumber {/,/^}/p' study/browser/Sources/Regular/Usage.swift >> "$PHONE_SUPPORT/Sources/Regular/Usage.swift"
for name in build dev probe; do
    if [[ ! -e "$PHONE_BUILD/$name" ]]; then ln -s "$out/browser/$name" "$PHONE_BUILD/$name"; fi
done
python3 study/cost.py
