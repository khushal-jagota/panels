import XCTest
@testable import RegularStaff

final class MemoryTests: XCTestCase {
    @MainActor private func home(_ name: String) -> AppStore {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [MemoryHomeStub.self]
        return AppStore(baseURL: URL(string: "http://\(name).memory.invalid")!, session: URLSession(configuration: configuration))
    }

    // Risk: the app shows the feature although the home hides it, or on a home that has no such feature.
    @MainActor func testOnlyAHomeThatShowsTheFeatureBringsItToTheApp() async {
        for (name, shown) in [("older", false), ("hidden", false), ("shown", true)] {
            let store = home(name), memory = store.memory
            XCTAssertFalse(memory.isShown, "Nothing shows before the home answers")
            await memory.meta.refreshNow()
            XCTAssertNotNil(memory.meta.value, name)
            XCTAssertEqual(store.memory.isShown, shown, name)
        }
    }

    // Risk: two fast changes reach the home together, and the older one is saved last.
    @MainActor func testTwoFastChangesEndWithTheNewerOne() async throws {
        let store = home("shown"), memory = store.memory
        await memory.page.refreshNow()
        XCTAssertEqual(memory.view?.choices?.daysBetweenNights, 1)
        async let first: Void = memory.change(.choices(.init(daysBetweenNights: 7)))
        await Task.yield()
        async let second: Void = memory.change(.choices(.init(daysBetweenNights: 2)))
        _ = try await (first, second)
        XCTAssertEqual(MemoryHomeStub.saved, [7, 2])
        XCTAssertEqual(store.memory.view?.choices?.daysBetweenNights, 2)
    }

    // Risk: a reason or a setup step of a newer home breaks the page, or shows no words.
    func testAReasonOfANewerHomeShowsItsWordsAndNoButton() throws {
        let view = try APIClient.decoder().decode(MemoryView.self, from: Data(MemoryHomeStub.page(
            days: 1, step: #""not_yet_made""#, problem: #"{"kind":"not_yet_made","deep":{"a":1},"title":"Learning has stopped: the moon is full.","text":"It goes on tomorrow."}"#).utf8))
        XCTAssertEqual(view.problem?.title, "Learning has stopped: the moon is full.")
        XCTAssertEqual(view.problem?.text, "It goes on tomorrow.")
        XCTAssertEqual(view.problem?.offersTryAgain, false)
        XCTAssertEqual(view.choices?.setupStep, .on)
    }
}

/// An invented home. Its first save takes longer than its second one.
private final class MemoryHomeStub: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var saved: [Int] = []

    static func page(days: Int, step: String = "null", problem: String = "null") -> String {
        #"{"available":true,"choices":{"enabled":true,"only_my_taste":false,"notes_model":null,"memory_model":null,"days_between_nights":\#(days),"brings_at_start":true,"brings_with_messages":true,"suggests_claims":false,"setup_step":\#(step)},"search_service":null,"search_key_refused":false,"activity":"on","problem":\#(problem),"agents":[],"macs":[],"mac_sources":null,"learning":{"set_aside":0,"first_removal":null}}"#
    }
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host?.hasSuffix("memory.invalid") == true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var body = #"{"ios_home_compatibility_level":2}"#, delay = 0.0
        if request.url?.path == "/api/memory" {
            var days = 1
            if request.httpMethod == "PUT" {
                days = (try? JSONSerialization.jsonObject(with: sentBody) as? [String: Any])?["days_between_nights"] as? Int ?? 0
                delay = days == 7 ? 0.3 : 0
            }
            body = Self.page(days: days)
        } else if request.url?.host?.hasPrefix("older") == false {
            body = #"{"ios_home_compatibility_level":2,"self_improving_staff_is_shown":\#(request.url!.host!.hasPrefix("shown"))}"#
        }
        let isSave = request.httpMethod == "PUT"
        DispatchQueue.global().asyncAfter(deadline: .now() + delay) { [self] in
            if isSave { DispatchQueue.main.sync { Self.saved.append(delay > 0 ? 7 : 2) } }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }
    override func stopLoading() {}

    private var sentBody: Data {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open(); defer { stream.close() }
        var data = Data(), bytes = [UInt8](repeating: 0, count: 4096)
        while case let count = stream.read(&bytes, maxLength: bytes.count), count > 0 { data.append(contentsOf: bytes.prefix(count)) }
        return data
    }
}
