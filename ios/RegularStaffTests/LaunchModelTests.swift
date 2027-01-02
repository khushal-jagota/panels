import XCTest
@testable import RegularStaff

/// Risk: the save of a launch model replaces a choice that somebody else made, or says "Not
/// saved" about a save that worked.
@MainActor final class LaunchModelTests: XCTestCase {
    private func setup(_ model: String?, _ effort: String? = nil, _ backend: String = "claude") -> EmployeeConfiguration {
        .init(employeeBackend: backend, employeeLaunchModel: model, employeeLaunchReasoningEffort: effort)
    }
    private func card() throws -> TicketBackend {
        let json = #"{"backends":[{"backend_key":"claude","installed":true,"default_model_id":"opus","reasoning_effort_options":[],"available_models":[{"model_id":"opus","resolved_model_id":"opus-long","enabled":true,"reasoning_effort_options":["low","high"]}]}]}"#
        return try XCTUnwrap(APIClient.decoder().decode(TicketBackendCatalog.self, from: Data(json.utf8)).pickerChoices().first)
    }
    private func picks(_ saved: EmployeeConfiguration, _ card: TicketBackend) -> ModelChoice {
        var picks = ModelChoice()
        picks.fill(from: .init(backend: saved.employeeBackend, model: saved.employeeLaunchModel ?? "", effort: saved.employeeLaunchReasoningEffort ?? ""), in: [card])
        return picks
    }

    func testTheSheetSendsWhatThePersonSawAndPicked() throws {
        let card = try card()
        let drivers = try APIClient.decoder().decode(DriverCatalog.self, from: Data(#"{"drivers":[{"driver_kind":"claude","label":"Example","worker_only":true}]}"#.utf8))
        let list = TicketBackendCatalog(backends: [card])
        XCTAssertTrue(list.pickerChoices(saved: card.backendKey, worker: false).isEmpty)
        XCTAssertTrue(list.pickerChoices(saved: card.backendKey, worker: false, drivers: drivers).isEmpty)
        XCTAssertEqual(list.pickerChoices().count, 1)
        func named(_ value: EmployeeConfiguration) -> EmployeeConfiguration {
            var next = value
            next.employeeAccountId = "claude"
            return next
        }
        let unlisted = setup("family-9")
        XCTAssertEqual(LaunchModelSave(.boss, opened: unlisted).next(picks(unlisted, card), on: card), named(unlisted))
        let long = setup("opus-long", "low")
        var level = picks(long, card)
        level.effort = "high"
        XCTAssertEqual(LaunchModelSave(.boss, opened: long).next(level, on: card), named(setup("opus-long", "high")))
        XCTAssertEqual(LaunchModelSave(.manager, opened: setup(nil)).next(picks(setup(nil), card), on: card), named(setup("opus")))
    }

    func testARefusedOrLostSaveFollowsTheRecordOfTheHome() async throws {
        let old = setup("opus", nil), new = setup("opus", "high"), other = setup("family-9", nil)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CurrentHomeStub.self, LaunchModelStub.self]
        let client = APIClient(baseURL: URL(string: "https://launch.invalid")!, session: URLSession(configuration: configuration))
        let save = LaunchModelSave(.workerType("demo"), opened: old)

        LaunchModelStub.answer(409, stored: other)
        do { try await save.send(new, using: client); XCTFail("The choice of somebody else was replaced") }
        catch LaunchModelSave.Refusal.changedElsewhere {}
        XCTAssertEqual(save.opened, other)
        XCTAssertEqual(LaunchModelStub.sent.last?["edited_from"] as? NSDictionary,
                       ["employee_backend": "claude", "employee_launch_model": "opus", "employee_launch_reasoning_effort": NSNull()])

        LaunchModelStub.answer(200, stored: new)
        try await save.send(new, using: client)
        XCTAssertEqual((LaunchModelStub.sent.last?["edited_from"] as? NSDictionary)?["employee_launch_model"] as? String, "family-9")

        LaunchModelStub.answer(409, stored: new)
        try await save.send(new, using: client)

        // The answer was lost and the person picked again. The own save is not the edit of somebody else.
        let recorded = try await save.isStored(old, using: client)
        XCTAssertFalse(recorded)
        XCTAssertEqual(save.opened, new)

        LaunchModelStub.answer(409, stored: new)
        do { try await save.send(old, using: client); XCTFail("The home still holds the old choice") }
        catch LaunchModelSave.Refusal.refused {}
    }
}

private final class LaunchModelStub: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var state = (status: 200, stored: "{}", sent: [[String: Any]]())
    static var sent: [[String: Any]] { lock.withLock { state.sent } }
    static func answer(_ status: Int, stored: EmployeeConfiguration) {
        func text(_ value: String?) -> String { value.map { "\"\($0)\"" } ?? "null" }
        let json = "{\"employee_backend\":\"\(stored.employeeBackend)\",\"employee_launch_model\":\(text(stored.employeeLaunchModel)),\"employee_launch_reasoning_effort\":\(text(stored.employeeLaunchReasoningEffort))}"
        lock.withLock { state.status = status; state.stored = json }
    }
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "launch.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var status = 200, body = "{}"
        Self.lock.withLock {
            switch (request.httpMethod ?? "GET", request.url!.path) {
            case ("GET", "/api/workers"):
                let skill = #"{"name":"s","description":"d","markdown_body":"b"}"#
                body = #"{"workers":[{"worker_type":"demo","label":"Demo","specialist_skill_name":"s","launch_defaults":\#(Self.state.stored)}],"chief_of_staff":{"employee_id":"c","label":"The Boss","recap":"","skill":\#(skill),"launch_defaults":\#(Self.state.stored)}}"#
            case ("PUT", "/api/workers/demo/launch-defaults"):
                var data = request.httpBody ?? Data()
                if let stream = request.httpBodyStream {
                    stream.open(); defer { stream.close() }
                    var bytes = [UInt8](repeating: 0, count: 4096)
                    while case let count = stream.read(&bytes, maxLength: bytes.count), count > 0 { data.append(contentsOf: bytes.prefix(count)) }
                }
                Self.state.sent.append((try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:])
                status = Self.state.status
                if status != 200 { body = #"{"error":{"code":"revision_conflict","message":"This model choice changed since you opened it."}}"# }
            default: break
            }
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8)); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
