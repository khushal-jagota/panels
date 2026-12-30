#!/bin/bash
# Diagnose the remaining destinations as primary files in a private source tree.
set -euo pipefail
out=$PWD/../build-cache/browser
probe=$out/remaining
mkdir -p "$probe/modules"
cat > "$probe/roots" <<'LIST'
Chief/ChiefView.swift
Orchestrator/OrchestratorView.swift
Ticket/TicketView.swift
Conversation/Views/ConversationNavigation.swift
Artifacts/ArtifactViewerView.swift
LIST
cat "$probe/roots" study/files | sort -u > "$probe/files"
for mod in PDFKit QuickLook; do cp "$out/probe/empty/$mod.swiftmodule" "$probe/modules/"; done
export PHONE_MODULES="$probe/modules" PHONE_FILES="$probe/files" PHONE_PRIMARY="$probe/roots"
bash study/build.sh quick-folder
