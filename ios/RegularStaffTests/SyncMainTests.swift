import XCTest
@testable import RegularStaff

final class SyncMainTests: XCTestCase {
    func testDependencyBlockedAgentGoesInBlockedOnPage() throws {
        let json = #"{"id":"t1","title":"Blocked","locale":"macos","worker_type":null,"stage":"implementation","ticket_status":"blocked","group":"blocked","is_backlogged":false,"blocked":true,"recap_preview":"","awaiting_reply":false,"awaiting_answer":false,"awaiting_approval":false,"awaiting_agent_approval":false,"assigned":false,"agent_state":"working"}"#
        let ticket = try APIClient.decoder().decode(TicketSummary.self, from: Data(json.utf8))
        XCTAssertEqual(ticket.locale, "macos")
        XCTAssertNil(ticket.workerType)
        XCTAssertEqual(WorkerGroup.classify(ticket), .blocked)
        XCTAssertEqual(TicketRowMark.visible(for: ticket, health: nil), .blocked)
    }

}

extension SyncMainTests {
    func testNativeBuildRejectionBlocksRequestsAndSurvivesClientRecreation() throws {
        let server = URL(string: "https://\(UUID().uuidString).example")!
        let client = APIClient(baseURL: server)
        let request = try client.request(try client.url("/api/review"))
        // An older home reads only the earlier names, and a later one only the new names.
        for header in [HomeHeader.build, .client] {
            XCTAssertEqual(request.value(forHTTPHeaderField: header.name), request.value(forHTTPHeaderField: header.earlierName))
        }
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Regular-Staff-iOS-Build"), NativeBuildGate.build)
        XCTAssertEqual([nil, 2, 3, 4].map(AppLink.signInReturn), ["panels", "panels", "regularstaff", "regularstaff"])
        let identityData = try XCTUnwrap(request.value(forHTTPHeaderField: "X-Panels-Client")).data(using: .utf8)!
        let identity = try XCTUnwrap(JSONSerialization.jsonObject(with: identityData) as? [String: Any])
        XCTAssertEqual(identity["kind"] as? String, "ios")
        XCTAssertEqual(identity["version"] as? String, NativeBuildGate.build)
        XCTAssertEqual(identity["build"] as? Int, Int(NativeBuildGate.build))
        XCTAssertEqual(identity["page_links"] as? Int, 1)
        XCTAssertEqual(identity["address_scheme"] as? String, "regularstaff")
        XCTAssertNotNil(UUID(uuidString: try XCTUnwrap(identity["device_id"] as? String)))
        let another = APIClient(baseURL: server)
        let anotherRequest = try another.request(try another.url("/api/review"))
        let anotherData = try XCTUnwrap(anotherRequest.value(forHTTPHeaderField: "X-Regular-Staff-Client")).data(using: .utf8)!
        let anotherIdentity = try XCTUnwrap(JSONSerialization.jsonObject(with: anotherData) as? [String: Any])
        XCTAssertEqual(identity["device_id"] as? String, anotherIdentity["device_id"] as? String)
        let response = HTTPURLResponse(url: server.appendingPathComponent("api/review"), statusCode: 426, httpVersion: nil, headerFields: nil)!
        XCTAssertThrowsError(try APIClient.validate(response, data: Data(#"{"error":{"code":"ios_update_required","message":"Update Regular Staff from TestFlight"}}"#.utf8))) {
            XCTAssertTrue(($0 as? APIError)?.isUpdateRequired == true)
        }
        let recreated = APIClient(baseURL: server)
        XCTAssertThrowsError(try recreated.request(try recreated.url("/api/tickets/t1/decision-operations/op-1")))
        XCTAssertFalse(NativeBuildGate.requiresUpdate(URL(string: "https://different.example")!))
    }

}
