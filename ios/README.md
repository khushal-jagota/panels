# Regular Staff for iOS

Regular Staff for iPhone requires iOS 18 or later. Connect your device to Tailscale.
On first launch, the app opens on its own scanner. On the Mac, Settings → Add iPhone
shows one code: a link to `https://regularstaff.com/connect` with the home's Tailscale
Serve address after `#`. The iPhone's Camera opens that link in the app through the
associated domain `regularstaff.com`. Without the app, the page sends the person to
TestFlight, and the new app scans the same code. "Type an address instead", under the
scanner, takes a typed HTTPS address. Both doors read the link with `ConnectLink`.
Every scanned code or opened link for a new home asks "Connect to <host>?" first, in its
own window above the "can't reach" cover, because anyone's link can reach the app.
The app saves the address only after the home answers `/api/meta` (`HomeCheck`). Until then
it waits and says why: Tailscale is off, the iPhone is offline, the home refused the Tailscale
account, or the home does not answer. "Edit the address" corrects a typing mistake. It checks again every three seconds and carries on by itself. The
home being tried stays on disk apart from the saved address, so the step resumes after
iOS ends the app. The app keeps the saved address for later launches.
To change the address, open Settings from the Sidebar. A scanned code, a link and a typed
address all change the home through `AppStore.changeHome`: the new home answers first, and the
old one stays if it does not. The address becomes the new home at one point in `configure`.
Unsent messages and drafts stay on the iPhone for each home. If the new home removed this
iPhone before, the app takes a new device ID there and erases nothing.
If your earlier app used a built-in address, enter that same address to reconnect.

`scripts/app-icons/make_app_icons.py` makes the app icon, with dark and tinted
versions when the art allows, from a master picture in that folder,
together with the Mac and web icons and the update-flow picture. The 1024×1024
PNGs live in `RegularStaff/Assets.xcassets/AppIcon.appiconset`; `project.yml` selects
`AppIcon` for the RegularStaff target.

Review opens on its summary once the app has a home address. There is no tab bar. The destinations are Review,
Chief, each Manager and Settings. Only the current destination is on screen, in its own
navigation stack. `OpenPlaces` keeps the stack of each other destination that you visited,
so you return to the page as you left it: the same pages, open parts and scroll position. A
stack out of sight behaves as the page under a pushed page: its tasks stop and it marks
nothing as read. It lasts until the app ends, the home changes, or its Manager is archived or
deleted. A Sidebar tap shows the page with its chat closed. The key forms in Connections close
when you go to another destination. A tap on Sidebar Review clears Review’s page path and opens the summary, even when a card is on screen. Select Review new or Review skipped to start a pass. Ordinary Back from a page or artifact still returns to its card.
Review does not stay: it starts on its summary at each visit. Drafts are saved per owner.

