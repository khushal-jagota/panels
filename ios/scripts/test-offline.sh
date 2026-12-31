#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
ios/scripts/check-test-files.sh
[ -d web/node_modules ] || (cd web && npm ci)
build=$(mktemp -d "${TMPDIR:-/tmp}/regular-staff-offline-tests.XXXXXX")
trap 'status=$?; rm -rf "$build" || true; exit $status' EXIT
touch "$build/.metadata_never_index"
mkdir -p "$build/Sources/RegularStaff" "$build/Tests/RegularStaffTests"
cp ios/RegularStaff/Core/Networking/APIClient.swift ios/RegularStaff/Core/Networking/HomeCheck.swift ios/RegularStaff/Core/Networking/ServerConnection.swift ios/RegularStaff/Core/Networking/ResourceVersions.swift ios/RegularStaff/Core/Networking/ResourceOwner.swift ios/RegularStaff/Core/Networking/ResourceRead.swift ios/RegularStaff/Core/Networking/LiveSocket.swift ios/RegularStaff/Core/State/AppStore.swift ios/RegularStaff/Core/Navigation/*.swift ios/RegularStaff/Core/Persistence/*.swift ios/RegularStaff/Models/*.swift \
  ios/RegularStaff/Features/Conversation/Models/*.swift ios/RegularStaff/Features/Conversation/Networking/*.swift \
  ios/RegularStaff/Features/Conversation/Logic/*.swift ios/RegularStaff/Features/Conversation/Video/VideoImport.swift ios/MessageSending/*.swift ios/RegularStaffShare/ShareModel.swift ios/RegularStaffShare/ShareClient.swift ios/RegularStaffShare/ShareItems.swift ios/RegularStaff/Features/Conversation/State/ConversationModel.swift ios/RegularStaff/Features/Conversation/State/ChatPages.swift ios/RegularStaff/Features/Conversation/State/ComposerDraft.swift ios/RegularStaff/Features/Review/ReviewAPI.swift \
  ios/RegularStaff/Features/Review/ReviewDecision.swift ios/RegularStaff/Features/Review/ReviewMessageDecision.swift ios/RegularStaff/Features/Review/ReviewAskDecision.swift ios/RegularStaff/Features/Review/ReviewSession.swift ios/RegularStaff/Features/Review/ReviewSkips.swift ios/RegularStaff/Features/Review/ReviewChiefMessageModel.swift "$build/Sources/RegularStaff/"
cp ios/RegularStaff/Features/Pages/Models/*.swift ios/RegularStaff/Features/Pages/Logic/*.swift ios/RegularStaff/Features/Pages/Networking/*.swift ios/RegularStaff/Features/Pages/State/*.swift ios/RegularStaff/Features/Artifacts/Logic/ArtifactTarget.swift ios/RegularStaff/Features/Artifacts/Logic/PageAnswers.swift ios/RegularStaff/Features/Artifacts/Logic/FileWait.swift ios/RegularStaff/Features/Artifacts/Networking/ArtifactReader.swift ios/RegularStaff/Features/Notifications/NotificationContracts.swift ios/RegularStaff/Features/Notifications/LiveActivityTokens.swift ios/LiveActivity/ReviewActivityContentState.swift ios/RegularStaff/Features/Notifications/NotificationController.swift ios/RegularStaff/Features/Notifications/PushPassKeeper.swift ios/LockedAlerts/*.swift ios/RegularStaff/Features/Notifications/Networking/*.swift ios/RegularStaff/Features/Notifications/Logic/*.swift "$build/Sources/RegularStaff/"
cp ios/RegularStaff/Features/More/Connections/ConnectionsModels.swift ios/RegularStaff/Features/More/Memory/MemoryModels.swift ios/RegularStaff/Features/More/Memory/StaffMemory.swift ios/RegularStaff/Features/More/Connections/ConnectRun.swift ios/RegularStaff/Features/More/Connections/ConnectionKeys.swift ios/RegularStaff/Features/Sidebar/SidebarCards.swift ios/RegularStaff/Features/Sidebar/CrewLogic.swift ios/RegularStaff/Features/Sidebar/CrewClock.swift ios/RegularStaff/Features/More/Updates/UpdateModels.swift ios/RegularStaff/Features/More/Updates/UpdateAPI.swift ios/RegularStaff/Features/More/Settings/SettingsModels.swift ios/RegularStaff/Features/More/WorkerTypes/WorkerTypeRecord.swift ios/RegularStaff/Features/More/WorkerTypes/WorkerTypeEditor.swift "$build/Sources/RegularStaff/"
cp ios/RegularStaff/Features/Chief/ChiefAPI.swift ios/RegularStaff/Features/Ticket/Networking/TicketAPI.swift ios/RegularStaff/Features/Ticket/Models/TicketLifecycle.swift ios/RegularStaff/Features/Ticket/Logic/TicketPresentation.swift ios/RegularStaff/Features/Ticket/Logic/TicketDecisionState.swift "$build/Sources/RegularStaff/"
cp ios/RegularStaff/Features/Orchestrator/RecapAPI.swift ios/RegularStaff/Features/Orchestrator/Logic/WorkerGroups.swift ios/RegularStaff/Features/Orchestrator/Logic/ManagerRetirement.swift ios/RegularStaff/Features/Artifacts/Logic/ArtifactMarkdown.swift "$build/Sources/RegularStaff/"
cp ios/RegularStaff/App/AppRoute.swift ios/RegularStaff/App/AppEntry.swift ios/RegularStaff/App/FirstConnection/FirstConnection.swift ios/RegularStaff/App/FirstConnection/ConnectLink.swift ios/RegularStaff/Features/Avatars/AvatarCatalog.swift ios/RegularStaff/Features/Machines/WorkMove.swift "$build/Sources/RegularStaff/"
cp ios/RegularStaff/Models/ProposalCardModels.swift ios/RegularStaff/Features/ProposalCard/SealedFrame.swift ios/RegularStaff/Features/ProposalCard/Logic/*.swift ios/RegularStaff/Features/Pictures/Logic/*.swift "$build/Sources/RegularStaff/"
# The model keeps the measured replies. Their real type needs UIKit.
echo 'struct FocusReplyLayouts {}' > "$build/Sources/RegularStaff/FocusReplyLayouts.swift"
cp ios/RegularStaffTests/CurrentHomeStub.swift ios/RegularStaffTests/ProposalCardTests.swift ios/RegularStaffTests/WorkingCrewsTests.swift "$build/Tests/RegularStaffTests/"
cp ios/RegularStaffTests/VideoPreparationTests.swift "$build/Tests/RegularStaffTests/"
cp ios/RegularStaffTests/ConnectionsTests.swift ios/RegularStaffTests/MemoryTests.swift ios/RegularStaffTests/UpdateTests.swift ios/RegularStaffTests/WorkerTypeTests.swift "$build/Tests/RegularStaffTests/"
cp ios/RegularStaffTests/TicketTests.swift ios/RegularStaffTests/ModelDecodingTests.swift "$build/Tests/RegularStaffTests/"
cp ios/RegularStaffTests/NotificationTests.swift ios/RegularStaffTests/PushPassTests.swift ios/RegularStaffTests/FirstConnectionTests.swift ios/RegularStaffTests/ArtifactLogicTests.swift ios/RegularStaffTests/WorkerScreenTests.swift ios/RegularStaffTests/PageTests.swift ios/RegularStaffTests/NavigationViewTests.swift ios/RegularStaffTests/ResourceRefreshTests.swift ios/RegularStaffTests/LiveSocketTests.swift ios/RegularStaffTests/ReviewMessageTests.swift ios/RegularStaffTests/ReviewChiefMessageTests.swift ios/RegularStaffTests/ReviewDecisionTests.swift ios/RegularStaffTests/ReviewQueueTests.swift ios/RegularStaffTests/ReviewSkipsTests.swift ios/RegularStaffTests/OfflineTests.swift ios/RegularStaffTests/ReviewSavedWorkTests.swift ios/RegularStaffTests/ConversationTests.swift ios/RegularStaffShareTests/ShareRetryTests.swift ios/RegularStaffTests/ManagerRetirementTests.swift "$build/Tests/RegularStaffTests/"
cp -R ios/RegularStaffTests/Fixtures "$build/Tests/RegularStaffTests/"
mkdir "$build/Tests/RegularStaffTests/Fixtures/Signing"
for target in RegularStaff RegularStaffNotificationService; do
  cp ios/$target/Info.plist "$build/Tests/RegularStaffTests/Fixtures/Signing/$target.plist"
  cp ios/$target/$target.entitlements "$build/Tests/RegularStaffTests/Fixtures/Signing/"
done
mkdir -p "$build/assets" "$build/web/src/lib/proposalCard" && cp assets/{htmlAnswers.js,tokens.css} "$build/assets/" && cp web/src/lib/proposalCard/{insideFrame.js,frameNames.json,frameParts.css,fold.css} "$build/web/src/lib/proposalCard/"
mkdir -p "$build/server/files/closed_page" && cp server/files/closed_page/says_left_out.js server/files/closed_page/without_scripts.js "$build/server/files/closed_page/"
mkdir -p "$build/server/review_skips" "$build/server/shared" && cp server/shared/workedLine.cases.json "$build/server/shared/" && cp server/review_skips/skip_rule_cases.json "$build/server/review_skips/"
cat > "$build/Package.swift" <<'SWIFT'
// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "RegularStaffOfflineTests", platforms: [.macOS(.v15)], products: [.library(name: "RegularStaff", targets: ["RegularStaff"])], targets: [.target(name: "RegularStaff"), .testTarget(name: "RegularStaffTests", dependencies: ["RegularStaff"], resources: [.copy("Fixtures")])])
SWIFT
node ios/scripts/page-parity.cjs "$build/page-parity.json"
REGULAR_STAFF_PAGE_PARITY_PATH="$build/page-parity.json" REGULAR_STAFF_STORE_DIRECTORY="$build/store" swift test --package-path "$build" --scratch-path "$build/.build" --jobs 4 "$@"
