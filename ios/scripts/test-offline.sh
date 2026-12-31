#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
ios/scripts/check-test-files.sh
[ -d web/node_modules ] || (cd web && npm ci)
build=$(mktemp -d "${TMPDIR:-/tmp}/panels-offline-tests.XXXXXX")
trap 'status=$?; rm -rf "$build" || true; exit $status' EXIT
touch "$build/.metadata_never_index"
mkdir -p "$build/Sources/Panels" "$build/Tests/PanelsTests"
cp ios/Panels/Core/Networking/APIClient.swift ios/Panels/Core/Networking/HomeCheck.swift ios/Panels/Core/Networking/ServerConnection.swift ios/Panels/Core/Networking/ResourceVersions.swift ios/Panels/Core/Networking/ResourceOwner.swift ios/Panels/Core/Networking/ResourceRead.swift ios/Panels/Core/Networking/LiveSocket.swift ios/Panels/Core/State/AppStore.swift ios/Panels/Core/Navigation/*.swift ios/Panels/Core/Persistence/*.swift ios/Panels/Models/*.swift \
  ios/Panels/Features/Conversation/Models/*.swift ios/Panels/Features/Conversation/Networking/*.swift \
  ios/Panels/Features/Conversation/Logic/*.swift ios/Panels/Features/Conversation/Video/VideoImport.swift ios/MessageSending/*.swift ios/PanelsShare/ShareModel.swift ios/PanelsShare/ShareClient.swift ios/PanelsShare/ShareItems.swift ios/Panels/Features/Conversation/State/ConversationModel.swift ios/Panels/Features/Conversation/State/ChatPages.swift ios/Panels/Features/Conversation/State/ComposerDraft.swift ios/Panels/Features/Review/ReviewAPI.swift \
  ios/Panels/Features/Review/ReviewDecision.swift ios/Panels/Features/Review/ReviewMessageDecision.swift ios/Panels/Features/Review/ReviewAskDecision.swift ios/Panels/Features/Review/ReviewSession.swift ios/Panels/Features/Review/ReviewSkips.swift ios/Panels/Features/Review/ReviewChiefMessageModel.swift "$build/Sources/Panels/"
cp ios/Panels/Features/Pages/Models/*.swift ios/Panels/Features/Pages/Logic/*.swift ios/Panels/Features/Pages/Networking/*.swift ios/Panels/Features/Pages/State/*.swift ios/Panels/Features/Artifacts/Logic/ArtifactTarget.swift ios/Panels/Features/Artifacts/Logic/PageAnswers.swift ios/Panels/Features/Artifacts/Logic/FileWait.swift ios/Panels/Features/Artifacts/Networking/ArtifactReader.swift ios/Panels/Features/Notifications/NotificationContracts.swift ios/Panels/Features/Notifications/LiveActivityTokens.swift ios/LiveActivity/ReviewActivityContentState.swift ios/Panels/Features/Notifications/NotificationController.swift ios/Panels/Features/Notifications/PushPassKeeper.swift ios/LockedAlerts/*.swift ios/Panels/Features/Notifications/Networking/*.swift ios/Panels/Features/Notifications/Logic/*.swift "$build/Sources/Panels/"
cp ios/Panels/Features/More/Connections/ConnectionsModels.swift ios/Panels/Features/More/Memory/MemoryModels.swift ios/Panels/Features/More/Memory/StaffMemory.swift ios/Panels/Features/More/Connections/ConnectRun.swift ios/Panels/Features/More/Connections/ConnectionKeys.swift ios/Panels/Features/Sidebar/SidebarCards.swift ios/Panels/Features/Sidebar/CrewLogic.swift ios/Panels/Features/Sidebar/CrewClock.swift ios/Panels/Features/More/Updates/UpdateModels.swift ios/Panels/Features/More/Updates/UpdateAPI.swift ios/Panels/Features/More/Settings/SettingsModels.swift ios/Panels/Features/More/WorkerTypes/WorkerTypeRecord.swift ios/Panels/Features/More/WorkerTypes/WorkerTypeEditor.swift "$build/Sources/Panels/"
cp ios/Panels/Features/Chief/ChiefAPI.swift ios/Panels/Features/Ticket/Networking/TicketAPI.swift ios/Panels/Features/Ticket/Models/TicketLifecycle.swift ios/Panels/Features/Ticket/Logic/TicketPresentation.swift ios/Panels/Features/Ticket/Logic/TicketDecisionState.swift "$build/Sources/Panels/"
cp ios/Panels/Features/Orchestrator/RecapAPI.swift ios/Panels/Features/Orchestrator/Logic/WorkerGroups.swift ios/Panels/Features/Orchestrator/Logic/ManagerRetirement.swift ios/Panels/Features/Artifacts/Logic/ArtifactMarkdown.swift "$build/Sources/Panels/"
cp ios/Panels/App/AppRoute.swift ios/Panels/App/AppEntry.swift ios/Panels/App/FirstConnection/FirstConnection.swift ios/Panels/App/FirstConnection/ConnectLink.swift ios/Panels/Features/Avatars/AvatarCatalog.swift ios/Panels/Features/Machines/WorkMove.swift "$build/Sources/Panels/"
cp ios/Panels/Models/ProposalCardModels.swift ios/Panels/Features/ProposalCard/SealedFrame.swift ios/Panels/Features/ProposalCard/Logic/*.swift ios/Panels/Features/Pictures/Logic/*.swift "$build/Sources/Panels/"
# The model keeps the measured replies. Their real type needs UIKit.
echo 'struct FocusReplyLayouts {}' > "$build/Sources/Panels/FocusReplyLayouts.swift"
cp ios/PanelsTests/CurrentHomeStub.swift ios/PanelsTests/ProposalCardTests.swift ios/PanelsTests/WorkingCrewsTests.swift "$build/Tests/PanelsTests/"
cp ios/PanelsTests/VideoPreparationTests.swift "$build/Tests/PanelsTests/"
cp ios/PanelsTests/ConnectionsTests.swift ios/PanelsTests/MemoryTests.swift ios/PanelsTests/UpdateTests.swift ios/PanelsTests/WorkerTypeTests.swift "$build/Tests/PanelsTests/"
cp ios/PanelsTests/TicketTests.swift ios/PanelsTests/ModelDecodingTests.swift "$build/Tests/PanelsTests/"
cp ios/PanelsTests/NotificationTests.swift ios/PanelsTests/PushPassTests.swift ios/PanelsTests/FirstConnectionTests.swift ios/PanelsTests/ArtifactLogicTests.swift ios/PanelsTests/WorkerScreenTests.swift ios/PanelsTests/PageTests.swift ios/PanelsTests/NavigationViewTests.swift ios/PanelsTests/ResourceRefreshTests.swift ios/PanelsTests/LiveSocketTests.swift ios/PanelsTests/ReviewMessageTests.swift ios/PanelsTests/ReviewChiefMessageTests.swift ios/PanelsTests/ReviewDecisionTests.swift ios/PanelsTests/ReviewQueueTests.swift ios/PanelsTests/ReviewSkipsTests.swift ios/PanelsTests/OfflineTests.swift ios/PanelsTests/ReviewSavedWorkTests.swift ios/PanelsTests/ConversationTests.swift ios/PanelsShareTests/ShareRetryTests.swift ios/PanelsTests/ManagerRetirementTests.swift "$build/Tests/PanelsTests/"
cp -R ios/PanelsTests/Fixtures "$build/Tests/PanelsTests/"
mkdir -p "$build/assets" "$build/web/src/lib/proposalCard" && cp assets/{htmlAnswers.js,tokens.css} "$build/assets/" && cp web/src/lib/proposalCard/{insideFrame.js,frameNames.json,frameParts.css,fold.css} "$build/web/src/lib/proposalCard/"
mkdir -p "$build/server/files/closed_page" && cp server/files/closed_page/says_left_out.js server/files/closed_page/without_scripts.js "$build/server/files/closed_page/"
mkdir -p "$build/server/review_skips" "$build/server/shared" && cp server/shared/workedLine.cases.json "$build/server/shared/" && cp server/review_skips/skip_rule_cases.json "$build/server/review_skips/"
cat > "$build/Package.swift" <<'SWIFT'
// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "PanelsOfflineTests", platforms: [.macOS(.v15)], products: [.library(name: "Panels", targets: ["Panels"])], targets: [.target(name: "Panels"), .testTarget(name: "PanelsTests", dependencies: ["Panels"], resources: [.copy("Fixtures")])])
SWIFT
node ios/scripts/page-parity.cjs "$build/page-parity.json"
REGULAR_STAFF_PAGE_PARITY_PATH="$build/page-parity.json" PANELS_STORE_DIRECTORY="$build/store" swift test --package-path "$build" --scratch-path "$build/.build" --jobs 4 "$@"
