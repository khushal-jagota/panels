import XCTest
@testable import Panels

final class TicketCodeTests: XCTestCase {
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
