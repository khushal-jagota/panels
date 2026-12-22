import XCTest
@testable import Panels

/// The edits of a Worker type. A fault here loses the text of a person, replaces the text of
/// somebody else, or drops a part of the record that the app does not know. Names are fictional.
@MainActor final class WorkerTypeTests: XCTestCase {
    /// `structure` and `profile` are parts that the app does not show.
    private let json = #"""
    {"worker_type":"demo","label":"Demo","guidance":"All","profile":{"specialist_skill":"demo-skill","default_model":null},"stages":[
    {"id":"needs_brief","label":"Brief","gating_field":"brief","is_terminal":false,"ownership_mode":"worker","instructions":"One"},
    {"id":"needs_plan","label":"Plan","gating_field":"plan","is_terminal":false,"ownership_mode":"worker","instructions":"Two","review_questions":["Why?"],"structure":{"min_items":2}},
    {"id":"needs_run","label":"Run","gating_field":"run","is_terminal":false,"ownership_mode":"command","instructions":"","command":{"text":"make","time_limit_seconds":600,"safe_to_rerun":true,"secret_names":[]}},
    {"id":"done","label":"Done","gating_field":null,"is_terminal":true,"ownership_mode":null,"instructions":""}],
    "fields":[{"id":"brief","label":"Brief"},{"id":"plan","label":"Plan"},{"id":"run","label":"Run"}]}
    """#
    private func record() throws -> WorkerTypeRecord { try APIClient.decoder().decode(WorkerTypeRecord.self, from: Data(json.utf8)) }

    /// A home that keeps one record, as the server does.
    @MainActor private final class Home {
        enum Answer { case normal, lost(saved: Bool), refused }
        var record: WorkerTypeRecord
        var answers: [Answer] = []
        var failedReads = 0
        var sent: [(next: WorkerTypeRecord, from: WorkerTypeRecord)] = []
        /// Runs while a save is on its way.
        var onSave: () -> Void = {}
        init(_ record: WorkerTypeRecord) { self.record = record }
        func editor() -> WorkerTypeEditor {
            let editor = WorkerTypeEditor(home: .init(read: {
                if self.failedReads > 0 { self.failedReads -= 1; throw URLError(.timedOut) }
                return self.record
            }, save: { next, from in
                self.sent.append((next, from))
                let meanwhile = self.onSave; self.onSave = {}; meanwhile()
                switch self.answers.isEmpty ? .normal : self.answers.removeFirst() {
                case .normal: break
                case .lost(let saved): if saved { self.record = next }; throw URLError(.timedOut)
                case .refused: throw APIError(status: 400, message: "Refused.")
                }
                guard from == self.record else { throw APIError(status: 409, message: "changed") }
                self.record = next
                return next
            }))
            editor.received(record)
            return editor
        }
        func change(_ part: WorkerTypePart, _ value: PageJSON) { record.set(part, to: value) }
    }
    private func text(_ record: WorkerTypeRecord?, _ id: String = "needs_plan") -> String? { record?.stage(id)?.guidance }
    private func names(_ record: WorkerTypeRecord?) -> [String]? { record?.stages.map(\.name) }

    func testAnEditKeepsThePartsThatTheAppDoesNotKnow() throws {
        let start = try record()
        // The coders that the read, the save and the shared cache use.
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        for coder in [JSONEncoder(), encoder] {
            XCTAssertEqual(try JSONSerialization.jsonObject(with: coder.encode(start)) as? NSDictionary, try JSONSerialization.jsonObject(with: Data(json.utf8)) as? NSDictionary)
        }
        var next = start
        next.set(.name("needs_plan"), to: .string("Draft"))
        next.set(.questions("needs_plan"), to: .array([]))
        next.set(.order, to: .array(["needs_brief", "needs_run", "needs_plan", "done"].map(PageJSON.string)))
        let want = json.replacingOccurrences(of: #""label":"Plan""#, with: #""label":"Draft""#).replacingOccurrences(of: #""review_questions":["Why?"],"#, with: "")
        let expected = try APIClient.decoder().decode(PageJSON.self, from: Data(want.utf8))
        XCTAssertEqual(next.raw["stages"].array, [0, 2, 1, 3].map { expected["stages"].array[$0] })
        XCTAssertEqual(next.raw["fields"].array, [0, 2, 1].map { expected["fields"].array[$0] })
        XCTAssertEqual(next.raw["profile"], expected["profile"])
    }

    func testQuickEditsGoOneByOneFromTheLastAnswer() async throws {
        let home = Home(try record()), editor = home.editor()
        home.onSave = {
            editor.type(.guidance("needs_plan"), .string("Two more")); editor.commit(.guidance("needs_plan"))
            editor.choose(ownership: "user", of: "needs_plan")
            editor.move("needs_plan", to: 9)
        }
        editor.type(.guidance("needs_plan"), .string("Two and")); editor.commit(.guidance("needs_plan"))
        await editor.finish()
        XCTAssertEqual(home.sent.count, 4)
        for (one, next) in zip(home.sent, home.sent.dropFirst()) { XCTAssertEqual(one.next, next.from) }
        XCTAssertEqual(text(home.record), "Two more")
        XCTAssertEqual(home.record.stage("needs_plan")?.isPaired, true)
        XCTAssertEqual(names(home.record), ["Brief", "Run", "Plan", "Done"], "Done stays last")
        editor.move("needs_plan", to: 0); await editor.finish()
        XCTAssertEqual(names(home.record), ["Brief", "Plan", "Run", "Done"], "Brief stays first")
        editor.type(.guidance(nil), .string("All.")); editor.type(.guidance(nil), .string("All")); editor.commit(.guidance(nil)); await editor.finish()
        XCTAssertEqual(home.sent.count, 5, "The same text again saves nothing")
        XCTAssertFalse(editor.hasProblem)
    }

    func testOnlySaveMineReplacesANewerText() async throws {
        let part = WorkerTypePart.guidance("needs_plan"), home = Home(try record()), editor = home.editor()
        // Another part changed there: the edit goes on the new record, and nobody sees it.
        editor.type(part, .string("Mine")); home.change(.guidance(nil), .string("New")); editor.commit(part); await editor.finish()
        XCTAssertEqual(text(home.record), "Mine"); XCTAssertEqual(home.record.guidance, "New"); XCTAssertFalse(editor.hasProblem)

        editor.type(part, .string("Mine 2")); home.change(part, .string("Theirs")); editor.commit(part); await editor.finish()
        XCTAssertEqual(text(home.record), "Theirs"); XCTAssertEqual(text(editor.shown), "Mine 2")
        XCTAssertEqual(editor.problem(part), .changed)
        // More words and a new read are not a yes.
        editor.type(part, .string("Mine 3")); editor.commit(part); editor.received(home.record); await editor.finish()
        XCTAssertEqual(text(home.record), "Theirs"); XCTAssertEqual(editor.problem(part), .changed)
        editor.showSaved(part)
        XCTAssertEqual(text(editor.shown), "Theirs", "A look at the saved text keeps the typed one")
        editor.type(part, .string("Theirs")); editor.commit(part); await editor.finish()
        XCTAssertEqual(text(home.record), "Theirs")
        editor.saveMine(part); await editor.finish()
        XCTAssertEqual(text(home.record), "Mine 3"); XCTAssertFalse(editor.hasProblem)

        // The stage went away there. Its text stays until the person lets it go.
        editor.type(part, .string("Mine 4")); home.change(.stage("needs_plan"), .null); editor.commit(part); await editor.finish()
        XCTAssertEqual(editor.problem(part), .removed); XCTAssertEqual(text(editor.shown), "Mine 4")
        XCTAssertEqual(names(editor.shown), ["Brief", "Plan", "Run", "Done"])
        editor.showSaved(part)
        XCTAssertEqual(names(editor.shown), ["Brief", "Run", "Done"])
    }

    func testAFailedSaveKeepsATextAndTakesAChoiceBack() async throws {
        let part = WorkerTypePart.guidance("needs_plan"), home = Home(try record()), editor = home.editor()
        home.answers = [.lost(saved: false), .lost(saved: true), .refused, .refused]
        editor.type(part, .string("Mine")); editor.commit(part); await editor.finish()
        XCTAssertEqual(editor.problem(part), .failed("Not saved")); XCTAssertEqual(text(editor.shown), "Mine")
        editor.tryAgain(part); await editor.finish()
        XCTAssertFalse(editor.hasProblem, "The answer was lost, and the home has the text")

        editor.choose(ownership: "user", of: "needs_plan"); await editor.finish()
        XCTAssertEqual(editor.notices, [.init(stage: "needs_plan", words: "Not saved · Refused.")])
        XCTAssertEqual(editor.shown, home.record)
        // A removed stage comes back, and the text that was not saved goes out.
        editor.type(part, .string("Mine 2")); editor.remove("needs_plan"); await editor.finish()
        XCTAssertEqual(text(editor.shown), "Mine 2"); XCTAssertEqual(editor.removed, nil)
        XCTAssertEqual(text(home.record), "Mine 2")

        editor.move("needs_plan", to: 3); home.change(.order, .array(["needs_brief", "needs_run", "needs_plan", "done"].map(PageJSON.string)))
        await editor.finish()
        XCTAssertEqual(editor.notices, [], "The same order there is not a conflict")
        editor.choose(ownership: "user", of: "needs_plan"); home.change(.ownership("needs_plan"), .string("paired")); await editor.finish()
        XCTAssertEqual(editor.notices.last?.words, "Not saved · This changed somewhere else.")
        XCTAssertEqual(editor.shown, home.record)
    }

    /// The home can hold a save that gave no answer. No later edit gets lost behind it.
    func testASaveWithNoAnswerLosesNothing() async throws {
        let part = WorkerTypePart.guidance("needs_plan"), home = Home(try record()), editor = home.editor()
        func loseAnswer() { home.answers = [.lost(saved: true)]; home.failedReads = 1 }
        loseAnswer(); editor.type(part, .string("Mine")); editor.commit(part); await editor.finish()
        XCTAssertEqual(editor.problem(part), .failed("Not saved"))
        editor.type(part, .string("Two")); editor.commit(part); await editor.finish()
        XCTAssertEqual(text(home.record), "Two", "The old text goes out again"); XCTAssertFalse(editor.hasProblem)

        loseAnswer(); editor.choose(ownership: "user", of: "needs_plan"); await editor.finish()
        XCTAssertEqual(editor.notices.map(\.words), ["The server did not answer. The change can still be saved."])
        editor.received(home.record); XCTAssertEqual(editor.shown?.stage("needs_plan")?.isPaired, true)
        home.onSave = { editor.undoRemove() }
        loseAnswer(); editor.remove("needs_plan"); await editor.finish()
        editor.tryAgain(.stage("needs_plan")); await editor.finish()
        XCTAssertEqual(names(home.record), ["Brief", "Plan", "Run", "Done"], "Undo wins over the removal")
        XCTAssertFalse(editor.hasProblem); XCTAssertEqual(editor.shown, home.record)
    }

    func testTextStaysWhenItsStageDoesNotSaveOrGoesAway() async throws {
        let part = WorkerTypePart.guidance("needs_plan"), home = Home(try record()), editor = home.editor()
        let id = try XCTUnwrap(editor.add()), new = WorkerTypePart.guidance(id)
        home.answers = [.refused]
        home.onSave = { editor.type(new, .string("G")) }
        editor.type(.name(id), .string("Ship")); editor.commit(.name(id)); await editor.finish()
        editor.type(new, .string("Go")); XCTAssertEqual(text(editor.shown, id), "Go")
        editor.commit(new); editor.tryAgain(.stage(id)); await editor.finish()
        XCTAssertEqual(text(home.record, id), "Go"); XCTAssertFalse(editor.hasProblem)

        editor.type(part, .string("Mine")); home.change(part, .string("Theirs")); editor.commit(part); await editor.finish()
        editor.showSaved(part); editor.leave(stage: "needs_plan")
        XCTAssertEqual(text(editor.shown), "Mine"); XCTAssertEqual(editor.problem(part), .changed)
        editor.showSaved(part); home.change(.stage("needs_plan"), .null); editor.received(home.record)
        XCTAssertEqual(text(editor.shown), "Mine"); XCTAssertEqual(editor.problem(part), .removed)

        // Undo brings the stage back with the text of somebody else. That does not make it an own one.
        editor.type(new, .string("Mine")); home.change(new, .string("Theirs")); editor.commit(new); await editor.finish()
        editor.remove(id); await editor.finish(); editor.undoRemove(); await editor.finish()
        XCTAssertEqual(text(home.record, id), "Theirs"); XCTAssertEqual(text(editor.shown, id), "Mine"); XCTAssertEqual(editor.problem(new), .changed)
        editor.saveMine(new); await editor.finish(); XCTAssertEqual(text(home.record, id), "Mine")

        // A move while the first save of a new stage fails.
        let other = try XCTUnwrap(editor.add())
        home.answers = [.refused]; home.onSave = { editor.move(other, to: 1) }
        editor.type(.name(other), .string("Early")); editor.commit(.name(other)); await editor.finish()
        editor.tryAgain(.stage(other)); await editor.finish()
        XCTAssertEqual(home.record.stages[1].name, "Early")

        // Text over a newer one that nobody saw: the removal must not take that one away.
        editor.type(.guidance("needs_brief"), .string("B")); editor.type(.guidance(id), .string("Go on")); home.change(new, .string("Newer"))
        editor.received(home.record); editor.remove(id); await editor.finish()
        XCTAssertEqual(text(home.record, id), "Newer"); XCTAssertEqual(text(editor.shown, id), "Go on"); XCTAssertEqual(editor.problem(new), .changed)
    }

    func testANewStageGoesInAboveDoneAndARemovedOneComesBack() async throws {
        let home = Home(try record()), editor = home.editor()
        let id = try XCTUnwrap(editor.add())
        editor.commitAll(); await editor.finish()
        XCTAssertEqual(home.sent.count, 0, "A stage without a name does not save")
        editor.type(.name(id), .string("  Ship \n it ")); editor.commit(.name(id))
        editor.type(.guidance(id), .string("Go")); editor.commit(.guidance(id)); await editor.finish()
        XCTAssertEqual(names(home.record), ["Brief", "Plan", "Run", "Ship it", "Done"])
        XCTAssertEqual(text(home.record, id), "Go")
        XCTAssertEqual(home.record.raw["fields"].array.last?["label"].string, "Ship it")
        editor.type(.name(id), .string(" ")); editor.commit(.name(id))
        XCTAssertEqual(editor.shown?.stage(id)?.name, "Ship it", "An empty name goes back")

        let before = home.record
        editor.remove("needs_plan"); await editor.finish()
        XCTAssertEqual(names(home.record), ["Brief", "Run", "Ship it", "Done"])
        editor.undoRemove(); await editor.finish()
        XCTAssertEqual(home.record, before)

        let other = try XCTUnwrap(editor.add())
        editor.dropUnnamed(other)
        XCTAssertEqual(editor.shown, home.record)
    }

    func testRenameKeepsAnOpenWorkerTypeEditAndSavesAtTheNewAddress() async throws {
        let previous = UserDefaults.standard.object(forKey: "panels.baseURL")
        let session = HomesStub.session()
        HomesStub.reset()
        defer {
            UserDefaults.standard.set(previous, forKey: "panels.baseURL")
            session.invalidateAndCancel()
            HomesStub.reset()
        }
        let old = URL(string: "https://worker-old.invalid")!
        let new = URL(string: "https://worker-new.invalid")!
        try SettingsServerAddress.select(SavedHome(address: old, location: HomeLocation(address: old, id: "fern", number: 1)))
        let app = AppStore(baseURL: old, session: session)
        let editor = app.workerTypeEditor("demo")
        editor.received(try record())
        editor.type(.guidance(nil), .string("Keep this text"))
        let active = #"{"server_id":"fern","move_number":1,"state":"active"}"#
        let saved = json.replacingOccurrences(of: "All", with: "Keep this text")
        HomesStub.answer { request in
            if request.url?.path == "/api/server-link" { return .json(active) }
            return .location(200, request.httpMethod == "POST" ? saved : "{}", Data(active.utf8).base64EncodedString())
        }
        let change = await app.changeHome(to: new)
        XCTAssertEqual(change, .changed)
        XCTAssertTrue(app.workerTypeEditor("demo") === editor)
        XCTAssertEqual(editor.shown?.guidance, "Keep this text")
        await app.saveWorkerTypes()
        XCTAssertFalse(editor.hasProblem)
        XCTAssertEqual(HomesStub.requests.filter { $0.httpMethod == "POST" }.map { $0.url?.host }, [new.host])
    }

    /// The store closes the editors when the home changes and at Remove.
    func testNoTextGoesToAnotherHome() async throws {
        let first = Home(try record()), second = Home(try record()), editors = WorkerTypeEditors()
        func home(_ home: Home) -> WorkerTypeEditor.Home {
            .init(read: { home.record }, save: { next, _ in home.sent.append((next, next)); home.record = next; return next })
        }
        let old = editors.editor("demo") { home(first) }
        old.received(first.record)
        old.type(.guidance(nil), .string("Old home"))
        editors.close()
        old.commit(.guidance(nil)); old.type(.guidance(nil), .string("Late")); old.commitAll()
        let new = editors.editor("demo") { home(second) }
        new.received(second.record)
        await editors.saveAll()
        XCTAssertEqual(new.shown?.guidance, "All")
        XCTAssertEqual(first.sent.count + second.sent.count, 0)
    }
}
