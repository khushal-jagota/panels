import Foundation

/// What sits below an open artifact, chosen by where it was opened from: the composer
/// of that page's conversation, or the Review card's own note or reply.
enum ArtifactDock: Hashable {
    case conversation(ConversationOwner)
    case ticketProposal(ticketID: String, source: TicketProposal)
    case reviewProposal(itemID: String)
    case reviewMessage(itemID: String)
}

/// The pages behind the Settings list that have no route of their own above it.
enum SettingsPage: Hashable {
    case appearance, notifications, staff, workerTypes, machines
    case staffMember(StaffMember)
    /// One Worker type, by its key.
    case workerType(String)
    /// One stage of a Worker type. Without a stage, the text across the workflow.
    case workerTypeStage(type: String, stage: String?)
    /// The text of one skill, by its name.
    case skill(String)
}

enum StaffMember: Hashable { case boss, manager, workerSkill }

enum AppRoute: Hashable {
    case chief
    case review
    /// The full conversation page. `linked` marks a link to one exact conversation,
    /// which reads as history once a newer conversation becomes current.
    case conversation(owner: ConversationOwner, id: String?, linked: Bool = true)
    case orchestrator(String)
    case ticket(String)
    case artifact(owner: ArtifactOwner, path: String, title: String, dock: ArtifactDock)
    case usage, vps, settings, updates, devices
    case settingsPage(SettingsPage)

    static func artifact(_ target: ArtifactTarget, dock: ArtifactDock) -> AppRoute {
        .artifact(owner: target.owner, path: target.path, title: target.title, dock: dock)
    }

    /// Prose pushes a destination on the current stack so Back returns to the link.
    static func proseLink(_ url: URL, baseURL: URL, dock: ArtifactDock) -> AppRoute? {
        guard let resolved = URL(string: url.absoluteString, relativeTo: baseURL)?.absoluteURL else { return nil }
        if let target = ArtifactTarget.from(resolved, baseURL: baseURL) {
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
