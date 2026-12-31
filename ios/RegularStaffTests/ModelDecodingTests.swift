import XCTest
@testable import RegularStaff

final class ModelDecodingTests: XCTestCase {
    private func decode<T: Decodable>(_ name: String, as type: T.Type) throws -> T {
        #if SWIFT_PACKAGE
        let url = try XCTUnwrap(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures"))
        #else
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: "json"))
        #endif
        return try APIClient.decoder().decode(type, from: Data(contentsOf: url))
    }
    func testLiveWorkspaceSummariesPreserveGroupingAndPagination() throws {
        let managers = try decode("managers", as: ManagersResponse.self)
        XCTAssertEqual(managers.managers.first?.id, "si_4chgag3w")
        XCTAssertEqual(managers.managers.first?.project, "Panels")
        XCTAssertTrue(managers.page.complete)
        let tickets = try decode("tickets", as: TicketsResponse.self)
        XCTAssertEqual(tickets.tickets.first?.manager?.id, "si_cgnx4jfw")
        XCTAssertEqual(tickets.tickets.first?.workerType, "exploration")
        XCTAssertEqual(tickets.page.returnCount, tickets.tickets.count)
    }
    func testLiveDetailContracts() throws {
        let ticket = try decode("ticket-full", as: TicketDetail.self)
        XCTAssertEqual(ticket.id, "t_02zd37tz")
        XCTAssertEqual(ticket.manager.kind, "manager")
        XCTAssertNotNil(ticket.pendingProposal)
        XCTAssertFalse(ticket.fieldValues.isEmpty)
        let manager = try decode("manager", as: ManagerDetail.self)
        XCTAssertEqual(manager.id, "si_4chgag3w")
        XCTAssertFalse(manager.tickets.isEmpty)
        let artifacts = try decode("artifacts", as: ArtifactPage.self)
        XCTAssertEqual(artifacts.entries.first?.directory, "artifacts")
        XCTAssertNil(artifacts.entries.first?.href)
    }
    // Risk: a name on the wire does not decode, and the Code row goes away with no error.
    func testTheCodeOfATicketReadsWithTheWordsOfTheWeb() throws {
        let wire = #"""
        {"repositories":[
          {"name":"shop-app","folder":"worktree","state":"ready","unpushed_files":2,"pull_requests":[
            {"number":214,"title":"Tax","url":"https://github.com/acme/shop-app/pull/214","state":"draft","base_branch":"main","additions":120,"deletions":14}]},
          {"name":"shop-server","folder":"shop-server","state":"waiting","unpushed_files":null,"pull_requests":[]}
        ],"addable":[]}
        """#
        let code = try APIClient.decoder().decode(TicketCode.self, from: Data(wire.utf8))
        XCTAssertEqual(code.summary, "1 open pull request")
        XCTAssertEqual(code.repositories.map(\.note), ["2 files not pushed", "Comes when the work starts again"])
        XCTAssertEqual(code.repositories.first?.pullRequests.first?.stateText, "Draft, into main")
    }
}
