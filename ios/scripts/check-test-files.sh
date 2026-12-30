#!/bin/bash
# Fail if an iPhone unit test file is in no run. Both host scripts start with this check.
set -euo pipefail
cd "$(dirname "$0")/../.."

simulator_files='
AvatarArtworkTests.swift            proves that the built app contains the artwork
ConversationThreadListTests.swift   needs a real window
KeepAwakeTests.swift                uses the iPhone recorder and sleep setting
MessageBoxTests.swift               needs a real window and the keyboard
ReviewerFaceTests.swift             uses the iPhone portrait painter
RingSpinnerTests.swift              needs a real window
ShareNoteTests.swift                needs a real window
SidebarMotionTests.swift            uses the iPhone frame clock and views
'

# Some host files also hold iPhone-only tests, such as the two saved note tests in TicketTests.
# The host scripts skip these without a word, so the group check must run them too.
if [ "${1:-}" = --simulator ]; then
  echo "$simulator_files"
  awk '
    FNR == 1 { ios = 0; file = FILENAME; sub(/.*\//, "", file) }
    /^[ \t]*#if (os\(iOS\)|canImport\(UIKit\))/ { ios = 1; next }
    /^[ \t]*#(else|endif)/ { ios = 0 }
    match($0, /func test[A-Za-z0-9_]+/) { test = substr($0, RSTART + 5, RLENGTH - 5) }
    ios && /func test|XCTAssert/ && !seen[file test]++ { print file, test }
  ' $(ls ios/RegularStaffTests/*.swift | grep -vF "$(awk 'NF { print $1 }' <<<"$simulator_files")")
  exit
fi

listed=$(
  awk 'NF { print $1 }' <<<"$simulator_files"
  grep -h '^ *cp ' ios/scripts/test-offline.sh ios/scripts/test-system-models.sh |
    grep -oE 'ios/RegularStaff(Share)?Tests/[A-Za-z0-9_]+\.swift' | sed 's|.*/||'
)
failed=0
for path in ios/RegularStaffTests/*.swift ios/RegularStaffShareTests/*.swift; do
  file=${path##*/}
  if ! grep -qx "$file" <<<"$listed"; then
    echo "$path is in no test run. Add $file to ios/scripts/test-offline.sh, or to the simulator list in ios/scripts/check-test-files.sh if it needs an iPhone screen." >&2
    failed=1
  fi
done
for file in $(awk 'NF { print $1 }' <<<"$simulator_files"); do
  if [ ! -f "ios/RegularStaffTests/$file" ]; then
    echo "The simulator list names $file, but ios/RegularStaffTests has no such file. Remove it from ios/scripts/check-test-files.sh." >&2
    failed=1
  fi
done
exit $failed
