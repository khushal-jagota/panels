#!/bin/bash
# Run More models and shared-demand checks on macOS, without a simulator.
set -euo pipefail
cd "$(dirname "$0")/../.."
ios/scripts/check-test-files.sh
build=$(mktemp -d "${TMPDIR:-/tmp}/regular-staff-system-tests.XXXXXX")
trap 'rm -rf "$build"' EXIT
touch "$build/.metadata_never_index"
mkdir -p "$build/Sources/RegularStaff" "$build/Tests/RegularStaffTests"
cp ios/RegularStaff/Core/Navigation/NavigationViewContracts.swift ios/RegularStaff/Core/Networking/ResourceRead.swift ios/RegularStaff/Core/Networking/ResourceDemand.swift ios/RegularStaff/Core/Networking/ResourceOwner.swift ios/RegularStaff/Core/Networking/ResourceVersions.swift ios/RegularStaff/Core/Networking/LiveSocket.swift ios/RegularStaff/Core/Persistence/LocalStore.swift ios/RegularStaff/Core/Persistence/ResponseCacheWriter.swift ios/RegularStaff/Core/Networking/APIClient.swift ios/RegularStaff/Core/Networking/ServerConnection.swift ios/RegularStaff/Models/*.swift ios/RegularStaff/Features/Conversation/Models/ConversationContracts.swift ios/RegularStaff/Features/Conversation/Models/ConnectionCard.swift ios/RegularStaff/Features/Conversation/Logic/WorkedLine.swift ios/RegularStaff/Features/More/Connections/ConnectionsModels.swift ios/RegularStaff/Features/Conversation/Networking/ConversationMedia.swift ios/RegularStaff/Features/Artifacts/Logic/FileWait.swift ios/MessageSending/ConversationSend.swift ios/MessageSending/Undelivered.swift ios/MessageSending/EarlierNames.swift ios/MessageSending/FailedShares.swift ios/MessageSending/MessageTransport.swift ios/MessageSending/RequestLimits.swift ios/MessageSending/DeviceRemoval.swift ios/MessageSending/SharedServerAddress.swift ios/MessageSending/VideoContracts.swift ios/MessageSending/FileAttachments.swift ios/RegularStaff/Features/Conversation/Video/VideoImport.swift ios/MessageSending/VideoAttachments.swift ios/RegularStaff/Core/Persistence/OutgoingStorage.swift ios/RegularStaff/Core/Persistence/PendingWork.swift ios/RegularStaff/Core/Persistence/SavedDecisions.swift ios/RegularStaff/Core/Persistence/MessageState.swift ios/RegularStaff/Features/Conversation/Models/QueuedMessageEdit.swift ios/RegularStaff/Features/Review/ReviewAPI.swift \
  ios/RegularStaff/Features/Pages/Models/PageContracts.swift ios/RegularStaff/Features/Ticket/Models/TicketLifecycle.swift ios/RegularStaff/Features/More/Usage/UsageModels.swift \
  ios/RegularStaff/Features/More/VPS/VPSModels.swift \
  ios/RegularStaff/Features/More/Settings/SettingsModels.swift ios/RegularStaff/Features/More/Settings/AgentPrograms.swift ios/RegularStaff/Features/More/Settings/SkillEdit.swift ios/RegularStaff/Features/More/Devices/DevicesModels.swift ios/RegularStaff/Core/AgeText.swift \
  ios/RegularStaff/Features/More/Schedules/ScheduleModels.swift ios/RegularStaff/Features/More/Machines/MachineModels.swift ios/RegularStaff/Features/More/Updates/UpdateModels.swift ios/RegularStaff/Features/More/Backends/BackendModels.swift ios/RegularStaff/Features/More/Backends/BackendsModel.swift ios/RegularStaff/Features/More/Backends/BackendSignInRun.swift "$build/Sources/RegularStaff/"
cp ios/RegularStaff/Features/Orchestrator/Logic/WorkerGroups.swift "$build/Sources/RegularStaff/"
cp ios/RegularStaff/Features/More/WorkerTypes/WorkerTypeRecord.swift ios/RegularStaff/Features/More/WorkerTypes/WorkerTypeEditor.swift ios/RegularStaff/Features/Pages/Models/PageContracts.swift "$build/Sources/RegularStaff/"
cp ios/RegularStaff/Core/FormattedText/FormattedTextSource.swift ios/RegularStaff/Core/FormattedText/FormattedTextDocument.swift "$build/Sources/RegularStaff/"
cp ios/RegularStaffTests/CurrentHomeStub.swift ios/RegularStaffTests/SyncMainTests.swift ios/RegularStaffTests/SystemScreenTests.swift ios/RegularStaffTests/SettingsPagesTests.swift ios/RegularStaffTests/LaunchModelTests.swift ios/RegularStaffTests/FormattedTextTests.swift "$build/Tests/RegularStaffTests/"
cat > "$build/Package.swift" <<'SWIFT'
// swift-tools-version: 6.0
import PackageDescription
let package = Package(
    name: "RegularStaffSystemTests", platforms: [.macOS(.v15)],
    products: [.library(name: "RegularStaff", targets: ["RegularStaff"])],
    targets: [.target(name: "RegularStaff"), .testTarget(name: "RegularStaffTests", dependencies: ["RegularStaff"])]
)
SWIFT
REGULAR_STAFF_STORE_DIRECTORY="$build/store" swift test --package-path "$build" --scratch-path "$build/.build" --jobs 4 "$@"
