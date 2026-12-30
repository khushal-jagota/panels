#!/bin/bash
# Diagnose all 53 More inputs together. No linking, and no new binary published.
set -euo pipefail
out=$PWD/../build-cache/browser
probe=$out/more
mkdir -p "$probe"
(find ios/Panels/Features/More -name '*.swift' | sed 's@^ios/Panels/Features/@@'; cat study/files) | sort -u > "$probe/files"
grep "^More/" "$probe/files" > "$probe/primary"
mkdir -p "$probe/support"
cp -R study/browser/. "$probe/support/"
python3 - "$probe/support/Sources/Regular" <<'PY'
from pathlib import Path
import re,sys
for p in Path(sys.argv[1]).glob('*.swift'):
    text=p.read_text()
    # Remove fixture declarations that the folder itself provides.
    for name in 'SettingsWorkerTypes TaskTypeName LaunchModelOwner LaunchModelSheet SettingsModelWords SettingsWorkers MemoryWords SettingsServerAddress SettingsResources SettingsWorker'.split():
        text=re.sub(r'^(?:func|struct|enum|extension) '+name+r'\b[^\n{]*\{(?:[^\n]*\}$|.*?^\}$)','',text,flags=re.M|re.S)
    p.write_text(text)
PY
mkdir -p "$probe/modules"
for mod in os AuthenticationServices; do cp "$out/probe/empty/$mod.swiftmodule" "$probe/modules/"; done
export PHONE_FILES="$probe/files" PHONE_SUPPORT="$probe/support"
bash study/build.sh quick-folder
