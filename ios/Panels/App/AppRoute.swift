import Foundation

enum ArtifactDock: Hashable {
    case conversation(ConversationOwner)
    case ticketProposal(ticketID: String, source: TicketProposal)
    case reviewProposal(itemID: String)
    case reviewMessage(itemID: String)
}

enum SettingsPage: Hashable {
    case appearance, notifications, staff, workerTypes, archived, schedules, machines, backends, connections, memory
    /// The channels of one Slack account that self-improving staff learns from.
    case memoryChannels(account: String)
    /// A connected service, and one account of it when there are two or more.
    case connection(service: String), connectionAccount(service: String, account: String)
    case staffMember(StaffMember)
    case workerType(String)
    case workerTypeStage(type: String, stage: String?)
    case skill(String)
}

enum StaffMember: Hashable { case boss, manager, workerSkill }

enum AppDestination: Hashable {
    case review, chief, manager(String), settings
}

/// The destination on screen and the pages that each destination holds.
struct AppPlace: Equatable {
    var destination: AppDestination
    var paths: [AppDestination: [AppRoute]]

    init(destination: AppDestination, paths: [AppDestination: [AppRoute]]) {
        self.destination = destination
        self.paths = paths.filter { !$0.value.isEmpty }
    }

    /// A Manager that was deleted or archived takes its pages with it. Its own destination gives way to The Boss.
    func without(_ left: DeletedManager) -> AppPlace {
        var paths = paths
        paths[.manager(left.id)] = nil
        return AppPlace(destination: destination == .manager(left.id) ? .chief : destination,
                        paths: paths.mapValues { AppRoute.path($0, without: left) })
    }
}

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
        case .settings: return .settings
        case .review(ticketID: nil): return .review
        case nil: return nil
        }
    }
}

/// On an opened iPhone Duo, a chat that lies directly on its owner's page opens inside that page.
/// The path keeps the chat, so the other layout, notifications and the check of the chat on
/// screen read one record. Only the page stack does not see it.
struct ChatInPage {
    let root: AppDestination
    /// The owner's current conversation. A link to an older one reads as history, on a page of its own.
    let current: (ConversationOwner) -> String??

    func sits(at index: Int, in path: [AppRoute]) -> Bool {
        guard case .conversation(let owner, let id, let linked) = path[index],
              owner == (index == 0 ? root.conversationOwner : path[index - 1].conversationOwner) else { return false }
        return !linked || current(owner) == .some(id)
    }

    /// Every open chat, by its place in the path. A page can cover its owner's page and that chat.
    func all(_ path: [AppRoute]) -> [Int: ConversationOwner] {
        var chats: [Int: ConversationOwner] = [:]
        for index in path.indices where sits(at: index, in: path) {
            if case .conversation(let owner, _, _) = path[index] { chats[index] = owner }
        }
        return chats
    }

    /// The owner of the open chat on the top page.
    func open(_ path: [AppRoute]) -> ConversationOwner? {
        guard let last = path.indices.last, sits(at: last, in: path), case .conversation(let owner, _, _) = path[last] else { return nil }
        return owner
    }

    /// The pages that the stack shows.
    func pages(_ path: [AppRoute]) -> [AppRoute] {
        path.indices.filter { !sits(at: $0, in: path) }.map { path[$0] }
    }

    /// The path after the stack changed its pages. A page that stays keeps its open chat.
    func path(_ path: [AppRoute], showing pages: [AppRoute]) -> [AppRoute] {
        var rest = pages[...], kept: [AppRoute] = []
        for index in path.indices {
            if sits(at: index, in: path) { kept.append(path[index]); continue }
            guard rest.first == path[index] else { break }
            kept.append(rest.removeFirst())
        }
        return kept + rest
    }
}

extension AppDestination {
    var conversationOwner: ConversationOwner? {
        switch self {
        case .chief: .chief
        case .manager(let id): .manager(id)
        case .review, .settings: nil
        }
    }
}

extension AppRoute {
    /// A chat that its owner's page opened, and not a link.
    var asOwnChat: AppRoute {
        if case .conversation(let owner, let id, true) = self { .conversation(owner: owner, id: id, linked: false) } else { self }
    }

    /// The owner of the message field on this page.
    var conversationOwner: ConversationOwner? {
        switch self {
        case .chief: .chief
        case .orchestrator(let id): .manager(id)
        case .ticket(let id): .ticket(id)
        default: nil
        }
    }
}
