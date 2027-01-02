import Foundation
import Observation

@MainActor @Observable final class ShareModel {
    enum Destination: Hashable { case choose, chief, manager(ShareManager) }
    enum Phase: Equatable { case ready, waiting, sending, failed(Undelivered) }

    let client: ShareClient?
    var items: [ShareItem] = []
    /// The note changes with each letter, so no view observes it. Views read `hasNote`.
    @ObservationIgnored var message = "" {
        didSet {
            let hasNote = message.contains { !$0.isWhitespace }
            if hasNote != self.hasNote { self.hasNote = hasNote }
            if message != oldValue { startNewMessage() }
        }
    }
    private(set) var hasNote = false
    private(set) var managers: [ShareManager] = []
    private(set) var managersNote: String?
    private var pendingSuggestion: String?
    var destination: Destination = .chief {
        didSet {
            pendingSuggestion = nil
            if oldValue == .choose, destination != .choose { managersNote = nil }
            if destination != oldValue { startNewMessage() }
        }
    }
    private(set) var phase: Phase = .ready
    /// One identity for this message at this destination, so Try Again cannot send it twice.
    private var senderMessageID = UUID().uuidString
    /// Set at the first try to send. Without a try, an edit has no message to replace.
    private var sentAt: Date?
    /// Uploads are kept through a failed transfer.
    private var uploads: [String: String] = [:]
    /// Try Again reuses the first POST body, because the server can already hold the message.
    private var frozenBody: ConversationSendBody?
    /// A send of this message got no answer, so the server can already hold it.
    private var mayHaveArrived = false
    @ObservationIgnored private var preparation: Task<Void, Never>?
    @ObservationIgnored private let saved: SavedShareManagers
    @ObservationIgnored private let finish: () -> Void
    /// Where a share that did not go is kept for the app. Nil when this build has no such folder.
    @ObservationIgnored private let failedShares: URL?
    /// The share that the folder holds now.
    private var keptID: String?
    /// What this send holds, for the app.
    private var outgoing: (owner: ConversationOwner, message: ConversationSend, content: [ConversationSend.Piece]?)?

    init(client: ShareClient?, suggestion: String? = nil, saved: SavedShareManagers = .shared, failedShares: URL? = FailedShares.directory, finish: @escaping () -> Void) {
        self.client = client
        self.saved = saved
        self.failedShares = failedShares
        self.finish = finish
        guard let client else { return }
        if let suggestion, suggestion != ShareSuggestion.identifier(home: client.baseURL, owner: .chief) {
            // A cached row cannot establish that a suggested Manager is still active.
            destination = .choose
            pendingSuggestion = suggestion
        } else {
            managers = saved.managers(for: client.baseURL)
        }
    }

    /// Earlier builds kept a list for each home here, where the app cannot erase it.
    nonisolated static func removeEarlierManagerLists() {
        for key in UserDefaults.standard.dictionaryRepresentation().keys where key.hasPrefix("regularstaff.share.managers.") {
            UserDefaults.standard.removeObject(forKey: key)
        }
    }

    var destinationName: String {
        switch destination {
        case .choose: ""
        case .chief: RoleName.boss
        case .manager(let manager): InlineMarkdown.label(manager.title)
        }
    }
    var isBusy: Bool { phase == .waiting || phase == .sending }
    var preparingKind: ShareItem.Kind? { items.first { $0.preparing }?.kind }

    var hasUnreadableLink: Bool { items.contains(where: \.unreadableLink) }

    var canSendWithoutLink: Bool {
        client != nil && destination != .choose && !isBusy && hasNote && preparingKind == nil && hasUnreadableLink
    }

    func retryLinks() async {
        guard phase == .ready, preparingKind == nil else { return }
        let links = items.filter(\.unreadableLink)
        guard !links.isEmpty else { return }
        phase = .waiting
        for link in links {
            guard let provider = link.linkProvider else { continue }
            link.preparing = true
            await ShareItems.prepare([provider], for: [link])
        }
        phase = .ready
    }

