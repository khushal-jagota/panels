import XCTest
@testable import Panels

final class WorkingCrewsTests: XCTestCase {
    func testNavigationViewDecodesWorkingTicketsAndPreservesAcrossPatches() throws {
        let initial = try decodeSnapshot(workingTickets: [
            ["id": "t_1", "parent_kind": "manager", "parent_id": "m_1", "machine_id": "home", "locale": "vps"],
            ["id": "t_2", "parent_kind": "chief", "parent_id": "chief", "machine_id": "mac_1", "locale": "external"],
        ])
        XCTAssertEqual(initial.content.workingTickets, [
            ViewWorkingTicket(id: "t_1", parentKind: "manager", parentId: "m_1", machineId: "home", locale: "vps"),
            ViewWorkingTicket(id: "t_2", parentKind: "chief", parentId: "chief", machineId: "mac_1", locale: "external"),
        ])

        // A patch that omits working_tickets keeps the previous list.
        let unchangedPatch = try decodeFrame([
            "event": "patch",
            "previous_coverage": coverage("0"),
            "coverage": coverage("1"),
            "previous_content_version": "v0",
            "content_version": "v1",
            "upserts": [],
            "evictions": [],
            "windows": [],
            "counts": counts(),
        ])
        let afterUnchanged = try NavigationViewFrames.apply(initial, unchangedPatch).get()
        XCTAssertEqual(afterUnchanged.content.workingTickets?.map(\.id), ["t_1", "t_2"])

        // A patch with working_tickets replaces the whole list.
        let replacedPatch = try decodeFrame([
            "event": "patch",
            "previous_coverage": coverage("1"),
            "coverage": coverage("2"),
            "previous_content_version": "v1",
            "content_version": "v2",
            "upserts": [],
            "evictions": [],
            "windows": [],
            "counts": counts(),
            "working_tickets": [
                ["id": "t_3", "parent_kind": "manager", "parent_id": "m_1", "machine_id": "home", "locale": "vps"],
            ],
        ])
        let afterReplaced = try NavigationViewFrames.apply(afterUnchanged, replacedPatch).get()
        XCTAssertEqual(afterReplaced.content.workingTickets?.map(\.id), ["t_3"])

        // Saved launch copies clear runtime working crews.
        XCTAssertNil(afterReplaced.savedDisplay.content.workingTickets)

        // Older homes that omit working_tickets decode cleanly with nil.
        let olderHome = try decodeSnapshot(workingTickets: nil)
        XCTAssertNil(olderHome.content.workingTickets)
    }

    func testWorkingCrewsResolverFiltersAwayMachinesAndHoldsPending() {
        let tickets = [
            ViewWorkingTicket(id: "t_home", parentKind: "manager", parentId: "m_1", machineId: "home", locale: "vps"),
            ViewWorkingTicket(id: "t_mac_ok", parentKind: "manager", parentId: "m_1", machineId: "mac_ok", locale: "external"),
            ViewWorkingTicket(id: "t_mac_away", parentKind: "manager", parentId: "m_1", machineId: "mac_away", locale: "macos"),
            ViewWorkingTicket(id: "t_pending", parentKind: "manager", parentId: "m_2", machineId: "mac_wait", locale: "external"),
        ]
        let previous: [String: [String]?] = ["m_2": ["t_prev"]]
        let resolved = WorkingCrewsResolver.resolve(
            tickets: tickets,
            machineState: { id in
                switch id {
                case "mac_ok": .present
                case "mac_wait": .pending
                default: .away
                }
            },
            previous: previous
        )
        XCTAssertEqual(WorkingCrewsResolver.crew(for: "m_1", in: resolved), ["t_home", "t_mac_ok"])
        XCTAssertEqual(WorkingCrewsResolver.crew(for: "m_2", in: resolved), ["t_prev"])
        XCTAssertEqual(WorkingCrewsResolver.crew(for: "chief", in: resolved), [])

        // Older home (nil list) returns nil for every card.
        let older = WorkingCrewsResolver.resolve(tickets: nil, machineState: { _ in .present }, previous: previous)
        XCTAssertNil(WorkingCrewsResolver.crew(for: "m_1", in: older))
    }

    func testCrewSeatsKeepTicketIdentityAndFillFirstFreePlace() {
        var seats = CrewSeats.empty()
        seats = CrewSeats.apply(CrewSeats.changes(from: seats, to: ["a", "b", "c"]), to: seats)
        XCTAssertEqual(Array(seats.prefix(4)), ["a", "b", "c", nil])

        // Only "b" leaves; "a" and "c" stay in their places.
        seats = CrewSeats.apply(CrewSeats.changes(from: seats, to: ["a", "c"]), to: seats)
        XCTAssertEqual(Array(seats.prefix(4)), ["a", nil, "c", nil])

        // "d" takes the first free place (index 1).
        seats = CrewSeats.apply(CrewSeats.changes(from: seats, to: ["a", "c", "d"]), to: seats)
        XCTAssertEqual(Array(seats.prefix(4)), ["a", "d", "c", nil])

        // At most 20 figures are seated.
        let many = (1...25).map { "t_\($0)" }
        let full = CrewSeats.apply(CrewSeats.changes(from: CrewSeats.empty(), to: many), to: CrewSeats.empty())
        XCTAssertEqual(full.compactMap { $0 }.count, CrewConfig.mostFigures)
    }

