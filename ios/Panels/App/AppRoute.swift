import Foundation

enum ArtifactDock: Hashable {
    case conversation(ConversationOwner)
    case ticketProposal(ticketID: String, source: TicketProposal)
    case reviewProposal(itemID: String)
    case reviewMessage(itemID: String)
}

enum SettingsPage: Hashable {
    case appearance, notifications, staff, workerTypes, archived, schedules, machines, backends, connections
    /// A connected service, and one account of it when there are two or more.
    case connection(service: String), connectionAccount(service: String, account: String)
    case staffMember(StaffMember)
    case workerType(String)
    case workerTypeStage(type: String, stage: String?)
    case skill(String)
}

enum StaffMember: Hashable { case boss, manager, workerSkill }

enum AppRoute: Hashable {
    case chief
    case review
    case conversation(owner: ConversationOwner, id: String?, linked: Bool = true)
    case orchestrator(String)
    case ticket(String)
    case artifact(owner: ArtifactOwner, path: String, title: String, dock: ArtifactDock)
    case usage, vps, settings, updates, devices
    case settingsPage(SettingsPage)

    static func path(_ path: [AppRoute], without deleted: DeletedManager) -> [AppRoute] {
        Array(path.prefix { !$0.belongs(to: deleted) })
    }

    private func belongs(to deleted: DeletedManager) -> Bool {
        switch self {
        case .orchestrator(let id), .conversation(owner: .manager(let id), id: _, linked: _): id == deleted.id
        case .ticket(let id), .conversation(owner: .ticket(let id), id: _, linked: _): deleted.ticketIDs.contains(id)
        case .artifact(let owner, _, _, _):
            owner.kind == .manager ? owner.id == deleted.id : owner.kind == .ticket && deleted.ticketIDs.contains(owner.id)
        case .chief, .review, .conversation(owner: .chief, id: _, linked: _), .usage, .vps, .settings, .updates, .devices, .settingsPage: false
        }
    }

    static func artifact(_ target: ArtifactTarget, dock: ArtifactDock) -> AppRoute {
        .artifact(owner: target.owner, path: target.path, title: target.title, dock: dock)
    }

    static func proseLink(_ url: URL, baseURL: URL, dock: ArtifactDock) -> AppRoute? {
        guard let resolved = URL(string: url.absoluteString, relativeTo: baseURL)?.absoluteURL else { return nil }
        if let target = ArtifactLink.pageFile(resolved, baseURL: baseURL) ?? ArtifactTarget.from(resolved, baseURL: baseURL) {
            return .artifact(target, dock: dock)
        }
        switch ArtifactLink.screen(resolved, baseURL: baseURL) {
        case .orchestrator(let id): return .orchestrator(id)
        case .ticket(let id), .review(ticketID: .some(let id)): return .ticket(id)
        case .chief: return .chief
        case .review(ticketID: nil): return .review
        case nil: return nil
        }
    }
}
