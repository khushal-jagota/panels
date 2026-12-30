#!/bin/bash
# Test build only. Use study/build.sh quick-link again before serving the app.
set -euo pipefail
export PHONE_SUPPORT="$PWD/../build-cache/browser/list-probe"
export PHONE_FILES="$PHONE_SUPPORT/files"
mkdir -p "$PHONE_SUPPORT"
cp -R study/browser/. "$PHONE_SUPPORT/"
cp study/files "$PHONE_FILES"
cp study/tests/CollectionProbe.swift "$PHONE_SUPPORT/Sources/Regular/"
sed -i 's/ConversationScreen(owner:owner,conversationID:id,linked:linked)/CollectionProbe()/;s/NavigationLink("Chat"/NavigationLink("Collection probe"/' "$PHONE_SUPPORT/Sources/Regular/Preview.swift"
bash study/build.sh quick-link
node study/collection.cjs
