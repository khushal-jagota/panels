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

    func testMalformedWorkingTicketsStillDecodesNavigationViewWithNoCrew() throws {
        // A bad entry inside working_tickets must not break snapshot decoding.
        let badEntry = try decodeSnapshotRaw(workingTickets: [["id": 123, "parent_kind": "manager"]])
        XCTAssertNil(badEntry.content.workingTickets)
        XCTAssertEqual(badEntry.content.counts.review, 0)

        // A non-array working_tickets value must not break snapshot decoding.
        let wrongType = try decodeSnapshotRaw(workingTickets: "not-an-array")
        XCTAssertNil(wrongType.content.workingTickets)

        // A malformed working_tickets in a patch must not break frame decoding.
        let badPatch = try decodeFrame([
            "event": "patch",
            "previous_coverage": coverage("0"),
            "coverage": coverage("1"),
            "previous_content_version": "v0",
            "content_version": "v1",
            "upserts": [],
            "evictions": [],
            "windows": [],
            "counts": counts(),
            "working_tickets": [["broken": true]],
        ])
        if case .patch(let patch) = badPatch {
            XCTAssertNil(patch.workingTickets)
        } else {
            XCTFail("Expected patch frame")
        }
    }

    func testWorkingCrewsResolverFiltersAwayMachinesHoldsPendingAndKeepsCrewWhenDisconnected() {
        let tickets = [
            ViewWorkingTicket(id: "t_home", parentKind: "manager", parentId: "m_1", machineId: "home", locale: "vps"),
            ViewWorkingTicket(id: "t_mac_ok", parentKind: "manager", parentId: "m_1", machineId: "mac_ok", locale: "external"),
            ViewWorkingTicket(id: "t_mac_away", parentKind: "manager", parentId: "m_1", machineId: "mac_away", locale: "macos"),
            ViewWorkingTicket(id: "t_pending", parentKind: "manager", parentId: "m_2", machineId: "mac_wait", locale: "external"),
        ]
        let previous: [String: [String]?] = ["m_2": ["t_prev"]]
        let resolved = WorkingCrewsResolver.resolve(
            tickets: tickets,
            connected: true,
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

        // A lost connection keeps the last known crews even when health reads fail.
        let disconnected = WorkingCrewsResolver.resolve(
            tickets: tickets,
            connected: false,
            machineState: { _ in .away },
            previous: resolved
        )
        XCTAssertEqual(WorkingCrewsResolver.crew(for: "m_1", in: disconnected), ["t_home", "t_mac_ok"])
        XCTAssertEqual(WorkingCrewsResolver.crew(for: "m_2", in: disconnected), ["t_prev"])

        // Older home (nil list) returns nil for every card.
        let older = WorkingCrewsResolver.resolve(tickets: nil, connected: true, machineState: { _ in .present }, previous: previous)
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

    func testCrewLayoutMatchesDesktopFixedPositionsAndHidesBelow14Pt() {
        let serial = CrewLayout.serial(for: "m_rbufeqz9")
        XCTAssertEqual(serial, 8)

        // Exact positions from web/src/lib/crew/logic/places.ts for a normal card (340 x 104, name 24).
        let normal = CrewLayout.places(
            for: CrewPlacement(width: 340, height: 104, nameHeight: 24, stacked: false, narrow: false),
            serial: serial
        )
        XCTAssertEqual(normal.clip, 0)
        XCTAssertEqual(normal.places.count, CrewConfig.mostFigures)
        XCTAssertEqual(normal.places[0], CrewPlace(left: 107, bottom: -3, size: 24, depth: 3))
        XCTAssertEqual(normal.places[1], CrewPlace(left: 135, bottom: -4, size: 24, depth: 3))
        XCTAssertEqual(normal.places[7], CrewPlace(left: 121, bottom: 5, size: 19, depth: 2))
        XCTAssertEqual(normal.places[19], CrewPlace(left: 223, bottom: 12, size: 15, depth: 1))

        // Exact positions from web/src/lib/crew/logic/places.ts for a stacked card (260 x 140, name 32).
        let stacked = CrewLayout.places(
            for: CrewPlacement(width: 260, height: 140, nameHeight: 32, stacked: true, narrow: true),
            serial: serial
        )
        XCTAssertEqual(stacked.clip, 56)
        XCTAssertEqual(stacked.places.count, CrewConfig.mostFigures)
        XCTAssertEqual(stacked.places[0], CrewPlace(left: 85, bottom: 53, size: 24, depth: 3))
        XCTAssertEqual(stacked.places[1], CrewPlace(left: 106, bottom: 52, size: 24, depth: 3))
        XCTAssertEqual(stacked.places[7], CrewPlace(left: 98, bottom: 61, size: 19, depth: 2))
        XCTAssertEqual(stacked.places[19], CrewPlace(left: 201, bottom: 68, size: 15, depth: 1))

        // 14 pt free fits one row of 14 pt.
        let oneRow = CrewLayout.places(
            for: CrewPlacement(width: 340, height: 96, nameHeight: 68, stacked: false, narrow: false),
            serial: serial
        )
        XCTAssertEqual(oneRow.places.first?.size, 14)

        // 12 pt free (less than 14 pt) shows no crew at all.
        let twelveFree = CrewLayout.places(
            for: CrewPlacement(width: 340, height: 96, nameHeight: 72, stacked: false, narrow: false),
            serial: serial
        )
        XCTAssertTrue(twelveFree.places.isEmpty)
    }

    @MainActor func testOneBeatTriggersExactlyOneFigureNod() {
        let clock = SidebarCrewClock()
        let a0 = clock.nodState(cardId: "m_a", seat: 0)
        let a1 = clock.nodState(cardId: "m_a", seat: 1)
        let b0 = clock.nodState(cardId: "m_b", seat: 0)
        let hidden0 = clock.nodState(cardId: "m_hidden", seat: 0)
        let empty0 = clock.nodState(cardId: "m_empty", seat: 0)

        clock.setCardVisible("m_a", visible: true)
        clock.setCardVisible("m_b", visible: true)
        clock.setCardVisible("m_hidden", visible: false)
        clock.setCardVisible("m_empty", visible: true)

        clock.updateSeats(["t1", "t2"], for: "m_a")
        clock.updateSeats(["t3"], for: "m_b")
        clock.updateSeats(["t4"], for: "m_hidden")
        clock.updateSeats([], for: "m_empty")

        clock.beat()
        let afterFirst = [a0.token, a1.token, b0.token]
        XCTAssertEqual(afterFirst.reduce(0, +), 1, "One beat must trigger exactly one figure nod")
        XCTAssertEqual(hidden0.token, 0, "A hidden card must never nod")
        XCTAssertEqual(empty0.token, 0, "A card with no drawn seats must never nod")

        clock.beat()
        let afterSecond = [a0.token, a1.token, b0.token]
        XCTAssertEqual(afterSecond.reduce(0, +), 2, "Two beats must trigger exactly two total nods")
        XCTAssertEqual(hidden0.token, 0)
        XCTAssertEqual(empty0.token, 0)

        // Keeping nod objects across removeCard/stop ensures a mounted figure still nods after re-entry.
        clock.removeCard("m_a")
        clock.stop()
        clock.setCardVisible("m_a", visible: true)
        clock.updateSeats(["t1"], for: "m_a")
        let beforeReentry = a0.token
        clock.beat()
        XCTAssertEqual(a0.token, beforeReentry + 1, "Existing nod object must keep receiving beats after stop/removeCard")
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
        try decodeSnapshotRaw(workingTickets: workingTickets)
    }

    private func decodeSnapshotRaw(workingTickets: Any?) throws -> ViewSnapshot {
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