    var canSend: Bool {
        guard client != nil, destination != .choose, !isBusy else { return false }
        guard !hasUnreadableLink else { return false }
        return hasNote || items.contains { item in
            item.error == nil && (item.preparing || item.piece != nil || item.text?.contains { !$0.isWhitespace } == true)
        }
    }

    func load(_ providers: [NSItemProvider], titles: [String?] = []) async {
        guard let client else { return }
        let items = ShareItems.placeholders(providers, titles: titles)
        self.items = items
        // Typing comes first. `send` waits for this task, which raises its priority.
        preparation = Task(priority: .utility) { await ShareItems.prepare(providers, for: items) }
        await refreshManagers(client)
    }

    private func refreshManagers(_ client: ShareClient) async {
        do {
            let client = try await client.current()
            let fresh = try await client.activeManagers()
            if managers != fresh { managers = fresh }
            if managersNote != nil { managersNote = nil }
#if os(iOS)
            // The app can erase or change the home while the sheet is open.
            if SharedServerAddress.read() == client.baseURL { saved.save(fresh, for: client.baseURL) }
#else
            saved.save(fresh, for: client.baseURL)
#endif
            if let pendingSuggestion {
                let match = fresh.first { ShareSuggestion.identifier(home: client.baseURL, owner: .manager($0.id)) == pendingSuggestion }
                destination = match.map(Destination.manager) ?? .choose
                if match == nil { managersNote = "That suggestion is unavailable. Choose a recipient." }
            } else if phase != .sending, case .manager(let chosen) = destination {
                if let current = fresh.first(where: { $0.id == chosen.id }) {
                    if phase == .ready, current != chosen { destination = .manager(current) }
                } else {
                    destination = .choose
                    phase = .ready
                    managersNote = "That Manager is unavailable. Choose a recipient."
                }
            }
#if os(iOS)
            if SharedServerAddress.read() == client.baseURL {
                let ids = fresh.map { ShareSuggestion.identifier(home: client.baseURL, owner: .manager($0.id)) }
                await ShareSuggestion.refresh(home: client.baseURL, active: Set(ids + [ShareSuggestion.identifier(home: client.baseURL, owner: .chief)]), updates: [:])
            }
#endif
        } catch let error as APIError where error.isUpdateRequired {
            managersNote = error.message
        } catch {
            if managers.isEmpty { managersNote = "Managers did not load. You can still send to the Boss." }
        }
    }

