import Foundation

struct ChiefRoster: Decodable, Sendable {
    let chiefOfStaff: ChiefRosterEntry
}
struct ChiefRosterEntry: Decodable, Sendable {
    let label: String
    let recap: String
    var recapRequestedAt: Double? = nil
    let conversationSignal: ConversationSignal?
    private enum CodingKeys: String, CodingKey { case label, recap, recapRequestedAt }
}
extension ChiefRosterEntry {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        label = try c.decode(String.self, forKey: .label)
        recap = try c.decode(String.self, forKey: .recap)
        recapRequestedAt = try c.decodeIfPresent(Double.self, forKey: .recapRequestedAt)
        conversationSignal = try ConversationSignal.row(from: decoder)
    }
}

extension APIClient {
    func chiefRoster() async throws -> ChiefRoster { try await get("/api/workers") }

    /// Keep the loaded Chief history window across changes; never substitute the
    /// app-wide active window, which may omit this Chief's workers entirely.
    func holderTickets(_ holder: PageHolder, filter: TicketFilter, through lastOffset: Int = 0) async throws -> TicketsResponse {
        let principal = Principal(kind: holder.kind.rawValue, id: holder.id ?? "chief")
        var page = try await tickets(manager: principal, filter: filter)
        var rows = page.tickets
        while let offset = page.page.nextOffset, offset <= lastOffset {
            page = try await tickets(offset: offset, manager: principal, filter: filter)
            let ids = Set(rows.map(\.id))
            rows += page.tickets.filter { !ids.contains($0.id) }
        }
        return TicketsResponse(tickets: rows, page: page.page)
    }
}

enum ChiefResources {
    static let machines = ResourceRegistration<MachineCatalog>(key: "/api/machines", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
    static let roster = ResourceRegistration<ChiefRoster>(key: "/api/workers")
    static let settings = ResourceRegistration<ChiefDetail>(key: "/api/workers/chief-of-staff/settings")
    static func executorHealth(_ machineId: String) -> ResourceRegistration<ExecutorHealth> {
        ResourceRegistration(key: "/api/executor/health?machine_id=\(machineId)", versioned: false,
                             signalRefreshInterval: ResourceLimits.fallbackSeconds, discardOnFailure: { _ in true })
    }
}

enum HolderTicketResources {
    static func page(_ holder: PageHolder, filter: TicketFilter, offset: Int) -> ResourceRegistration<TicketsResponse> {
        var parts = URLComponents()
        parts.path = "/api/tickets"
        var query = [URLQueryItem(name: "detail", value: "summary"), .init(name: "limit", value: "30"), .init(name: "offset", value: String(offset))]
        switch filter {
        case .active: query.append(.init(name: "is_backlogged", value: "false"))
        case .backlogged: query.append(.init(name: "is_backlogged", value: "true"))
        case .done: query += [.init(name: "include_terminal", value: "true"), .init(name: "stage", value: "done")]
        }
        query.append(.init(name: "manager_kind", value: holder.kind.rawValue))
        if let id = holder.id { query.append(.init(name: "manager_id", value: id)) }
        parts.queryItems = query
        return ResourceRegistration(key: parts.string!)
    }
}

/// All eight active groups fit in one bounded navigation read (8 × 30 rows).
/// Subsequent reads use only the selected group's continuation.
struct ActiveTickets: Decodable, Sendable {
    struct Page: Sendable {
        let total: Int
        let tickets: [TicketSummary]
        let next: String?
    }
    let pages: [WorkerGroup: Page]

    // A new anchor invalidates the whole tail. Swap the chain only when it is complete.
    static func rows(_ loaded: [Page], retaining previous: [Page] = []) -> [TicketSummary] {
        let pages = loaded.count < previous.count && loaded.last?.next != nil ? previous : loaded
        var seen = Set<String>()
        return pages.flatMap(\.tickets).filter { seen.insert($0.id).inserted }
    }

    init(from decoder: Decoder) throws {
        let snapshot = try ViewSnapshot(from: decoder)
        guard snapshot.wireVersion == NavigationViewVersion.wire,
              snapshot.projectionVersion == NavigationViewVersion.projection, snapshot.mode == "current"
        else { throw URLError(.cannotDecodeContentData) }
        let tickets = NavigationPresentation(snapshot.content.records).ticketsById
        var result = [WorkerGroup: Page]()
        for window in snapshot.content.windows {
            guard let group = WorkerGroup(rawValue: window.request.group) else { continue }
            let rows = window.members.compactMap { tickets[$0.id]?.summary }
            result[group] = Page(total: window.total, tickets: rows, next: window.next)
        }
        pages = result
    }

    static func read(_ holder: PageHolder, group: WorkerGroup? = nil, after anchor: String? = nil) -> ResourceRegistration<Self> {
        let owner = holder.id.map(ViewOwner.manager) ?? .chief
        let windows = (group.map { [$0] } ?? WorkerGroup.active).map { group in
            var window = ViewWindowRequest(section: "children", owner: owner, anchor: anchor)
            window.group = group.rawValue
            window.childFilter = "active"
            return window
        }
        var url = URLComponents()
        url.path = "/api/navigation/view/snapshot"
        // ViewRequest contains only strings and integers, with stable sorted keys.
        url.queryItems = [URLQueryItem(name: "view", value: try! ViewRequest(windows: windows).encoded())]
        return ResourceRegistration(key: url.string!, versioned: false, signalRefreshInterval: group == nil ? 10 : ResourceLimits.fallbackSeconds)
    }
}