A slide-over Sidebar replaces the tab bar; see [Sidebar](#sidebar). Every page uses
the native navigation bar: the Sidebar button on a root page, the system back button
and edge swipe on a pushed page. Page menus are bar items. The shared `AppRoute`
describes every pushed page, and every destination has a separate source file.

Ticket detail reads `/api/tickets/{id}/workspace`. Some sheets and the checks before a command read
`/api/tickets?detail=full&id=…`. The Ticket's saved `workflow`
supplies Ticket and Review controls, stage names and approval gates. The nullable
`worker_type` identifies the creation preset and never supplies those controls.

## Refresh work

While the app is in the foreground it follows one navigation view subscription for
what is on screen, as desktop does: a snapshot first, then patches. It rides the
app's one WebSocket to `/api/live` (`LiveSocket`), which also carries the change
signal and each open conversation's tail. Review is
always in that scope, for its badge, and so is the Manager list the Sidebar shows.
A detail page adds its own record (and, for Chief and orchestrators, a children
window). A new demand opens a subscription for the new scope beside the current one, as
the web does. The current one keeps the view live until the new snapshot lands,
and then it ends, so two are open only during that wait. A demand the
running subscription already carries, as for a Ticket opened from Review, waits for the
next one. Leaving a screen only narrows the next subscription. Review's skipped
entries ride the next one; its skipped order and the switch of its window to the end of
the queue open one at once. One coherent view replaces the
earlier Review, manager and ticket list reads; the phone no longer reads
`/api/review`. A launch shows the last saved view at once, if it is less than seven
days old. A pull on Review opens a fresh subscription the same way, and the
pull ends when its snapshot lands. A return from the background, a dropped connection,
a gap, a reset or an ended subscription all start a
fresh subscription, whose first frame is a fresh snapshot. A brief inactive moment, such as
Control Center or a notification pull-down, keeps the socket. The socket closes when no
stream is left to follow, as in the background. Every frame, a heartbeat too, is contact
with the server. A socket with no frame for 37.5 seconds is replaced; the server's heartbeat
every 15 seconds keeps a good one open. A skipped sequence number or any close except
"update needed" is a drop: every open stream ends with an error, and the server replays
nothing. "Update needed" sets the same update latch as a refused request.

One owner, `ServerConnection`, decides when the socket opens again. Its state is connecting,
connected or lost. After a loss it waits 1, 2, 4 and then 8 seconds. The navigation view, the
change signal and each open conversation ask again at once from their own cursors, and
`LiveSocket` holds these requests until the next socket is ready. So all of them return on the
same try, and none has its own clock for a lost connection. A return to the app or of the
network starts the waits again with a try at once, and replaces a socket that still looks
open. A pull, or a refresh after a save, starts one try at once. A pull ends when that try fails.
The [outbox](Offline.md#the-outbox) follows the same tries for work that did not reach the server.

"Connected" says only that the socket is open. Each screen keeps its own mark for fresh data:
`AppStore.viewState` for the navigation view, and `isStale` for each ordinary response.

Some waits answer the server and not the connection, so they stay with their reader. A
navigation subscription that the server ends reopens after one second, as on the web, and
one that it refuses after 1, 2, 4 and then 8 seconds. A conversation that the server ends
before its first frame waits 2, 4, 8 and then 30 seconds.

Short interruptions stay quiet. A sustained loss shows what
[Saved data and interrupted connections](Offline.md) describes. When the connection
returns, saved work drains.

Ordinary responses have one shared owner per server and exact resource key. Mounted
screens acquire handles for their documents. A payload-free change signal probes
active keys and reads changed bodies. Each body carries its own epoch and revision.
Generation checks reject late responses after a newer probe or server change.
A change can arrive while a read of the same key runs, and that read can be older than
the change. Who caused the change decides what happens. A person's action (a pull, a
save, a menu action) stops the running read and reads again at once, so nobody waits for
a read that hangs. A server signal (a Manager's record moved) lets the running read end
and then reads once more, because many signals can otherwise stop every read. Many
signals during one read give one more read. A caller waits for the running read and for at
most one read after it, so more signals never extend the wait.
Page opens and views that ask together know of no change, so they share one read.
Typed decoding and response-cache reads run off the main actor. Handles reuse
accepted decoded values, and identical response bytes do not republish content.
Foreground return and reconnect reconcile active demand. Headlines and page readings
refresh at calendar boundaries without a database write. If the response arrives
after its deadline, the owner reads again at once while the screen needs it.
Repeated expired responses delay retries by 30, 60, then 120 seconds.
Change signals and reconnects respect that delay. The last release cancels the timer.
A read starts as soon as its key is demanded. Reads do not wait in a queue, so a page that opens never waits behind the
reads of a page that was left.

Holder pages and their readings use this owner. Local edits and
manual commands remain separate from accepted responses. The app session owns unfinished
holder page edits across route changes until Save or explicit discard. Unsaved
conflict drafts do not survive app termination.
Charts keep previous accepted readings, marked stale, while a newer projection loads.
Readings retain shared measure and calendar dependencies, including datasets and formulas.
Ticket, Chief, Manager, settings, and deployment details use domain registrations.
Unversioned reads use their scoped navigation stamps where available. Volatile
unversioned reads retain a bounded signal fallback. Failed automatic reads back off;
explicit retry remains immediate. A file list (`ArtifactResources`) has no version on the
server, so it reads on selection and on each connection, from its saved list first. Previews draw from their
[saved copy](Offline.md#artifacts) first and retain Reload. Metrics retain their foreground sampling.

Inactive resource responses have count, byte, and age bounds. The serial cache
writer coalesces bounded replacement work. Live publication does not wait for disk.
Restored responses remain stale. Cache errors do not clear durable user-work errors.
Drafts and commands stay outside this replaceable queue.

Navigation and conversation owners checkpoint admitted display at most once in 30
seconds during updates, and when the person leaves the screen or the app. A larger
conversation waits longer, up to two minutes, because each save writes the whole page. Checkpoint encoding runs off the
main actor. Restored display stays stale and never supplies
stream coverage or read credit. Conversation display retains at most 300 items
and 512 KiB of inline and expanded bodies. Visible rows keep their neighborhood.
Earlier messages keeps the top reply’s text in place even when a divider appears
above it. A trim waits until the thread rests. The phone then requests one current
page. If the two pages no longer overlap, Latest returns to the current edge.
Collapsed conversations request status without transcript content; their preview
follows those compact facts while preserving the latest unsent local message.

The view code lives in `Core/Navigation`. The wire subset is hand-written Codable,
pinned to projection 8 and wire 3, and ignores fields the server adds. Ticket,
orchestrator and Review facts are derived from view records the way desktop's
`presentation.ts` derives them, then mapped into the existing native models.
Frame application (snapshot, checkpoint, patch, reset; a gap needs a fresh
snapshot) is a pure unit that each stream applies to its own snapshot.
The server bounds a view to 256 rows and 60 per window. Mounted screens share
that budget the way the web owner shares it. Orchestrator and Chief pages acquire shared
resource handles for their pages, recaps, and detail documents. The Sidebar's
Settled card keeps its paged list read, and reads only while open; its count
comes from the view.

Opening the full conversation marks it read, as on the desktop: while it is in
front, it reads through its newest row from a current server copy, and rows that
arrive while it stays open are read too. Saved display, the dock, hidden screens
and inactive scenes earn no read credit. The read point for that conversation and
sequence moves on screen at once. The newest point goes to the server at most once in
ten seconds and when the person leaves the chat or the app. Read positions never
move backwards when an older configuration arrives.
Overlapping refresh requests share a following read instead of being dropped.
The transcript projection is retained until its message, expanded body, outgoing
receipt, live text or ordering changes. An unchanged live-output reference reuses
its text. When only the byte count grew, the phone reads the new part. A changed
version reads the text from its start. The thread compares rows only when the layout
changed, and a paragraph that did not change is not measured again. Image
artifacts load their image once per successful document load, outside the view
body. A failed reload retains the previous document and image.

## Photo messages

The native composer prepares each photo off the main actor when it joins the draft.
Its attachment shows “Preparing photo…” and Send stays disabled until preparation finishes. A
file from Files shows “Preparing file…”. A file belongs to its draft from the pick on: each open
page of the draft shows it, it follows a note to a new reviewer, and no send leaves without it.
Accepted photos reuse their prepared bytes; only a combined size above 3 MiB triggers another reduction.
Restored raw drafts also prepare off the main actor before send. Newer draft edits or a change of chat cancel that send capture. A change of lens keeps the send in progress.
HEIC becomes
an oriented JPEG. Large images are recompressed or reduced to keep all image bytes
within the server's existing 3 MiB message limit. Supported photos that already fit
retain their bytes. File attachments keep their existing handling.

The same preparation applies to restored editable drafts, Review replies and explicit
retries of failed messages. It never changes a saved outgoing body.
For a refusal, the phone shows the server’s error message first, then plain text from `detail`
as a fallback. It never displays a list or object from `detail`. A photo refusal keeps the draft. An ordinary conversation restores its cleared draft only when both saved
composer versions still match the cleared versions. Newer edits stay intact. An explicit
retry gets a new message identity and clears only the exact restored draft it retries.
The server's limits and retention policy do not change.

## Appearance

Settings → Appearance offers System, Light and Dark. System follows iOS, even while the app is open.
The phone keeps this choice across launches and shares it with the share sheet.
The Lock Screen card follows iOS. The Dynamic Island keeps light text on black.

The app and share sheet use the same light and dark palettes as the web. In light mode, nearer is
lighter: the ground is the darkest, the page stands on it, and a card is the lightest and wears one
thin edge. `Paper` in `Core/Theme/Appearance.swift` holds each light level once, and the other names
point to it. Rows in Apple's grouped lists have no edge.
The sidebar scene uses the Manager’s color steps in dark mode. In light mode it uses the pale shades of
an open card on the web, and the speech bubble takes the Manager’s own color. `SceneByDay` holds these shades.
The launch screen follows the phone's setting, not the choice in the app.
Felt 2 portraits keep their original colors and eyes in both modes.

## Typography

Shared text roles in `Core/Theme/Theme.swift` follow the mobile web's weights.
Review and Ticket titles use the approved web base of 26 points and semibold (600).
Completion text remains medium. Proposal decisions use medium, while message actions and
message prose remain regular. Notification labels and configuration headings use medium;
artifact filenames remain regular. Section headings follow their web surface:
regular for navigation and VPS, medium for configuration and Usage.

`regularStaffNavigationTitle` sets the weight on each native navigation item. Usage
keeps its semibold heading; other utility pages use medium. This retains native
navigation geometry and restores the destination's style on back navigation.
The Sidebar, proposals, Ticket and all Markdown use web base sizes with Dynamic Type
scaling. Other font roles remain native. Markdown in a proposal, a Ticket field or
a message is 15 points, headings 16 points with bold h1/h4–h6 and semibold h2/h3, and code
13 points.

## Proposal decisions

The [Ticket page](RegularStaff/Features/Ticket/README.md) and [Review](Review.md) share the proposal text, reviewer, note and decisions.
A proposal stays read-only. Only a completed stage offers Edit.
Both screens accept a file alone for Send back. They use the same draft and protected Outbox operations.
Files from a proposal keep its decision controls.
In a chat, `ConversationFiledProposal` shows a filed proposal under its line, with the same card and decisions. The thread keeps the decision state and the approval sheet, because a row that leaves the screen loses its cell.

Each unfinished Ticket row has its own Reviewer. The Reviewer control changes only that stage.
The Reviewer key says whose review it is, in the web's words: "Your review", "Manager review", "The Boss’s review" or "No review". `ReviewWords` holds them. The face follows the words. Choices in sheets show it before the name: You, Manager or The Boss. Faces show when the line has room, and hide at accessibility text sizes. "No review" has no face on the key and a short dash in lists.
Approve opens one sheet on both screens, with the behavior of the desktop panel. Review stage and Reviewer stand beside one list, and above it at accessibility text sizes.
The next planned review and its Reviewer are marked. The second pick approves, and the marked pair keeps the plan. Another pair changes the next review and preserves later choices.
The sheet closes at the second pick. The card shows the progress and a failed save.
A final approval takes one tap.
Reviewer edits require a connection. Decisions use the [Outbox](Offline.md#decisions).
Approve also takes one tap when the plan on the phone has no later Reviewer. The server refuses a plan that changed.

## Build and run headless

Use Xcode 16 or newer with an installed iOS 18+ simulator runtime. The committed
Xcode project builds without XcodeGen. If adding source files, install XcodeGen
(`brew install xcodegen`) and run `ios/scripts/generate-project.sh`.
Run `xcrun simctl list devices available` to find your assigned simulator's name and UDID.
Run these commands from the repository root:

```sh
REGULAR_STAFF_DEVICE=YOUR_SIMULATOR_UDID
REGULAR_STAFF_PROOF=/path/to/proof-directory
REGULAR_STAFF_DERIVED_DATA=$(mktemp -d "${TMPDIR%/}/RegularStaffDerivedData.XXXXXX")
xcrun simctl bootstatus "$REGULAR_STAFF_DEVICE" -b
xcodebuild -project ios/RegularStaff.xcodeproj -scheme RegularStaff \
  -configuration Debug -sdk iphonesimulator \
  -destination "platform=iOS Simulator,id=$REGULAR_STAFF_DEVICE" \
  -derivedDataPath "$REGULAR_STAFF_DERIVED_DATA" clean build
xcrun simctl install "$REGULAR_STAFF_DEVICE" "$REGULAR_STAFF_DERIVED_DATA/Build/Products/Debug-iphonesimulator/RegularStaff.app"
xcrun simctl launch "$REGULAR_STAFF_DEVICE" com.khushaljagota.panels
xcrun simctl io "$REGULAR_STAFF_DEVICE" screenshot "$REGULAR_STAFF_PROOF/review.png"
xcrun simctl io "$REGULAR_STAFF_DEVICE" recordVideo "$REGULAR_STAFF_PROOF/walkthrough.mp4"
# Stop recordVideo with Ctrl-C, which finalizes the video.
xcrun simctl terminate "$REGULAR_STAFF_DEVICE" com.khushaljagota.panels
```

Do not open Simulator.app or take over the user's screen.

### One simulator start for each job

A start runs all of iOS. It costs minutes of processor time and slows other work on the
Mac. Give your job one start, and run all its test groups inside it:

```sh
ios/scripts/with-simulator.sh "$REGULAR_STAFF_DEVICE" ./all-my-test-groups.sh
```

The script starts the simulator and shuts it down at the end, also after a failure. If the
simulator is already booted, the script uses it and leaves it booted. The one that starts a
simulator shuts it down. Nothing can shut it down after `kill -9`.

Between test groups, remove the app and clear the keychain. The keychain stays after the
app is gone. Use the exact UDID for every operation:

```sh
xcrun simctl uninstall "$REGULAR_STAFF_DEVICE" "$BUNDLE_ID"
xcrun simctl keychain "$REGULAR_STAFF_DEVICE" reset
```

If a group changed one of these settings, put it back:

```sh
xcrun simctl ui "$REGULAR_STAFF_DEVICE" appearance light
xcrun simctl ui "$REGULAR_STAFF_DEVICE" content_size large
xcrun simctl ui "$REGULAR_STAFF_DEVICE" increase_contrast disabled
xcrun simctl spawn "$REGULAR_STAFF_DEVICE" defaults write com.apple.Accessibility ReduceMotionEnabled -bool false
xcrun simctl status_bar "$REGULAR_STAFF_DEVICE" clear
```

Keep your simulator and use it again. Do not make a new one or erase it for each job. The
first start after an erase takes more than two times the processor time. Erase it only if
the run needs the first start of a new iPhone.

These runs need their own simulator, because the commands above do not undo what they change:

- the share walk, and any run that adds photos or videos to the library
- a run that changes the language of the system
- a run for another iPhone size or iOS version

Put a walk that needs the notification permission question last in the job. iOS can start
its notification service minutes after the simulator starts, and until then it does not
answer. Check it first with a push to Reminders, which shows nothing:

```sh
echo '{"aps":{"alert":"Ready?"}}' | xcrun simctl push "$REGULAR_STAFF_DEVICE" com.apple.reminders -
```

If the command does not return in 15 seconds, iOS is not ready. Stop it and try again.

For the conversation and offline proof scripts, set the matching
`REGULAR_STAFF_CONVERSATION_DEVICE` or `REGULAR_STAFF_OFFLINE_DEVICE` to your simulator's UDID.
Set `REGULAR_STAFF_CONVERSATION_LANE` or `REGULAR_STAFF_OFFLINE_LANE` to its assigned lane name.
The notification proof uses `REGULAR_STAFF_PUSH_LANE` to select an already booted simulator by name.
Use the same lane name across scripts so they share its lock.

## Official TestFlight signing

The release publisher uses Blue Door Labs team `FB99BBDJBA` and bundle ID
`com.khushaljagota.panels`. Version 0.1 started at build 1. Release builds for
physical iOS use automatic signing and the Push Notifications capability, with
`aps-environment=production`. The app registers for push when notifications are on. The app declares all four interface
orientations for its existing iPhone and iPad device families.

The share extension needs its own App ID, `com.khushaljagota.panels.Share`, in the same
team. Its keychain sharing uses the team prefix that every profile already allows.

The app ID cannot change, so the push topic and the extension IDs keep it. The keychain group
and the app group have the name `com.regularstaff.iphone` (`REGULAR_STAFF_SHARED_NAME`). Until no
phone can come from a build with the old names, both targets also list the two earlier groups.
Apple must know the app group before the first upload that uses it:

1. Archive with `-allowProvisioningUpdates` and an App Store Connect API key of an Admin. Xcode
   registers `group.com.regularstaff.iphone` and adds it to both App IDs. If it refuses, an Admin
   adds the group under Identifiers, App Groups, and selects it for `com.khushaljagota.panels` and
   `com.khushaljagota.panels.Share`. The old group stays selected.
2. Before the upload, read the exported app and its `Share.appex` with
   `codesign -d --entitlements :-`. Each must list both app groups and both keychain groups, the
   new one first. The embedded profiles must list both app groups.
3. Install the build over an earlier one from TestFlight. The home, the sign-in, light or dark and
   text that was not sent must be there, and a share must reach its chat.

Debug and simulator builds remain unsigned. Generic iOS compile checks can
continue to pass `CODE_SIGNING_ALLOWED=NO` explicitly. Generate the project after
changing signing settings in `project.yml`, using
`ios/scripts/generate-project.sh`. The wrapper corrects XcodeGen 2.46’s nested
capability serialization bug so the committed Push capability remains a dictionary.

Archive with the authorized App Store Connect API key and
`-allowProvisioningUpdates`; pass `-authenticationKeyPath`,
`-authenticationKeyID` and `-authenticationKeyIssuerID` from private inputs.
Export with automatic signing and `method=app-store-connect`. Before upload,
inspect both the archive and exported IPA with `codesign -d --entitlements :-`:
the distribution app and embedded profile must contain production APNs and the
expected application/team identifiers. Verify the exported signature and version
and build number, then upload. Check App Store Connect processing and internal
tester access separately.

Before you delete the archive, run `ios/scripts/keep-symbols.sh <archive>`. It checks that
the app and its extensions have their symbols, and keeps them for 90 days in
`~/Library/Developer/RegularStaff/iphone-symbols/<version>-<build>` on that Mac. A crash report
that comes from an iPhone names the app's own code only with these symbols, and App Store
Connect does not give them back. To read an address, run
`xcrun atos -arch arm64 -o <app dSYM>/Contents/Resources/DWARF/RegularStaff -l <load address> <address>`.

Once external TestFlight is open, add every uploaded build to the external
group after Apple processes it. Enter the build's **What to Test** notes.
If App Store Connect asks for review, submit the build and wait for approval.
Confirm that the external group lists the build as available for testing.
Follow the [iPhone release order](../ops/ios/compatibility.md). See
[Apple's external testing instructions](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/).

## Small verification target

```sh
xcodebuild -project ios/RegularStaff.xcodeproj -scheme RegularStaff \
  -destination "platform=iOS Simulator,id=$REGULAR_STAFF_DEVICE" \
  -derivedDataPath "$REGULAR_STAFF_PROOF/DerivedData" \
  -parallel-testing-enabled NO test
```

## Permanent screen tests and one-off reviews

A permanent screen test runs on every release. Admit it only for a core journey
that a real screen must prove. Keep one or two tests per journey. Merge overlapping
walks into one walk. Use host or model tests for logic, state, wording, and layout.
Use one-off Simulator reviews for appearance and visual polish.

`RegularStaffNotifications` runs `RegularStaffTests` and the five permanent methods in
`RegularStaffNotificationUITests`. `RegularStaff` runs the unit target.

Put each new unit test file in `ios/scripts/test-offline.sh`. If it needs an iPhone
screen, put it in the simulator list in `ios/scripts/check-test-files.sh` instead. Both
host scripts fail when a file is in neither. Run it with `--simulator` to print each
file and test that only a simulator runs. The permanent list is:

| Method | Core journey |
| --- | --- |
| `ConversationOperationTests/testOperationsAgainstLocalStub` | Open a conversation, read, reply, and paste and send one image. |
| `ReviewMessagesTests/testUnreadReplyRefusalQueueAndHistoricalNavigation` | Reach Chief and Review through the Sidebar, reply, and follow the conversation route. |
| `ReviewMessagesTests/testSplitCardsSkipAndReturn` | Act on a Review item and return to skipped work. |
| `OfflineOperationTests/testEveryActionLandsOnceAcrossDroppedConnectionsAndLostResponses` | Send, approve, send back and mark read through dropped connections and lost replies; each lands once while transient failures stay quiet. Try again resends a refused message once. |
| `ServerReachabilityTests/testConnectionReasonsCoverBannerAndRecover` | A short loss stays quiet. With Tailscale faked off, the cover rises above an open sheet; Continue offline restores it, leaves a banner and survives a background return. The can’t-reach and offline banners leave screens usable, "is back" follows Tell me, and saved work lands once. |

Discover the native tests before a release run. Discovery must find all five
methods. A selection that executes zero tests fails, even if Xcode returns success.

`RegularStaffReviewUITests` and the separate `RegularStaffReview` scheme contain opt-in native
regression checks. Use the existing fixture harnesses with `--review` and an
explicit method. Each method names its fixture boundary. The release scheme
keeps the five permanent methods above.

The offline simulator server (`ios/scripts/test-offline-simulator.py`) serves fictional
data on loopback. Start a fresh server for each method. Set the mode below to `1`
and select the method with `REGULAR_STAFF_OFFLINE_TEST`. Selecting `testSplitCardsSkipAndReturn`
also sets its mode automatically.

| Mode | Screen test |
| --- | --- |
| No mode set | `testEveryActionLandsOnceAcrossDroppedConnectionsAndLostResponses` |
| `REGULAR_STAFF_REACHABILITY_SMOKE` | `testConnectionReasonsCoverBannerAndRecover` |
| `REGULAR_STAFF_REPLACEMENT_SMOKE` | `testOwnerReplacementAgainstLocalStub` |
| `REGULAR_STAFF_ARTIFACT_LINKS_PROOF` | `testArtifactLinksOpenOnlyAfterTap` |
| `REGULAR_STAFF_REVIEW_MESSAGES` | `testUnreadReplyRefusalQueueAndHistoricalNavigation`, `testFirstTapReplyWhileUnreadRefreshWaits` |
| `REGULAR_STAFF_REVIEW_SPLIT` | `testSplitCardsSkipAndReturn`, `testReviewSelectionClearsRetainedArtifactPath` |
| `REGULAR_STAFF_REVIEW_QUEUE` | `testCardsNeverReadActOffline` |
| `REGULAR_STAFF_ARTIFACT_DOCK_SMOKE` | `testDocksOnABadConnection`, `testCopyTextWithoutLosingNavigation` |
| `REGULAR_STAFF_APPROVAL_FEEDBACK` | `testFirstTapApprovalFeedback` |
| `REGULAR_STAFF_DESIGN_REVIEW` | `testDestinationsBackSwipeAndOneComposer`, `testPinnedDecisionsStayReachableAtLargestText` |
| `REGULAR_STAFF_UPDATES_SMOKE` | `testUpdateCardAndTargetedRetry` |

Every screen method needs a native reason in [the test inventory](../scripts/test-inventory.json).
This applies to opt-in methods and any standalone screen harness as well.
The required pull request check verifies the inventory.
Add a case only for a failure that no other test catches. Use the shared fixtures
for design reviews, keep the screenshots and recordings, and retire capture-only
methods when the review ends.

A route without a screen test still needs a one-off check when a change touches it.
Keep physical-device gaps on the phone checklist, including server entry and Save,
airplane-mode delivery, page edit and Save, and notification taps.

A flaky test is a defect in the test or the product. Find and fix its cause.
Do not use retries, longer timeouts, or load allowances to obtain a pass.
After a tap, wait for its result with `waitForExistence` or
`waitForNonExistence`. Share the transition deadline across related assertions.
Bind each row by its own stable identifier. Do not bind a changing list through
`firstMatch` or a row position.

`RegularStaffTests/Fixtures` contains response samples from read-only GETs. The samples have
different dates, and Git shows the date of each. Host tests cover wire contracts and model behavior without a browser
or backend host. Simulator results do not prove physical-device haptics, frame
rate, delivery through APNs, or every navigation route.

## Services and ownership

| Folder | Owner / integration surface |
| --- | --- |
| `RegularStaff/App` | Shared shell and `AppRoute`; coordinate additions with integration owner |
| `RegularStaff/Core/Networking` | Shared `APIClient`, GET endpoints, `LiveSocket` (the one live WebSocket) |
| `RegularStaff/Core/State` | Shared observable `AppStore` and foreground refresh lifecycle |
| `RegularStaff/Core/Theme` | Shared web-derived tokens, Dynamic Type, `Haptics` |
| `RegularStaff/Core/Components` | Shared deployment strip, retry state, `ConversationPlaceholder` slot |
| `RegularStaff/Core/FormattedText` | The one editor for formatted text; see [Formatted text](#formatted-text) |
| `RegularStaff/Models` | Server DTOs split by domain; extend the relevant domain file |
| `RegularStaff/Features/Review` | Review worker |
| `RegularStaff/Features/Sidebar` | Sidebar |
| `RegularStaff/Features/Ticket` | Ticket worker |
| `RegularStaff/Features/Orchestrator` | Orchestrator worker (server calls it manager) |
| `RegularStaff/Features/Chief` | Chief of Staff worker |
| `RegularStaff/Features/Artifacts` | Artifact list and viewer worker |
| `RegularStaff/Features/More` | Settings and its pages: Appearance, Notifications, Managers and staff, Task types, Archived, Schedules, Connections, Usage, Devices, Machines, Backends, Diagnostics and Updates |
| `RegularStaffTests` | Focused contract verification; coordinate shared fixture changes |
| `project.yml`, `RegularStaff.xcodeproj` | Integration owner; regenerate once after combining added files |

Inject `AppStore` through SwiftUI's environment. Use `store.client` for detail
reads. The shell owns `store.run()`, keyed on `AppStore.follows(scenePhase)`. It follows the view subscription and the change
signal over the one socket, closes it in background and reconnects after disconnect. Pull to refresh on
view-backed screens calls `store.pull()`; refreshes after confirmed writes call `store.refresh()`. Screens state
their windows with `store.setNavigationDemand`; detail pages use `.navigationDemand`
and key reloads with `.reload(onChangeOf:)` on `store.ticketStamp`,
`managerStamp` or `chiefStamp`. Overview reads run
concurrently and retain previous data with an explicit error on failure. The Sidebar
lists the active Managers from one window. A manager's detail
supplies its complete grouped tickets. Tickets whose parent is settled stay inside
Settled, so a settled parent never gets a second active card.
Artifact directories refresh on selection and pull-to-refresh because filesystem
writes need not emit a database change.

`ConversationNavigation` supplies the shared composer and conversation page on Chief,
Orchestrator and Ticket, described below. Artifact viewing uses native file screens. Usage, VPS and Settings have native read-only
screens.

Orchestrator and Chief pages show expandable recaps and grouped workers, with
one Ticket mark per row. An unread message takes priority over your approval,
your answer, With you, and Stuck, in that order. The gray agent approval icon
yields to active work. Working, Running command and Setting up share a
synchronized spinner.
The sidebar, group headings, rows and current stage share the same marks and colors.
The With staff ring turns while any Worker in that group works, even when the group is closed. Blocked has a red dot. Empty has no mark.
For later has a box and Done has a check. VoiceOver reads each state once.
Needs your review, Needs your answer and With you start open. The other groups start folded. Chief loads its own paginated workers and retains loaded
pages after live updates. The native bar carries no title.

The actions button in the bar opens a grouped Form sheet with Ask for a recap, Move
machine and Copy link. Managers also offer Settle or Reopen, Archive and Delete, and a settled
Manager has no Move machine. An archived Manager offers Restore, Copy link and Delete. Archive and Delete push their
question inside the same sheet. `PageAction` holds the actions, and the long-press menus take theirs from the same list.

A long press on a Ticket row, a Manager card, The Boss card or a Settled row opens the iOS
context menu with the actions that a right-click has on the web. Copy is first. Delete ticket is
last, in red, in its own group. The shell owns `RowActions`, which runs the actions, and shows their sheets. So an answer still comes after the User leaves the page or closes the Sidebar.
A row is dim while its write runs, but not for a cleanup check. A choice that cannot run now is gray,
as on the web. Failures, the cleanup answer and the Delete question name their row and show one
after the other, over any page or sheet. A Ticket under Blocked by offers Copy and Remove blocker.
Recaps show up to three lines.
Each active group uses its own server total and page of Tickets. Load more extends only that group.
Folded groups show their loaded unread count. Group folds are silent; confirmed writes give success haptics.

Tickets, Managers and The Boss show “Writing a new recap” until the requested recap arrives or ten minutes pass.
The app sends a request only after a tap. A refused delivery shows inline in the sheet. An uncertain delivery shows
no connection note. Simulator verification
uses read-only navigation; recap requests are verified with an in-process mocked
URL session and never sent to the live server during tests. Settling also has
mocked request-contract coverage.

The ticket page adds API actions for recap requests, backlog/resume, approval
limits, proposal acceptance/return and pristine worker setup. Live simulator
verification is read-only; ticket writes are exercised only with an injected stub or
URLProtocol interception.

Review supports approval and send-back through its API adapter; see
`Review.md` for its behavior and focused verification. Live-server simulator
verification remains read-only; mutation verification uses a mocked transport.

Haptics follow one scale, defined in `Core/Theme/Haptics.swift` and played only
through `Haptics.play`. Each name is a moment: `selection` (a value changes in a set),
`tap` (light: push and back by the owner's 2026-10-22 rule, Skip, cancel), `press`
(medium: a commit that waits, a recording, a long-press menu), `snap` (rigid: a swipe
or drag crosses its threshold), and `success`, `warning` and `error` for the outcome of
something the owner started. One moment plays one haptic. An error plays only beside its
reason, and background updates, reads and read retries never buzz. Disclosures, menus and
sheet dismissals are silent. Pull refresh, switches and alerts keep the system's own
feedback. The generators are prepared ahead of drags and writes, follow the system
haptics setting, and recording sessions allow haptics so that record start and stop play.
Native pushes keep system motion. Shared disclosures use the move timing and change at once under Reduce Motion.

## Usage, VPS and Settings

Usage reads every machine's saved allowances, one section per backend and machine
("Codex on Mac 1"), plus the recorded CLI token and cost totals of every machine for
24 hours, 7, 30 or 90 days. The server merges those totals. The home's show first, and
a line under the chart names each machine that they leave out. Provider filters apply to the totals and
chart. Missing values stay unavailable and partial source reads show their issues.
Each allowance section shows its card line as the web words it: the account and
when the machine last answered, a sentence when the last card read failed, and one
when the figures belong to the previous account.
Pull-to-refresh and the toolbar refresh button ask every available machine at once
for fresh allowances or, on Tokens and Cost, its CLI records, just like Usage on the web. An
unavailable machine is named and keeps its last figures. Existing readings stay
visible during refresh; a failed read keeps the previous allowance and says so.
The toolbar refresh plays its outcome as a haptic. Pull to refresh keeps the system feedback.
Opening Limits only reads stored values. Opening Tokens or Cost asks each machine without recent totals. Cost estimates are not bills.
Settings is one list. The Regular Staff server row at its top shows what the home runs and
its address. A tap opens the address form, and a long press copies the address. The Updates
row opens the software update page. It says "Up to date", or names an offer or a failure.
Below are three groups: Appearance and Notifications, then Managers and staff, Task types,
Archived, Schedules and Connections, then Usage, Devices, Machines, Backends and Diagnostics. Each row opens its page through
`AppRoute.settingsPage`, or through the route that the page already had.

An update starts after the native confirmation alert.
A full-screen view follows the restart and shows a late or failed update if needed.
Machine failures have one retry action that uses each machine’s own target.
Archived lists the archived Managers, the last archived first. A name opens the page to read. Each
row has Restore, and its menu has Delete.
Update actions run once and never enter the message outbox.

Schedules groups notes, Workers, scripts and chart collections by Manager. It reads
`/api/schedules` and `/api/watches`. Each row keeps its last result when paused. Script rows
show a positive estimated cost when known. Details shows the model, account and calls.
Edit changes the time in the saved time zone, the date of a one-time run, or the interval
between checks. A time edit leaves the switch alone.
Script switches use `/api/watches/:script/switch` so they work on older homes too.
A home that omits `timing` cannot save a script time. Hide Edit there and keep the
switch and Delete. A null `timing` means the interval is editable.
Other changes use `/api/schedules/edit/control`. Chart changes include the displayed revision.

Machines shows each machine of the home with its work, its update and a refused connection.
The "…" of a machine offers Edit, Move the server here, Move everything and Move the Boss
here, each under the conditions of its button on the web (`MachineAction.offered`). While the
home moves or a machine updates, the open page asks every three seconds, because no change
signal comes. A new machine joins from the web or the Mac app.

Backends shows the versions and the updates of the machine chosen at its top, and the logins
on every machine. The machine owns the queue of updates, so the page only reads it.
`BackendSignInRun` signs in, out, or in with another account on one machine after the other.
Where a machine has no such agent, it installs the agent first. The machine owns the install,
so it goes on when the sheet closes, and the phone only asks again with the same number.
When its sheet closes, it cancels the sign-in in progress, also one whose start answers late.
A code and a return address stay in the sheet and go into no log and no error.

A program with several accounts has one row for each account, and only its first row has the
version and the update. A model picker then lists the accounts in place of the programs, and
`PickerRow` gives the ID of a row. A program with one account shows only the program name. A model selection always saves the account ID, including for a Reviewer. Undo restores the account in the open conversation. "Add account" shows on the first
row of each program with `several_accounts` in `/api/drivers`. The same rule controls the advice
to add an account before replacing a login.

In an open chat with Claude or Codex, the model picker can select another signed-in account on
that machine. The next message carries the choice in the same conversation. If a turn is running,
the message waits in the queue. The choice leaves the defaults for new conversations alone.

The model picker also lets the User choose a model of another program in the same chat.
The next message opens a fresh session with a written handover. A folded line marks the change.

Connections shows the accounts, the keys and the list of services of the home. [Connections](../docs/connections.md)
has the rules. The list comes once from `/api/connections/catalog`, and `ConnectionIcons` cuts each icon
out of one picture for each theme. `ConnectSheet` is the one sheet that connects a service or signs an
account in again, from any screen, and `ConnectRun` runs it. The home writes the steps for an own ID and secret. The sign-in opens in the window of
iOS (`ASWebAuthenticationSession`) and comes back on `regularstaff://`, or on `panels://` from a home before level 3. That address says only that the window is
done, so the app always asks the home for the result, also after a window that the person closed. Pages
where a person makes a key or a Google setup open in Safari, because the person can be signed in there.
The app keeps the step and the ID of a Google setup on the phone, and never the secret or a key. If iOS
closes the app, the person pastes the secret again.
GitHub shows a short code in place of a return. The page of GitHub opens in the same window, and the person
closes it. The app asks the home every two seconds while the sheet is open, and the home ends the sign-in
itself when it is not. A Ticket that waits for GitHub says so under its title.
The page of an account also lists its approved scripts, and each one can be taken back.

Diagnostics, the VPS page, shows six readings of the home machine with their trends, then the
services and the processes. One control sets the period of every trend: 5 minutes, 24 hours
or 30 days. A line breaks at a missing sample and at a restart. Processes of one name are one
row, summed over every process of one sample. The page reads every 15 seconds while it is in
the foreground, and never renews the server's activity lease. Old readings stay, with their
age and "No feed". The limits and words match `web/src/lib/vpsMetrics/presentation.ts`.

`SettingsRows.swift` holds the parts that every settings page uses: the row, its icon, the
link that copies its words, the switch that saves on the server, and a model in words. A
failed save keeps the confirmed value. The reason takes the place of the description, with
Try again beside it, so the row keeps its height. Managers and staff shows The Boss, the Managers and the
Staff skill, with the model that each one starts with, and holds the Dangerous mode switch.
Task types shows each type with its number of stages and its model, and a search. A model
or a reasoning level that is not set has no word. The page of a Worker type changes its
model. The pages of Staff change the model of The Boss and of new Managers, and the
description and the instructions of a skill. `SkillEdit` sends the text that the edit
started from. After a refusal it keeps the typed text and that start.
Notification switches change the same server preferences as the web. Every age in these pages
comes from `AgeText.ago`, the web's rule: "just now", "12 min ago", "3 h ago", "1 d ago",
rounded down.

`LaunchModelSheet` changes the model of The Boss, new Managers or a Worker type. It shares its
inside, `ModelChoiceSections`, with the model sheet of a conversation. Only its button saves.
`LaunchModelSave` sends the setup from when the sheet opened. If the home refuses, the record
of the home decides: the same choice counts as saved, and another choice shows in the sheet.

`RegularStaff/Features/More/WorkerTypes` holds the page of a Worker type and the page of one stage.
There is no Save button. A text saves when the person leaves it, and a choice saves at once.
`WorkerTypeRecord` keeps the raw record, because the home wants every part back, also the ones
that the app does not know. `WorkerTypeEditor` holds the edits that the home does not have yet
and sends one save at a time. After a refusal it reads the record of the home. If the edited
part is the same there as when the person opened it, the edit goes out again on the new record
and nobody sees it. If it is not, a text stays with "Show saved" and "Save mine", and a choice
goes back. After a save with no clear answer it reads the record before it sends again, and an
edit counts as stored only if no such save can still replace it. `AppStore` owns the editors, so a text that did not save is still there after its
page closes. It closes them at a change of home and at Remove, so no text goes to another home.
`WorkerTypeTests` covers these rules.

The Server sheet changes only this app's stored HTTPS address, after the new home answers.
Its save closure returns why it did not, and a stub can replace it. Native notification permission, APNs token handling and tap routing are implemented.
Server delivery remains disabled until the APNs endpoint and Apple signing are
configured; see [the notification handoff](NOTIFICATIONS.md).

The four system-screen tests cover gaps not covered by the foundation fixtures:
nullable recorded cost versus a real zero; per-core CPU conversion and missing
memory; fractional allowance timestamps and an absent feed; and unsafe server
addresses. They reuse the API decoder and have no connected test host. Run them
on macOS without a simulator:

```sh
ios/scripts/test-system-models.sh
```

For this delivery, all simulator testing and Gemini motion review were deferred. Verification is a generic iOS Simulator SDK compile, these host
unit tests, and decoding eight read-only endpoint snapshots. No iOS interaction,
motion, or physical haptic behavior is claimed as verified.

## Motion

The iPhone app and Live Activity use the same three ease-out timings as web and desktop.
The web test compares [RegularStaffTiming.swift](RegularStaff/Core/Theme/RegularStaffTiming.swift) with
[timings.ts](../web/src/lib/motion/timings.ts). SwiftUI, UIKit and custom frames use the same curve.

Small changes use state. The sidebar, cards, charts and composer use move.
Broad fades use colour. A new target starts a fresh move from the visible position.
A repeated target keeps the original end time.
Native navigation keeps its system transitions. Spinners keep their own rhythm.

## Sidebar

### An opened iPhone Duo

An opened iPhone Duo keeps the Sidebar beside the page. `PageFrame.fits` asks for a phone with a regular width and a regular height, so an iPad and a large iPhone held sideways keep the layout below. The closed phone has the layout of every other iPhone, and iOS moves its bar buttons to the side. `barAtSide` says that they are there. Review then shows its bar with the Sidebar button and ⋯, and the message box is as wide as the page text.

- `SidebarWidth` holds the widths. A drag of the edge goes from 232 to 396 points, and to the faces alone below 158. The phone remembers the width.
- The Workers of the open Manager stand under its card (`SidebarWorkers`). A Worker page has no Back. Its Manager's card or name opens the Manager. A Worker that Review opened has Back, which returns to the same card.
- The chat opens inside its page, above the message field. The path of the page still holds the chat. `ChatInPage` hides it from the page stack, so both layouts, notifications and the read marks use one record.
- `KeepsPagePlace` and `ConversationThreadPlace` keep the reader at the same words when the width changes. The message field belongs to the page, so its text stays.
- While the phone is half open, the Sidebar ends at the fold, and the edge does not move.

### Every other iPhone

The Sidebar slides over the current page. It opens from the Sidebar button at the
leading edge of a root page's bar, or a drag from the leading screen edge of a root
page. That drag is the system screen-edge pan, so taps and page drags are untouched;
on a pushed page the same edge is the system Back swipe. It closes on a tap on the
scrim, a choice, or a drag back that starts anywhere on the panel or the scrim.

One offset places the panel, the scrim and the shadow (`SidebarPresentation`). A
finger moves the panel 1:1 up to the fully open position. A
mostly vertical drag stays with the card lists, and a card under a sideways drag
does not open. On release, a flick faster than 300 points per second goes its
way, and a slower release goes to the nearer side (`SidebarMotion`). The panel then
slides to that side without the finger’s speed. The button, a tap and a
choice use the same move timing. Each motion starts its clock on
its first drawn frame, so a late frame plays the whole motion and does not skip to its
end. The panel stays on screen until it has slid away, and a finger can catch it on the
way. With Reduce Motion, drags still follow the finger; other sidebar moves use a short fade.

A choice that opens another page closes in a different way (`SidebarCardClose`). The
offset engine draws on the main thread, and a new page holds the main thread while it
builds. So the choice takes a picture of the panel, commits its slide to Core Animation
at once, and removes the live Sidebar. A plain shade takes over from the scrim in the same
turn and fades with the slide. Core Animation keeps both moving while the page builds. The
page switch runs on the first frame after that turn is committed on which the chosen page's
reads are on their way, at most six frames later. While the picture slides,
the shade takes touches, so a quick second tap does not reach the page underneath. The
shade fades its colour, not its alpha, because a view takes touches by its final values.
Under the closing panel the new page builds only its frame: bar and title. The choice
itself starts the reads that a Manager or Chief page waits for (`ResourceHandle.open()`)
and holds them until the close ends. Building the page holds the main thread, so the switch
waits for those reads to start. The page then takes those
reads instead of a second one. Its Tickets, sections, artifacts row and chat dock mount
when the close ends (`AfterSidebarClose`) with their data or saved copy. A choice of the page already on
screen, and every choice with Reduce Motion, closes with the offset engine.

The Chief comes first, then active Managers in their saved order. Each card shows
the holder’s Felt 2 portrait and full name. The portrait character selects the same scene as on desktop.
Each theme keeps the scene colors at rest and through a press or selection.
The app bundles the scene generator and grain tile from `web/src/lib/storybook`.
`SidebarScene` runs the generator off the main thread. `ScenePictures` keeps the last picture of each card and appearance,
in memory for the first frame and as a file in the cache folder for the next start. A change of the shapes or the grain drops
the files. A change of the Swift drawing code needs a higher `StoryPainter.drawing`. The character never shows before
its picture. At large text sizes the name
can move below the portrait. A fixed column on the right holds the unread dot
or, if there is no unread message, the activity ring. Tickets stay on the
Chief and Manager pages and in Review.

One [felt card](../docs/sidebar-cards.md) can sit above Review. The app keeps
the queue across page changes and sidebar closes. Update uses the same offer,
confirmation and retries as Settings. The top banner alone reports connection
loss. Connection and update covers take precedence over the entire sidebar.
With larger text the card grows and its words keep their size, up to the second
accessibility size. An open Settled or Usage card then gets shorter, also in landscape,
so the bottom row stays in view.

The bottom matches the desktop's. There is no line: the list fades into the bottom row while
more of it is below. The row has two cards. The Review card reads "341 to review", or "All
clear", with its icon. At large text sizes the words drop and the count and icon stay. The
other card holds Settled, Usage and Settings as icons with 44 pt targets. Settled and Usage each
open one card above the row, as the desktop does: a full-width box grows upward to the card's
height with the move timing, the card rises with it from behind the row, and the list above gives it
room. Nothing fades or grows sideways. When rows arrive late or one card replaces another, the
box moves to the new height in the same motion. Only one is open at a time, the same icon closes
it, and it closes with the Sidebar. A tall card stops at about half the Sidebar and scrolls.
Settled lists the settled Managers, each with its 32 pt avatar; each row has Reopen, which uses the existing Manager
endpoint, and stays visible because a phone has no hover. Usage shows what the desktop's card
shows, laid out the same way: each account's mark, provider and email, a refresh failure on its
own line, then one line for each limit, with its name, a bar of what is left and the time until
it resets. A model's limits sit under the model's heading. It has one refresh and is read only
while the card is open. The Usage page under Settings keeps its fuller ledger. The Usage icon
draws the desktop's thin bars, which no system symbol has. Settings opens the Settings page
that you left, or its list at first, and is marked while Settings is on screen.

The Manager list is always in the navigation view scope through a permanent demand,
so opening the Sidebar does not change the stream. Opening the Settled card adds its window
while it is open. The whole card opens the holder's page.
A card or a Settled row shows its pressed look while the finger is down, as a normal
button does. A long press on it opens its menu and does not open the page.

A Ticket link, from a notification, from `/#/review?ticket=…` or from
Review's Open ticket, opens on top of Review, and Back returns to Review. A Chief or
Manager link opens that destination at its root. `/#/review` opens Review at its root.

## Artifact integration

Ticket and Orchestrator pages expand their artifact catalog beneath the Files
row. `ArtifactsRow(owner:count:)` supplies the shared 50pt entry row and count;
it is absent at zero. Chief has no artifact catalog. Folders expand in place too.
`AppRoute.artifact(owner:path:title:dock:)` opens a specific managed file. Catalog links
retain their actual file owner, including links to files on another ticket.

The inline list reads on expansion and when the owner's file count changes, with paging and a search
field for larger catalogs. HTML runs from its Regular Staff URL in a persistent WKWebView with relative file assets and ordinary page navigation. HTML previews offer Phone width and Fit
desktop. Fit desktop scales a 1024-point canvas into the available width; pinch
zoom lets the reader inspect a fixed-width design without changing its styles. Folder sections show five files before
expanding, with image thumbnails.
The HTML viewer is a small browser. Its Back steps back through the page's own history
and closes the viewer only on the first page. A swipe from the leading edge does the same.
The ••• menu holds Forward, Refresh, Open in Safari, Copy link and Share, and the title
names the page on screen. Refresh reloads the artifact that was opened, not a page it
moved to. Pages on the Regular Staff server, images included, load in the viewer, and so does a
new window. Outside web pages open in Safari. Email, phone and app links open directly.
A Markdown link to a Ticket, Manager or the Chief opens that screen on top of the
artifact; a link to Review opens Review.
Markdown uses the shared renderer below, and images support pinch, pan and double-tap zoom.
PDF uses continuous PDFKit scrolling. AVKit plays supported media. Quick Look opens other supported documents, animated GIFs and multipage TIFFs. Other files offer Share.
Ticket HTML and SVG open as pages. Chat shows their source and offers audio for download.
Live HTML in a chat message runs in its row, in the sealed frame of a proposal. `ChatPages` holds
at most three web views, for the pages nearest the screen. The list tells each page when its row
comes near or leaves, because SwiftUI does not update a hidden cell. A page that leaves the screen goes out
of the window, so WebKit suspends it, and its row keeps the last height.
Up to three pages of a chat load at once, because each one waits for its web process to start. A proposal loads one at a time.
Settings lists the agent programs with their own modes (`AgentProgramsSection`). The home gives the names, the lines and the
sandbox facts, and the app adds no words of its own to a mode. A card that asks about a command shows its whole text, in chat,
in Review and on the page of its Ticket.

The page of an agent that asks first is [closed](../docs/conversations.md#the-modes-of-an-agent-program). The home says so with
the HTML, and `SealedPage` builds the page with the scripts of the home in `server/files/closed_page/`. No script of its writer
runs. Only the exact picture and film addresses that the home gave this page can load. A line says when the app left something out. Its answers go only with a reply or a decision, and
each link shows its address first. Other cards open links as in chat. A design with HTML parts gets the standard look. `PageAccess` holds what the
home last said about the modes. The phone uses kept HTML only for the same modes, and reads it again after a change. Without a
connection, kept HTML from before other modes is closed. A kept copy of a file is closed while a program asks first.

Text previews stop at 256 KB. In chat this includes Markdown and CSV. Share gets the whole file.
`FileWait` says what stands in the place of a file that is not there yet, in the words of the
web: nothing for a second, then the ring, and a message with Try again if the read fails.
After 30 seconds with no answer the message comes too, while the read goes on, so a late file
still appears. Once bytes arrive the ring stays. A file that the server does not serve has no
Try again. While the connection banner explains a loss, the place says only that the file did
not load, and a picture or video in Markdown shows nothing. When the connection or the app
returns, a file with a message loads again, and a download that runs goes on. The viewer,
pictures and videos in Markdown, and the full-screen attachment viewer use it. An HTML page
is there once its text is in. The small chat previews, Review message pictures and list
thumbnails keep their own fixed forms.
Sharing sends the downloaded file through the system share sheet. Temporary files
are removed when their preview and share sheet release them. Large Markdown files can open in Quick Look. Large HTML files offer Share. Copy link
copies the web preview address. Artifact pushes and zooms are silent; Copy link
uses success feedback and reload errors use error feedback. The shared shell
retains ownership of global navigation feedback and deployment chrome. The route's
`ArtifactDock` says what sits below the file, chosen by where it was opened, and
further artifact links keep it. A Ticket, Orchestrator or conversation page docks
the same native conversation as that page, image previews included: the viewer
resolves the current conversation ID from the owner and uses the owner send door. A
full conversation page keeps the model it opened with, so its draft, tail and read
point stay one when an artifact docks a composer for the same owner. A Review card docks its own controls on the card's decision, so the
note or reply is the card's draft: the proposal's note, voice, attachments, Skip,
Send back and Approve with its sheet, or the message's `Reply…`, Skip and Mark read, with
any refusal. Only the top viewer docks them. Acting there, or the card leaving the
screen, closes every stacked viewer back to Review, and the queue moves on as if the
card had acted. Catalog files keep the catalog's conversation owner while managed
links retain their actual file owner. Listing, opening, reloading and sharing
artifacts do not write to the server; sending a message requires an explicit tap.

Artifact links in proposals, messages, Ticket fields and page prose stay inline
with their authored labels. Chief links name a path without an owner ID.
Direct links and copied previews use the same viewer for Chief, Manager and Ticket files.
Stored conversation links use the attachment viewer. The row supplies the media type and
known dimensions. Without a row hint, the app requests headers and reserves a frame.
A late size cannot resize the visible frame. Only photos and videos display inline.
The shared media selector excludes code, external links and every other file kind,
so Review never reads or expands a text file before a tap. Audio stays a link.
A tap opens the existing native viewer. Conversation text resolves relative links
against the configured server and uses the same managed-file route. Artifact
catalogs and viewers keep their existing presentation.

One renderer, `RegularStaffMarkdown`, shows Markdown on the artifact page, in proposals,
messages, Ticket fields, page prose and conversation rows. The caller picks the text
size: the artifact page reads at the system body size. Manager and Chief page prose reads
at 15 points in the recap's tone, with its headings one point larger, so it sits under
the page's head as it does on the web. Proposals and Ticket fields read at 15 points too.
Messages, in the conversation and on a Review message card, read at 15 points. Code and tables scroll
sideways inside the page, and text hugs its width, so a short own message keeps a short
bubble. The artifact page uses a lazy stack. Focus prepares blocks for long replies
off the main thread. It groups adjacent paragraphs and reserves space for native text
and pictures before they enter view. It reuses the layout at the same width and text
size while the reply stays in the thread. A closed `regular-staff-chart` fence that passes the
web's checks draws a Swift Charts bar or line chart with the page chart number formats. Any
other fence stays code. A fence inside a quote is not read, so a quoted chart, which the
web draws, shows as quote text.

Artifact logic tests cover cross-owner URLs and encoding, unsafe file paths,
Markdown code blocks, chart fences and specs, and the photo/video-only rule. The media cases cover a gap
in the earlier URL tests: file links must not enter the automatic media loader,
and literal code must not load photos. They reuse the existing XCTest target and
require no server. Simulator captures are a separate read-only smoke
pass, and do not establish physical-device haptics or frame-rate performance.

## Native conversation

Chief, Orchestrator and Ticket share a docked status line and a composer. The line
shows the spinner while the agent works, the status words, and "New ›" while a message
waits, or only a chevron. It shows no message preview. The docked composer and the full
conversation's composer both sit 16 pt above the bottom of the screen and 8 pt above the
keyboard, so the composer does not step when the conversation opens or closes. While
either composer holds the keyboard, opening the full conversation, Back and the edge swipe
pass the keyboard to the composer that arrives, so the keyboard stays still. Tapping
the line pushes the full conversation onto the current destination's page path
(`AppRoute.conversation`), with the native back button and a ⋯ menu in the bar; Focus,
Team and Full are in ⋯, and Team shows only when the home serves it. The bar draws no background,
line or edge effect there. Messages scroll under it and fade into the page color, as in iMessage.
On a Ticket that runs on another machine, they fade under its machine label. The docked composer exists only while its page is the top page, so
an open conversation never has a second composer under it. Back or an edge swipe
returns to the same page and scroll position; completed
navigation gives light haptic feedback. Both composers share the same draft and
conversation model. The chat uses the page surface with raised outgoing-message
bubbles, the thread and input; it does not repeat the latest-message line. The page's bottom bar remains
available for sending without opening the chat. At rest the line remains visible
while typing and recording,
with the server's activity for the conversation: Working for an elapsed time, Waiting for you
while a running turn asks you something, Starting, or Idle. It shows no message text. Continuing background work keeps the
working state. The phone keeps no rule of its own for this; against an older server that
sends no activity, the status decoder reads it from the turn, its asks and background tasks.
Unknown connection or machine activity replaces that claim with an explicit unknown state.

The conversation and Review share a native multiline editor. When the outbox saves
a conversation message, the editor clears that draft in place and keeps focus.
A failed save keeps the draft. Review replies keep their height until the card exits.

The empty composer is at least 48 points tall with a plus and microphone. Text
opens a card with the input above the controls. At accessibility text sizes the
model choice stacks above the action row, and icon sizes stay within
their tap targets. Labels can grow with the text size. The bottom uses the
system safe area plus one point, matching the 35-point reference on the target
phone. Backend names and marks come from the server's driver list. The three built-in
backends keep their bundled marks; another backend shows its PNG icon, or its initials.
The composer and Task setup use the machine's catalog. Both show only installed
backends with access and enabled models. An active chat shows all eligible backends
with the backend control disabled. The server supplies model names, including
the resolved name when available. The app also looks up disabled rows for display.
Without a label, it formats the model ID like the web. Requests keep the model ID.
Each machine's catalog is one shared resource in `ResourceOwner`, active while a screen shows
it. It is read again when the server's catalog changes, after a reconnect and for a new home,
and each picker refreshes it. A failed refresh keeps the last good result, also after a restart.
In a picker, a tap on a backend saves nothing: only Use or Save writes.
A list never refuses the saved model. If the list omits it, the picker shows it as one more row and keeps its level.
The model sheet applies the selected model
and reasoning to the next message. A message names a model or reasoning only when
the pick differs from what the conversation runs on. The server holds a message
that names a model until a new turn, so an unchanged pick would turn every steer
into a wait. The selection follows the conversation until the owner picks another
value. An existing conversation keeps its backend.
The plus menu accepts several files or library items at once. Each successful item keeps its selection order.
Command or a slash at the start of the draft opens a filtered list above the queue.
The list uses the current conversation’s commands. A message
uses the default delivery mode: steer, or queue when the conversation's backend cannot join
a running turn. Stop interrupts the running turn. It is the one main button, and becomes Send at the first letter.
A long press copies a whole message. New conversation asks for confirmation. A reset discards queued messages and keeps the unsent draft and its files. The separate
microphone remains available while working or editing a draft.

A message appears at once with no delivery label, and the outbox sends it again
with the same ID until the server answers. The local message and its server row
share one visual identity and position. No words show beside a message that did not go. The bubble and one round sign at
its left tell the state, and a tap on the bubble opens the menu with the reason: see [Offline](Offline.md#the-outbox). Only the full conversation shows
the queue tray above the composer. The server’s machine wait reason appears above its rows. It shows three lines, or two with the keyboard up.
Scroll for older messages, tap a line to read it, or use its X to remove it.
An open line and its context menu offer Steer on supported backends during a turn, and Send now at any time.
The menu can also copy the words of a queued message, or put the message back in the box with Edit.
Receipts settle delivery even when
the corresponding row falls outside the loaded window. An uncertain receipt
gives the User's own message a gray sign after one minute, adds nothing to a Worker step, and is not new output for Latest.
Staff messages keep their sender without a claim that the message arrived.
System and other-agent prompts retain their sender labels in the thread and latest
line; only owner prompts are attributed to You. Conversation pages share one refresh
error inside the composer; a read that cannot reach the server shows none. A reason of the
composer itself, such as a file that is too large, stays until the next action in the composer. Speech errors, attachments and retry controls also stay
inside its border. Parent refresh failures never add a footer between the
input and keyboard.

A new reply follows the bottom only while the reader is already there; scrolling
up keeps the reader's position. Latest appears once the reader is more than 120
points from the bottom, and fades away within 32 points. Touching the thread or
making a small scroll does not make it flash. The 44-point button sits at the
lower right, 16 points above the conversation area boundary, clear of the line
and composer. A small dot means output arrived while the reader was away; it is
not an unread-message count. Tapping returns to the thread's bottom edge,
keeps the keyboard and draft, and resumes following through streamed completion.
The return uses the shared entrance motion; Reduce Motion makes it immediate.
Each step, run, subagent or failed turn opens into one card. The line stays in place as the
details appear beneath it, even at the bottom. A tap stops following. Output follows
again once the newest line is back at the bottom, for example after the row
closes. Until then, output gives Latest its dot.
See [the Latest review](ConversationLatest.md) for the diagnosis and focused proof.

The foreground surface subscribes to the existing Focus/Full tail and applies its
snapshot and change frames directly, without re-reading the transcript. A frame
reads only changed live text and receipts for unsent messages; the configuration
is read once per connection and again when the owner's latest message, the turn's running
state or the server's count of waiting-message changes moves. A message that the server
accepted and has not recorded yet shows in the thread from that read, with its own sender. A gap or reset reopens the tail for a fresh
snapshot. Full subscribes
to live output and reads its versioned text body. Streaming and recorded replies
share a visual identity. The server selects the same Focus rows for iPhone and web.
Team and Full include messages between agents in both directions. Focus includes blocked safety checks,
background tasks and subagents. Each task keeps one row through completion.
When the server names a parent row, its card holds the task and outcome.
A task stays visible on its own until the parent page arrives.
Earlier pages and deferred bodies load on demand. Turn heads preserve elapsed and
settled work. Earlier messages in Focus exclude steps and work notes.
A refused or unconfirmed Worker step keeps all its decisions in Focus and Full.
If it has no decisions, its brief gives the failure context. Copy error retains
the technical detail. Try again and the Ticket card's Restart and retry both
restart the Worker while the Ticket reports an error. The card names the decision
and warns about a possible duplicate only when delivery is uncertain.
On a command stage the card gives the command's own reason and log, and Rerun replaces
both buttons. Its request names the command, so a late press cannot restart a Worker.

Full reads the turn and tool-run scopes and preserves narration and system history.
Focus, Team and Full select which rows appear. Each activity starts as one closed
line in all three views. A tap on “Task created” or a proposal line without saved
text opens the Worker directly. Back returns to the same place in the chat.
A deleted Worker leaves plain text. For a line with details, tap once to read
the card or the full words and again to close it. The thread remembers open cards
as new rows arrive and older ones leave the screen.
User messages, replies, clocks and the Earlier messages control keep their
own presentation. In Full, a reply starts as Writing or a Working note until the
turn ends. A run opens onto individual tool lines. A failure colors its icon and
outcome. A request that waits for the User has an accent ring. The answer closes
the card. The controls above the message box stay available while the line is closed.
Spacing follows the web: 32 points between turns, 16 between blocks, none between work
items. Short 28-point separators are two points thick between adjacent agent messages. What people and
agents write is 15 points: messages, the composer, the queue and the words of a question or
permission. The app's own words and controls, such as the dock line, Latest and the model
name, are 15 too. Headings in a message are 16. Code, Focus tables, status lines, notes,
tool lines, tool output and times are 13. All follow Dynamic Type. `TypeScale` and
`Item` in `Theme.swift` name the steps. Focus measures a reply before it draws it, and both
read the same values.

Message pieces remain typed and ordered. Owner attachments precede their text;
agent pieces keep their original order. Stored images use inline thumbnails and
open the native full-screen pinch-to-zoom viewer. Video files show a poster and
open native playback. Both use validated conversation-scoped downloads through
the native request factory. Thumbnails decode off the main actor, and an outgoing
local thumbnail remains until its stored replacement loads. Other files retain
their filename and system preview. Video intake belongs to the composer upload flow.

Chat and Review share the same answer cards. The conversation dock opens the current
request above the message box. A permission opens with the request visible. The header folds the request. Show all reveals
the rest after 180 points in chat or 360 in Review. The home supplies the ordered lines.
The phone compares each dated row with its own time zone. The first two answers are the
negative and primary choices when both exist. The menu holds all other scopes. Cloud setup
opens the waiting Worker on the web. The box holds a message for the end of the turn.
A free-text question uses the box for an answer. Each answer has its own text and files.
The chat draft returns when the question closes. [Review](Review.md) describes how the phone saves and sends answers.

A credential request uses the same form in the thread and in Review. A pending card asks for the key name and the
key in secure text entry, or one entry per named field, and a file field takes a file from
Files and keeps only its text. Under each typed key it shows the length that the server's
save rule keeps. Save and No call the owner's credential request path directly, never
the outbox. A replacement whose key changed offers Review before a new save. A settled card
is one item, such as "API key saved", with the result's delivery. If the agent refused
delivery, Retry sends the outcome again without the key. An uncertain result asks
the owner to check the conversation. The form opens immediately in both places.
Typed values live only in the memory of the open conversation or Review card. They clear
on save, on decline, when the request settles elsewhere, and when the owner leaves it. They survive
a visit to another app, so a key can be copied from Safari. `--review` with
`REGULAR_STAFF_CONVERSATION_TEST=ConversationOperationTests/testCredentialRequestCardsSaveAndDecline`
saves a pasted key, saves named fields with a key file, and declines a third request
against the stub. Place a fake `AuthKey_TEST.p8` in the Simulator's On My iPhone folder first.

A connection card (`connection_card`) asks for a sign-in or for an action, or tells of a permission change.
The home chooses its words, and the app shows them as they are. An action or a script has its answers above the
message box, with the whole request in a row that opens. "Always allow" answers show only for a listed
tool, because the home refuses them for others. These answers take the way of every permission: the outbox
keeps them without a connection. "Decline" of a sign-in in the thread, "Undo" and "Retry delivery" go
straight to the home. A card over 128 KB loads its request by itself.
A card of a type that the app does not know shows the title and the line of the home, and
"Do this on the web or in the Mac app.", in the thread and in Review. It takes no answer.

Opening shows the latest line. The thread is a UIKit collection view with its own
layout; each row is still SwiftUI. The layout measures each row and keeps the
reader's place in the same pass. While following, the place is the newest line.
Otherwise it is the first message at or below the top of the screen. Earlier
messages, loading and diagnostics rows never hold the place. Under a finger the
held row stays where the finger put it, even past the top edge. Rows arrive and
leave with one motion. A composer that shrinks during that motion, as after Send,
joins it. Rows on screen are told to the model only when the thread is at rest.
Gaps between rows are part of the layout, not padding inside a row, and the short
divider between two replies is a row of its own. A list that holds no message opens
at rest at the newest line, so Focus stays empty until its replies are measured. The
list knows its own moves. Any other scroll, such as VoiceOver or Page Up, is the
reader's and leaves Latest as a drag does. The thread keeps what the reader opened,
because a row that leaves the screen loses its cell.
`ConversationThreadListTests` runs the real thread in a window and checks what the
reader sees: a held row under rows that change above it, a message after Earlier
messages, the rows on screen after a return to Latest, rows measured late, and Send.
It also runs the real chat for opening, the divider and the timer's bubble.

A picture, video or file in the chat is one tile, whatever its source: a file
attached to a message, a link to a conversation file, or a picture in a folder.
Every tile loads through one shared preview store, has the same loading, error
and retry states, and draws in one box. The box has its final size before the
first load. A known size sets the height between 48 and 240 points. Without a
size, the box stays 240 points high. A link keeps the size it first had. Rows
share one request per preview and reuse the decoded picture from memory when they
return. In Focus a tile far from the screen keeps its box and loads nothing until
it comes near. A tile that did not load reads again on the next connection.
Voice recording starts on an explicit tap after microphone permission. The recording is
saved on the phone and transcribed by the server; words join the draft with one space.
A page and its own full conversation share one recorder, so a recording keeps going when
you open that conversation or go Back. Leaving every composer that shows the recorder,
switching homes, or the app leaving the screen preserves the recording so the outbox
transcribes it into that draft. Only Cancel discards it. Nothing sends automatically.
Reduce Motion removes the composer shape animation. Navigation transitions follow
the system accessibility setting.

`ios/scripts/test-offline.sh` runs the Foundation host checks.
`ios/scripts/test-conversation-simulator.py` provides an opt-in loopback stub and
UI scenarios in the same host for the keyboard, scroll position, delivery transitions, model
sheet, voice-draft flow, page opening/closing, queue controls after relaunch,
offline status geometry, largest-text controls and system sender attribution. The layout/attribution case can run independently of delivery waits.
It serves no driver list, so the app shows its fallback names and marks. With `--review`,
`--driver-review` adds `GET /api/drivers`, its icon route and two more backends: one with a
PNG icon and one with only an SVG icon, which shows initials. Hermes stays a backend the list
does not name, and its card lists no efforts, as on a real server. The same flag serves the
Ticket's backends by POST, makes the Ticket's worker setup editable, and serves Settings
Workers and the Chief's settings. Codex's
model resolves to a dated model the server names "Sol (November)".
`--hermes-conversation`, with `--driver-review`, runs the conversation on hermes with a stored
effort the card does not offer. `--no-steer` makes the conversation say its backend cannot
join a running turn, so a message queues.
The detail-page scenario reuses that host and the existing Ticket/Orchestrator
fixtures to check native push, edge swipe and Back, retained drafts and restored
page scroll positions. It also checks that the back button and ⋯ menu are in the
bar, no title shows, and the lens changes through ⋯. Ticket and Orchestrator run with both light and dark system appearances. The runner restores the previous system
appearance. It records screenshots of the pushed page, cancelled swipe and
restored parent. This native navigation boundary is absent from host model tests. It uses no additional server
or browser host.

It locks RegularStaffLaneA, uses the
separate task bundle, and does not boot, shut down or erase a simulator. Set
`REGULAR_STAFF_CONVERSATION_OUTPUT` to an external evidence directory. The optional
`REGULAR_STAFF_CONVERSATION_LANE`, `REGULAR_STAFF_CONVERSATION_DEVICE`, and
`REGULAR_STAFF_CONVERSATION_BUNDLE` select another assigned, already-booted lane, or a
task's own booted simulator named as the lane, and a separate task bundle. `REGULAR_STAFF_CONVERSATION_TEST=ConversationLatestTests` selects
the focused Latest scenario in the same host. Debug smoke mode
is restricted to loopback; without a valid stub URL it uses a closed loopback port.
The voice scenario injects recognition output: it does not prove microphone capture
or speech recognition. Physical-device haptics, VoiceOver, audio transcription,
camera capture and server read-marker writes remain outside this proof.

## App-wide feel pass

Chief and Orchestrator headers use the already loaded identity during
the initial detail read. Ticket navigation uses its cached title. Activity marks
reserve their width so arriving unread/working indicators do not rewrap titles.
Expanded recaps stay expanded during refresh. System list headers
preserve mixed case; static group labels use title case.

The polish revision was compiled with the generic iOS Simulator SDK and four
build jobs, and the four existing host system-model tests passed. Lane B was shut
down and this task forbids booting it, so there was no simulator capture or runtime
navigation pass. The Ticket and Review redesigns are integrated and preserved.
Combined interaction review remains outstanding. Physical haptics, motion
and live regrouping still need runtime verification.
No live write was sent. No tests were added for these presentation changes.

## Accessibility polish

The Sidebar keeps its default font sizes but scales them with Dynamic Type. Worker,
settled and artifact rows wrap titles at accessibility sizes; worker group counts
stack below their labels. Artifact file types move below the name. Deployment
status can wrap, and Ticket has a full title in the scrollable content. Recaps
show their full text at accessibility sizes or with VoiceOver enabled, without
the measured clipping used by the compact preview. Settings, Usage and
VPS use menu pickers at accessibility sizes so segment titles do not truncate.

Conversation rows expose their title with unread and working state as one
VoiceOver stop. Worker groups announce count, unread count and expansion state.
Artifact Share/Copy link have named accessibility actions;
file and folder rows announce their type or item count. Main loading states name
what they are loading.

This pass was checked with a generic iOS Simulator SDK build and the four macOS
host model tests, without booting a simulator or contacting the live server.
Those checks do not verify rendered wrapping, VoiceOver focus/action behavior,
or physical haptics. A device accessibility pass remains necessary. After integrating the Review screen, approval stages expose their selected state,
approval and Send back retain labels while busy, and the revision field names its
purpose. Review actions stack at accessibility sizes and proposal/recap controls
expose their text to VoiceOver. No new tests were added for these
view-only edits: the existing host tests cover model contracts, while actual text
layout and assistive interaction require the deferred runtime check.

## Saved work and offline recovery

[Saved data and interrupted connections](Offline.md) describes the on-phone cache,
saved drafts, and the outbox that saves every message, decision, mark read and Review
recording, shows it as done at once and sends it while the app is in the foreground.

## Loading and retry states

A page opens with what the phone already knows, at full size: the title from the row
that opened it, and any saved copy. The rest of the page stays hidden until each of its
reads has answered, then shows in one frame. Chief and Manager pages start the reads of
their Tickets lists and authored page when the page is chosen, and show the recap,
Tickets and sections together. Charts fill their own frames when their readings arrive.
Chief and Manager pages show nothing in place of an empty active Tickets list.

Review, Chief, Orchestrator and Ticket share one loading state. A read that answers
within a second shows nothing while it loads; a slower one shows the loading ring. No
placeholder stands in for content. The retry screen appears only when nothing
has loaded and the server refused the read; a read that cannot reach the server
keeps the ring until sustained loss requires the shared connection cover.
Failed refreshes keep the last content visible, including an empty result, with no local note. Retry buttons remain disabled until their request
finishes. Artifact previews also retain their downloaded document after a failed reload.

The conversation dock takes a Ticket's machine from the page's Ticket or the row that
opened it. Until it has read the status and the machine, its status line is blank at
its full height. It says "Current activity is unknown" only after a failed read,
while the server is unreachable, for a machine out of contact, or when no status has
arrived after two seconds. The conversation shows "Loading messages" only after a
second; a failed read says so at once.

Ticket supports pull-to-refresh. Chief and Orchestrator use the system pull
feedback without an extra haptic. Review's summary keeps its running-agent line and its return button.
Artifact image, PDF, media and Quick Look viewers keep Refresh in the ••• menu; text, markdown and HTML retain their existing refresh gestures.

A one-off Simulator review recorded these openings frame by frame against the offline
fixture, with each read delayed 150 ms. `SystemScreenTests` checks when the dock says
"unknown" and when it waits.

## Scoped iOS fixes (pios-fix2)

Rows share one activity mark: an unread dot takes precedence over
the fixed-size working spinner, matching the web. They never appear together. Reduce Motion substitutes a static
working mark. Page titles carry no activity mark, as on the web. The conversation dock shows
working with its spinner and unread with "New ›", together while the agent works.
The Chief has no eyebrow or reserved eyebrow height; its header uses its natural
content height, as do orchestrator headers.

## Main release synchronization (2026-10-23)

The app includes main release `7379896f`, merged from the iOS branch's common
ancestor `ff1a4e5b`. Review and ticket approval keep their existing request shapes;
reviewer choices follow the server's authority checks. Send-back, artifacts, native push
registration and the payload-free change stream retain their existing contracts.
The server now derives notification attention from current external requests and
suppresses obsolete internal review notices; iOS continues to read those facts.

Deployed appears only while both `valid_until` and `success_display_until` are
usable and in the future, with a connected stream.

Dependency-blocked workers take precedence over Agent and Errored on complete
worker pages. Loaded settled rows
sort by newest update, with identifier ties. Unread remains
a row mark, without a Messages group. Desktop rail geometry and browser bundle
reload prompts have no native counterpart. The shared conversation still uses
native scrolling; Latest returns to the newest loaded message, and opening
the page does not permanently enlarge the underlying page's reserved bottom space.

`SyncMainTests` contains two host checks: independent success deadlines (old coverage
had one deadline), and a blocked Ticket shown in the Blocked group that the server sent. They reuse the existing host package and decoder, with no connected host.

The iOS app no longer displays interruption accounts or manual worker restart in
Settings. The conversation Stop control only interrupts the current turn; it does
not expose interruption accounts or restart workers. The
remaining deployment status decoding does not require interruption fields.

## Ticket disclosure and conversation input spacing

Ticket shows every result in workflow order. The current stage opens first.
The reader can open or close each stage independently.

Speech updates trim leading and trailing whitespace from the recognized text and
the existing draft before joining them. Internal line breaks remain. The multiline
input uses its intrinsic height, within the five-line limit. The conversation
card relies on the system bottom safe area rather than adding another 12-point gap;
the latest line sits above it on the owning page.

Detail pages use the native navigation bar. The system back button and left-edge swipe work.
With you describes stage ownership. A request for an answer has its own status.

Review's embedded reply field keeps the same horizontal alignment before and after
typing. A refused reply can be edited, including its attachments, and those edits
survive relaunch. Sending it again creates a new message identity while keeping
the read boundary of the refused attempt. A saved reply leaves the card at once; the
outgoing card keeps its scroll position through the short fade. Retry gives light feedback; Mark read
gives success feedback. Message and proposal headings share the same
top padding.

## Loading rings

All app loading indicators use the same ring: a two-point stroke, a 30%-opacity
track, and a solid quarter-circle arc, turning once every 900 ms at constant
speed. Conversation items are 12 points; working marks and compact controls are 14; small controls are 16;
other loading states and pull-to-refresh are 20. The colours come from the theme:
accent by default, faint for conversation activity, and ink on filled actions.
Reduce Motion keeps the ring and arc still. Unread dots still take precedence
over working rings, and loading conditions have not changed. The usage meter
remains a determinate progress bar.

Pull-to-refresh keeps SwiftUI's native gesture and async action. A small UIKit
bridge hides the native spokes and places the shared ring in the refresh control.
The simulator tests in `RingSpinnerTests` cover the new risks: ring animation
stopping for Reduce Motion and detachment, and the native refresh bridge keeping
its action and completion behavior. Existing model tests cannot exercise UIKit
layers or SwiftUI's refresh-control hierarchy. These tests reuse the app's unit
test host, stub the refresh work, and require no server or additional browser host.

## Server compatibility

Every native request sends `X-Regular-Staff-iOS-Build` from `CFBundleVersion`. `HomeHeader` lists the
headers that the app and the home share. The app sends each also under its earlier `X-Panels-` name and
reads both, because the home can be older.
`CURRENT_PROJECT_VERSION` supplies this value in both the checked-in Xcode project
and `project.yml`. Increase it for each TestFlight upload. Build 1 is the first
build with this contract. Earlier headerless builds cannot show the update gate.

The server returns HTTP 426 with `error.code=ios_update_required` when a build is
unsupported. The app then shows “Update Regular Staff from TestFlight” across all screens.
It stops new requests and outbox replay, and keeps drafts and pending identities.
The rejection remains on this device for that server and build, including relaunch.
A different server or a new installed build has a separate compatibility state.
Connection failures do not set this state.

The app reads each ticket’s saved workflow for its fields, stages, and approval
choices. Review cards come from the server's Review queue (`GET /api/review/queue`). Each entry is one page. The page shows its title and optional recap above a separate card for every message, proposal and request. See [Review on iPhone](Review.md).

The `Native iOS` workflow runs the existing Swift host suites and an unsigned iOS
Simulator build on macOS. It runs when a push to `main` changes `ios/` files, and on manual runs, because GitHub-hosted Mac machines are scarce. A signed device check remains necessary for TestFlight,
Tailscale identity, microphone permissions, and actual APNs delivery.

## Mac execution release compatibility

Ticket detail and Review identify the Ticket's machine. Navigation preserves that identity through generated Ticket wire fields and the native presentation adapter. Ticket and conversation labels use the stored machine name from the shared machines read. A rename reaches open screens through the ordinary resource refresh. Where that read does not have the machine, as after its removal, Ticket labels use the `machine_name` that the home sends with the Ticket. The conversation header and the live active lists do not. Missing names retain the legacy locale label. Historical conversations use their own machine identity before the Ticket's current destination. An unknown or missing machine identity cannot authorize a working mark. Worker rows on Manager pages
use the machine catalogue for identity and scoped health for current activity. A disconnected or
reconciling Mac retains unread messages but shows activity as unknown. The full
conversation shows the last measured contact, rather than treating a
saved running state as proof the Mac is still working. Ticket setup and conversation
model pickers read the Ticket-scoped catalogue, including the server's last offline
copy; Chief and Manager model pickers continue to read the VPS catalogue.

Sends, approval, send-back, queue changes, stopping and read acknowledgments keep
the same Ticket and conversation identities on either machine. The app answers permission
and input requests. The transcript distinguishes
an answer saved on VPS, applied on Mac, and application left unconfirmed. The app
can move a Ticket to another machine. Creating Tickets has no native flow yet. Machine installation and executor administration remain on the web.
Settings › Updates offers server updates and a single retry for failed machines.

At the reset time, the sidebar and Limits show “reset” with an empty bar until the provider supplies a new percentage.
Tokens and Cost show one bar per hour for the last 24 hours. Longer periods use calendar days.
Source failures, unpriced records and stale prices stay visible.
Broken Ticket records stay diagnostic rather than preventing the whole list from
loading. A diagnostic detail never offers lifecycle writes.

Inline attachment parity
remains separate work. The compatibility checks use Foundation host tests, in-memory
HTTP stubs, backend checks and one unsigned generic iOS compile. They do not prove
physical-device behavior or a live Mac/VPS round trip from the iPhone.

The offline and conversation fixture scripts accept `--server-only` for a caller-owned
verification turn. This mode starts only the loopback fixture and writes
`fixture-ready.json` under its output directory. The caller supplies the test runner
environment, assigned device, build products and deadline. Fixture videos default off.
Optional native proof endpoints require the owned device and an active deadline.
Send TERM to the recorded fixture process to close its listeners. This mode permits
one build for multiple fixture cases without another simulator or build host.

## Chief and Manager pages

Each Chief or Manager page can use one chart or checklist block as its headline.
The server computes its status.
Chief and Manager pages show their authored page with working checklists and manual
charts. Manual charts offer their configured increments, such as Add 100 words.
Chief and Manager pages put their labeled, paged Tickets list immediately after the
title and recap, before authored content. Pages omit empty authored documents,
including their section spacing. Tickets stay in one fixed place and old authored
Tickets blocks do not render.

Chat, page cards, recaps, Ticket fields, Review and Settings use the same Markdown link rules.
In chat, a tap and Open Link use the same rules. Ticket links open in Regular Staff.
Outside web links open in the browser. A file link opens the in-app viewer.
Back returns to the source, and the viewer retains
the source conversation or Review controls. Global Settings uses the Chief conversation.
Titles, controls and compact previews show only the link label. The app keeps the original
text for edits, answers and Share delivery. Commands and code stay literal.

The page of an archived Manager, and of each Worker archived with it, stays readable. A line with the archive
date and Restore takes the place of its composer. The proposal of such a Worker shows without its buttons. A message that waited offline is refused, and its words stay in its bubble for Try again after Restore.

`ManagerRetirementModel` runs an archive or a delete, with the words and the rules of the web dialog
(`docs/managers.md`). A delete that takes the Tickets sends the `confirmation` of the numbers on screen. If the
Tickets changed, the sheet shows the server's reason and the new numbers. After an answer that did not arrive,
the app only reads the Manager. If it is still there, the sheet shows “Deletion status unknown” with Check again,
and never that the delete failed. Only a new press sends a second delete.

Ordinary Ticket and Manager files still use the native reader.
Checklist item deadlines can be edited in place. Markdown keeps its links.
Tables keep their headers and rows in one horizontal scroll with aligned columns.
The surrounding page stays at the phone width. The caption stays outside the
scroll, and the left-edge back gesture retains priority. Tables sort without
changing the stored row order. Grids stack on the phone.

Charts have two sizes. Main charts use the web's small presentation. Supporting
charts and extra checklists fold in place; each chart remembers its range and
open state while the app runs. A folding chart stays in place while it closes,
inside the card. A line follows a finger and clears inspection on release. A
bar column is read by press and hold, with a haptic; a slide moves across
columns, and release clears it. A chart works out its readings, scale and
headline once per readings and range, so a press or slide only redraws. Its
popup fits its content and leaves out parts at 0. A stacked column is one bar:
one outline, rounded only at its end, parts edge to edge. A chart split by
project paints each project in its server colour (grey for other codes) and
shows no legend. It draws the same colour steps as the web, in Display P3: bars,
lines and keys at lit; while a column is held, that column at fill and the
others at deep, where other charts fade the others. Rings retain the selected reading. Missing readings stay
missing, and comparisons use the server's supplied summary where one exists.
The server calendar controls deadline colours. Chart, number and checklist motion
uses the shared timings. When the range changes, a line reshapes
from what is on screen while its scale moves on the same curve. Numbers change
with the system's numeric transition, also while a column is held. Reduce Motion makes every change
instant, as on the web.

Page edits do not enter the outbox. Failed edits offer Retry save and Discard
edit. A stale revision cannot replace a newer
page. Manual retries preserve the original request identity, date and value;
the app never retries a measurement write by itself. There is no Saved toast.

Run `ios/scripts/test-offline.sh` for the Foundation checks. That host evaluates
the current web chart catalogue and curve functions as an independent comparison
for the native presentation code; it requires this worktree's web dependencies.

The one-off update review uses the offline loopback fixture and the `RegularStaffReview` scheme.
Run it with the assigned device, separate bundle, lane lock, and worktree output directory:

```sh
REGULAR_STAFF_UPDATES_SMOKE=1 \
REGULAR_STAFF_OFFLINE_TEST=UpdateFlowTests/testUpdateCardAndTargetedRetry \
REGULAR_STAFF_OFFLINE_DEVICE=<booted simulator UDID> REGULAR_STAFF_OFFLINE_BUNDLE=<task bundle ID> \
REGULAR_STAFF_OFFLINE_LANE=<lane lock name> REGULAR_STAFF_OFFLINE_OUTPUT=<worktree output directory> \
ios/scripts/test-offline-simulator.py --review
```

`REGULAR_STAFF_UPDATES_SMOKE=1` serves the update fixture and also starts the connection
control that the expected-restart part needs. No other setting is necessary. The review
captures the Settings row, TestFlight priority, confirmation, failure, and a restart
that starts from another device. Its update writes go only to the loopback fixture.

## Decision notes

Ticket and Review keep Approve and Send back on the protected outbox path. Both
carry the complete note with the exact proposal id and stable operation
identity. The shared server action saves the decision and attributed instruction
together. Full history shows the actual Worker prompt as a system message.

The note stays on the card, and the approval sheet does not repeat it. Approve captures
the exact text at the first tap. The approval submits that snapshot and never reads a
replacement note after the tap. There is no separate chat send.

Send back preserves whitespace, line breaks, and Unicode. Without a file, a note must contain more than spaces. The outbox clears a note draft only after an applied receipt,
and only when its text and saved timestamp still match the captured draft. Waiting
and refused decisions retain drafts. Newer edits survive an older
receipt, including edits that restore the same text.

On both Review and the Ticket page the note takes pictures and files through the
shared attachment menu, paste and attachment tray. They are kept beside the note's words
under the same draft identity, so a note started in one place opens in the other.
Approve and Send back prepare them first, with the note locked, and the outbox freezes
them into the decision body. An approval with pictures but no words still carries
the note's draft identity. An applied receipt clears them unless they changed since;
a refusal keeps them with the note.

## Photo, video and file attachments

The plus button opens a menu with Photos, Camera, and Files in conversations and
Review and Ticket notes. Photos opens the system picker for both photos and videos.
Camera can capture either on supported devices. Files opens the system file browser.
The conversation composer also offers Command below a divider. The pickers belong to the
composer, not to the plus button, so a question that arrives does not close them. The phone copies the source into its
persistent store before the picker releases it. Drafts and outgoing work keep a
reference to the file, never its bytes. A photo is prepared first, within 3 MiB for the photos
of one message. The phone cleans a file name that the home refuses.

A file has up to 250 MiB (`FileAttachments.maximumBytes`). The phone refuses a larger one before
it copies it.

Clips up to 250 MiB keep their original encoding. Larger clips use the system video
export at 1080p with HEVC, or H.264 when HEVC export is unavailable. The attachment
shows preparation progress. A failed export or an output above 250 MiB leaves an
error on the attachment and retains the draft. Remove or replace it before Send.

The outbox streams each saved file through the same upload service as the web. That needs
home level 2. Below it, the attachment menu says to update the home, and text still goes out.
A relaunch retains local files and upload checkpoints. Interrupted transfers start
again with a fresh reservation. Once a message or decision submits, retries retain
its identity and final upload references. Decision notes save their captured intent
before upload, then freeze the request before submission. An applied receipt clears
only the captured note. Finished-work expiry releases unowned local files. If the
phone has less than 1 GiB free, a sent file that no page shows leaves at the next launch.

Host coverage reuses the offline transport fixture for interrupted transfer, lost
reply recovery and the saves of older builds. `VideoPreparationTests` covers the size limit, file
names, original preservation, compression, and an output that still exceeds the limit. The one-off `VideoAttachmentTests` walk
uses the existing conversation fixture and `RegularStaffReview` scheme. It picks a photo
and a short video from the owned Simulator library and verifies offline Send, relaunch,
and one delivery with both attachments after reconnect. Physical camera capture
belongs on the device checklist.

## Share into Regular Staff

Regular Staff is in the iPhone share sheet. From another app, share a link, up to ten
photos, up to four videos or up to ten files. The `RegularStaffShare` extension opens a
sheet: a Close button, previews of what was shared (one photo or video large, several as a
four-across grid, a card for a link, text or file), a "Send to" list with the Chief selected
and the active (not settled) Managers below it, and a dock with a note and one
"Send to <name>" button.

The Regular Staff icon starts with the Chief and the last Manager list for this home.
A tap on a person in the suggestions row selects that recipient instead.
For a suggested Manager, Send waits for the current list of active Managers.
If the Manager settled or the suggestion belongs to another home, choose a recipient.
The sheet never redirects that share to the Chief.

[Apple’s share sheet](https://developer.apple.com/documentation/foundation/supporting-suggestions-in-your-app-s-share-extension)
chooses which conversations appear. After the home accepts a message to the Chief or an active Manager,
the app or extension donates an `INSendMessageIntent`. It includes the name, Felt 2 portrait and
a conversation identifier specific to this home. It excludes message text, attachments and the home address.
Both targets declare the intent in `NSUserActivityTypes`. The extension also declares it in `IntentsSupported`.
The app shares the saved names and portrait choices through the same keychain group as the home address.
When the active list loses a Manager, Regular Staff asks iOS to remove that recipient’s interactions.

A letter in the note changes only the note box. The rest of the sheet learns if the note is empty
and if the height of the box changed. The box (`ShareNoteTextView`) grows to five lines, then scrolls.
Keep it so: a view that reads `ShareModel.message`, or a box that SwiftUI measures, makes typing slow.

The sheet shows each item at once and prepares one at a time at low priority, so typing comes first.
A picture stays dimmed until it is ready. If you press Send before that, the preparation gets a higher
priority, the button shows "Preparing photo" or "Preparing video", and the sheet sends when it ends.
A link card shows the title that the other app gives. Without a title it shows the site and the address.
The sheet does not load the page. Before any upload or send, it checks each link after preparation.
If a link is unreadable, the sheet keeps the note and recipient. Retry reads only the failed links.
After recovery, tap Send. Cancel closes the sheet. With a nonblank note, “Send note without link”
omits only unreadable links and keeps the other ready items.

On the next iPhone build, use a test conversation. Paste a sample X link such as
`https://x.com/example/status/123456789` into Review’s “Message the Boss” box.
Send it and verify that the conversation receives the exact link once.

Use keyboard dictation to speak a note.

`EarlierNames` moves what a build with the old product name saved: settings and folders at the first
start, and each keychain item at its first read. A TestFlight update can skip builds, so it stays.

The extension has no settings of its own. The app writes its current home address to a
keychain item each time it opens or changes address, and the extension reads it. Both
targets list the access group `$(AppIdentifierPrefix)com.regularstaff.iphone` and name
it in `RegularStaffKeychainGroup` in their Info.plist. Open the updated app once before the
first share.

Code in `ios/MessageSending/` builds into both targets: the message and upload contracts,
the requests that send a message and upload a file (`MessageTransport`), photo
preparation, video preparation and the upload of saved files (`FileAttachments`). So a share is
prepared and sent as the composer's message is: photos within the 3 MiB photo budget, each
photo, video and file streamed from disk through an upload, and a link, with any text that
comes with it, in the message text.

The photos of one share have the same 3 MiB limit as in the composer. The extension copies them
to disk first. Then it prepares the smallest first, and each photo gets an equal part of what is left.
A photo that fits stays as it is. For another photo it chooses the size from its part, with the
JPEG qualities of the composer, and decodes the source once. The preview comes from the finished
JPEG. A smaller size for a detailed photo that does not fit comes from the decoded copy. It draws the source in strips to limit peak memory.
Until its turn, a photo shows the small picture that its file holds. A file without one shows an empty dimmed tile.
An item that cannot be prepared shows a warning and stays out; the rest still send.

The sheet sends while it is open and closes once the server accepts the message. It does
not use the app's outbox, which only drains in the foreground app. A failure puts a
sign in place of the check, and a tap on it shows the reason. Try again reuses the first request body, with the same message
identity and finished uploads, so the server cannot record it twice. New text, another
destination or a refusal makes a new message. If the home is not sure that it has the message, the sheet stays open and says so.

The sheet saves a failure at once with its words, files, uploads and message ID in the App Group folder `FailedShares`
(`RegularStaffShareGroup` in both `Info.plist` files, `group.com.regularstaff.iphone`). The app takes it into the outbox when it opens. It then shows in its chat
as any refused or unconfirmed message, and only a tap sends it. Without the folder, for example in an unsigned Simulator
build, the sheet keeps nothing and does not speak of the chat. Remove erases the folder.

The extension keeps its own client identity and update latch, so the server lists it as a
second iPhone client.

`RegularStaffShareTests/ShareRetryTests` runs in the offline host package (`test-offline.sh`)
and covers the Try again rule, the updates of a letter and the single read of each photo.
`ShareNoteTests` runs in the Simulator and covers the height of the note box. `ShareMemoryTests` in `ShareRetryTests.swift` proves that memory does not
grow with the size of a file. The one-off `ShareTargetTests` walk in `RegularStaffReview`
shares a photo from Photos to a Manager, a video to the Chief and a link from Safari to
the Chief against a test server. It needs `REGULAR_STAFF_SHARE_SERVER_URL`, a photo and a
video in the Simulator library, and an ad hoc signed build (`CODE_SIGNING_ALLOWED=YES
CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM=`), because the keychain
group needs entitlements.

## Text entry and navigation

Read-only titles, recaps, messages and Markdown use native text selection and Copy.
A long press on a recap for a Ticket, a Manager, or The Boss puts Ask for a recap
first in the menu on pages and in Review. The action sends the same request as the page menu.
Text stays separate from disclosure buttons. Useful row names and configuration
values offer the system edit menu on a long press, while a tap retains the row's
action. Navigation titles keep their native layout and also support text selection.
Static labels and list values enable the system text menu. Copy never submits an
edit or decision. Review pauses its card swipe while native text is selected, so
selection handles cannot skip a card. Text sizes remain unchanged.

The one-off `TextSelectionTests/testCopyTextWithoutLosingNavigation` walk reuses the
`RegularStaffReview` scheme and `REGULAR_STAFF_ARTIFACT_DOCK_SMOKE=1` fixture. It copies and pastes
real titles, recaps and a Review message through system menus, copies a chat message with a
long press, then verifies row taps, Review swipes and list text.
A stationary long press on a line chart offers native Copy
for its inspected readout. A moving finger retains chart inspection.

Each visible screen owns focus for its conversation fields and decision notes.
Review gives its current card's note, reply or answer field one owner.
In chat and Review, inert background taps clear that screen's focus.
The normal-priority tap gesture lets child text selection, controls, links, and inputs keep their interactions.
Those scroll areas also support interactive keyboard dismissal.

The message box's keyboard keeps the reader's place in the chat. A field inside the chat, such as a
key card's, is different: the chat moves only as far as the field and its card's buttons need to
stand above the keyboard, and Latest hides, because it would lie over those buttons. The place comes
back when the keyboard closes.

A field of a live page also stays in view, and Latest hides for it too. What scrolls the page shows its
field, with the smallest move: the chat, or the scroll view of a Review card, a Ticket or a Manager's
page. The web view itself holds still. On the full screen the page scrolls itself. A script of the app
in the page tells where the field is (`SealedPage.fields`), and `SealedWebView` uses it only while that page
has the keyboard. If the field is taller than the room, the cursor stays in view. When the keyboard closes,
the chat stays where it is.

Chat and artifact navigation clear the outgoing screen's focus before the route changes.
A conversation's own push and pop are the exception: its dock to its full page, Back and
the edge swipe. While one of its composers holds the keyboard, the composer that arrives
takes the keyboard, and the keyboard stays up. A canceled swipe leaves it on the page.
The dock under an artifact and a linked conversation page keep the rule above.
When the keyboard closed during these transitions, the composer dropped with it, and the
dock arrived with its placeholder still at the keyboard's height.
Drafts, attachments, and expanded composers, including the page composer, retain their existing content and shape.

## Formatted text

`FormattedTextEditor` edits Markdown as formatted text: the guidance of a stage and the
text of a skill. A person sees bold words and lists, not Markdown. The page draws the
field around it and saves when `onEditing` says that the keyboard left.

`FormattedTextSource` cuts the Markdown into blocks, and each block keeps its exact source.
Only a block that a person changed is written again, so an untouched text returns the same
bytes. The header at the start of a skill's text stays hidden and comes back as it was.
A form that a new writing would lose, such as a table or a link with a title, shows its
source and cannot change on the phone.

`FormattedTextDocument` holds the rules of typing. UIKit delivers new letters without the
app's marks, so it gives them the marks and the block around them.

The text view does not use `NSTextList`. With it, UIKit adds a space to the text at each
Return in a row and leaves that space after a delete. The view draws its own markers.

Undo has its own steps in `FormattedTextSteps`, and each step holds the whole text with its
forms. The system's steps hold places in the text, and a wrong place stops the app.

`RegularStaffTests/FormattedTextTests` checks the bytes, the typing rules and the hidden header.
It also runs on macOS in `ios/scripts/test-system-models.sh`.
