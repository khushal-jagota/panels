#!/bin/bash
# Run More models and shared-demand checks on macOS, without a simulator.
set -euo pipefail
cd "$(dirname "$0")/../.."
ios/scripts/check-test-files.sh
build=$(mktemp -d "${TMPDIR:-/tmp}/panels-system-tests.XXXXXX")
trap 'rm -rf "$build"' EXIT
touch "$build/.metadata_never_index"
mkdir -p "$build/Sources/Panels" "$build/Tests/PanelsTests"
cp ios/Panels/Core/Navigation/NavigationViewContracts.swift ios/Panels/Core/Networking/ResourceRead.swift ios/Panels/Core/Networking/ResourceDemand.swift ios/Panels/Core/Networking/ResourceOwner.swift ios/Panels/Core/Networking/ResourceVersions.swift ios/Panels/Core/Networking/LiveSocket.swift ios/Panels/Core/Persistence/LocalStore.swift ios/Panels/Core/Persistence/ResponseCacheWriter.swift ios/Panels/Core/Networking/APIClient.swift ios/Panels/Core/Networking/ServerConnection.swift ios/Panels/Models/*.swift ios/Panels/Features/Conversation/Models/ConversationContracts.swift ios/Panels/Features/Conversation/Models/ConnectionCard.swift ios/Panels/Features/More/Connections/ConnectionsModels.swift ios/Panels/Features/Conversation/Networking/ConversationMedia.swift ios/Panels/Features/Artifacts/Logic/FileWait.swift ios/MessageSending/ConversationSend.swift ios/MessageSending/Undelivered.swift ios/MessageSending/FailedShares.swift ios/MessageSending/MessageTransport.swift ios/MessageSending/RequestLimits.swift ios/MessageSending/DeviceRemoval.swift ios/MessageSending/SharedServerAddress.swift ios/MessageSending/VideoContracts.swift ios/MessageSending/FileAttachments.swift ios/Panels/Features/Conversation/Video/VideoImport.swift ios/MessageSending/VideoAttachments.swift ios/Panels/Core/Persistence/OutgoingStorage.swift ios/Panels/Core/Persistence/PendingWork.swift ios/Panels/Core/Persistence/SavedDecisions.swift ios/Panels/Core/Persistence/MessageState.swift ios/Panels/Features/Conversation/Models/QueuedMessageEdit.swift ios/Panels/Features/Review/ReviewAPI.swift \
  ios/Panels/Features/Pages/Models/PageContracts.swift ios/Panels/Features/Ticket/Models/TicketLifecycle.swift ios/Panels/Features/More/Usage/UsageModels.swift \
  ios/Panels/Features/More/VPS/VPSModels.swift \
  ios/Panels/Features/More/Settings/SettingsModels.swift ios/Panels/Features/More/Settings/SkillEdit.swift ios/Panels/Features/More/Devices/DevicesModels.swift ios/Panels/Core/AgeText.swift \
  ios/Panels/Features/More/Schedules/ScheduleModels.swift ios/Panels/Features/More/Machines/MachineModels.swift ios/Panels/Features/More/Updates/UpdateModels.swift ios/Panels/Features/More/Backends/BackendModels.swift ios/Panels/Features/More/Backends/BackendsModel.swift ios/Panels/Features/More/Backends/BackendSignInRun.swift "$build/Sources/Panels/"
cp ios/Panels/Features/Orchestrator/Logic/WorkerGroups.swift "$build/Sources/Panels/"
cp ios/Panels/Features/More/WorkerTypes/WorkerTypeRecord.swift ios/Panels/Features/More/WorkerTypes/WorkerTypeEditor.swift ios/Panels/Features/Pages/Models/PageContracts.swift "$build/Sources/Panels/"
cp ios/Panels/Core/FormattedText/FormattedTextSource.swift ios/Panels/Core/FormattedText/FormattedTextDocument.swift "$build/Sources/Panels/"
cp ios/PanelsTests/CurrentHomeStub.swift ios/PanelsTests/SyncMainTests.swift ios/PanelsTests/SystemScreenTests.swift ios/PanelsTests/SettingsPagesTests.swift ios/PanelsTests/LaunchModelTests.swift ios/PanelsTests/FormattedTextTests.swift "$build/Tests/PanelsTests/"
# A conversation row keeps its worked line. Its real type needs the texts of the chat.
echo 'struct WorkedLine: Equatable, Sendable {}' > "$build/Sources/Panels/WorkedLine.swift"
cat > "$build/Package.swift" <<'SWIFT'
// swift-tools-version: 6.0
import PackageDescription
let package = Package(
    name: "PanelsSystemTests", platforms: [.macOS(.v15)],
    products: [.library(name: "Panels", targets: ["Panels"])],
    targets: [.target(name: "Panels"), .testTarget(name: "PanelsTests", dependencies: ["Panels"])]
)
SWIFT
PANELS_STORE_DIRECTORY="$build/store" swift test --package-path "$build" --scratch-path "$build/.build" --jobs 4 "$@"