    func send(withoutUnreadableLinks: Bool = false) async {
        guard let client else { return }
        if withoutUnreadableLinks {
            guard canSendWithoutLink else { return }
        } else if !canSend { return }
        let sentAt = sentAt ?? Date()
        self.sentAt = sentAt
        if items.contains(where: \.preparing) {
            let requested = senderMessageID
            phase = .waiting
            await preparation?.value
            guard senderMessageID == requested else {
                if phase == .waiting { phase = .ready }
                return
            }
            phase = .ready
            guard canSend else { return }
        }
        guard preparingKind == nil, withoutUnreadableLinks || !hasUnreadableLink else { return }
        phase = .sending
        let owner: ConversationOwner, destinationID: String
        switch destination {
        case .choose: return
        case .chief: owner = .chief; destinationID = "chief"
        case .manager(let manager): owner = .manager(manager.id); destinationID = manager.id
        }
        let included = items.filter { $0.error == nil && !$0.unreadableLink }
        let text = ([message.trimmingCharacters(in: .whitespacesAndNewlines)] + included.compactMap(\.text))
            .filter { !$0.isEmpty }.joined(separator: "\n\n")
        func send(_ files: [ConversationSend.Piece]) -> ConversationSend {
            ConversationSend(conversationId: nil, content: (text.isEmpty ? [] : [ConversationSend.Piece(text: text)]) + files,
                senderMessageId: senderMessageID, sentAtUnixMilliseconds: Int64(sentAt.timeIntervalSince1970 * 1000))
        }
        // Each fault below keeps this message, also when the home cannot be found.
        if frozenBody == nil { outgoing = (owner, send(included.compactMap(\.piece)), nil) }
        do {
            let client = try await client.current()
            let body: ConversationSendBody
            if let frozenBody { body = frozenBody }
            else {
                var finished = uploads
                let pieces: [ConversationSend.Piece]
                do {
                    pieces = try await client.uploadFiles(included.compactMap(\.piece), in: ShareFiles.directory,
                        destination: UploadDestination(kind: owner == .chief ? "chief" : "manager", id: destinationID, expectedConversationId: nil),
                        uploads: &finished)
                    uploads = finished
                } catch { uploads = finished; throw error }
                let resolved = send(pieces)
                outgoing?.content = resolved.content
                body = try ConversationSendBody(resolved)
                frozenBody = body
            }
            let checked = try await client.checkedForSend()
            let delivery: ConversationDelivery
            do { delivery = try await checked.sendConversation(owner, body: body) }
            catch {
                if ServerConnectionFailure(error) == .uncertain || (error as? APIError)?.homeDidNotAnswer == true { mayHaveArrived = true }
                throw error
            }
            switch delivery.fate {
            case "refused":
                fail(.refused, ConversationDelivery.refusalNote(delivery.refusalReason), .refused)
                resetDelivery()
            case "suppressed":
                fail(.refused, ConversationDelivery.suppressedNote(delivery.reason), .refused)
                resetDelivery()
            case _ where !delivery.accepted:
                // The home keeps this ID as uncertain, so only a new one can go again.
                fail(.unconfirmed(sameID: false), "", .uncertain)
                resetDelivery()
            default:
                forgetKept()
#if os(iOS)
                // Finish the donation before iOS can dismiss the extension.
                await ShareSuggestion.donate(home: client.baseURL, owner: owner)
#endif
                ShareFiles.clear()
                finish()
            }
        } catch {
            if mayHaveArrived && keep(.retry, note: "") {
                ShareFiles.clear()
                finish()
            } else if mayHaveArrived { fail(.unconfirmed(sameID: true), "", .mayHaveArrived) }
            else { fail(.refused, Undelivered.note("Not delivered", ServerConnectionFailure(error) == nil ? error.localizedDescription : "Your home could not be reached"), .neverLeft) }
        }
    }

    private func fail(_ cause: Undelivered.Cause, _ note: String, _ result: FailedShare.Result) {
        var undelivered = Undelivered(cause: cause, note: note, place: .share)
        if keep(result, note: note) { undelivered.staysIn = destinationName }
        phase = .failed(undelivered)
    }
    /// Saved at once, because iOS can end the sheet at any time. Returns whether the chat gets it.
    private func keep(_ result: FailedShare.Result, note: String) -> Bool {
        guard let client, let failedShares, let outgoing else { return false }
#if os(iOS)
        // The app can erase or change the home while the sheet is open.
        guard SharedServerAddress.read() == client.baseURL else { return false }
#endif
        let earlier = keptID, id = outgoing.message.senderMessageId
        let share = FailedShare(home: client.baseURL, owner: outgoing.owner, message: outgoing.message, result: result, note: note,
                                uploads: uploads, sentContent: outgoing.content)
        do { try FailedShares.save(share, files: ShareFiles.directory, in: failedShares) } catch { return false }
        keptID = id
        if let earlier, earlier != id { try? FailedShares.remove(earlier, in: failedShares) }
        return true
    }
    private func forgetKept() {
        if let keptID, let failedShares { try? FailedShares.remove(keptID, in: failedShares) }
        keptID = nil
    }

    private func startNewMessage() {
        if case .failed = phase { phase = .ready }
        if sentAt != nil { resetDelivery() }
    }

    private func resetDelivery() {
        senderMessageID = UUID().uuidString
        sentAt = nil
        uploads = [:]
        frozenBody = nil
        mayHaveArrived = false
    }
}