    func testCrewLayoutUsesWholePixelsAndRespectsStackedGround() {
        let serial = CrewLayout.serial(for: "m_rbufeqz9")
        XCTAssertEqual(serial, CrewLayout.serial(for: "m_rbufeqz9"))

        let inline = CrewLayout.places(
            for: CrewPlacement(width: 340, height: 104, nameHeight: 24, stacked: false, narrow: false),
            serial: serial
        )
        XCTAssertEqual(inline.places.count, CrewConfig.mostFigures)
        XCTAssertEqual(inline.clip, 0)
        for place in inline.places {
            XCTAssertEqual(place.left, place.left.rounded())
            XCTAssertEqual(place.bottom, place.bottom.rounded())
        }

        let stacked = CrewLayout.places(
            for: CrewPlacement(width: 260, height: 140, nameHeight: 32, stacked: true, narrow: true),
            serial: serial
        )
        XCTAssertEqual(stacked.clip, 56)
        XCTAssertEqual(stacked.places.first?.size, 24)

        let tight = CrewLayout.places(
            for: CrewPlacement(width: 340, height: 96, nameHeight: 68, stacked: false, narrow: false),
            serial: serial
        )
        XCTAssertEqual(tight.places.first?.size, 14)

        // When less than 14 pt is free below a tall or wrapped name, no crew is shown.
        let tooTight = CrewLayout.places(
            for: CrewPlacement(width: 340, height: 96, nameHeight: 72, stacked: false, narrow: false),
            serial: serial
        )
        XCTAssertTrue(tooTight.places.isEmpty)
    }

    func testCardAccessibilityValueCombinesSignalAndCrewOrOmitsForOlderHome() {
        XCTAssertEqual(CrewWords.cardAccessibilityValue(spokenSignal: "Unread message", workingCount: 3), "Unread message, 3 staff working")
        XCTAssertEqual(CrewWords.cardAccessibilityValue(spokenSignal: "", workingCount: 1), "1 staff working")
        XCTAssertEqual(CrewWords.cardAccessibilityValue(spokenSignal: nil, workingCount: 0), "No staff working")
        XCTAssertEqual(CrewWords.cardAccessibilityValue(spokenSignal: "Unread message", workingCount: nil), "Unread message")
        XCTAssertEqual(CrewWords.cardAccessibilityValue(spokenSignal: "", workingCount: nil), "")
    }

    // MARK: Fixtures

    private func coverage(_ revision: String) -> [String: Any] {
        ["scope": "navigation", "schema_version": 1, "semantics": "full", "epoch": "e1", "revision": revision]
    }

    private func counts() -> [String: Any] {
        ["running_conversations": 0, "out_claims": 0, "review": 0, "unread": 0, "settled": 0]
    }

    private func authority() -> [String: Any] {
        [
            "delivery_session_id": "s1",
            "availability": ["state": "available", "generation": "g1"],
            "permit": ["scope": "navigation", "runtime_epoch": "e1", "installation_id": "i1", "generation": "g1"],
        ]
    }

    private func decodeSnapshot(workingTickets: [[String: Any]]?) throws -> ViewSnapshot {
        var content: [String: Any] = ["records": [], "windows": [], "counts": counts()]
        if let workingTickets { content["working_tickets"] = workingTickets }
        let json: [String: Any] = [
            "wire_version": NavigationViewVersion.wire,
            "projection_version": NavigationViewVersion.projection,
            "view_id": "view",
            "scope_generation": 0,
            "ordering_generation": "o1",
            "coverage": coverage("0"),
            "content_version": "v0",
            "mode": "current",
            "authority": authority(),
            "content": content,
        ]
        let data = try JSONSerialization.data(withJSONObject: json)
        return try APIClient.decoder().decode(ViewSnapshot.self, from: data)
    }

    private func decodeFrame(_ fields: [String: Any]) throws -> ViewFrame {
        var json = fields
        json["view_id"] = "view"
        json["scope_generation"] = 0
        json["ordering_generation"] = "o1"
        json["authority"] = authority()
        let data = try JSONSerialization.data(withJSONObject: json)
        return try APIClient.decoder().decode(ViewFrame.self, from: data)
    }
}
