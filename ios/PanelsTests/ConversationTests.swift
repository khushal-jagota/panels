import XCTest
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
@testable import Panels

@MainActor final class ConversationTests: XCTestCase {
    func testOversizedFilesPickShowsItemErrorWithoutReadingBytes() async throws {
        let source = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".bin")
        defer { try? FileManager.default.removeItem(at: source) }
        FileManager.default.createFile(atPath: source.path, contents: nil)
        let handle = try FileHandle(forWritingTo: source)
        try handle.truncate(atOffset: 20_000_001)
        try handle.close()
        let model = ConversationModel()
        let attached = await model.attachFile(source, type: .data, read: { _ in
            XCTFail("An oversized Files pick must be refused before reading its bytes")
            return Data()
        })
        XCTAssertFalse(attached)
        XCTAssertEqual(model.attachments.count, 1)
        XCTAssertEqual(model.attachments.first?.fileName, source.lastPathComponent)
        XCTAssertNotNil(model.attachments.first?.preparationError)
        XCTAssertNil(model.attachments.first?.data)
        do { _ = try await model.preparedContent(); XCTFail("Failed item must block sending") }
        catch { XCTAssertNotNil(model.failedAttachment) }
    }

    func testFilesImageOverNonImageLimitUsesBoundedImageIOPreparation() async throws {
        let source = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".jpg")
        defer { try? FileManager.default.removeItem(at: source) }
        try Self.jpegPhoto(size: 32).write(to: source)
        let handle = try FileHandle(forWritingTo: source)
        try handle.truncate(atOffset: 20_000_001)
        try handle.close()
        let model = ConversationModel()
        let attached = await model.attachFile(source, type: .jpeg, read: { _ in
            XCTFail("Files images must use ImageIO's URL path, not the whole-file reader")
            return Data()
        })
        XCTAssertTrue(attached, "The 20 MB non-image limit does not refuse a Files photo")
        let piece = try XCTUnwrap(model.attachments.first)
        XCTAssertEqual(piece.piece, "image")
        XCTAssertLessThanOrEqual(try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(piece.data))).count,
                                 ConversationImagePreparation.maximumImageBytes)
        XCTAssertNotNil(try Self.readJPEG(piece))
    }

    func testFilesPickWithUnknownMetadataSizeIsNotRefusedForMissingSize() async throws {
        let source = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".txt")
        defer { try? FileManager.default.removeItem(at: source) }
        try Data("note".utf8).write(to: source)
        let model = ConversationModel()
        let attached = await model.attachFile(source, type: .plainText, fileSize: { _ in nil })
        XCTAssertTrue(attached)
        XCTAssertEqual(model.attachments.first?.data, Data("note".utf8).base64EncodedString())
        XCTAssertNil(model.failedAttachment)
    }

    func testVideoIntakeFinishesInStartingDraftAfterOwnerAndDraftSwitch() async throws {
        let source = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mov")
        defer { try? FileManager.default.removeItem(at: source) }
        try Data([1, 2, 3]).write(to: source)
        let api = APIClient(baseURL: URL(string: "https://video-draft-\(UUID().uuidString).invalid")!)
        let model = ConversationModel()
        model.restore(owner: .ticket("starting-ticket"), api: api, draftID: "starting-note")
        model.draft = "Keep my note"
        let attached = await model.attachVideo(fileName: "clip.mov", load: {
            model.restore(owner: .manager("other-manager"), api: api, draftID: "other-note")
            return source
        })
        XCTAssertTrue(attached)
        XCTAssertTrue(model.attachments.isEmpty, "Completion must not join the new draft")
        model.restore(owner: .ticket("starting-ticket"), api: api, draftID: "starting-note")
        XCTAssertEqual(model.draft, "Keep my note")
        let video = try XCTUnwrap(model.attachments.first?.localVideo)
        XCTAssertEqual(try Data(contentsOf: video.fileURL), Data([1, 2, 3]))
        try? FileManager.default.removeItem(at: video.fileURL)
    }

    func testRemovingVideoFromSharedDraftDoesNotDeleteOtherLiveModelsFile() async throws {
        let source = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mov")
        defer { try? FileManager.default.removeItem(at: source) }
        try Data([4, 5, 6]).write(to: source)
        let api = APIClient(baseURL: URL(string: "https://shared-video-\(UUID().uuidString).invalid")!)
        let review = ConversationModel()
        review.restore(owner: .ticket("ticket"), api: api, draftID: "shared-note")
        let attached = await review.attachVideo(fileName: "clip.mov", load: { source })
        XCTAssertTrue(attached)
        let ticket = ConversationModel()
        ticket.restore(owner: .ticket("ticket"), api: api, draftID: "shared-note")
        let video = try XCTUnwrap(ticket.attachments.first?.localVideo)
        defer { try? FileManager.default.removeItem(at: video.fileURL) }
        review.attachments = []
        XCTAssertNotNil(ticket.attachments.first?.localVideo)
        XCTAssertEqual(try Data(contentsOf: video.fileURL), Data([4, 5, 6]),
                       "Saving removal in Review must not invalidate the Ticket page's live reference")
        ticket.attachments.append(.init(piece: "file", data: "YQ==", fileName: "another.txt"))
        let restored = ConversationModel()
        restored.restore(owner: .ticket("ticket"), api: api, draftID: "shared-note")
        XCTAssertEqual(restored.attachments.first?.localVideo, video)
    }

    /// A failed saved message must not lose its words or files when it leaves the line:
    /// Edit puts them back in the composer, and a video whose file is gone stays out.
    func testFailedSavedMessageEditsBackIntoComposerAndRemoves() throws {
        let api = APIClient(baseURL: URL(string: "https://failed-edit-\(UUID().uuidString).invalid")!)
        let server = LocalStore.server(api.baseURL)
        let photo = ConversationSend.Piece(piece: "image", data: "YQ==", mediaType: "image/png", fileName: "photo.png")
        let gone = ConversationSend.Piece(piece: "local_video",
            localVideo: SavedVideo(id: "gone", fileName: "gone.mov", filePath: UUID().uuidString + "-gone.mov", byteCount: 1))
        func failed(_ id: String, _ content: [ConversationSend.Piece]) throws {
            let work = PendingWork(id: id, created: .now, kind: .message, owner: .ticket("ticket"),
                message: ConversationSend(conversationId: "conversation", content: content, senderMessageId: id, sentAtUnixMilliseconds: 1))
            try LocalStore.shared.outgoing.enqueue(work, server: server)
            try LocalStore.shared.outgoing.settle(server: server, id: id, state: .failed, note: Outbox.missingVideoNote)
        }
        try failed("edit-me", [.init(text: "Words to keep"), photo, gone])
        try failed("remove-me", [.init(text: "Drop this")])
        // Its send went out and never settled, so the server may hold it: no Edit.
        let held = PendingWork(id: "maybe-held", created: .now, kind: .message, owner: .ticket("ticket"),
            message: ConversationSend(conversationId: "conversation", content: [.init(text: "Maybe held"), photo], senderMessageId: "maybe-held", sentAtUnixMilliseconds: 1))
        try LocalStore.shared.outgoing.enqueue(held, server: server)
        try LocalStore.shared.outgoing.beginAttempt(server: server, id: "maybe-held")
        _ = try LocalStore.shared.outgoing.countUnsettledAttempt(server: server, id: "maybe-held", bound: 1, note: Outbox.droppedUploadNote)
        let model = ConversationModel()
        model.restore(owner: .ticket("ticket"), api: api)
        model.draft = "Already typed"
        let row = try XCTUnwrap(model.outgoing.first { $0.id == "edit-me" })
        XCTAssertTrue(row.savedFailure)
        XCTAssertFalse(row.retryable, "Try Again cannot upload a video whose file is gone")
        XCTAssertTrue(row.editable)
        let maybeHeld = try XCTUnwrap(model.outgoing.first { $0.id == "maybe-held" })
        XCTAssertTrue(maybeHeld.retryable && maybeHeld.savedFailure)
        XCTAssertFalse(maybeHeld.editable, "Edit would send it again under a new identity")

        model.editFailed("edit-me")
        XCTAssertEqual(model.draft, "Already typed\nWords to keep")
        XCTAssertEqual(model.attachments, [photo])
        XCTAssertNil(Outbox.shared.work(server, id: "edit-me"))

        model.removeFailed("remove-me")
        XCTAssertNil(Outbox.shared.work(server, id: "remove-me"))
        model.removeFailed("maybe-held")
        XCTAssertTrue(model.outgoing.isEmpty)
    }

    func testFocusWorkTimingNeedsNoFullSnapshot() async throws {
        let model = ConversationModel()
        model.conversationID = "conv_1"
        let service = ConversationStub(fate: "started")
        model.beginTail()
        func apply(_ json: String) async throws {
            let snapshot = try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(json.utf8))
            let applied = await model.applyTail(.snapshot(snapshot), using: service)
            XCTAssertTrue(applied)
            await model.settleSideReads()
        }
        try await apply(#"""
        {"coverage":{"through_sequence":5},"status":{"authority":"current","turn_running":false,
          "rest":{"plan_progress":{},"latest_turn":{"key":"turn:e4","changed_through_sequence":5}}},
          "page":{"items":[{"kind":"turn","key":"turn:e1","order":{"sequence":1,"slot":1},"changed_through_sequence":2},
                           {"kind":"row","key":"e3","row_kind":"prompt","order":{"sequence":3,"slot":0}},
                           {"kind":"turn","key":"turn:e4","order":{"sequence":4,"slot":1},"changed_through_sequence":5}]}}
        """#)
        XCTAssertNil(model.hiddenWorkTurn)
        try await apply(#"""
        {"coverage":{"through_sequence":9},"status":{"authority":"current","turn_running":false,
          "rest":{"plan_progress":{},"background_work":{"key":"turn:e6","hidden_in_focus":true,
          "started_at_unix_milliseconds":10000,"duration_seconds":40}}},"page":{"items":[]}}
        """#)
        XCTAssertEqual(model.hiddenWorkTurn?.durationSeconds, 40)
        let reads = await service.requestedLenses
        XCTAssertTrue(reads.isEmpty)
    }

    func testPreviewStatusDecodesPendingRequestsElapsedStartAndActivity() throws {
        let json = #"{"authority":"current","turn_running":false,"rest":{"plan_progress":{},"latest_turn":{"started_at_unix_milliseconds":1234}},"pending_permission":{"kind":"permission","request_id":"p","row_key":"row","source_sequence":1},"pending_user_input":{"kind":"user_input","request_id":"u","row_key":"input","source_sequence":2},"background_tasks":[{"task_id":"task","task_description":"Build"}]}"#
        func decode(_ text: String) throws -> ConversationStatus { try APIClient.decoder().decode(ConversationStatus.self, from: Data(text.utf8)) }
        let status = try decode(json)
        XCTAssertEqual(status.pendingPermission?.requestId, "p")
        XCTAssertEqual(status.pendingUserInput?.requestId, "u")
        XCTAssertEqual(status.rest.latestTurn?.startedAtUnixMilliseconds, 1234)
        // An older server sends no activity: the turn, its asks and background tasks decide.
        XCTAssertEqual(status.activity, .background)
        let runningJSON = json.replacingOccurrences(of: #""turn_running":false"#, with: #""turn_running":true"#)
        XCTAssertEqual(try decode(runningJSON).activity, .waitingForYou, "A running turn with an open ask waits for the owner")
        // The server's activity is drawn as sent, and is unknown without current authority.
        let sent = runningJSON.replacingOccurrences(of: #""authority":"current","#, with: #""authority":"current","activity":"working","#)
        XCTAssertEqual(try decode(sent).activity, .working)
        let unknown = json.replacingOccurrences(of: #""authority":"current","#, with: #""authority":"unknown","activity":null,"#)
        XCTAssertNil(try decode(unknown).activity)
    }

    // Unknown body fields previously made storage warnings disappear from the phone.
    // The existing model host proves snake-case decoding and system-line admission.
    func testSystemNoticeKeepsItsTextAsASystemLine() throws {
        let json = #"{"kind":"row","key":"notice","body":{"kind":"inline","value":{"kind":"system_notice","notice_text":"Claude could not save conversation history.\nResume can miss part of the conversation."}}}"#
        let model = ConversationModel()
        model.items = [try APIClient.decoder().decode(ConversationItem.self, from: Data(json.utf8))]
        let row = try XCTUnwrap(model.rows.first)
        XCTAssertEqual(row.text, "Claude could not save conversation history.\nResume can miss part of the conversation.")
        XCTAssertEqual(row.presentation, .system)
        XCTAssertEqual(row.body?.kind, "system_notice")
    }

    func testConversationRestoresItsOwnLensInANewModel() {
        let api = APIClient(baseURL: URL(string: "https://lens.\(UUID().uuidString).example")!)
        let model = ConversationModel()
        model.selectConversation("first")
        model.restore(owner: .chief, api: api, recoverConversationID: false)
        defer { model.selectConversation("first"); model.selectLens(.focus) }
        XCTAssertEqual(model.lens, .focus)
        model.selectLens(.full)
        model.selectConversation("second")
        XCTAssertEqual(model.lens, .focus)

        let reopened = ConversationModel()
        reopened.selectConversation("first")
        reopened.restore(owner: .chief, api: api, recoverConversationID: false)
        XCTAssertEqual(reopened.lens, .full)

        // A home that has not said it serves Team (an older home) is never asked for it.
        XCTAssertEqual(reopened.lenses, [.focus, .full])
        reopened.selectLens(.team)
        let older = ConversationModel()
        older.selectConversation("first")
        older.restore(owner: .chief, api: api, recoverConversationID: false)
        XCTAssertEqual(older.lens, .focus)

        // A home that served Team and was then rolled back refuses it: read Focus, forget Team.
        let served = "panels.conversation.lenses.\(LocalStore.server(api.baseURL))"
        UserDefaults.standard.set(["focus", "team", "full"], forKey: served)
        let rolledBack = ConversationModel()
        rolledBack.selectConversation("first")
        rolledBack.restore(owner: .chief, api: api, recoverConversationID: false)
        XCTAssertEqual(rolledBack.lens, .team)
        rolledBack.reportReadFailure(APIError(status: 422, message: "invalid lens"))
        XCTAssertEqual(rolledBack.lens, .focus)
        XCTAssertEqual(rolledBack.lenses, [.focus, .full])
        XCTAssertNil(UserDefaults.standard.object(forKey: served))
    }

    func testCreatedTicketRowKeepsItsTicketInFocusAndFull() throws {
        let json = #"{"kind":"row","key":"created","body":{"kind":"inline","value":{"kind":"ticket_created","ticket_id":"t_synthetic","title":"Synthetic Ticket"}}}"#
        let model = ConversationModel()
        for lens in [ConversationLens.focus, .full] {
            model.lens = lens
            model.items = [try APIClient.decoder().decode(ConversationItem.self, from: Data(json.utf8))]
            let row = try XCTUnwrap(model.rows.first)
            XCTAssertEqual(row.presentation, .ticket)
            XCTAssertEqual(row.text, "Synthetic Ticket")
            XCTAssertEqual(row.body?.ticketId, "t_synthetic")
        }
    }

    func testOnlyCurrentRequestRowsAwaitAnAnswerWhenStatusChanges() throws {
        let model = ConversationModel()
        let items = [
            #"{"kind":"row","key":"p","body":{"kind":"inline","value":{"kind":"permission_ask","ask_id":"p1","state":"live","title":"Export?"}}}"#,
            #"{"kind":"row","key":"q","body":{"kind":"inline","value":{"kind":"user_input","request_id":"q1","state":"live","questions":[{"question":"Which colour?"}]}}}"#
        ]
        model.items = try items.map { try APIClient.decoder().decode(ConversationItem.self, from: Data($0.utf8)) }
        let json = #"{"authority":"current","turn_running":true,"rest":{"plan_progress":{}},"pending_permission":{"kind":"permission","request_id":"p1","row_key":"p","source_sequence":1},"pending_user_input":{"kind":"user_input","request_id":"q1","row_key":"q","source_sequence":2}}"#
        // What each ask row says: only a request the status names waits.
        func labels(_ status: String) throws -> [String] {
            model.status = try APIClient.decoder().decode(ConversationStatus.self, from: Data(status.utf8))
            return model.rows.compactMap { row in
                row.body.map { ConversationItemPresentation.ask($0, current: model.isCurrentRequest($0, rowKey: row.item?.key ?? ""), activityUnknown: false, machine: nil).label }
            }
        }
        let neutral = ["Permission request", "Question"]
        let waiting = ["Needs User permission", "Needs User answer"]
        XCTAssertEqual(try labels(json), waiting)
        XCTAssertEqual(try labels(json.replacingOccurrences(of: "p1", with: "p2")), ["Permission request", "Needs User answer"])
        XCTAssertEqual(try labels(json), waiting)
        // A stale status replaces no request.
        let stale = json.replacingOccurrences(of: "current", with: "stale")
        XCTAssertEqual(try labels(stale), waiting)
        XCTAssertEqual(try labels(stale.replacingOccurrences(of: "p1", with: "p2")), waiting)
        XCTAssertEqual(try labels(json.replacingOccurrences(of: "true", with: "false")), neutral)
    }

    func testRemoteAnswerEvidenceDoesNotClaimApplicationWhilePending() throws {
        let expectedEvidence = [
            ("saved", "Delivery to the worker machine is pending."),
            ("applied", "The worker machine applied your answer."),
            ("unconfirmed", "the app cannot confirm delivery."),
        ]
        for (fate, text) in expectedEvidence {
            let json = "{\"kind\":\"permission_ask\",\"title\":\"Approve command\",\"state\":\"answered\",\"answer_fate\":\"\(fate)\"}"
            let body = try APIClient.decoder().decode(ConversationBody.self, from: Data(json.utf8))
            XCTAssertTrue(body.answerSentence?.contains(text) == true, "Wrong evidence for \(fate)")
            switch fate {
            case "saved": XCTAssertEqual(body.answerSentence(machineName: "Mac 1"), "The home saved your answer. Delivery to Mac 1 is pending.")
            case "applied": XCTAssertEqual(body.answerSentence(machineName: "Mac 1"), "Mac 1 applied your answer.")
            default: XCTAssertEqual(body.answerSentence(machineName: "Mac 1"), body.answerSentence)
            }
        }
    }

    func testLatestRequiresDistanceAndDoesNotFlickerAtThreshold() {
        var policy = ConversationScrollPolicy()
        policy.beginGesture()
        policy.measure(distance: 0)
        XCTAssertFalse(policy.showLatest, "Touch-down is not distance")
        policy.measure(distance: 24)
        XCTAssertFalse(policy.showLatest)
        policy.measure(distance: 121)
        XCTAssertTrue(policy.showLatest)
        policy.measure(distance: 119)
        XCTAssertTrue(policy.showLatest, "A small reversal must not flicker")
        policy.measure(distance: 32)
        XCTAssertFalse(policy.showLatest)
        policy.endGesture(distance: 24)
        XCTAssertTrue(policy.shouldFollowContent)
    }

    func testLatestPreservesReturnThroughGrowthAndResumesFollowing() {
        var policy = ConversationScrollPolicy()
        policy.beginGesture()
        policy.endGesture(distance: 600)
        policy.receiveOutput()
        XCTAssertTrue(policy.hasNewOutput)
        XCTAssertFalse(policy.shouldFollowContent)
        policy.returnToLatest()
        XCTAssertTrue(policy.showLatest, "A tap has not landed yet")
        policy.measure(distance: 900)
        policy.receiveOutput()
        XCTAssertTrue(policy.returningToLatest)
        XCTAssertFalse(policy.shouldFollowContent, "Do not restart an in-flight animation")
        policy.finishReturn()
        XCTAssertTrue(policy.shouldFollowContent)
        XCTAssertFalse(policy.showLatest)
        XCTAssertFalse(policy.hasNewOutput)
        policy.measure(distance: 500)
        XCTAssertFalse(policy.showLatest, "A pre-alignment layout measurement must not detach following")
    }

    func testTapAtLatestOpensBelowAndFollowsAgainOnlyWhileLatestIsInSight() {
        // A tap that opened something past the bottom: output must not pull the reader away.
        var policy = ConversationScrollPolicy()
        policy.measure(distance: 0)
        policy.tap()
        XCTAssertFalse(policy.shouldFollowContent, "Growth from a tap must not pin the bottom edge")
        policy.measure(distance: 370)
        XCTAssertTrue(policy.showLatest)
        policy.receiveOutput()
        XCTAssertFalse(policy.shouldFollowContent)
        XCTAssertTrue(policy.hasNewOutput)
        // The row closed again at the bottom: the next output follows.
        policy.measure(distance: 0)
        policy.receiveOutput()
        XCTAssertTrue(policy.shouldFollowContent)
        XCTAssertFalse(policy.heldForTap)
        // A tap that left the newest line in sight: the next output follows as before.
        policy = ConversationScrollPolicy()
        policy.measure(distance: 0)
        policy.tap()
        policy.receiveOutput()
        XCTAssertTrue(policy.shouldFollowContent)
        XCTAssertFalse(policy.hasNewOutput)
        // A tap while reading older messages changes nothing about following.
        policy.beginGesture()
        policy.endGesture(distance: 500)
        policy.tap()
        XCTAssertFalse(policy.heldForTap)
    }

    func testLatestGestureInterruptsReturnAndKeepsReadingPosition() {
        var policy = ConversationScrollPolicy()
        policy.beginGesture()
        policy.endGesture(distance: 500)
        policy.returnToLatest()
        policy.beginGesture()
        policy.finishReturn()
        policy.endGesture(distance: 300)
        XCTAssertFalse(policy.returningToLatest)
        XCTAssertFalse(policy.shouldFollowContent)
        XCTAssertTrue(policy.showLatest)
        policy.receiveOutput()
        XCTAssertTrue(policy.hasNewOutput)
        policy.beginGesture()
        policy.endGesture(distance: -20)
        XCTAssertTrue(policy.shouldFollowContent)
        XCTAssertFalse(policy.hasNewOutput)
    }

    func testSpeechOnlyReleasesFinishedCaptureAndRejectsLateCallbacks() {
        var capture = ConversationSpeechDraft()
        let cancelled = capture.begin()
        capture.receive("Discard this", generation: cancelled)
        capture.cancel()
        let current = capture.begin()
        capture.receive(" Keep this\n", generation: current)
        capture.receive("Late old words", generation: cancelled)
        XCTAssertNil(capture.finish(generation: cancelled))
        XCTAssertEqual(capture.finish(generation: current), "Keep this")
        XCTAssertNil(capture.finish(generation: current))
    }

    /// An archive takes the composer away while the person records. The recorder then finishes.
    func testWordsHeardBeforeTheComposerLeavesReachTheDraft() throws {
        let model = ConversationModel()
        model.draft = "Water"
        let prefix = model.draft
        var capture = ConversationSpeechDraft()
        let recording = capture.begin()
        capture.receive("the beds tonight", generation: recording)
        model.updateSpeechTranscript(try XCTUnwrap(capture.finish(generation: recording)), prefix: prefix)
        XCTAssertEqual(model.draft, "Water the beds tonight")
    }

    func testSpeechTranscriptDoesNotLeaveAnEmptyLastLine() {
        let model = ConversationModel()
        model.updateSpeechTranscript("First line\nSecond line\n", prefix: "")
        XCTAssertEqual(model.draft, "First line\nSecond line")
        model.updateSpeechTranscript(" More words\r\n", prefix: "Existing draft\n")
        XCTAssertEqual(model.draft, "Existing draft More words")
        model.updateSpeechTranscript("\n", prefix: "Existing draft")
        XCTAssertEqual(model.draft, "Existing draft")
    }

    // The gaps follow the server's turn, as on the web: a message from another agent, a refused
    // one that names no sender, and a line outside every turn stay with the turn's rows. The
    // agent's text still arriving stands 32 under a message, 16 under a row and 8 under the turn's line.
    func testThreadGapsFollowTheServersTurn() throws {
        func text(_ words: String) -> String { #"[{"piece":"text","text":"\#(words)"}]"# }
        func row(_ key: String, _ sequence: Int, _ turn: String?, _ value: String) -> String {
            let turnKey = turn.map { #""\#($0)""# } ?? "null"
            return #"{"kind":"row","key":"\#(key)","turn_key":\#(turnKey),"order":{"sequence":\#(sequence),"slot":0},"body":{"kind":"inline","value":\#(value)}}"#
        }
        let sent = #"{"kind":"message_to_agent","recipient":{"kind":"ticket","id":"t_sync"},"content":\#(text("Where are you?"))}"#
        let items = [
            row("e1", 1, nil, #"{"kind":"prompt","sender_label":"owner","sender":{"kind":"owner","id":"owner"},"content":\#(text("Ask both"))}"#),
            #"{"kind":"turn","key":"turn:e1","order":{"sequence":1,"slot":1},"settled":true,"stopped":false,"duration_seconds":16,"tool_call_count":0,"folded_message_count":0}"#,
            row("e2", 2, "turn:e1", sent),
            row("e3", 3, "turn:e1", #"{"kind":"prompt","sender_label":"Release notes draft","sender":{"kind":"ticket","id":"t_notes"},"content":\#(text("In review."))}"#),
            row("e4", 4, "turn:e1", #"{"kind":"prompt_refused","sender_label":"Release notes draft","reason":"backend_rejected_prompt","content":\#(text("Still in review."))}"#),
            row("e5", 5, nil, #"{"kind":"system_notice","notice_text":"Claude could not save conversation history."}"#),
            row("e6", 6, "turn:e1", sent),
            row("e7", 7, "turn:e1", #"{"kind":"agent_message","to_owner":true,"content":\#(text("Both are moving."))}"#),
        ]
        let model = ConversationModel()
        model.lens = .full
        model.items = try APIClient.decoder().decode([ConversationItem].self, from: Data("[\(items.joined(separator: ","))]".utf8))
        let layout = model.threadLayout
        XCTAssertEqual(layout.shown.map { "\($0.id):\(Int(layout.gapAbove[$0.id] ?? -1))" },
                       ["e1:0", "turn:e1:32", "e2:8", "e3:0", "e4:0", "e5:0", "e6:0", "e7:16"])

        let live = ConversationRow(id: "live:v1", text: "Arriving", own: false, note: nil)
        let underMessage = ConversationThreadLayout(rows: model.rows + [live], lens: .full, openedTurns: [1: "turn:e1"])
        XCTAssertEqual(underMessage.gapAbove[live.id], 32)
        let underRow = ConversationThreadLayout(rows: model.rows.filter { $0.id != "e7" } + [live], lens: .full, openedTurns: [1: "turn:e1"])
        XCTAssertEqual(underRow.gapAbove[live.id], 16)
        // Under the turn's line it stands where the finished answer stands, so the end moves nothing.
        let underHead = ConversationThreadLayout(rows: Array(model.rows.prefix(2)) + [live], lens: .full, openedTurns: [1: "turn:e1"])
        XCTAssertEqual(underHead.gapAbove[live.id], 8)
    }

    func testProjectionUnwrapsInlineBodyAndKeepsDeferredReference() throws {
        let page = try APIClient.decoder().decode(ConversationPage.self, from: Data(Self.page.utf8))
        XCTAssertEqual(page.items.first?.body?.value?.text, "Hello")
        XCTAssertEqual(page.items.first?.id, "message-1")
        XCTAssertEqual(page.items.last?.body?.reference?.bodyId, "long")
        XCTAssertEqual(page.older?.order.sequence, 7)
    }
    // Sender attribution is public projection data, independent of delivery IDs.
    func testPromptAttributionSurvivesProjectionIntoTranscriptAndRestLine() async throws {
        for sender in ["owner", "Panels deployment recovery", "Chief", "Manager mgr_1"] {
            let body: [String: Any] = ["kind": "prompt", "sender_label": sender,
                                     "content": [["piece": "text", "text": "Continue the authorized step."]]]
            let item: [String: Any] = ["kind": "row", "key": "prompt", "body": ["kind": "inline", "value": body]]
            let service = ConversationStub(fate: "started")
            await service.setSnapshot(Self.snapshot([item]))
            let model = ConversationModel(); model.conversationID = "conv_1"
            await model.refresh(using: service, transcript: true)
            XCTAssertEqual(model.rows.first?.own, sender == "owner")
            XCTAssertEqual(model.rows.first?.senderLabel, sender == "owner" ? nil : sender)
            XCTAssertNil(model.rows.first?.note, "A delivered message shows no status")
            XCTAssertEqual(model.latestLine, "\(sender == "owner" ? "User" : sender): Continue the authorized step.")
        }
    }
    func testUnchangedPollRetainsProjectionButBodyAndOutgoingChangesRefreshIt() async throws {
        let model = ConversationModel(); model.conversationID = "conv_1"
        let service = ConversationStub(fate: "started")
        await service.setSnapshot(Self.snapshot([Self.item("reply", kind: "agent_message", text: "Before")]))
        await model.refresh(using: service, transcript: true)
        XCTAssertEqual(model.latestLine, "Before")
        let count = model.projectionBuildCount
        await model.refresh(using: service, transcript: true)
        XCTAssertEqual(model.rows.first?.text, "Before")
        XCTAssertEqual(model.latestLine, "Before")
        XCTAssertEqual(model.projectionBuildCount, count)
        await service.setSnapshot(Self.snapshot([Self.item("reply", kind: "agent_message", text: "After")]))
        await model.refresh(using: service, transcript: true)
        XCTAssertEqual(model.latestLine, "After")
        XCTAssertEqual(model.projectionBuildCount, count + 1)
        model.outgoing = [.init(id: "pending", text: "New")]
        XCTAssertEqual(model.latestLine, "User: New")
        XCTAssertEqual(model.projectionBuildCount, count + 2)
        model.expandedBodies["reply"] = try APIClient.decoder().decode(ConversationBody.self, from: Data(#"{"kind":"agent_message","content":[{"piece":"text","text":"Expanded"}]}"#.utf8))
        XCTAssertEqual(model.rows.first?.text, "Expanded")
        await service.setSnapshot(Self.snapshot([Self.item("reply", kind: "agent_message", text: "Fresh after reconnect")]))
        await model.refresh(using: service, transcript: true)
        XCTAssertNil(model.expandedBodies["reply"], "A new snapshot body invalidates the previous expansion")
        XCTAssertEqual(model.rows.first?.text, "Fresh after reconnect")
    }
    func testLiveReferenceReusesOnlyIdenticalBytesAndCoalescesRefreshDuringInFlightRead() async throws {
        let model = ConversationModel(); model.conversationID = "conv_1"; model.lens = .full
        let service = ConversationStub(fate: "started")
        let reference: [String: Any] = ["body_id": "live", "version": "v1", "byte_count": 10, "media_type": "text/markdown"]
        await service.setSnapshot(Self.snapshot([], live: ["turn_key": "turn", "reference": reference]))
        await model.refresh(using: service, transcript: true)
        await model.refresh(using: service, transcript: true)
        let firstReads = await service.liveReads
        XCTAssertEqual(firstReads, 1)
        var grown = reference; grown["byte_count"] = 20
        await service.setSnapshot(Self.snapshot([], live: ["turn_key": "turn", "reference": grown]))
        await model.refresh(using: service, transcript: true)
        let grownReads = await service.liveReads
        XCTAssertEqual(grownReads, 2)
        let beforeOverlap = await service.requestedLenses.count
        await service.holdNextSnapshot()
        let first = Task { await model.refresh(using: service, transcript: true) }
        while !(await service.snapshotHeld) { await Task.yield() }
        model.lens = .focus
        for _ in 0..<3 { await model.refresh(using: service, transcript: true) }
        await service.releaseSnapshot()
        await first.value
        let lenses = await service.requestedLenses
        XCTAssertEqual(lenses.suffix(2), [.full, .focus])
        XCTAssertEqual(lenses.count, beforeOverlap + 2)
    }
    // The bar follows its open tail: frames change the window without another transcript read.
    func testTailFramesUpdateWindowWithoutReadingTranscript() async throws {
        let model = ConversationModel(); model.conversationID = "conv_1"
        let service = ConversationStub(fate: "started")
        func ordered(_ id: String, _ sequence: Int, _ text: String) -> [String: Any] {
            var item = Self.item(id, kind: "agent_message", text: text); item["order"] = ["sequence": sequence, "slot": 0]; return item
        }
        // A socket frame as the server writes it: U+2028 is left unescaped in the text.
        func frame(_ event: String, _ value: [String: Any]) async throws -> ConversationTailFrame {
            let json = String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self).replacingOccurrences(of: "\\u2028", with: "\u{2028}")
            let envelope = try LiveEnvelope.parse(#"{"seq":1,"sub":"s1","kind":"\#(event)","data":\#(json)}"#)
            return try XCTUnwrap(try ConversationTailFrame(LiveEvent(kind: envelope.kind, data: try XCTUnwrap(envelope.data))))
        }
        var snapshot = try JSONSerialization.jsonObject(with: Data(Self.snapshot([ordered("a", 1, "First"), ordered("b", 2, "Second")]).utf8)) as! [String: Any]
        snapshot["coverage"] = ["through_sequence": 2]
        model.beginTail()
        let applied = await model.applyTail(try await frame("snapshot", snapshot), using: service)
        XCTAssertTrue(applied)
        XCTAssertEqual(model.latestLine, "Second")
        let status = snapshot["status"]!
        let changes: [String: Any] = ["kind": "changes", "lens": "focus", "from_sequence": 2, "coverage": ["through_sequence": 4],
            "upserts": [ordered("b", 2, "Second,\u{2028}edited"), ordered("c", 4, "Third")],
            "scope_changes": [["scope": ["kind": "timeline", "key": NSNull()], "item_keys": ["b", "c"], "removed_keys": []]],
            // The server marks the window invalidated with every removed row.
            "removed_keys": ["a"], "invalidated_scopes": [["kind": "timeline", "key": NSNull()]], "status": status]
        let changed = await model.applyTail(try await frame("changes", changes), using: service)
        XCTAssertTrue(changed, "A removed row applies without reopening the stream")
        XCTAssertEqual(model.items.map(\.key), ["b", "c"])
        XCTAssertEqual(model.rows.map(\.text), ["Second,\u{2028}edited", "Third"])
        let reads = await service.requestedLenses
        XCTAssertTrue(reads.isEmpty, "A tail frame never reads the transcript again")
    }
    // The phone once drew only its own messages: a failed streaming-text read threw away the
    // rows of the same frame, and messages it knew first stayed above the server's rows.
    func testServerRowsStayInServerOrderWhenSideReadsFail() async throws {
        let model = ConversationModel(); model.conversationID = "conv_1"
        let service = ConversationStub(fate: "started")
        await service.failSideReads()
        let held = #"{"backend_key":"codex","held_prompts":[{"held_prompt_id":"held-1","sender_message_id":"held-1","text":"Waiting"}]}"#
        model.applyConfiguration(try APIClient.decoder().decode(ConversationConfiguration.self, from: Data(held.utf8)))
        func ordered(_ id: String, _ sequence: Int, _ text: String) -> [String: Any] {
            var item = Self.item(id, kind: "agent_message", text: text); item["order"] = ["sequence": sequence, "slot": 0]; return item
        }
        let live: [String: Any] = ["turn_key": "turn", "reference": ["body_id": "live", "version": "v1", "byte_count": 10, "media_type": "text/plain"]]
        var snapshot = try JSONSerialization.jsonObject(with: Data(Self.snapshot([ordered("a", 1, "First"), ordered("b", 2, "Second")], live: live).utf8)) as! [String: Any]
        snapshot["coverage"] = ["through_sequence": 2]
        model.lens = .full
        model.beginTail()
        let applied = await model.applyTail(.snapshot(try APIClient.decoder().decode(ConversationSnapshot.self, from: JSONSerialization.data(withJSONObject: snapshot))), using: service)
        XCTAssertTrue(applied, "Failed side reads do not fail the frame")
        XCTAssertEqual(model.rows.map(\.text), ["First", "Second"], "Server rows in server order. The queued message waits in the tray")
        await model.settleSideReads()
        XCTAssertEqual(model.rows.map(\.text), ["First", "Second"], "The failed reads leave the rows")
        let reads = await service.liveReads
        XCTAssertEqual(reads, 1)
    }
    // The 4 s fallback read can end after the tail's first snapshot. Its older page must not
    // replace the tail's rows: later frames build on them and never resend them.
    func testFallbackReadThatEndsAfterTheTailSnapshotKeepsTheTailRows() async throws {
        let model = ConversationModel(); model.conversationID = "conv_1"
        let service = ConversationStub(fate: "started")
        func ordered(_ id: String, _ sequence: Int, _ text: String) -> [String: Any] {
            var item = Self.item(id, kind: "agent_message", text: text); item["order"] = ["sequence": sequence, "slot": 0]; return item
        }
        await service.setSnapshot(Self.snapshot([ordered("old", 1, "Older page")]))
        await service.holdNextSnapshot()
        model.beginTail()
        let fallback = Task { await model.refresh(using: service, transcript: true) }
        while !(await service.snapshotHeld) { await Task.yield() }
        var snapshot = try JSONSerialization.jsonObject(with: Data(Self.snapshot([ordered("a", 1, "First"), ordered("b", 2, "Second")]).utf8)) as! [String: Any]
        snapshot["coverage"] = ["through_sequence": 2]
        let applied = await model.applyTail(.snapshot(try APIClient.decoder().decode(ConversationSnapshot.self, from: JSONSerialization.data(withJSONObject: snapshot))), using: service)
        XCTAssertTrue(applied)
        await service.releaseSnapshot()
        await fallback.value
        XCTAssertEqual(model.rows.map(\.text), ["First", "Second"])
    }
    // The live snapshot can also land after the fallback's answer arrives, while the fallback
    // waits to admit it. The fallback must still stand down.
    func testFallbackReadAdmittedAfterTheTailSnapshotKeepsTheTailRows() async throws {
        let model = ConversationModel(); model.conversationID = "conv_1"
        let service = ConversationStub(fate: "started")
        func ordered(_ id: String, _ sequence: Int, _ text: String) -> [String: Any] {
            var item = Self.item(id, kind: "agent_message", text: text); item["order"] = ["sequence": sequence, "slot": 0]; return item
        }
        await service.setSnapshot(Self.snapshot([ordered("old", 1, "Older page")]))
        var snapshot = try JSONSerialization.jsonObject(with: Data(Self.snapshot([ordered("a", 1, "First"), ordered("b", 2, "Second")]).utf8)) as! [String: Any]
        snapshot["coverage"] = ["through_sequence": 2]
        let live = try APIClient.decoder().decode(ConversationSnapshot.self, from: JSONSerialization.data(withJSONObject: snapshot))
        model.beginTail()
        var landed = false
        model.afterBodySizesForTesting = { [weak model] in
            guard !landed, let model else { return }
            landed = true
            let applied = await model.applyTail(.snapshot(live), using: service)
            XCTAssertTrue(applied)
        }
        await model.refresh(using: service, transcript: true)
        XCTAssertTrue(landed)
        XCTAssertEqual(model.rows.map(\.text), ["First", "Second"])
    }
    private func conversationCorpus() throws -> [String: Any] {
#if SWIFT_PACKAGE
        let url = try XCTUnwrap(Bundle.module.url(forResource: "conversation-wire", withExtension: "json", subdirectory: "Fixtures"))
#else
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "conversation-wire", withExtension: "json"))
#endif
        return try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    // Decoding can succeed even when the phone then drops a row or shows Full's work in Focus.
    func testFocusKeepsServerRowsAndUpdatesWorkInPlace() async throws {
        let corpus = try conversationCorpus()
        let model = ConversationModel(); model.conversationID = "conv_1"
        let service = ConversationStub(fate: "started")
        func open(_ lens: ConversationLens) async throws -> ConversationSnapshot {
            model.lens = lens
            if lens != .full { XCTAssertTrue(model.rows.isEmpty, "A wider stop must not leak through while a narrower one loads") }
            let data = try JSONSerialization.data(withJSONObject: [
                "page": try XCTUnwrap(corpus["page:\(lens.rawValue):timeline:stopped=false"]),
                "status": try XCTUnwrap(corpus["status:\(lens.rawValue):running=true"]),
                "coverage": ["through_sequence": 44],
                "supported_lenses": ["focus", "team", "full"]
            ])
            let snapshot = try APIClient.decoder().decode(ConversationSnapshot.self, from: data)
            model.beginTail()
            let applied = await model.applyTail(.snapshot(snapshot), using: service)
            XCTAssertTrue(applied)
            return snapshot
        }
        _ = try await open(.full)
        XCTAssertEqual(model.rows.first { $0.body?.kind == "message_to_agent" }?.presentation, .message)
        XCTAssertEqual(model.lenses, [.focus, .team, .full], "The snapshot names the stops the switch offers")
        // Team keeps every row the server sends: messages between agents and this agent's proposals.
        let team = try await open(.team)
        XCTAssertEqual(model.rows.compactMap(\.item).filter { $0.kind == "row" }.map(\.key),
                       team.page.items.filter { $0.kind == "row" }.map(\.key))
        XCTAssertEqual(model.rows.filter { $0.body?.kind.hasPrefix("proposal_") == true }.map(\.text),
                       ["Proposed What Changes", "Sent back Brief"])
        let focus = try await open(.focus)
        let keys = focus.page.items.filter { $0.kind == "row" }.map(\.key)
        XCTAssertEqual(model.rows.compactMap(\.item).filter { $0.kind == "row" }.map(\.key), keys)
        let blocked = try XCTUnwrap(model.rows.first { $0.body?.kind == "safety_check_refused" })
        XCTAssertTrue(blocked.text.contains(try XCTUnwrap(blocked.body?.toolName)))
        XCTAssertTrue(blocked.text.contains(try XCTUnwrap(blocked.body?.reason)))
        let task = try XCTUnwrap(model.rows.first { $0.body?.kind == "background_task_started" && $0.body?.taskStatus != nil })
        XCTAssertTrue(task.text.contains(try XCTUnwrap(task.body?.taskStatus)))
        XCTAssertTrue(model.rows.contains { $0.body?.kind == "prompt" && !$0.own && $0.body?.workerStep != nil })
        XCTAssertFalse(model.rows.contains { $0.body?.kind == "message_to_agent" }, "Messages between agents stay in Full")

        // The corpus has no standalone tool call. A subagent uses that shape in both frames.
        for (sequence, state) in [(45, "running"), (46, "completed")] {
            let json = #"{"kind":"row","key":"e45","row_kind":"tool_call","order":{"sequence":45,"slot":1},"body":{"kind":"inline","value":{"kind":"tool_call","title":"Agent","launches_subagent":true,"status":"\#(state)"}}}"#
            let agent = try APIClient.decoder().decode(ConversationItem.self, from: Data(json.utf8))
            let delta = ConversationTailChanges(lens: "focus", fromSequence: sequence - 1, coverage: .init(throughSequence: sequence),
                upserts: [agent], scopeChanges: [.init(scope: .init(kind: "timeline", key: nil), itemKeys: [agent.key], removedKeys: [])],
                removedKeys: [], invalidatedScopes: [], status: focus.status)
            let applied = await model.applyTail(.changes(delta), using: service)
            XCTAssertTrue(applied)
            XCTAssertEqual(model.rows.filter { $0.id == agent.key }.map { $0.body?.status }, [state])
        }
    }

    /// A monitor can arrive before its parent. The completion also starts a reply turn.
    /// Both the live update and a fresh page must put the result only in that parent's card.
    func testBackgroundTaskStaysInsideItsSubagentAcrossTurns() async throws {
        let model = ConversationModel()
        model.conversationID = "conv_1"
        model.lens = .focus
        let service = ConversationStub(fate: "started")
        func snapshot(_ rows: String, through: Int) throws -> ConversationSnapshot {
            let json = """
            {"page":{"items":[\(rows)]},"status":{"authority":"current","turn_running":false,"rest":{"plan_progress":{}}},
             "coverage":{"through_sequence":\(through)}}
            """
            return try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(json.utf8))
        }
        let start = #"""
        {"kind":"row","key":"child","parent_task_key":"parent","order":{"sequence":1,"slot":0},"body":{"kind":"inline","value":
         {"kind":"background_task_started","task_id":"monitor","task_description":"Watch results"}}}
        """#
        let initial = try snapshot(start, through: 1)
        model.beginTail()
        let opened = await model.applyTail(.snapshot(initial), using: service)
        XCTAssertTrue(opened)
        XCTAssertEqual(model.threadLayout.map(\.id), ["child"], "Keep work visible until its parent arrives")
        let settled = try snapshot(#"""
        {"kind":"row","key":"child","parent_task_key":"parent","order":{"sequence":1,"slot":0},"body":{"kind":"inline","value":
         {"kind":"background_task_started","task_id":"monitor","task_description":"Watch results","task_status":"stopped"}}},
        {"kind":"row","key":"parent","row_kind":"background_task_started","order":{"sequence":2,"slot":0},"body":{"kind":"inline","value":
         {"kind":"background_task_started","task_id":"study","task_description":"File the study","launches_subagent":true,"task_status":"completed"}}},
        {"kind":"row","key":"failed","parent_task_key":"parent","order":{"sequence":3,"slot":0},"body":{"kind":"inline","value":
         {"kind":"background_task_started","task_id":"export","task_description":"Export reels","task_status":"failed"}}},
        {"kind":"row","key":"other","order":{"sequence":4,"slot":0},"body":{"kind":"inline","value":
         {"kind":"background_task_started","task_id":"other","task_description":"Watch results","task_status":"completed"}}},
        {"kind":"turn","key":"turn:e5","order":{"sequence":5,"slot":1},"settled":true,"duration_seconds":4},
        {"kind":"row","key":"reply","turn_key":"turn:e5","order":{"sequence":6,"slot":0},"body":{"kind":"inline","value":
         {"kind":"agent_message","content":[{"piece":"text","text":"Filed."}]}}}
        """#, through: 6)
        let items = settled.page.items
        let delta = ConversationTailChanges(lens: "focus", fromSequence: 1, coverage: .init(throughSequence: 6),
            upserts: items, scopeChanges: [.init(scope: .init(kind: "timeline", key: nil), itemKeys: items.map(\.key), removedKeys: [])],
            removedKeys: [], invalidatedScopes: [], status: settled.status)
        for frame in [ConversationTailFrame.changes(delta), .snapshot(settled)] {
            let applied = await model.applyTail(frame, using: service)
            XCTAssertTrue(applied)
            let layout = model.threadLayout
            XCTAssertEqual(layout.map(\.id), ["parent", "other", "reply", "turn:e5"])
            let tasks = try XCTUnwrap(layout.steps["parent"])
            XCTAssertEqual(tasks.map(\.id), ["child", "failed"])
            let outcomes = try tasks.map { task in
                ConversationItemPresentation.backgroundTask(try XCTUnwrap(task.body), gone: false).ended
            }
            XCTAssertEqual(outcomes, ["Stopped", "Failed"])
        }
    }

    /// A Worker step opener draws each decision as its own line, with its note, and folds the
    /// Worker brief. Focus keeps the owner's send-back with its note and picture; Full adds the
    /// Chief's approval without a note, and the brief.
    func testWorkerStepOpenerDrawsDecisionsAndFoldsTheBrief() throws {
        let corpus = try conversationCorpus()
        func opener(_ lens: ConversationLens) throws -> ConversationBody.WorkerStep {
            let page = try APIClient.decoder().decode(ConversationPage.self, from: JSONSerialization.data(
                withJSONObject: try XCTUnwrap(corpus["page:\(lens.rawValue):timeline:stopped=false"])))
            return try XCTUnwrap(page.items.compactMap { $0.body?.value?.workerStep }.first)
        }
        let focus = ConversationItemPresentation.workerStep(try opener(.focus), lens: .focus)
        XCTAssertEqual(focus.decisions.map(\.fieldLabel), ["Plan"])
        XCTAssertNil(focus.brief, "Focus shows no Worker brief")
        let decision = try XCTUnwrap(focus.decisions.first)
        XCTAssertEqual(decision.note, "Shorter, please.")
        XCTAssertEqual(decision.attachments.map(\.fileName), ["shot.png"])
        let line = ConversationItemPresentation.stepDecision(decision)
        XCTAssertEqual(line.label, "Sent back Plan")
        XCTAssertEqual(line.preview, "by User")
        XCTAssertEqual(line.mark, .icon(.sendBack))
        let full = ConversationItemPresentation.workerStep(try opener(.full), lens: .full)
        XCTAssertEqual(full.decisions.map { ConversationItemPresentation.stepDecision($0).label },
                       ["Sent back Plan", "Approved Wireframe"])
        XCTAssertEqual(full.decisions.map { ConversationItemPresentation.stepDecision($0).preview }, ["by User", "by The Boss"])
        let failed = ConversationItemPresentation.workerStep(try opener(.full), lens: .focus, failed: true)
        XCTAssertEqual(failed.decisions, full.decisions, "A refusal must retain even The Boss’s approval without a note")
        XCTAssertNil(failed.brief)
        XCTAssertNil(full.decisions.last?.note)
        XCTAssertEqual(full.brief, "Work ticket t_abc — the brief.")
        XCTAssertEqual(ConversationItemPresentation.workerBrief(try XCTUnwrap(full.brief)).label, "Worker brief")
    }

    /// Every page, item and status shape that the server writes now, from
    /// server/conversation/views/testing/phone_wire_corpus.ts, decodes whole.
    func testEveryConversationShapeTheServerWritesDecodes() throws {
        let corpus = try conversationCorpus()
        var pages = 0, statuses = 0
        for (name, document) in corpus.sorted(by: { $0.key < $1.key }) {
            let data = try JSONSerialization.data(withJSONObject: document)
            if name.hasPrefix("page:") {
                let page = try APIClient.decoder().decode(ConversationPage.self, from: data)
                XCTAssertEqual(page.items.count, ((document as? [String: Any])?["items"] as? [Any])?.count, name)
                XCTAssertFalse(page.items.contains { $0.rowKind == "unsupported" }, "\(name) holds an item this build cannot read")
                pages += 1
            } else if name.hasPrefix("status:") {
                _ = try APIClient.decoder().decode(ConversationStatus.self, from: data)
                statuses += 1
            } else if name == "held_prompts" {
                let held = try APIClient.decoder().decode([ConversationConfiguration.HeldPrompt].self, from: data)
                XCTAssertEqual(held.map(\.text), ["Plain words", "Words and a file"])
            }
        }
        XCTAssertGreaterThan(pages, 10); XCTAssertEqual(statuses, 3 * ConversationLens.allCases.count)
        // A shape this build does not know costs its own row only.
        let unknown = #"{"items":[{"kind":"row","key":"e1","order":{"sequence":1,"slot":0},"body":{"kind":"inline","value":{"kind":"prompt","content":[{"piece":"text","text":"Kept"}]}}},{"kind":"future_kind","key":"e2","order":{"sequence":2,"slot":0},"body":7}],"older":null}"#
        let page = try APIClient.decoder().decode(ConversationPage.self, from: Data(unknown.utf8))
        XCTAssertEqual(page.items.map(\.key), ["e1", "e2"])
        XCTAssertEqual(page.items.last?.body?.value?.text, ConversationItem.unsupportedText)
    }
    /// The phone says the same words as the web for the same tool calls. The cases are
    /// web/tests/tool-call-presentation.test.ts; the Swift port has no other check.
    func testToolCallsAndRunsSayWhatTheWebSays() throws {
        func call(_ title: String, _ kind: String, _ started: String?, _ detail: String?, _ status: String = "completed") throws -> ConversationToolCall {
            var body: [String: Any] = ["kind": "tool_call", "title": title, "tool_kind": kind, "status": status]
            if let started { body["started_detail"] = started }
            if let detail { body["detail"] = detail }
            return ConversationToolCall(try APIClient.decoder().decode(ConversationBody.self, from: JSONSerialization.data(withJSONObject: body)))
        }
        func said(_ c: ConversationToolCall) -> [String?] { let l = ConversationToolPresentation.line(c); return [l.label, l.preview, l.ended] }
        XCTAssertEqual(said(try call("bash -lc 'go test ./internal/push/...'", "execute", "/w", "ok")), ["Ran", "go test ./internal/push/...", nil])
        XCTAssertEqual(said(try call("Read", "Read", #"{"file_path":"/srv/panels/server/conversation/record/data/store.ts"}"#, "1\tx")), ["Read", "…/data/store.ts", nil])
        XCTAssertEqual(said(try call("Write", "Write", #"{"file_path":"/srv/p/web/src/x/search.ts"}"#, "File created successfully at: /srv/p/web/src/x/search.ts")), ["Created", "…/x/search.ts", nil])
        XCTAssertEqual(said(try call("WebFetch", "WebFetch", #"{"url":"https://www.sqlite.org/fts5.html#the_bm25_function","prompt":"x"}"#, "y"))[0...1], ["Fetched", "sqlite.org/fts5.html#the_bm25_function"])
        XCTAssertEqual(said(try call("mcp__github__search_code", "other", #"{"q":"x"}"#, "hit"))[0...1], ["Used", "github · search_code"])
        let todos = #"{"todos":[{"content":"Schema step","status":"completed","activeForm":"Writing the schema step"},{"content":"Ranking query","status":"in_progress","activeForm":"Writing the query"},{"content":"Route","status":"pending","activeForm":"Adding the route"}]}"#
        let todo = ConversationToolPresentation.line(try call("TodoWrite", "think", todos, "Todos have been modified successfully."))
        XCTAssertEqual([todo.label, todo.preview], ["Updated to-dos", "1 of 3 done · Writing the query"])
        XCTAssertEqual(todo.ownDetail, .some("✓ Schema step\n→ Ranking query\n○ Route"))
        XCTAssertFalse(todo.previewIsLiteral)
        // A search that exits 1 with no output found nothing; one that said why failed.
        XCTAssertEqual(said(try call("bash -lc 'rg -n \"rate|limit\" server/share'", "execute", "/w", "", "failed"))[2], "No matches")
        XCTAssertEqual(said(try call("rg x missing/", "execute", "/w", "rg: missing/: No such file or directory", "failed"))[2], "Failed")
        XCTAssertEqual(said(try call("go test ./...", "execute", "/w", nil, "running"))[0], "Running")
        XCTAssertTrue(ConversationToolPresentation.line(try call("Task", "think", #"{"description":"Find the flaky test"}"#, "ok")).subagent)

        let run = [try call("npm test", "execute", nil, "ok"), try call("git status", "execute", nil, "ok"),
                   try call("Read", "read", #"{"file_path":"/a/b.ts"}"#, "ok")]
        XCTAssertEqual(ConversationToolPresentation.runSentence(calls: run, total: 3, counted: nil).sentence, "Ran 2 commands, read 1 file")
        XCTAssertEqual(ConversationToolPresentation.runSentence(calls: [run[0]], total: 5, counted: nil).sentence, "5 tool calls")
        // A closed run the phone holds none of reads the server's count (call_summary in the wire corpus).
        let corpus = try conversationCorpus()
        let groups = try corpus.filter { $0.key.hasPrefix("page:") }.flatMap { try APIClient.decoder().decode(ConversationPage.self, from: JSONSerialization.data(withJSONObject: $0.value)).items }
        let counted = try XCTUnwrap(groups.compactMap(\.callSummary).first)
        let total = counted.kinds.reduce(0) { $0 + $1.count }
        let closed = ConversationToolPresentation.runSentence(calls: [], total: total, counted: counted)
        XCTAssertEqual([closed.sentence, String(closed.failed)], ["Ran 1 command, read 1 file", "1"])

        // Edges, from the web's run phrases and summary limit (toolCallPresentation/index.ts).
        func sentence(_ calls: [ConversationToolCall]) -> String { ConversationToolPresentation.runSentence(calls: calls, total: calls.count, counted: nil).sentence }
        XCTAssertEqual(ConversationToolPresentation.runSentence(calls: [], total: 0, counted: nil).sentence, "0 tool calls")
        let edit = try call("Edit", "edit", #"{"file_path":"/a/c.ts"}"#, "ok")
        let grep = try call("Grep", "search", #"{"pattern":"x"}"#, "Found 1 file")
        XCTAssertEqual(sentence(run + [edit, grep]), "Ran 2 commands, read 1 file, edited 1 file, 1 other step")
        let mcp = try call("mcp__weather__forecast", "other", #"{"city":"x"}"#, "ok")
        XCTAssertEqual(sentence([mcp, mcp]), "Used 2 tools")
        XCTAssertEqual(sentence([run[0], mcp]), "Ran 1 command, 1 other step")
        let fetch = try call("WebFetch", "fetch", #"{"url":"https://example.com/a"}"#, "y")
        let delete = try call("Delete", "delete", #"{"file_path":"/a/old.ts"}"#, "ok")
        XCTAssertEqual(sentence([grep, grep, fetch, fetch, delete, delete]), "Searched 2 times, fetched 2 pages, deleted 2 files")
        let long = "npm run test -- --reporter=verbose --coverage --testNamePattern='conversation item rows read as one sentence'"
        let longLine = ConversationToolPresentation.line(try call("Bash", "execute", #"{"command":"\#(long)"}"#, "ok"))
        XCTAssertEqual(longLine.preview, String(long.prefix(79)).trimmingCharacters(in: .whitespaces) + "…")
        XCTAssertEqual(longLine.preview?.count, 80)
        let two = "update Wren/Export/ExportImporter.swift\nupdate WrenTests/ExportTests.swift"
        XCTAssertEqual(said(try call("Change 2 files", "edit", two, two))[0...1], ["Edited 2 files", "ExportImporter.swift, ExportTests.swift"])
        XCTAssertEqual(said(try call("Change Wren/Export/ExportV2Writer.swift", "edit", "add Wren/Export/ExportV2Writer.swift", "add Wren/Export/ExportV2Writer.swift"))[0...1],
                       ["Created", "Wren/Export/ExportV2Writer.swift"])
        // A count that lags a live run keeps its failures, and the row keeps its last counted line.
        let lagging = ConversationItem.CallSummary(kinds: [.init(kind: "execute", count: 4)], failedCount: 2)
        let live = ConversationToolPresentation.runSentence(calls: [run[0]], total: 5, counted: lagging)
        XCTAssertEqual([live.sentence, String(live.failed)], ["5 tool calls", "2"])
        let memo = ConversationRunLineMemo()
        XCTAssertEqual(memo.line(ConversationToolPresentation.runSentence(calls: [], total: 4, counted: lagging)).sentence, "Ran 4 commands")
        XCTAssertEqual(memo.line(live).sentence, "Ran 4 commands")
        XCTAssertEqual(memo.line(live).failed, 2)
    }

    /// Full keeps a live run's newest call and any call still running, so the run's line keeps
    /// a step to name and its ring while newer rows are on their way.
    func testLiveRunKeepsItsNewestAndRunningCalls() throws {
        func item(_ value: [String: Any]) throws -> ConversationItem {
            try APIClient.decoder().decode(ConversationItem.self, from: JSONSerialization.data(withJSONObject: value))
        }
        func call(_ key: String, _ sequence: Int, _ status: String) throws -> ConversationItem {
            try item(["kind": "row", "key": key, "row_kind": "tool_call", "turn_key": "turn", "work_group_key": "group",
                      "order": ["sequence": sequence, "slot": 1],
                      "body": ["kind": "inline", "value": ["kind": "tool_call", "title": "Step \(key)", "status": status]]])
        }
        func group(latest: String, settled: Bool) throws -> ConversationItem {
            try item(["kind": "work_group", "key": "group", "turn_key": "turn", "order": ["sequence": 1, "slot": 0],
                      "entry_count": 5, "latest_entry_key": latest, "settled": settled])
        }
        let model = ConversationModel(); model.lens = .full
        // The named newest call has not arrived: the newest at hand stays, with the one still running.
        model.items = [try group(latest: "e5", settled: false), try call("e2", 2, "running"), try call("e3", 3, "completed"), try call("e4", 4, "completed")]
        XCTAssertEqual(model.rows.map(\.id), ["group", "e2", "e4"])
        // The named call arrives finished; the earlier call still runs and keeps the ring.
        model.items.append(try call("e5", 5, "completed"))
        XCTAssertEqual(model.rows.map(\.id), ["group", "e2", "e5"])
        // A settled run keeps its calls in its card.
        model.items[0] = try group(latest: "e5", settled: true)
        XCTAssertEqual(model.rows.map(\.id), ["group"])
    }

    func testTailGapResetOrChangedEpochNeedsFreshSnapshot() async throws {
        let model = ConversationModel(); model.conversationID = "conv_1"
        let service = ConversationStub(fate: "started")
        let snapshotJSON = try JSONSerialization.jsonObject(with: Data(Self.snapshot([]).utf8)) as! [String: Any]
        var withCoverage = snapshotJSON; withCoverage["coverage"] = ["through_sequence": 5]
        func decode(_ value: [String: Any]) throws -> ConversationTailChanges {
            try APIClient.decoder().decode(ConversationTailChanges.self, from: JSONSerialization.data(withJSONObject: value))
        }
        func changes(from: Int, status: Any? = nil, invalidated: [[String: Any]] = []) throws -> ConversationTailFrame {
            .changes(try decode(["lens": "focus", "from_sequence": from, "coverage": ["through_sequence": from + 1], "upserts": [], "scope_changes": [],
                                  "removed_keys": [], "invalidated_scopes": invalidated, "status": status ?? snapshotJSON["status"]!]))
        }
        model.beginTail()
        let beforeSnapshot = await model.applyTail(try changes(from: 0), using: service)
        XCTAssertFalse(beforeSnapshot, "Changes need the stream's own snapshot first")
        let snapshot = try APIClient.decoder().decode(ConversationSnapshot.self, from: JSONSerialization.data(withJSONObject: withCoverage))
        let admitted = await model.applyTail(.snapshot(snapshot), using: service)
        XCTAssertTrue(admitted)
        let gap = await model.applyTail(try changes(from: 4), using: service)
        XCTAssertFalse(gap)
        XCTAssertNil(model.tailAfterSequence)
        _ = await model.applyTail(.snapshot(snapshot), using: service)
        let invalidated = await model.applyTail(try changes(from: 5, invalidated: [["kind": "timeline", "key": NSNull()]]), using: service)
        XCTAssertFalse(invalidated)
        _ = await model.applyTail(.snapshot(snapshot), using: service)
        var restarted = snapshotJSON["status"] as! [String: Any]; restarted["runtime_epoch"] = "later"
        let epoch = await model.applyTail(try changes(from: 5, status: restarted), using: service)
        XCTAssertFalse(epoch)
        let reset = await model.applyTail(.reset, using: service)
        XCTAssertFalse(reset)
        XCTAssertNil(model.tailAfterSequence)
        _ = await model.applyTail(.snapshot(snapshot), using: service)
        let continued = await model.applyTail(try changes(from: 5), using: service)
        XCTAssertTrue(continued)
    }
    /// F8 of "Find iPhone regressions and faults". Risk: the User's own send leaves them where they
    /// were reading, so the message lands out of sight. Each send that draws a message is a move
    /// to the end, as on the web, including one whose delivery is not yet known.
    func testEachOwnSendThatDrawsAMessageIsAMoveToTheEnd() async {
        let model = ConversationModel()
        model.draft = " \n "
        _ = await model.send(to: .chief, using: ConversationStub(fate: "started"))
        XCTAssertEqual(model.ownSends, 0, "A send that draws nothing moves nothing")
        model.draft = "First"
        _ = await model.send(to: .chief, using: ConversationStub(fate: "started"))
        XCTAssertEqual(model.ownSends, 1)
        model.draft = "Second"
        let accepted = await model.send(to: .chief, using: ConversationStub(fate: "uncertain"))
        XCTAssertFalse(accepted)
        XCTAssertEqual(model.ownSends, 2, "An uncertain send drew its message too")
    }

    /// The User's rule (21 Dec): an update that clears on its own in about a second leaves no line
    /// and no gap under the message, and does not mark Latest. Failures and longer waits stay.
    func testOnlyLastingNotesAreDrawnUnderMessagesAndSteps() throws {
        var body = try APIClient.decoder().decode(ConversationBody.self, from: Data(#"{"kind":"prompt_uncertain"}"#.utf8))
        let staff = ConversationItemPresentation.messageReceived(body, name: "The Boss")
        XCTAssertEqual(staff.label, "Message")
        XCTAssertEqual(staff.preview, "from The Boss")
        XCTAssertNil(staff.ended)
        let accepted = try APIClient.decoder().decode(ConversationBody.self, from: Data(#"{"kind":"prompt"}"#.utf8))
        XCTAssertEqual(staff, ConversationItemPresentation.messageReceived(accepted, name: "The Boss"))
        body.workerStep = .init(decisions: [], brief: "Start", briefAttachments: [])
        let step = ConversationRow(id: "step", text: "Start", own: false, note: ConversationDelivery.unconfirmedNote, body: body)
        XCTAssertNil(step.drawnNote)
        var refused = try APIClient.decoder().decode(ConversationBody.self, from: Data(#"{"kind":"prompt_refused"}"#.utf8))
        XCTAssertEqual(ConversationItemPresentation.messageReceived(refused, name: "The Boss").ended, "Not delivered")
        refused.workerStep = body.workerStep
        XCTAssertEqual(ConversationRow(id: "step", text: "Start", own: false, note: "Not delivered", body: refused).drawnNote, "Not delivered")
        XCTAssertNil(ConversationRow(id: "m", text: "Hi", own: true, note: ConversationDelivery.unconfirmedNote).drawnNote)
        XCTAssertEqual(ConversationRow(id: "m", text: "Hi", own: true, note: "Not delivered").drawnNote, "Not delivered")
        XCTAssertEqual(ConversationRow(id: "m", text: "Hi", own: true, note: ConversationItemPresentation.discardedNote).drawnNote,
                       ConversationItemPresentation.discardedNote, "A discarded message keeps its note")
        XCTAssertNil(ConversationRow(id: "m", text: "Hi", own: true, note: nil).drawnNote)
        XCTAssertNil(ConversationRow(id: "r", text: "Done", own: false, note: "Delivery unconfirmed").drawnNote, "Only the User's messages and steps carry notes")
    }

    /// Uncertain, and a fate this build does not know, keep the outcome without a caption or retry.
    func testUncertainOrUnknownSendShowsUnconfirmedAndDoesNotRetry() async {
        let blankModel = ConversationModel()
        blankModel.draft = " \n "
        let blank = await blankModel.send(to: .chief, using: ConversationStub(fate: "uncertain"))
        XCTAssertFalse(blank)
        for fate in ["uncertain", "handed_to_a_future_relay"] {
            let model = ConversationModel()
            let service = ConversationStub(fate: fate)
            model.draft = "Keep my words"
            let result = await model.send(to: .chief, using: service)
            XCTAssertFalse(result, fate)
            XCTAssertEqual(model.outgoing.first?.text, "Keep my words")
            XCTAssertEqual(model.outgoing.first?.note, "Delivery unconfirmed", fate)
            XCTAssertFalse(model.outgoing.first?.retryable ?? true, fate)
            XCTAssertEqual(model.draft, "")
            let calls = await service.calls
            XCTAssertEqual(calls, 1, fate)
        }
    }
    func testSuppressedDeliveryIsExplicitAndDoesNotRetry() async {
        let model = ConversationModel()
        let service = ConversationStub(fate: "suppressed")
        model.draft = "Stale notice"
        let sent = await model.send(to: .chief, using: service)
        XCTAssertFalse(sent)
        XCTAssertEqual(model.outgoing.first?.note, "Not delivered · no longer current")
        let calls = await service.calls
        XCTAssertEqual(calls, 1)
    }
    func testAcceptedMessageReconcilesBySenderIDWithoutDuplicate() async throws {
        let model = ConversationModel()
        let service = ConversationStub(fate: "accepted")
        model.draft = "Hello"
        let sent = await model.send(to: .ticket("t_1"), using: service)
        XCTAssertTrue(sent)
        XCTAssertEqual(model.conversationID, "conv_1")
        let localID = try XCTUnwrap(model.outgoing.first?.id)
        await model.refresh(using: service, transcript: true)
        XCTAssertEqual(model.items.first?.id, localID)
        XCTAssertTrue(model.outgoing.isEmpty)
        XCTAssertEqual(model.status?.line, "Reading the code")
    }
    func testSendAdapterEncodesOwnerDoorAndStableIdentityUsingStubOnly() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ConversationRequestStub.self]
        let api = APIClient(baseURL: URL(string: "https://conversation.invalid")!, session: URLSession(configuration: configuration))
        let content = try await ConversationImagePreparation.prepare([
            .init(text: "Hello"),
            .init(piece: "image", data: try Self.heicPhoto().base64EncodedString(), mediaType: "image/heic", fileName: "Picture.heic")
        ])
        let message = ConversationSend(conversationId: "conv_1", content: content, senderMessageId: "message-1", sentAtUnixMilliseconds: 123)
        let delivery = try await api.sendConversation(.manager("si_1"), message: message)
        XCTAssertEqual(delivery.fate, "queued")
        let request = try XCTUnwrap(ConversationRequestStub.request)
        XCTAssertEqual(request.url?.path, "/api/managers/si_1/conversation/send")
        XCTAssertEqual(request.httpMethod, "POST")
        let stream = try XCTUnwrap(request.httpBodyStream)
        stream.open(); defer { stream.close() }
        var bytes = [UInt8](repeating: 0, count: 4096)
        let count = stream.read(&bytes, maxLength: bytes.count)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(bytes.prefix(count))) as? [String: Any])
        XCTAssertEqual(json["conversation_id"] as? String, "conv_1")
        XCTAssertEqual(json["sender_message_id"] as? String, "message-1")
        XCTAssertEqual(json["mode"] as? String, "steer")
        XCTAssertEqual(json["sent_at_unix_milliseconds"] as? Int, 123)
        let sent = try XCTUnwrap(json["content"] as? [[String: Any]])
        XCTAssertEqual(sent.first as? [String: String], ["piece": "text", "text": "Hello"])
        XCTAssertEqual(sent.last?["media_type"] as? String, "image/jpeg")
        XCTAssertEqual(sent.last?["file_name"] as? String, "Picture.jpg")
        XCTAssertEqual(sent.last?["data"] as? String, content.last?.data)
        XCTAssertNil(sent.last?["mediaType"])
        // The size lets the chat draw the photo's box before the stored copy loads.
        XCTAssertEqual(sent.last?["width"] as? Int, 1)
        XCTAssertEqual(sent.last?["height"] as? Int, 1)
    }

    // A phone photo is often stored sideways with an orientation mark. Its sent size is the
    // size it shows at, or its box is the wrong shape and the chat moves when it loads.
    func testPhotoSizeIsTheSizeItShowsAt() async throws {
        let image = try XCTUnwrap(CGContext(data: nil, width: 40, height: 20, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)?.makeImage())
        let encoded = NSMutableData()
        let destination = try XCTUnwrap(CGImageDestinationCreateWithData(encoded as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, image, [kCGImagePropertyOrientation: 6] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        let prepared = try await ConversationImagePreparation.prepare([
            .init(piece: "image", data: (encoded as Data).base64EncodedString(), mediaType: "image/jpeg", fileName: "Sideways.jpg")
        ])
        XCTAssertEqual(prepared.first?.width, 20)
        XCTAssertEqual(prepared.first?.height, 40)
    }

    func testMediaBoxHasItsFinalHeightBeforeThePictureLoads() {
        let sized = ConversationBody.Piece(piece: "image", text: nil, fileName: nil, width: 1200, height: 800)
        XCTAssertEqual(sized.mediaBoxHeight(width: 300), 200)
        let tall = ConversationBody.Piece(piece: "image", text: nil, fileName: nil, width: 800, height: 1600)
        XCTAssertEqual(tall.mediaBoxHeight(width: 300), ConversationBody.Piece.mediaBoxMaximumHeight)
        let unsized = ConversationBody.Piece(piece: "image", text: nil, fileName: nil)
        XCTAssertEqual(unsized.mediaBoxHeight(width: 300), ConversationBody.Piece.mediaBoxMaximumHeight)
        let strip = ConversationBody.Piece(piece: "image", text: nil, fileName: nil, width: 100_000, height: 1)
        XCTAssertEqual(strip.mediaBoxHeight(width: 300), ConversationBody.Piece.mediaBoxMinimumHeight)
    }

    func testHEICPhotoBecomesReadableJPEGBeforeItJoinsTheMessage() async throws {
        let source = try Self.heicPhoto()
        let model = ConversationModel()
        let attached1 = await model.attach(source, type: .heic, fileName: "Picture.heic")
        XCTAssertTrue(attached1)
        let picture = try XCTUnwrap(model.attachments.first)
        XCTAssertEqual(picture.mediaType, "image/jpeg")
        XCTAssertEqual(picture.fileName, "Picture.jpg")
        XCTAssertNotEqual(picture.data, source.base64EncodedString())
        _ = try Self.readJPEG(picture)
        model.draft = "Keep these words with the prepared photo"
        let prepared = model.attachments
        let attached2 = await model.attach(Data("not a photo".utf8), type: .heic, fileName: "Corrupt.heic")
        XCTAssertFalse(attached2)
        XCTAssertEqual(model.draft, "Keep these words with the prepared photo")
        XCTAssertEqual(model.attachments, prepared)
        XCTAssertTrue(model.error?.lowercased().contains("photo") == true)
    }

    func testMissingPhotoFromPickerReportsAnErrorAndKeepsTheDraft() async throws {
        let model = ConversationModel()
        model.draft = "Keep this caption"

        let bytes = try Self.jpegPhoto(size: 16)
        await model.attachPhoto(fileName: "First.jpg", type: .jpeg) { bytes }
        let attached = await model.attachPhoto(fileName: "Picture.png", type: .png) {
            XCTAssertTrue(model.preparingPhoto)
            return nil
        }

        XCTAssertFalse(attached)
        XCTAssertFalse(model.preparingPhoto)
        await model.attachPhoto(fileName: "Last.jpg", type: .jpeg) { bytes }
        XCTAssertEqual(model.attachments.compactMap(\.fileName), ["First.jpg", "Picture.png", "Last.jpg"])
        XCTAssertEqual(model.draft, "Keep this caption")
        XCTAssertEqual(model.failedAttachment, ConversationImagePreparation.Failure.unreadable.localizedDescription)
        model.attachments.removeAll { $0.preparationError != nil }
        let pieces = try await model.preparedContent()
        XCTAssertEqual(pieces.compactMap(\.fileName), ["First.jpg", "Last.jpg"])
        await model.attachPhoto(fileName: "Corrupt.jpg", type: .jpeg) { Data("unreadable".utf8) }
        XCTAssertEqual(model.attachments.last?.fileName, "Corrupt.jpg")
        XCTAssertNotNil(model.attachments.last?.preparationError)
    }

    func testOversizedJPEGAndMultiplePhotosFitTheSharedImageBudget() async throws {
        let original = try Self.jpegPhoto(size: 2048)
        let limit = 3 * 1024 * 1024
        XCTAssertGreaterThan(original.count, limit, "The source must exercise actual JPEG compression, not padding")
        let model = ConversationModel()
        let attached3 = await model.attach(original, type: .jpeg, fileName: "Large.jpg")
        XCTAssertTrue(attached3)
        let first = try XCTUnwrap(model.attachments.first)
        XCTAssertLessThanOrEqual(try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(first.data))).count, limit)
        _ = try Self.readJPEG(first)

        let attached4 = await model.attach(original, type: .jpeg, fileName: "Another.jpg")
        XCTAssertTrue(attached4)
        XCTAssertEqual(model.attachments.count, 2)
        let bytes = try model.attachments.map { piece in
            _ = try Self.readJPEG(piece)
            return try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(piece.data))).count
        }
        XCTAssertLessThanOrEqual(bytes.reduce(0, +), limit, "The server limits the whole message, not each photo")
    }

    private static func referenceThumbnail(_ source: CGImageSource, side: Int) throws -> CGImage {
        try XCTUnwrap(CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: side] as CFDictionary))
    }

    private static func encodedImage(_ image: CGImage, type: UTType, properties: [CFString: Any] = [:]) throws -> Data {
        let bytes = NSMutableData()
        let destination = try XCTUnwrap(CGImageDestinationCreateWithData(bytes, type.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, image, properties as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return bytes as Data
    }

    private static func pixels(_ image: CGImage) throws -> [UInt8] {
        let context = try XCTUnwrap(CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
            bytesPerRow: image.width * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        let start = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        return Array(UnsafeBufferPointer(start: start, count: image.width * image.height * 4))
    }

    func testShareStripsMatchOrientedImageIOGradientsAtFractionalScale() throws {
        let rgb = CGColorSpaceCreateDeviceRGB()
        let context = try XCTUnwrap(CGContext(data: nil, width: 1042, height: 2084, bitsPerComponent: 8,
            bytesPerRow: 0, space: rgb, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        let gradient = try XCTUnwrap(CGGradient(colorSpace: rgb,
            colorComponents: [0.2, 0.4, 0.9, 1, 0.9, 0.3, 0.5, 1, 0.4, 0.9, 0.2, 1], locations: nil, count: 3))
        context.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: 1042, y: 2084), options: [])
        let image = try XCTUnwrap(context.makeImage())
        for orientation in [3, 6, 8] {
            let jpeg = try Self.encodedImage(image, type: .jpeg, properties: [kCGImagePropertyOrientation: orientation])
            let source = try XCTUnwrap(CGImageSourceCreateWithData(jpeg as CFData, nil))
            // Each output pixel spans more than 13 source rows, across eight strip boundaries.
            let expected = try Self.referenceThumbnail(source, side: 154)
            let actual = try XCTUnwrap(ConversationImagePreparation.shareImage(source, side: 154))
            XCTAssertEqual(actual.width, expected.width)
            XCTAssertEqual(actual.height, expected.height)
            let pairs = try zip(Self.pixels(actual), Self.pixels(expected))
            let worst = pairs.reduce(0) { max($0, abs(Int($1.0) - Int($1.1))) }
            XCTAssertLessThanOrEqual(worst, 8, "Orientation \(orientation), largest channel difference")
        }
    }

    func testSharedPNGKeepsTheComposerMatteAfterTheProviderCopyGoesAway() async throws {
        let context = try XCTUnwrap(CGContext(data: nil, width: 4224, height: 528, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(red: 1, green: 0, blue: 0, alpha: 0.5)
        context.fill(CGRect(x: 2112, y: 0, width: 2112, height: 528))
        var png = try Self.encodedImage(XCTUnwrap(context.makeImage()), type: .png)
        // Force the combined budget and the 4096-pixel resize without a large fixture.
        png.count = ConversationImagePreparation.maximumImageBytes / 2 + 1
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".png")
        try png.write(to: file)
        let photo = try await ConversationImagePreparation.readSharedPhoto(file)
        try FileManager.default.removeItem(at: file)
        let shared = try await ConversationImagePreparation.prepareSharedPhotos([photo, photo])
        let composer = try await ConversationImagePreparation.prepare([photo.piece, photo.piece])
        XCTAssertEqual(shared.count, 2)
        let result = try Self.readJPEG(XCTUnwrap(shared.first))
        XCTAssertEqual(result.width, 4096)
        let actual = try Self.pixels(result)
        let expected = try Self.pixels(Self.readJPEG(XCTUnwrap(composer.first)))
        for x in [1024, 3072] {
            for channel in 0..<3 {
                let index = x * 4 + channel
                XCTAssertEqual(Int(actual[index]), Int(expected[index]), accuracy: 3)
            }
        }
    }

    func testComposerKeepsTheOriginalJPEGEncodingForTenFiles() async throws {
        let model = ConversationModel()
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        var expected: [Data] = []
        for index in 1...10 {
            let file = folder.appendingPathComponent("photo\(index).jpg")
            var data = try Self.jpegPhoto(size: 128 + index)
            // The ten files total more than 3 MiB, so the shared budget forces every file to be re-encoded.
            data.count = 320_000
            try data.write(to: file)
            let source = try XCTUnwrap(CGImageSourceCreateWithData(data as CFData, nil))
            let image = try Self.referenceThumbnail(source, side: 128 + index)
            expected.append(try Self.encodedImage(image, type: .jpeg, properties: [kCGImageDestinationLossyCompressionQuality: 0.85]))
            let attached = await model.attachFile(file, type: .jpeg)
            XCTAssertTrue(attached)
        }
        let sent = try await model.preparedContent()
        XCTAssertEqual(sent.count, expected.count)
        for (piece, bytes) in zip(sent, expected) {
            XCTAssertEqual(Data(base64Encoded: try XCTUnwrap(piece.data)), bytes, piece.fileName ?? "Photo")
        }
    }

    func testNormalJPEGPhotoKeepsItsBytesAndFilename() async throws {
        let original = try Self.jpegPhoto(size: 16)
        let model = ConversationModel()
        let attached5 = await model.attach(original, type: .jpeg, fileName: "Normal.jpg")
        XCTAssertTrue(attached5)
        let picture = try XCTUnwrap(model.attachments.first)
        XCTAssertEqual(picture.data, original.base64EncodedString())
        XCTAssertEqual(picture.mediaType, "image/jpeg")
        XCTAssertEqual(picture.fileName, "Normal.jpg")
        _ = try Self.readJPEG(picture)
    }

    func testPhotoPreparationRunsOffMainActorAndAcceptedPhotosAreNotPreparedAgain() async throws {
        let probe = PhotoPreparationProbe()
        let model = ConversationModel(imageWorkStarted: { probe.observe() })
        let photo = try Self.heicPhoto()
        let attachment = Task {
            await model.attachPhoto(fileName: "Picture.heic") {
                XCTAssertFalse(Thread.isMainThread, "Camera encoding must use the same background intake boundary")
                return photo
            }
        }
        await fulfillment(of: [probe.started], timeout: 3)
        defer { probe.release() }
        XCTAssertTrue(model.preparingPhoto)
        XCTAssertEqual(Array(model.preparingPhotos.values), ["Picture.heic"])
        model.draft = "The main actor remains available"
        let service = ConversationStub(fate: "queued")
        let sentDuringPreparation = await model.send(to: .chief, using: service)
        XCTAssertFalse(sentDuringPreparation)
        let callsDuringPreparation = await service.calls
        XCTAssertEqual(callsDuringPreparation, 0)
        probe.release()
        let attached = await attachment.value
        XCTAssertTrue(attached)
        XCTAssertFalse(model.preparingPhoto)
        XCTAssertFalse(probe.usedMainThread)
        XCTAssertEqual(probe.count, 1)
        let second = await model.attach(try Self.jpegPhoto(size: 16), type: .jpeg, fileName: "Normal.jpg")
        XCTAssertTrue(second)
        XCTAssertEqual(probe.count, 2, "Adding a photo must not decode the accepted first photo again")
        _ = try await model.preparedContent()
        _ = try await model.preparedContent()
        XCTAssertEqual(probe.count, 2, "Send capture must reuse accepted photo preparation")
        XCTAssertEqual(model.draft, "The main actor remains available")
    }

    func testRestoredPhotoPreparationCannotSendAfterDraftOrDestinationChanges() async throws {
        for change in ["draft", "destination"] {
            let probe = PhotoPreparationProbe()
            let model = ConversationModel(imageWorkStarted: { probe.observe() })
            model.conversationID = "original"
            model.attachments = [.init(piece: "image", data: try Self.heicPhoto().base64EncodedString(),
                mediaType: "image/heic", fileName: "Restored.heic")]
            model.draft = "Original"
            let original = model.attachments
            let service = ConversationStub(fate: "queued")
            let send = Task { await model.send(to: .chief, using: service) }
            await fulfillment(of: [probe.started], timeout: 3)
            defer { probe.release() }
            XCTAssertTrue(model.preparingPhoto)
            if change == "draft" { model.draft = "New words" }
            else { model.selectConversation("new-destination") }
            probe.release()
            let accepted = await send.value
            XCTAssertFalse(accepted)
            XCTAssertEqual(model.draft, change == "draft" ? "New words" : "Original")
            if change == "draft" { XCTAssertEqual(model.attachments, original) }
            XCTAssertFalse(model.preparingPhoto)
            let calls = await service.calls
            XCTAssertEqual(calls, 0)
        }
    }

    private static func heicPhoto() throws -> Data {
        #if SWIFT_PACKAGE
        let url = Bundle.module.url(forResource: "photo", withExtension: "heic", subdirectory: "Fixtures")
        #else
        let url = Bundle(for: Self.self).url(forResource: "photo", withExtension: "heic")
        #endif
        return try Data(contentsOf: XCTUnwrap(url))
    }

    /// Real deterministic pixel noise prevents a flat-color JPEG from missing the size boundary.
    private static func jpegPhoto(size: Int) throws -> Data {
        var pixels = [UInt32](repeating: 0, count: size * size)
        var noise: UInt32 = 0x6a09e667
        for index in pixels.indices {
            noise ^= noise << 13; noise ^= noise >> 17; noise ^= noise << 5
            pixels[index] = noise
        }
        let data = pixels.withUnsafeBytes { Data($0) }
        let provider = try XCTUnwrap(CGDataProvider(data: data as CFData))
        let image = try XCTUnwrap(CGImage(width: size, height: size, bitsPerComponent: 8, bitsPerPixel: 32,
            bytesPerRow: size * 4, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
            provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent))
        let encoded = NSMutableData()
        let destination = try XCTUnwrap(CGImageDestinationCreateWithData(encoded as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 1] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return encoded as Data
    }

    private static func readJPEG(_ piece: ConversationSend.Piece) throws -> CGImage {
        let data = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(piece.data)))
        let source = try XCTUnwrap(CGImageSourceCreateWithData(data as CFData, nil))
        XCTAssertEqual(try XCTUnwrap(CGImageSourceGetType(source)) as String, UTType.jpeg.identifier)
        let image = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
        XCTAssertGreaterThan(image.width, 0)
        XCTAssertGreaterThan(image.height, 0)
        return image
    }
    func testQueueKeepsOneVisualIdentityThroughDeliveryAndLatestLine() async throws {
        let model = ConversationModel()
        let service = ConversationStub(fate: "queued")
        model.draft = "Hello"
        model.deliveryMode = "queue"
        _ = await model.send(to: .chief, using: service)
        let rowID = try XCTUnwrap(model.rows.first?.id)
        XCTAssertNil(model.rows.first?.note)
        XCTAssertEqual(model.latestLine, "User: Hello")
        await model.refresh(using: service, transcript: true)
        XCTAssertEqual(model.rows.count, 1)
        XCTAssertEqual(model.rows.first?.id, rowID)
        XCTAssertNil(model.rows.first?.note)
        XCTAssertEqual(model.latestLine, "User: Hello")
    }

    func testExplicitRefusalRetriesInPlaceWithNewDeliveryIdentity() async throws {
        let model = ConversationModel()
        let service = ConversationStub(fate: "refused")
        model.draft = "Hello"
        _ = await model.send(to: .chief, using: service)
        let original = try XCTUnwrap(model.outgoing.first?.id)
        XCTAssertEqual(model.rows.first?.retryID, original)
        await service.setFate("started")
        await model.retry(original, to: .chief, using: service)
        XCTAssertNotEqual(model.outgoing.first?.id, original)
        XCTAssertEqual(model.rows.first?.id, original)
        await model.refresh(using: service, transcript: true)
        XCTAssertEqual(model.rows.count, 1)
        XCTAssertEqual(model.rows.first?.id, original)
        let calls = await service.calls
        XCTAssertEqual(calls, 2)
    }

    func testOfflineIsRetryableButLostResponseIsNot() async throws {
        for (code, retryable) in [(URLError.notConnectedToInternet, true), (.timedOut, false)] {
            let model = ConversationModel()
            let service = ConversationStub(fate: "started", failure: code)
            model.draft = "Keep this"
            _ = await model.send(to: .chief, using: service)
            let id = try XCTUnwrap(model.outgoing.first?.id)
            XCTAssertEqual(model.outgoing.first?.retryable, retryable)
            if !retryable {
                await model.retry(id, to: .chief, using: service)
                let calls = await service.calls
                XCTAssertEqual(calls, 1)
            }
        }
    }

    func testConnectionErrorShowsOnlyWhileTheConversationHasNothingLoaded() throws {
        let model = ConversationModel()
        model.reportReadFailure(URLError(.secureConnectionFailed))
        XCTAssertNotNil(model.error, "A TLS failure shows when nothing is loaded")
        model.error = nil
        model.items = [try APIClient.decoder().decode(ConversationItem.self, from: Data(#"{"kind":"row","key":"row-1","body":{"kind":"inline","value":{"kind":"prompt","content":[{"piece":"text","text":"Hello"}]}}}"#.utf8))]
        model.reportReadFailure(URLError(.secureConnectionFailed))
        XCTAssertNil(model.error, "With content on screen a failed refresh stays silent")
    }

    // Risk: a drop ends the live stream, and the dock then lost the last words the home sent.
    // The dock rule's own test takes `statusKnown` as given; this proves the model keeps it.
    func testADropKeepsTheLastStatusForTheDockAndShowsNoError() async throws {
        let model = ConversationModel()
        model.selectConversation("conv_1")
        XCTAssertNil(model.lastKnownStatus)
        model.status = try APIClient.decoder().decode(ConversationStatus.self, from: Data(
            #"{"authority":"current","turn_running":true,"activity":"working","rest":{"plan_progress":{}}}"#.utf8))
        let generation = model.beginTail()
        model.reportReadFailure(POSIXError(.ENOTCONN))
        model.endTail(generation: generation)
        XCTAssertEqual(model.status?.authority, "stale")
        XCTAssertEqual(model.lastKnownStatus?.activity, .working)
        XCTAssertEqual(model.queueSteer, .enabled)
        XCTAssertNil(model.error)
        model.selectConversation("conv_2")
        XCTAssertNil(model.lastKnownStatus, "Another chat starts with nothing known")
    }

    // Risk: a historical conversation inherits the Ticket's current destination.
    // The existing decoder/model host proves conversation identity takes precedence.
    func testConversationMachineIdentityPrecedesCurrentTicket() throws {
        let model = ConversationModel()
        model.machineId = "current-ticket-machine"
        XCTAssertEqual(model.presentedMachineId, "current-ticket-machine")
        let data = Data(#"{"backend_key":"codex","machine_id":"historical-machine"}"#.utf8)
        model.applyConfiguration(try APIClient.decoder().decode(ConversationConfiguration.self, from: data))
        XCTAssertEqual(model.presentedMachineId, "historical-machine")
        let older = Data(#"{"backend_key":"codex"}"#.utf8)
        model.applyConfiguration(try APIClient.decoder().decode(ConversationConfiguration.self, from: older))
        XCTAssertEqual(model.presentedMachineId, "current-ticket-machine", "Older records retain the Ticket fallback")
    }

    func testHeldPromptRecoveredWithoutDuplicatingLocalQueue() async throws {
        let model = ConversationModel()
        let json = #"{"backend_key":"codex","model":"sol","reasoning_effort":"medium","machine_waiting_reason":"Waiting for Studio Mac","held_prompts":[{"held_prompt_id":"held-1","sender_message_id":"message-1","sender_label":"You","text":"Waiting"}]}"#
        let configuration = try APIClient.decoder().decode(ConversationConfiguration.self, from: Data(json.utf8))
        model.applyConfiguration(configuration)
        model.applyConfiguration(configuration)
        XCTAssertEqual(model.machineWaitingReason, "Waiting for Studio Mac")
        XCTAssertEqual(model.resetWarning, "This ends the current one. Queued messages will be discarded.")
        // A queued message waits in the tray only, as on the web, and once.
        XCTAssertEqual(model.heldPrompts.map(\.text), ["Waiting"])
        XCTAssertTrue(model.rows.isEmpty, "A queued message is not also drawn in the thread")
        model.selectedModel = "user-selection"
        model.applyConfiguration(configuration)
        XCTAssertEqual(model.selectedModel, "user-selection")
        XCTAssertNil(model.heldPrompts.first?.queueSender)
        let held = json.replacingOccurrences(of: #""sender_label":"You","text":"Waiting""#, with:
            #""sender_label":"Release notes","queue_reason":"attachment","content":[{"piece":"text","text":"See"},{"piece":"image","file_name":"Garden.png"},{"piece":"file","file_name":"Notes.txt"}]"#)
        model.applyConfiguration(try APIClient.decoder().decode(ConversationConfiguration.self, from: Data(held.utf8)))
        XCTAssertEqual(model.heldPrompts.map(\.heldPromptId), ["held-1"])
        XCTAssertEqual(model.heldPrompts.first?.queueSender, "Release notes")
        XCTAssertEqual(model.heldPrompts.first?.queueLabel, "See · Garden.png · Notes.txt")
        XCTAssertTrue(model.rows.isEmpty, "A held message is not refused and draws no row")
        // Item 8 of "Fix iPhone chat thread faults". Risk: the row arrives before the next read of
        // the queue, and the message shows in the tray and in the thread.
        model.items = [try APIClient.decoder().decode(ConversationItem.self, from: Data(
            #"{"kind":"row","key":"row-1","sender_message_id":"message-1","body":{"kind":"inline","value":{"kind":"prompt","content":[{"piece":"text","text":"See"}]}}}"#.utf8))]
        XCTAssertEqual(model.rows.count, 1)
        XCTAssertEqual(model.heldPrompts.count, 1, "The queue is not read again yet")
        XCTAssertTrue(model.waitingPrompts.isEmpty, "The delivered message shows once, in the thread")
        model.items = []
        // Risk: a backend that cannot join a running turn still offers Steer, or an older
        // server's view, which has no supports_steer, loses it.
        XCTAssertTrue(configuration.supportsSteer, "A view without supports_steer keeps Steer")
        XCTAssertTrue(model.supportsSteer)
        XCTAssertEqual(model.deliveryMode, "steer")
        XCTAssertEqual(model.queueSteer, .disabled)
        let running = #"{"authority":"current","turn_running":true,"rest":{"plan_progress":{}}}"#
        model.status = try APIClient.decoder().decode(ConversationStatus.self, from: Data(running.utf8))
        XCTAssertEqual(model.queueSteer, .enabled)
        let withoutSteer = json.replacingOccurrences(of: #""model":"sol""#, with: #""supports_steer":false,"model":"sol""#)
        let refused = try APIClient.decoder().decode(ConversationConfiguration.self, from: Data(withoutSteer.utf8))
        XCTAssertFalse(refused.supportsSteer)
        model.applyConfiguration(refused)
        XCTAssertFalse(model.supportsSteer)
        XCTAssertEqual(model.queueSteer, .hidden)
        XCTAssertEqual(model.deliveryMode, "queue", "Steer is not offered, so it is not the kept choice")
    }

    func testRequestKeepsQueueModeUntilCurrentStatusClearsIt() async throws {
        let model = ConversationModel()
        model.selectConversation("conv_1")
        let service = ConversationStub(fate: "held")
        let current = try APIClient.decoder().decode(ConversationStatus.self, from: Data(
            #"{"authority":"current","turn_running":true,"rest":{"plan_progress":{}},"pending_permission":{"kind":"permission","request_id":"p","row_key":"row","source_sequence":1}}"#.utf8))
        XCTAssertEqual(model.effectiveDeliveryMode, "steer")
        model.status = current
        XCTAssertEqual(model.effectiveDeliveryMode, "queue")
        model.endTail(generation: model.beginTail())
        XCTAssertEqual(model.status?.authority, "stale")
        model.draft = "After the turn"
        _ = await model.send(to: .chief, using: service)
        let message = await service.lastMessage
        XCTAssertEqual(message?.mode, "queue")
        model.status = current
        model.deliveryMode = "send_now"
        XCTAssertEqual(model.effectiveDeliveryMode, "send_now")
        model.deliveryMode = "steer"
        model.status?.pendingPermission = nil
        XCTAssertEqual(model.effectiveDeliveryMode, "steer")
    }

    // The server holds any message that names a model until a new turn, so an unchanged
    // selection must not ride along or a steer becomes a wait for the turn to end.
    func testSendCarriesOnlyARealModelChange() async throws {
        func configuration(_ model: String) throws -> ConversationConfiguration {
            try APIClient.decoder().decode(ConversationConfiguration.self, from: Data(#"{"backend_key":"claude","model":"MODEL","reasoning_effort":"medium"}"#.replacingOccurrences(of: "MODEL", with: model).utf8))
        }
        let model = ConversationModel()
        let service = ConversationStub(fate: "injected")
        model.conversationID = "conv_1"
        model.applyConfiguration(try configuration("opus"))
        model.applyConfiguration(try configuration("opus-next"))
        XCTAssertEqual(model.selectedModel, "opus-next")
        model.draft = "Steer this"
        _ = await model.send(to: .chief, using: service)
        let first = await service.lastMessage
        var message = try XCTUnwrap(first)
        XCTAssertEqual(message.mode, "steer")
        XCTAssertNil(message.model)
        XCTAssertNil(message.reasoningEffort)
        model.selectedModel = "sonnet"
        model.draft = "Switch"
        _ = await model.send(to: .chief, using: service)
        let second = await service.lastMessage
        message = try XCTUnwrap(second)
        XCTAssertEqual(message.model, "sonnet")
        XCTAssertNil(message.reasoningEffort)
        XCTAssertNil(message.backendKey)
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        let unchanged = try JSONSerialization.jsonObject(with: encoder.encode(message)) as! [String: Any]
        XCTAssertNil(unchanged["reasoning_effort"])
        XCTAssertNil(unchanged["backend_key"])
        model.reasoningEffort = nil
        model.draft = "Reset effort"
        _ = await model.send(to: .chief, using: service)
        let resetMessage = await service.lastMessage
        let reset = try XCTUnwrap(resetMessage)
        let resetBody = try JSONSerialization.jsonObject(with: encoder.encode(reset)) as! [String: Any]
        XCTAssertTrue(resetBody["reasoning_effort"] is NSNull)
        let restored = try JSONDecoder().decode(ConversationSend.self, from: JSONEncoder().encode(reset))
        XCTAssertTrue(restored.reasoningEffortIsSet)
        XCTAssertTrue((try JSONSerialization.jsonObject(with: encoder.encode(restored)) as! [String: Any])["reasoning_effort"] is NSNull)
        let creation = ConversationModel()
        creation.applyConfiguration(try configuration("opus"))
        creation.draft = "Start"
        _ = await creation.send(to: .chief, using: service)
        let creationMessage = await service.lastMessage
        let start = try XCTUnwrap(creationMessage)
        XCTAssertEqual(start.backendKey, "claude")
        XCTAssertEqual(start.model, "opus")
        XCTAssertEqual(start.reasoningEffort, "medium")
    }

    // Risk: a new reasoning level alone names the default model, which pins a chat that runs
    // on no named model and holds the message until a new turn.
    func testReasoningChangeKeepsAnUnnamedModelUnnamed() async throws {
        let card = try modelCard()
        let model = ConversationModel(), service = ConversationStub(fate: "injected")
        model.conversationID = "conv_1"
        model.applyConfiguration(try APIClient.decoder().decode(ConversationConfiguration.self, from: Data(#"{"backend_key":"claude","reasoning_effort":"low"}"#.utf8)))
        model.choose(ModelChoice(backend: "claude", model: "alias", effort: "high"), on: card)
        model.draft = "Think harder"
        _ = await model.send(to: .chief, using: service)
        let sent = await service.lastMessage
        let message = try XCTUnwrap(sent)
        XCTAssertNil(message.model)
        XCTAssertEqual(message.reasoningEffort, "high")
        model.choose(ModelChoice(backend: "claude", model: "other", effort: "high"), on: card)
        XCTAssertEqual(model.selectedModel, "other", "A real choice is still named")
    }

    private func modelCard() throws -> TicketBackend {
        try APIClient.decoder().decode(TicketBackend.self, from: Data(#"{"backend_key":"claude","installed":true,"default_model_id":"alias","reasoning_effort_options":["low","high"],"available_models":[{"model_id":"alias","resolved_model_id":"family-9-1","display_name":"Alias","resolved_display_name":"Family 9.1","enabled":true},{"model_id":"other","display_name":"Other","enabled":true}]}"#.utf8))
    }

    // Risk: the thread's line shows a raw model ID, with or without the machine's list.
    func testModelChangedLineNamesTheModel() throws {
        func words(_ json: String, _ card: TicketBackend?) throws -> String? {
            let body = try APIClient.decoder().decode(ConversationBody.self, from: Data(json.utf8))
            return ConversationItemPresentation.statusLine(body, turnDuration: nil, backend: card)?.words
        }
        let card = try modelCard()
        XCTAssertEqual(try words(#"{"kind":"model_changed","model":"family-9-1","reasoning_effort":"high"}"#, card), "Model changed to Family 9.1 · High")
        XCTAssertEqual(try words(#"{"kind":"model_changed","model":"claude-opus-5-6"}"#, nil), "Model changed to Claude Opus 5.6")
        XCTAssertEqual(try words(#"{"kind":"model_changed"}"#, card), "Model changed to the backend's own model", "The line does not name a default that the server did not name")
    }

    func testRetryKeepsAttachmentBytesWithoutDuplicatingFilenameInText() async throws {
        let model = ConversationModel()
        let service = ConversationStub(fate: "refused")
        model.draft = "Read this"
        model.attachments = [.init(piece: "file", data: "YQ==", mediaType: "text/plain", fileName: "note.txt")]
        _ = await model.send(to: .chief, using: service)
        let id = try XCTUnwrap(model.outgoing.first?.id)
        await model.retry(id, to: .chief, using: service)
        let message = await service.lastMessage
        XCTAssertEqual(message?.content.count, 2)
        XCTAssertEqual(message?.content.first?.text, "Read this")
        XCTAssertEqual(message?.content.last?.data, "YQ==")
        XCTAssertTrue(model.attachments.isEmpty)
    }

    func testUnresolvedMessageDoesNotStayAboveNewerReplyAndRetryDoesNotDuplicateOldReceipt() async throws {
        let model = ConversationModel()
        let service = ConversationStub(fate: "refused")
        model.draft = "Hello"
        _ = await model.send(to: .chief, using: service)
        let original = try XCTUnwrap(model.outgoing.first?.id)
        await service.setFate("started")
        await model.retry(original, to: .chief, using: service)
        let retry = try XCTUnwrap(model.outgoing.first?.id)
        let data = Self.snapshot([
            Self.item(original, kind: "prompt_refused", text: "Hello", sender: original),
            Self.item("reply-before-delivery", kind: "agent_message", text: "A new reply"),
            Self.item("delivered", kind: "prompt", text: "Hello", sender: retry)
        ])
        await service.setSnapshot(data)
        await model.refresh(using: service, transcript: true)
        // The resend keeps its bubble's identity and draws where the server recorded it, as on the web.
        XCTAssertEqual(model.rows.map(\.id), ["reply-before-delivery", original])
        XCTAssertEqual(model.latestLine, "User: Hello")
    }

    /// A send answers at acceptance; its later outcome arrives as a receipt, even outside the loaded window.
    func testReceiptSettlesAcceptedMessageEvenOutsideLoadedWindow() async throws {
        let model = ConversationModel()
        let service = ConversationStub(fate: "accepted")
        model.draft = "Hello"
        let sent = await model.send(to: .chief, using: service)
        XCTAssertTrue(sent)
        XCTAssertNil(model.rows.first?.note, "Acceptance shows no status")
        let id = try XCTUnwrap(model.outgoing.first?.id)
        await service.setSnapshot(Self.snapshot([]))
        for (receipt, note, retry) in [("prompt_uncertain", "Delivery unconfirmed", nil), ("prompt_refused", "Not delivered", id),
                                       ("prompt_discarded", "discarded without being delivered", nil)] as [(String, String, String?)] {
            await service.setReceipt(receipt)
            await model.refresh(using: service, transcript: true)
            XCTAssertEqual(model.rows.first?.note, note, receipt)
            XCTAssertEqual(model.rows.first?.retryID, retry, receipt)
        }
        let calls = await service.calls
        XCTAssertEqual(calls, 1, "A receipt never resends by itself")
    }

    func testLiveBodyBecomesRecordedReplyWithoutChangingIdentity() async throws {
        let model = ConversationModel()
        model.conversationID = "conv_1"; model.lens = .full
        let service = ConversationStub(fate: "started")
        let output: [String: Any] = ["turn_key": "turn-1", "reference": ["body_id": "live", "version": "epoch:turn-1:0", "byte_count": 10, "media_type": "text/markdown"]]
        await service.setSnapshot(Self.snapshot([], live: output))
        await model.refresh(using: service, transcript: true)
        let liveID = try XCTUnwrap(model.rows.first?.id)
        XCTAssertEqual(model.rows.first?.text, "Live words")
        var recorded = Self.item("reply-1", kind: "agent_message", text: "Live words completed")
        recorded["turn_key"] = "turn-1"
        await service.setSnapshot(Self.snapshot([recorded]))
        await model.refresh(using: service, transcript: true)
        XCTAssertEqual(model.rows.count, 1)
        XCTAssertEqual(model.rows.first?.id, liveID)
        XCTAssertEqual(model.latestLine, "Live words completed")
    }

    // As on the desktop, an open chat is read through its newest server row, also one
    // below the screen. The reader that scrolled up before the note arrived missed it.
    func testOpenChatIsReadThroughItsNewestServerRow() async throws {
        let service = ConversationStub(fate: "started")
        var shown = Self.item("shown", kind: "agent_message", text: "On screen")
        shown["source_sequence"] = 8
        var below = Self.item("below", kind: "agent_message", text: "Below the screen")
        below["source_sequence"] = 12
        await service.setSnapshot(Self.snapshot([shown, below], ownerSequence: 12))
        let model = ConversationModel(); model.conversationID = "conv_1"
        await model.refresh(using: service, transcript: true)
        let config = #"{"backend_key":"codex","owner_read_through_sequence":0}"#
        model.applyConfiguration(try APIClient.decoder().decode(ConversationConfiguration.self, from: Data(config.utf8)))
        XCTAssertTrue(model.hasUnread)
        await model.acknowledgeOpenChat(active: false, using: service)
        let whileHidden = await service.readRequests
        XCTAssertTrue(whileHidden.isEmpty, "The dock, the background and a covered screen earn nothing")
        await model.acknowledgeOpenChat(active: true, using: service)
        let opened = await service.readRequests
        XCTAssertEqual(opened.map(\.throughSequence), [12])
        XCTAssertFalse(model.hasUnread)
        // An older in-flight configuration response cannot undo a confirmed read.
        model.applyConfiguration(try APIClient.decoder().decode(ConversationConfiguration.self, from: Data(config.utf8)))
        await model.acknowledgeOpenChat(active: true, using: service)
        let repeated = await service.readRequests
        XCTAssertEqual(repeated.count, 1)
        model.conversationID = "another"
        XCTAssertNil(model.openReadBoundary(active: true), "Rows belong to the conversation they were loaded from")
    }

    func testFailedReadAcknowledgmentKeepsUnreadState() async throws {
        let service = ConversationStub(fate: "started", failure: .networkConnectionLost)
        let model = ConversationModel(); model.conversationID = "conv_1"
        let deferred: [String: Any] = ["kind": "row", "key": "long", "source_sequence": 8,
            "body": ["kind": "deferred", "reference": ["body_id": "long", "version": "v", "byte_count": 10, "media_type": "application/json"]]]
        await service.setSnapshot(Self.snapshot([deferred], ownerSequence: 8))
        await model.refresh(using: service, transcript: true)
        model.applyConfiguration(try APIClient.decoder().decode(ConversationConfiguration.self, from: Data(#"{"backend_key":"codex","owner_read_through_sequence":0}"#.utf8)))
        await model.acknowledgeOpenChat(active: true, using: service)
        let failed = await service.readRequests
        XCTAssertEqual(failed.map(\.throughSequence), [8], "A long note behind Read message counts, as on the desktop")
        XCTAssertTrue(model.hasUnread, "An unconfirmed acknowledgment cannot clear unread state")
    }

    func testReadAcknowledgmentAdapterUsesExactConversationAndBoundary() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ConversationRequestStub.self]
        let api = APIClient(baseURL: URL(string: "https://conversation.invalid")!, session: URLSession(configuration: configuration))
        let confirmed = try await api.markConversationRead("historical", through: 8)
        XCTAssertEqual(confirmed, 8)
        let request = try XCTUnwrap(ConversationRequestStub.request)
        XCTAssertEqual(request.url?.path, "/api/conversation/conversations/historical/owner-read")
        XCTAssertEqual(request.httpMethod, "POST")
        let stream = try XCTUnwrap(request.httpBodyStream)
        stream.open(); defer { stream.close() }
        var bytes = [UInt8](repeating: 0, count: 4096)
        let count = stream.read(&bytes, maxLength: bytes.count)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(bytes.prefix(count))) as? [String: Int])
        XCTAssertEqual(body, ["through_sequence": 8])
    }

    // backend_did_not_start's copy is proved through the outbox and the model in OfflineTests.
    // This is the only check that a steer refusal says what to do instead of its raw code.
    func testRefusalReasonUsesReadableCopy() {
        XCTAssertEqual(ConversationDelivery.refusalText("backend_cannot_steer"), "try Queue instead")
    }

    func testQueuePromotionSuppressionIsShownWithoutUnsafeRetry() async throws {
        let model = ConversationModel()
        let service = ConversationStub(fate: "queued")
        model.draft = "Hello"
        _ = await model.send(to: .chief, using: service)
        let id = try XCTUnwrap(model.outgoing.first?.id)
        func change(_ json: String) throws -> ConversationHeldChange {
            try APIClient.decoder().decode(ConversationHeldChange.self, from: Data(json.utf8))
        }
        // A successful HTTP response can still leave the message in the queue.
        XCTAssertFalse(try change(#"{"promoted":true,"fate":"queued"}"#).succeeded)
        XCTAssertFalse(try change(#"{"promoted":false}"#).succeeded)
        XCTAssertTrue(try change(#"{"promoted":true,"fate":"injected"}"#).succeeded)
        let suppressed = try change(#"{"promoted":true,"fate":"suppressed","reason":"no longer current"}"#)
        XCTAssertFalse(suppressed.succeeded)
        model.applyHeldChange(suppressed, senderID: id)
        XCTAssertEqual(model.rows.first?.note, "Not delivered · no longer current")
        XCTAssertNil(model.rows.first?.retryID)
    }

    func testQueueActionsUseExistingPromotionAndDiscardDoors() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ConversationRequestStub.self]
        let api = APIClient(baseURL: URL(string: "https://conversation.invalid")!, session: URLSession(configuration: configuration))
        _ = try await api.changeHeldPrompt("conv_1", heldID: "held-1", discard: false)
        XCTAssertEqual(ConversationRequestStub.request?.url?.path, "/api/conversation/conversations/conv_1/held-prompts/held-1/promote")
        XCTAssertEqual(ConversationRequestStub.request?.httpMethod, "POST")
        _ = try await api.changeHeldPrompt("conv_1", heldID: "held-1", discard: true)
        XCTAssertEqual(ConversationRequestStub.request?.url?.path, "/api/conversation/conversations/conv_1/held-prompts/held-1")
        XCTAssertEqual(ConversationRequestStub.request?.httpMethod, "DELETE")
    }

    func testSavedDisplayIsStaleAndCannotAcknowledgeBeforeFreshAdmission() async throws {
        let id = "display-" + UUID().uuidString
        let api = APIClient(baseURL: URL(string: "https://display.invalid")!)
        var row = Self.item("saved", kind: "agent_message", text: "Saved words")
        row["source_sequence"] = 8
        let snapshot = try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(Self.snapshot([row], ownerSequence: 8).utf8))
        let stale = ConversationStatus(authority: "stale", turnRunning: nil, liveOutput: nil, rest: snapshot.status.rest)
        let saved = ConversationDisplaySnapshot(schema: 1, conversationID: id, lens: "focus", page: snapshot.page, status: stale)
        try await LocalStore.shared.cacheResponse(server: LocalStore.server(api.baseURL), id: "conversation-display:v1:" + id + ":focus", data: JSONEncoder().encode(saved))
        let model = ConversationModel(); model.conversationID = id
        model.restore(owner: .chief, api: api)
        XCTAssertEqual(model.rows.first?.text, "Saved words")
        XCTAssertEqual(model.status?.authority, "stale")
        XCTAssertNil(model.openReadBoundary(active: true))
        let service = ConversationStub(fate: "started")
        await service.setSnapshot(Self.snapshot([row], ownerSequence: 8))
        await model.refresh(using: service, transcript: true)
        XCTAssertEqual(model.openReadBoundary(active: true)?.throughSequence, 8)
        let generation = model.beginTail()
        let gap = ConversationTailChanges(lens: "focus", fromSequence: 0, coverage: .init(throughSequence: 1), upserts: [], scopeChanges: [], removedKeys: [], invalidatedScopes: [], status: snapshot.status)
        let admitted = await model.applyTail(.changes(gap), generation: generation, using: service)
        XCTAssertFalse(admitted, "Saved display is never a stream patch base")
        XCTAssertNil(model.openReadBoundary(active: true))
    }

    func testCollapsedDemandDoesNotReadOrAdmitTranscriptAndObsoleteTailCannotWin() async throws {
        let model = ConversationModel(); model.conversationID = "conv_1"
        let cached = Self.item("cached", kind: "agent_message", text: "Cached reply")
        let sent = Self.item("sent", kind: "message_to_agent", text: "For another agent")
        let retained = try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(Self.snapshot([cached, sent]).utf8)).page.items
        model.items = retained
        let service = ConversationStub(fate: "started")
        let live: [String: Any] = ["turn_key": "turn", "reference": ["body_id": "live", "version": "v1", "byte_count": 10, "media_type": "text/plain"]]
        let rest: [String: Any] = ["latest_happened": ["kind": "prompt", "sender_label": "Panels deployment recovery", "excerpt": "Inspect interrupted work"]]
        let snapshot = try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(Self.snapshot([Self.item("hidden", kind: "agent_message", text: "Hidden")], live: live, rest: rest).utf8))
        let oldGeneration = model.beginTail()
        let generation = model.beginTail()
        let obsolete = await model.applyTail(.snapshot(snapshot), transcript: true, generation: oldGeneration, using: service)
        XCTAssertFalse(obsolete)
        let admitted = await model.applyTail(.snapshot(snapshot), transcript: false, generation: generation, using: service)
        XCTAssertTrue(admitted)
        XCTAssertEqual(model.items, retained, "Status-only facts do not replace cached transcript rows")
        let reply = try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(Self.snapshot([], rest: ["latest_owner_message_preview": "Current reply"]).utf8))
        let replyAdmitted = await model.applyTail(.snapshot(reply), transcript: false, generation: generation, using: service)
        XCTAssertTrue(replyAdmitted)
        XCTAssertEqual(model.items, retained)
        let reads = await service.liveReads
        XCTAssertEqual(reads, 0, "Status-only demand never downloads transcript live output")
        // Dock status can advance past unchanged transcript rows. Opening the page
        // must fetch them in a fresh snapshot rather than resume that dock cursor.
        var dockSnapshot = reply
        dockSnapshot.coverage = .init(throughSequence: 30)
        let dockAdmitted = await model.applyTail(.snapshot(dockSnapshot), transcript: false, generation: generation, using: service)
        XCTAssertTrue(dockAdmitted)
        let dockDelta = ConversationTailChanges(lens: "focus", fromSequence: 30, coverage: .init(throughSequence: 31), upserts: [], scopeChanges: [], removedKeys: [], invalidatedScopes: [], status: reply.status)
        let dockChanged = await model.applyTail(.changes(dockDelta), transcript: false, generation: generation, using: service)
        XCTAssertTrue(dockChanged)
        XCTAssertEqual(model.tailAfterSequence(transcript: false), 31)
        XCTAssertNil(model.tailAfterSequence(transcript: true))
        XCTAssertFalse(model.scopeReaderReady)
        let pageGeneration = model.beginTail()
        var pageSnapshot = try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(Self.snapshot([Self.item("fresh", kind: "agent_message", text: "Completed reply")]).utf8))
        pageSnapshot.coverage = .init(throughSequence: 31)
        let pageAdmitted = await model.applyTail(.snapshot(pageSnapshot), transcript: true, generation: pageGeneration, using: service)
        XCTAssertTrue(pageAdmitted)
        XCTAssertEqual(model.items.map(\.key), ["fresh"])
        XCTAssertEqual(model.tailAfterSequence(transcript: true), 31)
        XCTAssertTrue(model.scopeReaderReady)
        let api = APIClient(baseURL: URL(string: "https://conversation.invalid")!)
        XCTAssertEqual(try api.conversationTailParams(lens: .focus, transcript: false, ranges: [], after: nil)["transcript"], "false")
    }

    func testOwnerReplacementClearsOldDisplayAndKeepsUnsentWorkAndRecordedDestination() async throws {
        for owner in [ConversationOwner.chief, .manager("manager"), .ticket("worker")] {
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: directory) }
            let store = LocalStore(url: directory.appendingPathComponent("replacement.store"))
            let api = APIClient(baseURL: URL(string: "https://replacement-\(UUID().uuidString).invalid")!)
            let server = LocalStore.server(api.baseURL)
            let message = ConversationSend(conversationId: "old", content: [.init(text: "Already recorded")],
                senderMessageId: "original", sentAtUnixMilliseconds: 123)
            try store.outgoing.enqueue(PendingWork(id: "original", created: .now, kind: .message, owner: owner, message: message), server: server)
            let model = ConversationModel(outgoingStore: store)
            model.selectConversation("old")
            model.restore(owner: owner, api: api, recoverConversationID: false)
            model.draft = "Keep these unsent words"
            model.attachments = [.init(piece: "file", data: "dGVzdA==", mediaType: "text/plain", fileName: "draft.txt")]
            let attachments = model.attachments
            let service = ConversationStub(fate: "started")
            await service.setSnapshot(Self.snapshot([Self.item("old-reply", kind: "agent_message", text: "Old conversation")]))
            await model.refresh(using: service, transcript: true)
            XCTAssertEqual(model.rows.first?.text, "Old conversation", "The server's rows come before an unsent message")
            XCTAssertTrue(model.outgoing.contains { $0.id == "original" })

            // A cleared server link is a known destination change, not permission to
            // infer the current conversation from an earlier outgoing message.
            model.didResetConversation("old")
            model.selectConversation("old") // The page task restarts before the store catches up.
            model.restore(owner: owner, api: api, recoverConversationID: false)
            XCTAssertNil(model.conversationID)
            XCTAssertTrue(model.rows.isEmpty)
            XCTAssertNil(model.status)
            XCTAssertTrue(model.heldPrompts.isEmpty)
            XCTAssertFalse(model.hasUnread)
            model.syncOutbox()
            XCTAssertNil(model.conversationID)

            model.selectConversation("new")
            XCTAssertTrue(model.rows.isEmpty)
            XCTAssertEqual(model.draft, "Keep these unsent words")
            XCTAssertEqual(model.attachments, attachments)
            XCTAssertEqual(try store.outgoing.work(server: server, id: "original")?.message?.conversationId, "old")
            XCTAssertEqual(try store.outgoing.work(server: server, id: "original")?.message?.content.first?.text, "Already recorded")
            XCTAssertFalse(model.outgoing.contains { $0.id == "original" })
        }
    }

    func testReplacementRejectsLateResponseEvenAfterReturnToOriginalID() async throws {
        let model = ConversationModel(); model.selectConversation("old")
        let service = ConversationStub(fate: "started")
        await service.holdNextSnapshot()
        let oldRead = Task { await model.refresh(using: service, transcript: true) }
        while !(await service.snapshotHeld) { await Task.yield() }
        model.selectConversation(nil)
        model.selectConversation("new")
        model.selectConversation("old")
        await service.releaseSnapshot()
        await oldRead.value
        XCTAssertTrue(model.rows.isEmpty, "A response from the replaced reader cannot enter the new display")
        XCTAssertNil(model.status)
    }

    func testReaderGenerationRejectsAnOldResponseAfterReturningToSameLens() async throws {
        let model = ConversationModel(); model.conversationID = "conv_1"
        let service = ConversationStub(fate: "started")
        await service.holdNextSnapshot()
        let pending = Task { await model.refresh(using: service, transcript: true) }
        while !(await service.snapshotHeld) { await Task.yield() }
        model.lens = .full; model.lens = .focus
        await service.releaseSnapshot()
        await pending.value
        XCTAssertTrue(model.items.isEmpty)
    }

    func testTrimWaitsForIdleThenRefreshesOnceWithoutLosingTheReadBoundary() async throws {
        let service = ConversationStub(fate: "started")
        let model = ConversationModel()
        model.conversationID = "conv_1"
        func page(_ numbers: ClosedRange<Int>, words: Int = 1) throws -> ConversationSnapshot {
            let records = numbers.map { number -> [String: Any] in
                var row = Self.item("r\(number)", kind: "agent_message", text: String(repeating: "x", count: words))
                row["source_sequence"] = number
                row["order"] = ["sequence": number, "slot": 0]
                return row
            }
            var snapshot = try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(Self.snapshot(records).utf8))
            snapshot.coverage = .init(throughSequence: numbers.upperBound)
            return snapshot
        }
        func append(_ numbers: ClosedRange<Int>, words: Int = 1) async throws {
            let incoming = try page(numbers, words: words)
            let delta = ConversationTailChanges(lens: "focus", fromSequence: numbers.lowerBound - 1,
                coverage: .init(throughSequence: numbers.upperBound), upserts: incoming.page.items,
                scopeChanges: [.init(scope: .init(kind: "timeline", key: nil), itemKeys: incoming.page.items.map(\.key), removedKeys: [])],
                removedKeys: [], invalidatedScopes: [], status: incoming.status)
            let accepted = await model.applyTail(.changes(delta), using: service)
            XCTAssertTrue(accepted)
        }
        model.beginTail()
        _ = await model.applyTail(.snapshot(try page(1...299)), using: service)
        model.setThreadMoving(true)
        _ = await model.applyTail(.snapshot(try page(201...300)), using: service)
        XCTAssertEqual(model.items.last?.key, "r300", "A reply that fits arrives during a fling")
        XCTAssertFalse(model.waitingForTrim)
        XCTAssertFalse(model.showDeferredLatest)
        model.setThreadMoving(false)
        model.setVisibleRows(["r290"])
        let revision = model.scopeRevision
        model.setThreadMoving(true)
        try await append(301...305)
        XCTAssertFalse(model.showDeferredLatest, "A quick stop must not flash Latest")
        try await append(306...310)
        XCTAssertEqual(model.items.first?.key, "r1")
        XCTAssertEqual(model.items.last?.key, "r300")
        XCTAssertNil(model.tailAfterSequence(transcript: true))
        XCTAssertEqual(model.scopeRevision, revision)
        XCTAssertNil(model.openReadBoundary(active: false))
        XCTAssertEqual(model.openReadBoundary(active: true)?.throughSequence, 310)
        model.setThreadMoving(false)
        model.setThreadMoving(false)
        XCTAssertEqual(model.scopeRevision, revision + 1)
        model.beginTail()
        model.setThreadMoving(true)
        _ = await model.applyTail(.snapshot(try page(211...310)), using: service)
        XCTAssertEqual(model.items.first?.key, "r1", "A second drag started during the refresh")
        model.setThreadMoving(false)
        model.setThreadMoving(false)
        XCTAssertEqual(model.scopeRevision, revision + 2, "Exactly one refresh after the second drag")
        model.beginTail()
        _ = await model.applyTail(.snapshot(try page(211...310)), using: service)
        XCTAssertEqual(model.items.first?.key, "r11")
        XCTAssertEqual(model.items.last?.key, "r310")
        XCTAssertFalse(model.waitingForTrim)
        model.setThreadMoving(true)
        for n in stride(from: 311, to: 911, by: 100) {
            try await append(n...(n + 99))
        }
        XCTAssertEqual(model.items.count, 300)
        XCTAssertEqual(model.items.last?.key, "r310")
        model.setThreadMoving(false)
        model.beginTail()
        _ = await model.applyTail(.snapshot(try page(811...910)), using: service)
        XCTAssertTrue(model.hasNewerHistory)
        try await append(911...911)
        XCTAssertEqual(model.items.last?.key, "r310", "The reader must choose Latest to cross a gap")
        model.conversationID = "conv_2"
        model.beginTail()
        _ = await model.applyTail(.snapshot(try page(1...300)), using: service)
        model.setVisibleRows(["removed"])
        let beforeJump = model.scopeRevision
        try await append(301...301)
        XCTAssertEqual(model.items.first?.key, "r1")
        model.setVisibleRows([])
        XCTAssertEqual(model.scopeRevision, beforeJump)
        model.setVisibleRows(["r290"])
        XCTAssertEqual(model.scopeRevision, beforeJump + 1)
        model.beginTail()
        _ = await model.applyTail(.snapshot(try page(202...301)), transcript: false, using: service)
        model.expireSnapshotWait()
        XCTAssertFalse(model.waitingForTrim)
        XCTAssertNil(model.tailAfterSequence)
        XCTAssertEqual(model.scopeRevision, beforeJump + 2)
        model.beginTail()
        _ = await model.applyTail(.snapshot(try page(202...301)), using: service)
        try await append(302...302)
        XCTAssertEqual(model.items.last?.key, "r302")
        model.setVisibleRows([])
        try await append(303...303)
        XCTAssertEqual(model.items.last?.key, "r302")
        model.resumeWindowIfReady(followingLatest: true)
        XCTAssertTrue(model.reopenAtLatest)
        model.beginTail()
        _ = await model.applyTail(.snapshot(try page(204...303)), using: service)
        XCTAssertEqual(model.items.count, 100, "Following can reopen at Latest without choosing a trim edge")
        XCTAssertEqual(model.items.last?.key, "r303")
        XCTAssertFalse(model.reopenAtLatest, "The recovery snapshot must consume the permission")
        _ = await model.applyTail(.snapshot(try page(250...304)), using: service)
        XCTAssertEqual(model.items.first?.key, "r204", "A later snapshot with no measurements keeps older history")
        XCTAssertFalse(model.waitingForTrim)
        model.conversationID = "conv_3"
        model.beginTail()
        _ = await model.applyTail(.snapshot(try page(1...4, words: 110_000)), using: service)
        model.setThreadMoving(true)
        try await append(5...5, words: 110_000)
        XCTAssertEqual(model.items.count, 4)
        XCTAssertTrue(model.waitingForTrim, "The byte budget can fill before the row limit")
        XCTAssertEqual(model.openReadBoundary(active: true)?.throughSequence, 5)
        model.lens = .full
        XCTAssertFalse(model.waitingForTrim)
        XCTAssertNil(model.openReadBoundary(active: true))
    }

    /// F9 of "Find iPhone regressions and faults". Risk: Latest's page change outlives its read.
    /// A read that failed, or a drag into history before the read landed, left it armed, and a
    /// later read then replaced the history the reader was in. Latest's own success is above.
    func testLatestThatFailsOrIsOvertakenByADragKeepsTheReadersHistory() async throws {
        let model = ConversationModel(); model.conversationID = "conv_1"
        let service = ConversationStub(fate: "started")
        let records: [[String: Any]] = (1...320).map { index in
            var row = Self.item("row-\(index)", kind: "agent_message", text: "Words \(index)")
            row["order"] = ["sequence": index, "slot": 0]
            return row
        }
        await service.setSnapshot(Self.snapshot(records))
        await model.refresh(using: service, transcript: true)
        model.setVisibleRows(["row-21"])
        let older = try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(Self.snapshot(Array(records.prefix(20))).utf8)).page.items
        await service.setPage(ConversationPage(items: older, older: nil))
        await model.loadOlder(using: service)
        XCTAssertEqual(model.items.first?.id, "row-1")
        XCTAssertTrue(model.hasNewerHistory)

        await service.setSnapshot("not a snapshot")
        await model.returnToLatest(using: service)
        await service.setSnapshot(Self.snapshot(records))
        await model.refresh(using: service, transcript: true)
        XCTAssertEqual(model.items.first?.id, "row-1", "A read after a failed Latest keeps the reader's history")
        XCTAssertTrue(model.hasNewerHistory, "and Latest stays offered")

        await service.holdNextSnapshot()
        let latest = Task { await model.returnToLatest(using: service) }
        while !(await service.snapshotHeld) { await Task.yield() }
        model.dragStarted()
        await service.releaseSnapshot()
        await latest.value
        XCTAssertEqual(model.items.first?.id, "row-1", "A drag into history before Latest's read landed keeps the reader's history")
        XCTAssertTrue(model.hasNewerHistory)
    }

    func testHistoryBoundsKeepVisibleAnchorAndExposeOlderAndLatestRecovery() async throws {
        let model = ConversationModel(); model.conversationID = "conv_1"
        let service = ConversationStub(fate: "started")
        let records: [[String: Any]] = (1...320).map { index in
            var row = Self.item("row-\(index)", kind: "agent_message", text: "Words \(index)")
            row["order"] = ["sequence": index, "slot": 0]
            return row
        }
        let unmeasured = try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(Self.snapshot(records).utf8)).page.items
        XCTAssertNil(ConversationRetention.retain(unmeasured, bodies: [:], visible: []))
        XCTAssertNil(ConversationRetention.retain(unmeasured, bodies: [:], visible: ["gone"]))
        await service.setSnapshot(Self.snapshot(records))
        await model.refresh(using: service, transcript: true)
        XCTAssertEqual(model.items.count, 300)
        XCTAssertEqual(model.older?.order.sequence, 21)
        model.setVisibleRows(["row-21"])
        let page = ConversationPage(items: try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(Self.snapshot(Array(records.prefix(20))).utf8)).page.items, older: nil)
        await service.setPage(page)
        await model.loadOlder(using: service)
        XCTAssertEqual(model.items.count, 300)
        XCTAssertTrue(model.items.contains { $0.id == "row-21" })
        XCTAssertEqual(model.items.first?.id, "row-1")
        XCTAssertTrue(model.hasNewerHistory)
        await model.returnToLatest(using: service)
        XCTAssertEqual(model.items.last?.id, "row-320")
        XCTAssertFalse(model.hasNewerHistory)
        let large = try APIClient.decoder().decode(ConversationBody.self, from: JSONSerialization.data(withJSONObject: ["kind": "agent_message", "content": [["piece": "text", "text": String(repeating: "x", count: 120 * 1024)]]]))
        let expanded = Dictionary((21...26).map { ("row-\($0)", large) }, uniquingKeysWith: { _, last in last })
        let deferred = model.items.map { item in
            guard expanded[item.key] != nil else { return item }
            return ConversationItem(kind: item.kind, key: item.key, senderMessageId: item.senderMessageId, turnKey: item.turnKey,
                sourceSequence: item.sourceSequence, body: .init(kind: "deferred", value: nil,
                    reference: .init(bodyId: item.key, version: "v", byteCount: 120 * 1024, mediaType: "application/json")), order: item.order)
        }
        let retained = try XCTUnwrap(ConversationRetention.retain(deferred, bodies: expanded, visible: ["row-26"]))
        XCTAssertNotNil(retained.bodies["row-26"], "The visible expansion wins the shared body budget")
        XCTAssertLessThan(retained.bodies.count, expanded.count, "Decoded expansions share the inline-body budget")
        XCTAssertNotNil(retained.items.first { $0.id == "row-21" }?.body?.reference, "Evicted expanded content retains its server reference")
        let pressure = (1...5).map { index in
            ConversationItem(kind: "row", key: "inline-\(index)", senderMessageId: nil, turnKey: nil,
                sourceSequence: nil, body: .init(kind: "inline", value: large, reference: nil), order: nil)
        } + [deferred.first { $0.key == "row-26" }!]
        XCTAssertNil(ConversationRetention.retain(pressure, bodies: [:], visible: ["gone"]), "The byte limit needs an anchor too")
        let visibleExpansion = try XCTUnwrap(ConversationRetention.retain(pressure, bodies: ["row-26": large], visible: ["row-26"]))
        XCTAssertNotNil(visibleExpansion.bodies["row-26"], "Offscreen inline rows yield space to a visible expansion")
        XCTAssertTrue(visibleExpansion.removedOldest)
        XCTAssertEqual(visibleExpansion.items.last?.key, "row-26")
    }

    func testOneVisibleOversizedDeferredExpansionKeepsHistoryAndReleasesOffscreen() async throws {
        let service = ConversationStub(fate: "started")
        func deferred(_ key: String) -> [String: Any] {
            ["kind": "row", "key": key, "body": ["kind": "deferred", "reference":
                ["body_id": key, "version": "v1", "byte_count": 700_000, "media_type": "application/json"]]]
        }
        await service.setSnapshot(Self.snapshot([Self.item("earlier", kind: "agent_message", text: "Earlier words"), deferred("large"), deferred("second")]))
        let model = ConversationModel(); model.conversationID = "conv_1"
        await model.refresh(using: service, transcript: true)
        model.setVisibleRows(["large", "second"])
        let body = try APIClient.decoder().decode(ConversationBody.self, from: JSONSerialization.data(withJSONObject:
            ["kind": "agent_message", "content": [["piece": "text", "text": String(repeating: "x", count: 700_000)]]]))
        await service.setBody(body)
        await model.loadBody(try XCTUnwrap(model.items.first { $0.key == "large" }), using: service)
        XCTAssertEqual(model.expandedBodies["large"]?.text.count, 700_000)
        XCTAssertEqual(model.rows.first { $0.id == "large" }?.text.count, 700_000)
        XCTAssertEqual(model.items.map(\.key), ["earlier", "large", "second"])
        XCTAssertNil(model.error)
        await model.loadBody(try XCTUnwrap(model.items.last), using: service)
        XCTAssertEqual(Set(model.expandedBodies.keys), ["second"], "Only one oversized expansion remains decoded")
        XCTAssertEqual(model.expandedBodies["second"]?.text.count, 700_000)
        model.setVisibleRows(["earlier"])
        XCTAssertTrue(model.expandedBodies.isEmpty)
        XCTAssertEqual(model.rows.last?.text, "Read message")
        XCTAssertEqual(model.items.map(\.key), ["earlier", "large", "second"])
        XCTAssertNotNil(model.items.last?.body?.reference)
        let retained = try XCTUnwrap(ConversationRetention.retain(model.items, bodies: ["large": body, "second": body], visible: ["large", "second"], oversizedKey: "second"))
        XCTAssertEqual(retained.items.map(\.key), ["earlier", "large", "second"])
        XCTAssertEqual(Set(retained.bodies.keys), ["second"])
        let overCap = try XCTUnwrap(ConversationRetention.retain(model.items, bodies: ["second": body], visible: ["second"], oversizedKey: "second") { key, _ in
            key.hasPrefix("expanded:") ? ConversationRetention.oversizedBodyLimit + 1 : 100
        })
        XCTAssertTrue(overCap.bodies.isEmpty, "The visible exception still enforces the 2 MB cap")
        XCTAssertEqual(overCap.items.map(\.key), ["earlier", "large", "second"])
    }

    func testLateOlderPageCannotBridgeAReplacedSnapshotAfterReconnect() async throws {
        let service = ConversationStub(fate: "started")
        let model = ConversationModel(); model.conversationID = "conv_1"
        await service.setSnapshot("{\"page\":" + Self.page + ",\"status\":{\"authority\":\"current\",\"rest\":{\"plan_progress\":{}}}}")
        await model.refresh(using: service, transcript: true)
        let oldRow = try APIClient.decoder().decode(ConversationItem.self, from: JSONSerialization.data(withJSONObject: Self.item("obsolete-older", kind: "agent_message", text: "Old range")))
        await service.setPage(ConversationPage(items: [oldRow], older: nil))
        await service.holdPage()
        let read = Task { await model.loadOlder(using: service) }
        while !(await service.pageHeld) { await Task.yield() }
        let previous = model.beginTail(); model.endTail(generation: previous)
        let generation = model.beginTail()
        let currentRow = try APIClient.decoder().decode(ConversationItem.self, from: JSONSerialization.data(withJSONObject: Self.item("new-window", kind: "agent_message", text: "Current range")))
        let cursor = ConversationCursor(projectionVersion: 4, lens: "focus", scope: .init(kind: "timeline", key: nil), order: .init(sequence: 100, slot: 0))
        let status = try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(Self.snapshot([]).utf8)).status
        let applied = await model.applyTail(.snapshot(.init(page: .init(items: [currentRow], older: cursor), status: status)), generation: generation, using: service)
        XCTAssertTrue(applied)
        await service.releasePage(); await read.value
        XCTAssertEqual(model.items.map(\.key), ["new-window"])
        XCTAssertEqual(model.older?.order.sequence, 100, "A discarded page cannot overwrite the new window cursor")
        XCTAssertFalse(model.loadingOlder)
    }

    func testTailReconnectPreservesPendingHistoryAndBodyReads() async throws {
        let service = ConversationStub(fate: "started")
        let model = ConversationModel(); model.conversationID = "conv_1"
        let snapshot = try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(("{\"page\":" + Self.page + ",\"status\":{\"authority\":\"current\",\"rest\":{\"plan_progress\":{}}}}").utf8))
        // The fixture decoder uses snake case, as the server does.
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        await service.setSnapshot(String(decoding: try encoder.encode(snapshot), as: UTF8.self))
        await model.refresh(using: service, transcript: true)
        await service.setPage(ConversationPage(items: [try APIClient.decoder().decode(ConversationItem.self, from: JSONSerialization.data(withJSONObject: Self.item("older", kind: "agent_message", text: "Older words")))], older: nil))
        await service.holdPage()
        let pageRead = Task { await model.loadOlder(using: service) }
        while !(await service.pageHeld) { await Task.yield() }
        let old = model.beginTail(); model.endTail(generation: old)
        _ = model.beginTail()
        await service.releasePage()
        await pageRead.value
        XCTAssertEqual(model.items.first?.key, "older")
        let target = try XCTUnwrap(model.items.first { $0.key == "row-2" })
        let body = try APIClient.decoder().decode(ConversationBody.self, from: Data(#"{"kind":"agent_message","content":[{"piece":"text","text":"Expanded words"}]}"#.utf8))
        await service.setBody(body); await service.holdBody()
        let bodyRead = Task { await model.loadBody(target, using: service) }
        while !(await service.bodyHeld) { await Task.yield() }
        let previous = model.beginTail(); model.endTail(generation: previous)
        _ = model.beginTail()
        await service.releaseBody()
        await bodyRead.value
        XCTAssertEqual(model.expandedBodies[target.key]?.text, "Expanded words")
        XCTAssertNil(model.error)
    }

    func testHistoryScopesEvictInactiveLeastRecentScopeAfterTwenty() {
        var history = ConversationHistoryScopes()
        let timeline = ConversationCursor.Scope(kind: "timeline", key: nil)
        XCTAssertTrue(history.admit(timeline, keys: ["latest"], visibleKeys: ["visible"], active: timeline).isEmpty)
        var discarded: Set<String> = []
        for index in 1...20 {
            discarded.formUnion(history.admit(.init(kind: "turn", key: String(index)), keys: [index == 1 ? "visible" : "row-\(index)"], visibleKeys: ["visible"], active: timeline))
        }
        XCTAssertEqual(history.count, 20)
        XCTAssertEqual(discarded, ["row-2"])
        XCTAssertTrue(history.scopes.contains(timeline))
        XCTAssertTrue(history.scopes.contains(.init(kind: "turn", key: "1")))
        _ = history.admit(.init(kind: "turn", key: "3"), keys: ["row-3"], visibleKeys: ["visible"], active: timeline)
        let next = history.admit(.init(kind: "work_group", key: "new"), keys: ["new"], visibleKeys: ["visible"], active: timeline)
        XCTAssertEqual(next, ["row-4"])
        XCTAssertEqual(history.count, 20)
    }

    // The old projection discarded every bodyless head and had no scoped reads.
    // These cases cover the wire-to-display boundary in the existing Foundation host.
    func testFocusKeepsBothRepliesBeforeTimeAndTeamCanOpenEarlierMessages() async throws {
        let fixture = Self.structuredProjection()
        let service = ConversationStub(fate: "started")
        await service.setSnapshot(Self.snapshot(fixture.timeline))
        // Include real steps as well as their group so that the fold exercises both filters.
        let turnScopeData = try JSONSerialization.data(withJSONObject: ["items": fixture.turn + fixture.calls, "older": NSNull()])
        try await service.setScope(.init(kind: "turn", key: "turn"), data: turnScopeData)
        let model = ConversationModel(); model.conversationID = "conv_1"
        await model.refresh(using: service, transcript: true)
        let layout = model.threadLayout
        XCTAssertEqual(layout.shown.map(\.id), ["earlier", "latest", "turn"])
        XCTAssertEqual(layout.gapAbove["latest"], 3)
        XCTAssertEqual(layout.gapAbove["turn"], 16)

        var team = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(Self.snapshot(fixture.timeline).utf8)) as? [String: Any])
        team["supported_lenses"] = ["focus", "team", "full"]
        await service.setSnapshot(String(decoding: try JSONSerialization.data(withJSONObject: team), as: UTF8.self))
        model.lens = .team
        await model.refresh(using: service, transcript: true)
        XCTAssertEqual(model.rows.map(\.id), ["turn", "latest"])
        let head = try XCTUnwrap(model.items.first { $0.key == "turn" })
        await model.toggleScope(head, using: service)
        XCTAssertEqual(model.rows.map(\.id), ["turn", "earlier", "latest"])
        XCTAssertTrue(model.rows.last?.breakBefore == true)
        await model.toggleScope(head, using: service)
        XCTAssertEqual(model.rows.map(\.id), ["turn", "latest"])

        model.lens = .full
        await model.refresh(using: service, transcript: true)
        await model.loadScope(head, using: service)
        XCTAssertEqual(model.rows.map(\.id), ["turn", "earlier", "narration", "group", "latest"])
        let group = try XCTUnwrap(model.items.first { $0.kind == "work_group" })
        let steps = try JSONSerialization.data(withJSONObject: ["items": fixture.calls, "older": NSNull()])
        try await service.setScope(.init(kind: "work_group", key: group.key), data: steps)
        await model.toggleScope(group, using: service)
        XCTAssertEqual(model.rows.map(\.presentation), [.turn, .narration, .narration, .workGroup, .tool, .tool, .message])
    }

    func testFullScopeSurvivesReconnectAndReceivesScopedTailChanges() async throws {
        let fixture = Self.structuredProjection()
        let service = ConversationStub(fate: "started")
        let turnScopeData = try JSONSerialization.data(withJSONObject: ["items": fixture.turn, "older": NSNull()])
        try await service.setScope(.init(kind: "turn", key: "turn"), data: turnScopeData)
        let workScopeData = try JSONSerialization.data(withJSONObject: ["items": fixture.calls, "older": NSNull()])
        try await service.setScope(.init(kind: "work_group", key: "group"), data: workScopeData)
        let model = ConversationModel(); model.conversationID = "conv_1"
        await service.setSnapshot(Self.snapshot(fixture.timeline))
        await model.refresh(using: service, transcript: true)
        let previousLensHead = try XCTUnwrap(model.items.first { $0.key == "turn" })
        model.lens = .full
        // SwiftUI can reuse the Focus head and demand its scope before Full's first
        // snapshot. Admitting it now would cancel that snapshot and then erase it.
        XCTAssertFalse(model.scopeReaderReady)
        await model.loadScope(previousLensHead, using: service)
        XCTAssertFalse(model.retainedRanges.contains { $0.scope.kind == "turn" })
        XCTAssertFalse(model.items.contains { $0.key == "group" })
        var snapshot = try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(Self.snapshot(fixture.timeline).utf8))
        snapshot.coverage = .init(throughSequence: 8)
        let admitted = await model.applyTail(.snapshot(snapshot), using: service)
        XCTAssertTrue(admitted)
        XCTAssertTrue(model.scopeReaderReady, "The visible head retries when the matching live snapshot is admitted")
        let head = try XCTUnwrap(model.items.first { $0.key == "turn" })
        XCTAssertEqual(head.durationSeconds, 168, "The renderer needs the settled head's real duration")
        await model.loadScope(head, using: service)
        let group = try XCTUnwrap(model.items.first { $0.key == "group" })
        XCTAssertEqual(group.entryCount, 2, "The renderer needs the run's real call count")
        XCTAssertFalse(model.rows.contains { $0.presentation == .tool }, "A multi-call run starts closed")
        await model.toggleScope(group, using: service)
        XCTAssertEqual(model.rows.filter { $0.presentation == .tool }.count, 2)
        XCTAssertTrue(model.rows.contains { $0.presentation == .narration })
        XCTAssertEqual(Set(model.retainedRanges.map(\.scope.kind)), ["timeline", "turn", "work_group"])
        // A resumed stream must send its admitted cursor along with retained scopes.
        // Otherwise the real server replaces them with a timeline-only subscription.
        let previousGeneration = model.beginTail(resuming: true)
        model.endTail(generation: previousGeneration)
        let after = try XCTUnwrap(model.tailAfterSequence)
        XCTAssertEqual(after, 8)
        model.beginTail(resuming: true)
        let api = APIClient(baseURL: URL(string: "https://conversation.invalid")!)
        let params = try api.conversationTailParams(lens: .full, transcript: true, ranges: model.retainedRanges, after: after)
        XCTAssertEqual(params["after"], "8")
        let encodedRanges = try XCTUnwrap(params["ranges"])
        let ranges = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(encodedRanges.utf8)) as? [[String: Any]])
        XCTAssertEqual(Set(ranges.compactMap { ($0["scope"] as? [String: Any])?["kind"] as? String }), ["timeline", "turn", "work_group"])
        let timelineScope = try XCTUnwrap(ranges.compactMap { $0["scope"] as? [String: Any] }.first { $0["kind"] as? String == "timeline" })
        XCTAssertTrue(timelineScope["key"] is NSNull, "The server requires an explicit null key for timeline scope")
        XCTAssertEqual(model.rows.filter { $0.presentation == .tool }.count, 2)
        var changed = fixture.calls[0]
        changed["body"] = ["kind": "inline", "value": ["kind": "tool_call", "title": "Read files", "status": "completed", "detail": "Final output"]]
        let updated = try APIClient.decoder().decode(ConversationItem.self, from: JSONSerialization.data(withJSONObject: changed))
        let delta = ConversationTailChanges(lens: "full", fromSequence: 8, coverage: .init(throughSequence: 9), upserts: [updated],
            scopeChanges: [.init(scope: .init(kind: "work_group", key: "group"), itemKeys: [updated.key], removedKeys: ["call-2"])],
            removedKeys: [], invalidatedScopes: [], status: snapshot.status)
        let applied = await model.applyTail(.changes(delta), using: service)
        XCTAssertTrue(applied)
        XCTAssertEqual(model.rows.first { $0.id == "call-1" }?.body?.detail, "Final output")
        XCTAssertFalse(model.rows.contains { $0.id == "call-2" }, "A scoped removal cannot remain frozen on screen")
    }

    func testTypedMediaKeepsImageOnlyRowsAndOutgoingThumbnailThroughReceipt() async throws {
        let content: [[String: Any]] = [["piece": "image", "stored_file_id": "image-1", "media_type": "image/jpeg", "file_name": "photo.jpeg", "width": 800, "height": 600],
            ["piece": "text", "text": "The updated screen."],
            ["piece": "file", "stored_file_id": "movie-1", "media_type": "video/quicktime", "file_name": "walkthrough.mov", "byte_count": 123]]
        let owner: [String: Any] = ["kind": "row", "key": "owner", "sender_message_id": "local", "body": ["kind": "inline", "value": ["kind": "prompt", "content": [content[0]]]]]
        let agent: [String: Any] = ["kind": "row", "key": "agent", "body": ["kind": "inline", "value": ["kind": "agent_message", "content": content]]]
        let model = ConversationModel(); model.conversationID = "conv_1"
        let local = ConversationSend.Piece(piece: "image", data: "local-image-bytes", mediaType: "image/jpeg", fileName: "photo.jpeg")
        model.outgoing = [.init(id: "local", text: "", attachments: [local])]
        let service = ConversationStub(fate: "started")
        await service.setSnapshot(Self.snapshot([owner, agent]))
        await model.refresh(using: service, transcript: true)
        XCTAssertEqual(model.rows.count, 2, "An image-only message is real content")
        let received = try XCTUnwrap(model.rows.first { $0.id == "local" })
        XCTAssertEqual(received.pieces.first?.storedFileId, "image-1")
        XCTAssertEqual(received.attachments, [local], "Keep the local preview until stored media loads")
        XCTAssertTrue(model.outgoing.isEmpty, "The fallback must not duplicate the received message")
        let reply = try XCTUnwrap(model.rows.first { $0.id == "agent" })
        XCTAssertEqual(reply.pieces.map(\.piece), ["image", "text", "file"])
        XCTAssertTrue(reply.pieces[2].isVideo)
        XCTAssertEqual(reply.pieces[0].width, 800)
        XCTAssertEqual(reply.text, "The updated screen.", "Filenames must not become message prose")
    }

    func testConversationMediaURLKeepsEncodedConversationAndFileSegments() throws {
        let api = APIClient(baseURL: URL(string: "https://home.example")!)
        let url = try api.conversationFileURL("conversation/one", storedFileID: "file?#two")
        XCTAssertEqual(url.absoluteString, "https://home.example/api/conversation/conversations/conversation%2Fone/files/file%3F%23two")
        XCTAssertNil(url.query)
        XCTAssertNil(url.fragment)
    }

    private static func structuredProjection() -> (timeline: [[String: Any]], turn: [[String: Any]], calls: [[String: Any]]) {
        func row(_ key: String, sequence: Int, kind: String, body: [String: Any], group: String? = nil) -> [String: Any] {
            var result: [String: Any] = ["kind": "row", "key": key, "row_kind": kind, "turn_key": "turn", "order": ["sequence": sequence, "slot": 1], "body": ["kind": "inline", "value": body]]
            if kind == "agent_message" { result["fold_rule"] = "earlier_message" }
            if let group { result["work_group_key"] = group }
            return result
        }
        let head: [String: Any] = ["kind": "turn", "key": "turn", "order": ["sequence": 1, "slot": 0], "settled": true, "stopped": false, "ending": "completed", "duration_seconds": 168, "folded_message_count": 1, "tool_call_count": 2, "latest_message_key": "latest"]
        let earlier = row("earlier", sequence: 2, kind: "agent_message", body: ["kind": "agent_message", "to_owner": true, "content": [["piece": "text", "text": "First result"]]])
        let narration = row("narration", sequence: 3, kind: "agent_message", body: ["kind": "agent_message", "to_owner": false, "content": [["piece": "text", "text": "Check the files"]]])
        let group: [String: Any] = ["kind": "work_group", "key": "group", "turn_key": "turn", "order": ["sequence": 4, "slot": 0], "entry_count": 2, "settled": true]
        let first = row("call-1", sequence: 4, kind: "tool_call", body: ["kind": "tool_call", "title": "Read files", "status": "running"], group: "group")
        let second = row("call-2", sequence: 5, kind: "tool_call", body: ["kind": "tool_call", "title": "Check files", "status": "completed"], group: "group")
        let latest = row("latest", sequence: 8, kind: "agent_message", body: ["kind": "agent_message", "to_owner": true, "content": [["piece": "text", "text": "Final result"]]])
        return ([head, earlier, latest], [narration, group], [first, second])
    }

    private static func item(_ id: String, kind: String, text: String, sender: String? = nil) -> [String: Any] {
        var item: [String: Any] = ["kind": "row", "key": id, "body": ["kind": "inline", "value": ["kind": kind, "content": [["piece": "text", "text": text]]]]]
        if let sender { item["sender_message_id"] = sender }
        return item
    }
    /// The server's public request shape (CredentialRequestRowBody) becomes a card, and a
    /// fields save sends each value under the exact field name the request gave it.
    func testCredentialRequestRowBecomesACardAndSavesFieldsUnderTheirNames() async throws {
        let request: [String: Any] = [
            "kind": "credential_request", "request_id": "22222222-2222-4222-8222-222222222222",
            "name": "APP_STORE_CONNECT", "provider": "App Store Connect", "use": "Read TestFlight build status.",
            "auth_kind": "fields", "header_name": NSNull(),
            "fields": [["name": "key_id", "file": false], ["name": "private_key", "file": true]],
            "help": NSNull(), "help_url": NSNull(), "replacement": NSNull(), "state": "pending",
            "credential": NSNull(), "delivery": NSNull(),
        ]
        let item: [String: Any] = ["kind": "row", "key": "e9", "row_kind": "credential_request", "body": ["kind": "inline", "value": request]]
        let service = ConversationStub(fate: "started")
        await service.setSnapshot(Self.snapshot([item]))
        let model = ConversationModel(); model.conversationID = "conv_1"
        await model.refresh(using: service, transcript: true)
        let row = try XCTUnwrap(model.rows.first)
        XCTAssertEqual(row.presentation, .credential)
        XCTAssertNil(row.note, "The card replaces the old Respond on the web note")
        let body = try XCTUnwrap(row.body)
        XCTAssertEqual(CredentialRequestEntry.requestedFields(body), [.init(name: "key_id", file: false), .init(name: "private_key", file: true)])

        let draft = model.credentialDrafts.draft(for: body)
        draft.fields["key_id"] = " ABC123 "
        XCTAssertFalse(CredentialRequestEntry.canSave(body, draft: draft), "Every field needs a value")
        draft.fields["private_key"] = "-----BEGIN PRIVATE KEY-----\nMIG\n-----END PRIVATE KEY-----\n"
        var settled = request; settled["state"] = "saved"
        settled["delivery"] = ["attempt_id": "a-1", "status": "queued", "refusal_reason": NSNull()]
        let answer = try Self.credentialBody(settled)
        let credentials = CredentialRequestStub(answer: { _, _ in answer })
        await draft.submit(body, row: body, using: credentials)
        let sent = try XCTUnwrap(credentials.saves.first)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: try sent.json()) as? [String: Any])
        XCTAssertEqual(json["name"] as? String, "APP_STORE_CONNECT")
        XCTAssertTrue(json["expected_revision"] is NSNull)
        XCTAssertEqual(json["value"] as? [String: String], ["key_id": " ABC123 ", "private_key": "-----BEGIN PRIVATE KEY-----\nMIG\n-----END PRIVATE KEY-----\n"],
                       "Field names keep their spelling, and the server applies the one trim rule")
        XCTAssertEqual(draft.fields, [:], "A save leaves no value behind")
        let shown = CredentialRequestEntry.current(body, draft: draft)
        XCTAssertEqual(CredentialRequestEntry.settledLine(shown), "App Store Connect API key · APP_STORE_CONNECT · Saved")
        XCTAssertEqual(CredentialRequestEntry.deliveryNote(shown)?.text, "Result queued for the staff member.")
        XCTAssertEqual(CredentialRequestEntry.pastedKeyNote(" Bearer abc ", bearer: true)?.text,
                       "3 characters · Removes spaces at the ends and the \"Bearer \" prefix")

        // A request settled elsewhere forgets an entered value, though its card is off screen.
        draft.fields["key_id"] = "typed"
        await service.setSnapshot(Self.snapshot([["kind": "row", "key": "e9", "row_kind": "credential_request", "body": ["kind": "inline", "value": settled]]]))
        await model.refresh(using: service, transcript: true)
        XCTAssertEqual(draft.fields, [:])
        // Leaving the conversation forgets an entered value.
        draft.secret = "typed"
        model.conversationID = "conv_2"
        XCTAssertEqual(draft.secret, "")
    }

    func testOnlyRefusedCredentialResultsCanRetryWithoutTheSecret() async throws {
        func result(_ status: String) throws -> ConversationBody {
            try Self.credentialBody(["kind": "credential_request", "request_id": "key-1", "state": "saved",
                                     "delivery": ["attempt_id": "a-1", "status": status]])
        }
        let refused = try result("refused")
        let uncertain = try result("uncertain")
        let queued = try result("queued")
        let draft = CredentialRequestDraft(name: "SAMPLE_KEY")
        var calls: [CredentialRequestAction] = []
        let service = CredentialRequestStub { action, save in
            calls.append(action)
            XCTAssertNil(save)
            return queued
        }
        await draft.act(.retryDelivery, uncertain, row: uncertain, using: service)
        XCTAssertTrue(calls.isEmpty)
        await draft.act(.retryDelivery, refused, row: refused, using: service)
        XCTAssertEqual(calls, [.retryDelivery])
        XCTAssertEqual(CredentialRequestEntry.current(refused, draft: draft), queued)
        XCTAssertEqual(CredentialRequestEntry.current(uncertain, draft: draft), uncertain)
    }

    /// A replacement saved against a key that changed asks for Review, keeps no value,
    /// and Review lets the owner enter the key again.
    func testStaleReplacementAsksForReviewAndKeepsNoValue() async throws {
        var request: [String: Any] = [
            "kind": "credential_request", "request_id": "33333333-3333-4333-8333-333333333333",
            "name": "GITHUB_TOKEN", "provider": "GitHub", "use": "Read pull requests.", "auth_kind": "bearer",
            "header_name": NSNull(), "help": NSNull(), "help_url": NSNull(), "state": "pending",
            "replacement": ["credential_id": "cred-1", "name": "GITHUB_TOKEN", "revision": 4],
            "credential": NSNull(), "delivery": NSNull(),
        ]
        let body = try Self.credentialBody(request)
        request["replacement"] = ["credential_id": "cred-1", "name": "GITHUB_TOKEN", "revision": 5]
        let reviewed = try Self.credentialBody(request)
        let draft = CredentialRequestDraft(name: "ignored")
        draft.secret = "ghp_new"
        let credentials = CredentialRequestStub(answer: { action, _ in
            if action == .save { throw CredentialRequestFailure(message: "Could not save. Try again.", stale: true) }
            return reviewed
        })
        await draft.submit(body, row: body, using: credentials)
        XCTAssertEqual(credentials.saves.first?.name, "GITHUB_TOKEN", "A replacement keeps its name")
        XCTAssertEqual(credentials.saves.first?.expectedRevision, 4)
        XCTAssertTrue(draft.stale)
        XCTAssertEqual(draft.secret, "")
        XCTAssertEqual(draft.error, "This key changed. Review it before you replace it. Your replacement was not saved.")
        await draft.act(.review, body, row: body, using: credentials)
        XCTAssertFalse(draft.stale)
        XCTAssertTrue(draft.reviewed)
        XCTAssertEqual(CredentialRequestEntry.current(body, draft: draft).replacement?.revision, 5)
        // A newer row from the server replaces this phone's own copy.
        request["replacement"] = ["credential_id": "cred-1", "name": "GITHUB_TOKEN", "revision": 6]
        XCTAssertEqual(CredentialRequestEntry.current(try Self.credentialBody(request), draft: draft).replacement?.revision, 6)
    }
    private static func credentialBody(_ value: [String: Any]) throws -> ConversationBody {
        try APIClient.decoder().decode(ConversationBody.self, from: JSONSerialization.data(withJSONObject: value))
    }
    private static func snapshot(_ items: [[String: Any]], live: [String: Any]? = nil, ownerSequence: Int = 0, rest: [String: Any] = [:]) -> String {
        var facts: [String: Any] = ["plan_progress": [:], "latest_owner_message_sequence": ownerSequence]
        facts.merge(rest) { _, current in current }
        var status: [String: Any] = ["authority": "current", "turn_running": live != nil, "rest": facts]
        if let live { status["live_output"] = live }
        let object: [String: Any] = ["page": ["items": items, "older": NSNull(), "projection_version": 4], "status": status]
        return String(decoding: try! JSONSerialization.data(withJSONObject: object), as: UTF8.self)
    }

    static let page = #"{"items":[{"kind":"row","key":"row-1","sender_message_id":"message-1","body":{"kind":"inline","value":{"kind":"prompt","content":[{"piece":"text","text":"Hello"}]}}},{"kind":"row","key":"row-2","body":{"kind":"deferred","reference":{"body_id":"long","version":"v1","byte_count":50000,"media_type":"application/json"}}}],"older":{"projection_version":1,"lens":"focus","scope":{"kind":"timeline","key":null},"order":{"sequence":7,"slot":0}}}"#
}

private actor ConversationStub: ConversationServing {
    var readRequests: [ConversationReadBoundary] = []
    func markConversationRead(_ id: String, through: Int) async throws -> Int {
        readRequests.append(.init(conversationID: id, throughSequence: through))
        if let failure { throw URLError(failure) }
        return through
    }
    var fate: String
    let failure: URLError.Code?
    var lastMessage: ConversationSend?
    var calls = 0
    var senderID = ""
    var snapshot: String?
    var page: ConversationPage?
    var body: ConversationBody?
    var pausePage = false, pauseBody = false
    var pageContinuation: CheckedContinuation<Void, Never>?
    var bodyContinuation: CheckedContinuation<Void, Never>?
    var pageHeld: Bool { pageContinuation != nil }
    var bodyHeld: Bool { bodyContinuation != nil }
    func holdPage() { pausePage = true }
    func releasePage() { pageContinuation?.resume(); pageContinuation = nil }
    func holdBody() { pauseBody = true }
    func releaseBody() { bodyContinuation?.resume(); bodyContinuation = nil }
    func setBody(_ value: ConversationBody) { body = value }
    func setPage(_ value: ConversationPage) { page = value }
    var scopes: [ConversationCursor.Scope: ConversationPage] = [:]
    func setScope(_ scope: ConversationCursor.Scope, data: Data) throws {
        scopes[scope] = try APIClient.decoder().decode(ConversationPage.self, from: data)
    }
    func conversationScope(_ id: String, lens: ConversationLens, scope: ConversationCursor.Scope) async throws -> ConversationPage {
        guard let page = scopes[scope] else { throw URLError(.unsupportedURL) }
        return page
    }
    var receipt: String?
    var liveReads = 0
    var requestedLenses: [ConversationLens] = []
    var holdNext = false
    var held: CheckedContinuation<Void, Never>?
    var snapshotHeld: Bool { held != nil }
    func holdNextSnapshot() { holdNext = true }
    func releaseSnapshot() { held?.resume(); held = nil }
    var sideReadsFail = false
    func failSideReads() { sideReadsFail = true }
    func conversationLiveText(_ id: String, reference: ConversationBodyReference) async throws -> String {
        liveReads += 1
        if sideReadsFail { throw APIError(status: 409, message: "The live output changed.") }
        return "Live words"
    }
    func setSnapshot(_ value: String) { snapshot = value }
    func setReceipt(_ value: String) { receipt = value }
    func conversationReceipts(_ id: String, messageIDs: [String]) async throws -> [ConversationReceipt] {
        if sideReadsFail { throw URLError(.timedOut) }
        return receipt.map { [ConversationReceipt(senderMessageId: senderID, fate: $0)] } ?? []
    }
    init(fate: String, failure: URLError.Code? = nil) { self.fate = fate; self.failure = failure }
    func setFate(_ fate: String) { self.fate = fate }
    func sendConversation(_ owner: ConversationOwner, message: ConversationSend) async throws -> ConversationDelivery {
        calls += 1; senderID = message.senderMessageId; lastMessage = message
        if let failure { throw URLError(failure) }
        return ConversationDelivery(conversationId: "conv_1", fate: fate, refusalReason: nil, reason: "no longer current")
    }
    func conversationSnapshot(_ id: String, lens: ConversationLens, transcript: Bool) async throws -> ConversationSnapshot {
        requestedLenses.append(lens)
        if holdNext { holdNext = false; await withCheckedContinuation { held = $0 } }
        let json = #"{"page":{"items":[{"kind":"row","key":"row-1","sender_message_id":"SENDER","body":{"kind":"inline","value":{"kind":"prompt","content":[{"piece":"text","text":"Hello"}]}}}],"older":null},"status":{"authority":"current","turn_running":true,"rest":{"latest_happened":null,"latest_tool":{"kind":"tool_call","title":"Reading the code"},"permission_title_excerpt":null,"plan_progress":{"current_text_excerpt":null}}}}"#.replacingOccurrences(of: "SENDER", with: senderID)
        return try APIClient.decoder().decode(ConversationSnapshot.self, from: Data((snapshot ?? json).utf8))
    }
    func conversationPage(_ id: String, cursor: ConversationCursor) async throws -> ConversationPage {
        if pausePage { pausePage = false; await withCheckedContinuation { pageContinuation = $0 } }
        if let page { return page }; throw URLError(.unsupportedURL)
    }
    func conversationBody(_ id: String, reference: ConversationBodyReference) async throws -> ConversationBody {
        if pauseBody { pauseBody = false; await withCheckedContinuation { bodyContinuation = $0 } }
        if let body { return body }; throw URLError(.unsupportedURL)
    }
}
private final class ConversationRequestStub: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var request: URLRequest?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.request = request
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        let body = request.url?.path.hasSuffix("/owner-read") == true ? #"{"owner_read_through_sequence":8}"# : #"{"conversation_id":"conv_1","fate":"queued","queue_position":1}"#
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// Blocks only the first real image operation; the main actor can keep editing and sending guards can run.
final class PhotoPreparationProbe: @unchecked Sendable {
    let started = XCTestExpectation(description: "Detached image operation started")
    private let lock = NSLock()
    private let gate = DispatchSemaphore(value: 0)
    private var observations = 0
    private var mainThread = false
    var count: Int { lock.withLock { observations } }
    var usedMainThread: Bool { lock.withLock { mainThread } }
    func observe() {
        let first = lock.withLock {
            observations += 1
            mainThread = mainThread || Thread.isMainThread
            return observations == 1
        }
        if first {
            started.fulfill()
            if !Thread.isMainThread { gate.wait() }
        }
    }
    func release() { gate.signal() }
}

/// Records each owner save in outline and answers as the test says.
private final class CredentialRequestStub: CredentialRequestServing, @unchecked Sendable {
    private(set) var saves: [CredentialSave] = []
    let answer: (CredentialRequestAction, CredentialSave?) throws -> ConversationBody
    init(answer: @escaping (CredentialRequestAction, CredentialSave?) throws -> ConversationBody) { self.answer = answer }
    func credentialRequest(_ requestID: String, _ action: CredentialRequestAction, save: CredentialSave?) async throws -> ConversationBody {
        if let save { saves.append(save) }
        return try answer(action, save)
    }
}

#if canImport(UIKit)
import SwiftUI
import os

/// The message box is a view, so the host tests do not build it.
@MainActor final class ConversationComposerTests: XCTestCase {
    func testStopRecordingRemainsEnabledWhenAnswerCannotSend() throws {
        let turn = ConversationModel()
        turn.draft = "Chat"
        let insert = ConversationComposer(model: turn, owner: .chief).speechInsertion()
        turn.status = try APIClient.decoder().decode(ConversationStatus.self, from: Data(
            #"{"authority":"current","turn_running":true,"rest":{"plan_progress":{}},"pending_user_input":{"kind":"user_input","request_id":"q","row_key":"ask","source_sequence":1}}"#.utf8))
        let speech = ConversationSpeech()
        defer { speech.cancel() }
        let editor = ConversationModel()
        let box = ConversationComposer(model: editor, owner: .chief, reviewReply: true,
            replySendDisabled: true, answeringQuestion: true, chatTurn: turn, speech: speech)
        insert("dictation")
        XCTAssertEqual(turn.draft, "Chat dictation")
        XCTAssertEqual(editor.draft, "")
        XCTAssertEqual(box.primary, .stopTurn, "Nothing is given, so the one button stops the turn")
        editor.draft = "First answer"
        XCTAssertTrue(box.primaryDisabled)
        XCTAssertTrue(box.answerIncomplete, "Send looks off until each question has an answer")
        speech.recording = true
        XCTAssertFalse(box.answerIncomplete, "Stop recording keeps its look")
        XCTAssertFalse(box.primaryDisabled, "A second unanswered question blocks Send, not Stop recording")
        box.primaryAction(box.primary)
        XCTAssertTrue(speech.transcribing)
    }

    func testTheMainButtonStopsUntilSomethingIsWritten() async throws {
        func status(_ request: String = "") throws -> ConversationStatus {
            try APIClient.decoder().decode(ConversationStatus.self, from: Data(#"{"authority":"current","turn_running":true,"rest":{"plan_progress":{}}\#(request)}"#.utf8))
        }
        func check(_ box: ConversationComposer, _ primary: ConversationComposer.Primary, _ symbol: String, _ label: String,
                   disabled: Bool = false, quiet: Bool = false, line: UInt = #line) {
            XCTAssertEqual(box.primary, primary, line: line)
            XCTAssertEqual(box.primarySymbol, symbol, line: line)
            XCTAssertEqual(box.primaryLabel, label, line: line)
            XCTAssertEqual(box.primaryDisabled, disabled, line: line)
            XCTAssertEqual(box.answerIncomplete, quiet, line: line)
        }
        // At rest: record, then send.
        let chat = ConversationModel(), send = ConversationComposer.Primary.send(ObjectIdentifier(chat))
        var box = ConversationComposer(model: chat, owner: .chief)
        check(box, .record, "mic", "Record voice input")
        chat.draft = "W"
        check(box, send, "arrow.up", "Send message")
        chat.draft = ""

        // The agent works: stop, then send, and stop again when the words are gone.
        chat.status = try status()
        check(box, .stopTurn, "stop.fill", "Stop the turn")
        chat.draft = "W"
        check(box, send, "arrow.up", "Send message")
        chat.draft = ""
        chat.attachments = [.init(piece: "file", data: "YQ==", mediaType: "text/plain", fileName: "note.txt")]
        check(box, send, "arrow.up", "Send message")
        chat.attachments = []
        check(box, .stopTurn, "stop.fill", "Stop the turn")

        // A tool permission waits: the box is open, and the button still stops until there are words.
        chat.status = try status(#","pending_permission":{"kind":"permission","request_id":"p","row_key":"ask","source_sequence":1}"#)
        box = ConversationComposer(model: chat, owner: .chief, statusNote: "Send this message now", chatTurn: chat)
        check(box, .stopTurn, "stop.fill", "Stop the turn")
        chat.draft = "W"
        check(box, send, "arrow.up", "Send this message now")
        chat.draft = ""

        // A question waits: stop until he starts an answer, then a quiet Send until it is complete.
        let api = APIClient(baseURL: URL(string: "https://composer-\(UUID().uuidString.lowercased()).invalid")!)
        let server = LocalStore.server(api.baseURL), saved = try api.url("/api/conversation/conversations/spoken").absoluteString
        let question = { (id: String) in #"{"question_id":"\#(id)","header":"","question":"Which?","options":[{"label":"Blue","description":"Calm"}],"multi_select":false,"allow_other":true}"# }
        try await LocalStore.shared.cacheResponse(server: server, id: saved, data: Data(
            #"{"is_running":true,"pending_permission_ask":null,"pending_user_input":{"request_id":"r","questions":[\#(question("one")),\#(question("two"))]}}"#.utf8))
        defer { try? LocalStore.shared.remove(server: server, kind: "cache", id: saved) }
        chat.status = try status(#","pending_user_input":{"kind":"user_input","request_id":"r","row_key":"row","source_sequence":4}"#)
        let decision = try XCTUnwrap(chat.askDecision)
        await decision.loadChat(try XCTUnwrap(chat.pendingRequests.first), id: "spoken", owner: .chief, api: api)
        let one = try XCTUnwrap(decision.editors["one"]), two = try XCTUnwrap(decision.editors["two"])
        func asked() -> ConversationComposer {
            ConversationComposer(model: one, owner: .chief, reviewReply: true, sendReply: {}, replySendDisabled: !decision.complete,
                                 statusNote: "Send this answer", answeringQuestion: true, chatTurn: chat)
        }
        let answer = ConversationComposer.Primary.answer(ObjectIdentifier(one))
        check(asked(), .stopTurn, "stop.fill", "Stop the turn")
        two.draft = "Green"
        check(asked(), answer, "arrow.up", "Send this answer", disabled: true, quiet: true)
        one.draft = "Blue"
        check(asked(), answer, "arrow.up", "Send this answer")
        one.draft = ""; two.draft = ""
        check(asked(), .stopTurn, "stop.fill", "Stop the turn")
    }

    func testAPressOnAnAnswerWhoseQuestionLeftSendsNothing() async throws {
        let api = APIClient(baseURL: URL(string: "https://composer-\(UUID().uuidString.lowercased()).invalid")!)
        let server = LocalStore.server(api.baseURL), saved = try api.url("/api/conversation/conversations/spoken").absoluteString
        // The saved question answers the read, so nothing leaves the test.
        try await LocalStore.shared.cacheResponse(server: server, id: saved, data: Data(
            #"{"is_running":true,"pending_permission_ask":null,"pending_user_input":{"request_id":"request-1","questions":[{"question_id":"colour","header":"","question":"Which colour?","options":[{"label":"Blue","description":"Calm"}],"multi_select":false,"allow_other":true}]}}"#.utf8))
        defer { try? LocalStore.shared.remove(server: server, kind: "cache", id: saved) }
        let turn = ConversationModel()
        turn.draft = "Chat words"
        turn.status = try APIClient.decoder().decode(ConversationStatus.self, from: Data(
            #"{"authority":"current","turn_running":true,"rest":{"plan_progress":{}},"pending_user_input":{"kind":"user_input","request_id":"request-1","row_key":"row","source_sequence":4}}"#.utf8))
        let decision = try XCTUnwrap(turn.askDecision)
        await decision.loadChat(try XCTUnwrap(turn.pendingRequests.first), id: "spoken", owner: .chief, api: api)
        let answer = try XCTUnwrap(decision.editors["colour"])
        answer.draft = "Green"
        var sent = false
        let box = ConversationComposer(model: answer, owner: .chief, reviewReply: true,
            sendReply: { sent = true }, answeringQuestion: true, chatTurn: turn)
        let press = box.primary
        turn.status?.pendingUserInput = nil
        box.primaryAction(press)
        XCTAssertFalse(sent)
        let message = ConversationComposer(model: turn, owner: .chief)
        XCTAssertNotEqual(press, message.primary)
        turn.draft = ""
        XCTAssertNotEqual(press, message.primary)
    }
}

@MainActor final class ConversationPreviewTests: XCTestCase {
    func testLinkActionSurvivesRemovalOfItsChatRow() throws {
        let url = try XCTUnwrap(URL(string: "https://panels.example/files/chief/artifacts/shot.png"))
        var opened: [URL] = []
        let button = UIButton()
        do {
            let coordinator = PanelsSelectableText.Coordinator()
            coordinator.openURL = { opened.append($0) }
            let open = UIAction(title: "Open Link") { _ in XCTFail("System link action ran") }
            open.accessibilityIdentifier = "dd-open-url"
            let copy = UIAction(title: "Copy Link") { _ in XCTFail("Copy ran") }
            let group = UIMenu(options: .displayInline, children: [open])
            let menu = coordinator.linkMenu(for: url, replacing: UIMenu(children: [copy, group]))
            XCTAssertEqual((menu.children.first as? UIAction)?.identifier, copy.identifier)
            let nested = try XCTUnwrap(menu.children.last as? UIMenu)
            let action = try XCTUnwrap(nested.children.first as? UIAction)
            button.addAction(action, for: .primaryActionTriggered)
        }

        button.sendActions(for: .primaryActionTriggered)
        XCTAssertEqual(opened, [url])
    }

    func testTapKeepsItsDestinationWhenTheSameRowGetsNewText() throws {
        let home = try XCTUnwrap(URL(string: "https://panels.example"))
        var opened: [String] = []
        func row(_ name: String) -> some View {
            let text = InlineMarkdown.render("[Read](/files/chief/artifacts/\(name).png)", baseURL: home)
            return PanelsSelectableText(text)
                .environment(\.openURL, OpenURLAction { url in
                    opened.append("\(name):\(url.lastPathComponent)")
                    return .handled
                })
        }
        let host = UIHostingController(rootView: row("first"))
        let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene))
        defer { window.isHidden = true }
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.layoutIfNeeded()
        func textView(in view: UIView) -> UITextView? {
            if let text = view as? UITextView { return text }
            return view.subviews.lazy.compactMap { textView(in: $0) }.first
        }
        let text = try XCTUnwrap(textView(in: host.view))
        let coordinator = try XCTUnwrap(text.delegate as? PanelsSelectableText.Coordinator)
        let url = try XCTUnwrap(text.attributedText.attribute(.link, at: 0, effectiveRange: nil) as? URL)
        let button = UIButton()
        let action = coordinator.linkAction(for: url, replacing: UIAction { _ in XCTFail("Default action ran") })
        button.addAction(action, for: .primaryActionTriggered)

        host.rootView = row("second")
        host.view.layoutIfNeeded()
        XCTAssertTrue(textView(in: host.view) === text)
        let updated = try XCTUnwrap(text.attributedText.attribute(.link, at: 0, effectiveRange: nil) as? URL)
        XCTAssertEqual(updated.lastPathComponent, "second.png")
        button.sendActions(for: .primaryActionTriggered)
        XCTAssertEqual(opened, ["first:first.png"])
    }

    func testMessageTextTakesATouchOnAndBesideItsLinkOnly() throws {
        let home = try XCTUnwrap(URL(string: "https://panels.example"))
        let row = PanelsSelectableText(InlineMarkdown.render("[Map](/files/chief/artifacts/map.png) and the other words", baseURL: home) + AttributedString("\nThe next line"))
            .environment(\.wholeMessageCopy, {})
        let host = UIHostingController(rootView: row)
        let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene))
        defer { window.isHidden = true }
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.layoutIfNeeded()
        func textView(in view: UIView) -> UITextView? {
            if let text = view as? UITextView { return text }
            return view.subviews.lazy.compactMap { textView(in: $0) }.first
        }
        let text = try XCTUnwrap(textView(in: host.view))
        let end = (text.attributedText.string as NSString).substring(to: 3).size(withAttributes: [.font: try XCTUnwrap(text.font)]).width
        let middle = text.bounds.height / 4
        XCTAssertTrue(text.point(inside: CGPoint(x: end / 2, y: middle), with: nil))
        XCTAssertTrue(text.point(inside: .zero, with: nil), "A screen test presses a link at its edge")
        XCTAssertTrue(text.point(inside: CGPoint(x: end + 5, y: middle), with: nil))
        XCTAssertFalse(text.point(inside: CGPoint(x: end + 40, y: middle), with: nil), "The message takes the long press on its words")
        XCTAssertFalse(text.point(inside: CGPoint(x: end / 2, y: text.bounds.height * 0.65), with: nil), "The message takes the long press on the line below a link")
    }

    // The ordinary picture test measures an eager row. A virtual row can
    // silently clip the final native line if the two text engines disagree.
    func testFocusReplyFitsNativeTextAfterWidthAndTypeChange() async throws {
        let first = "Read the **north** pier report and [map](/map)."
        let last = "The tide returns at six. 🐚"
        let source = first + "\n\n" + last
        let thread = ConversationThreadLayout(rows: [.init(id: "pier", text: source, own: false, note: nil)], lens: .focus)
        let home = try XCTUnwrap(URL(string: "https://harbor.example"))
        var layouts = FocusReplyLayouts()
        var heights: [CGFloat] = []
        for (width, scale) in [(430.0, 1.0), (340.0, 1.5)] {
            let request = FocusReplyLayouts.Request(sources: thread.replySources, baseURL: home,
                                                    conversationID: "harbor", width: width, scale: scale)
            let result = await layouts.prepare(request, layout: thread)
            layouts = try XCTUnwrap(result)
            let slice = try XCTUnwrap(layouts.documents[source]?.measured[0])
            XCTAssertEqual(slice.text.string, "Read the north pier report and map.\n" + last)
            let link = (slice.text.string as NSString).range(of: "map").location
            let measured = try XCTUnwrap(slice.text.attribute(.font, at: link, effectiveRange: nil) as? UIFont)
            XCTAssertEqual(measured.pointSize, PanelsMarkdownTextSize.conversation.paragraph * CGFloat(scale), "The size that a reply is drawn at")
            let target = try XCTUnwrap(slice.text.attribute(.link, at: link, effectiveRange: nil) as? URL)
            XCTAssertEqual(target.absoluteURL, home.appendingPathComponent("map"))
            let native = UITextView()
            native.isScrollEnabled = false
            native.textContainerInset = .zero
            native.textContainer.lineFragmentPadding = 0
            native.attributedText = slice.text
            let needed = native.sizeThatFits(.init(width: slice.size.width, height: .greatestFiniteMagnitude))
            XCTAssertEqual(slice.size.height, ceil(needed.height), accuracy: 1)
            heights.append(slice.size.height)
        }
        XCTAssertGreaterThan(heights[1], heights[0])
    }

    func testPicturesKeepRowHeightAcrossLoadFailureAndRebuild() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [PreviewProtocol.self]
        let session = URLSession(configuration: config)
        let store = AppStore(baseURL: URL(string: "https://preview-test.example")!, session: session)
        let model = ConversationModel()
        model.conversationID = "garden"
        model.lens = .full
        let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene))
        defer {
            window.isHidden = true
            session.invalidateAndCancel()
            PreviewProtocol.pending = []
        }
        func mount(_ name: String, copies: Int = 1) -> UIHostingController<AnyView> {
            let link = "[Scene](/files/tickets/t_studio01/artifacts/\(name).png)"
            let row = ConversationRow(id: name, text: link, own: false, note: nil, pieces: [
                .init(piece: "text", text: link, fileName: nil),
                .init(piece: "image", text: nil, fileName: "bean.png", storedFileId: name, width: 640, height: 400)
            ])
            let host = UIHostingController(rootView: AnyView(
                VStack(spacing: 0) {
                    ForEach(0..<copies, id: \.self) { _ in
                        ConversationTranscriptRow(row: row, model: model, activityUnknown: false, open: .constant(false))
                    }
                }.environment(store).frame(width: 353)
            ))
            // Measure just the rows. A window adds its safe area once, even for two rows.
            host.safeAreaRegions = []
            window.rootViewController = host
            window.makeKeyAndVisible()
            host.view.layoutIfNeeded()
            return host
        }
        func height(_ host: UIHostingController<AnyView>) -> CGFloat {
            host.sizeThatFits(in: CGSize(width: 353, height: 2000)).height
        }
        func rings(_ view: UIView) -> Int {
            if view is RingSpinnerUIView { return 1 }
            return view.subviews.reduce(0) { $0 + rings($1) }
        }
        func waitFor(_ condition: () -> Bool) async throws {
            let end = ContinuousClock.now + .seconds(4)
            while !condition() {
                guard ContinuousClock.now < end else { throw URLError(.timedOut) }
                try await Task.sleep(for: .milliseconds(10))
            }
        }
        let png = UIGraphicsImageRenderer(size: CGSize(width: 64, height: 40)).pngData { context in
            context.fill(CGRect(x: 0, y: 0, width: 64, height: 40))
        }
        for success in [false, true] {
            let name = success ? "ready" : "failed"
            PreviewProtocol.pending = []
            let host = mount(name)
            try await waitFor { PreviewProtocol.pending.count == 2 && rings(host.view) == 2 }
            XCTAssertEqual(Set(PreviewProtocol.pending.compactMap { $0.request.url }).count, 2)
            let before = height(host)
            for request in PreviewProtocol.pending { request.answer(success ? png : nil) }
            try await waitFor { host.view.layoutIfNeeded(); return rings(host.view) == 0 }
            print("Row height", name, before, height(host))
            XCTAssertEqual(height(host), before, name)
            if success {
                window.rootViewController = nil
                let rebuilt = mount(name)
                XCTAssertEqual(height(rebuilt), before)
                XCTAssertEqual(rings(rebuilt.view), 0)
                XCTAssertEqual(PreviewProtocol.pending.count, 2)
                // Eviction forces another read. Two visible copies must share it.
                window.rootViewController = nil
                NotificationCenter.default.post(name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
                let pair = mount(name, copies: 2)
                try await waitFor { PreviewProtocol.pending.count >= 4 && rings(pair.view) == 4 }
                for request in PreviewProtocol.pending.dropFirst(2) { request.answer(png) }
                try await waitFor { pair.view.layoutIfNeeded(); return rings(pair.view) == 0 }
                XCTAssertEqual(PreviewProtocol.pending.count, 4)
                XCTAssertEqual(height(pair), before * 2, accuracy: 1)
            }
            window.rootViewController = nil
        }
    }
}

private final class PreviewProtocol: URLProtocol, @unchecked Sendable {
    private static let requests = OSAllocatedUnfairLock(initialState: [PreviewProtocol]())
    static var pending: [PreviewProtocol] {
        get { requests.withLock { $0 } }
        set { requests.withLock { $0 = newValue } }
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        if request.url!.path.contains("chat-preview") { Self.requests.withLock { $0.append(self) } }
        else { client?.urlProtocol(self, didFailWithError: URLError(.fileDoesNotExist)) }
    }
    func answer(_ data: Data?) {
        let response = HTTPURLResponse(url: request.url!, statusCode: data == nil ? 404 : 200,
            httpVersion: nil, headerFields: ["X-Panels-Chat-Preview": "ready"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if let data { client?.urlProtocol(self, didLoad: data) }
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
#endif
