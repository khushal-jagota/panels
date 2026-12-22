import Foundation
import Observation

/// One share: what came in, where it goes, and the send.
@MainActor @Observable final class ShareModel {
    enum Destination: Hashable { case choose, chief, manager(ShareManager) }
    /// `waiting` is a pressed Send that waits for a photo or video to finish preparing.
    enum Phase: Equatable { case ready, waiting, sending, failed(String) }

    let client: ShareClient?
    var items: [ShareItem] = []
    var message = "" { didSet { if message != oldValue { resetDelivery() } } }
    /// The last list the sheet saw for this home, until the fresh one arrives.
    private(set) var managers: [ShareManager] = []
    /// Why the list is missing or stale, when the sheet must say so.
    private(set) var managersNote: String?
    private var pendingSuggestion: String?
    var destination: Destination = .chief {
        didSet {
            pendingSuggestion = nil
            if oldValue == .choose, destination != .choose { managersNote = nil }
            if destination != oldValue { resetDelivery() }
        }
    }
    private(set) var phase: Phase = .ready
    /// One identity for this message at this destination, so Try Again cannot send it twice.
    private var senderMessageID = UUID().uuidString
    private var sentAt = Date()
    /// The uploads of this message by file, reserved or finished, kept through a failed transfer.
    private var uploads: [String: String] = [:]
    /// Try Again reuses the first POST body, because the server can already hold the message.
    private var frozenBody: ConversationSendBody?
    /// A send of this message got no answer, so the server can already hold it.
    private var mayHaveArrived = false
    @ObservationIgnored private var preparation: Task<Void, Never>?
    @ObservationIgnored private let saved: SavedShareManagers
    @ObservationIgnored private let finish: () -> Void

    /// No client means the app has not published a home address yet.
    init(client: ShareClient?, suggestion: String? = nil, saved: SavedShareManagers = .shared, finish: @escaping () -> Void) {
        self.client = client
        self.saved = saved
        self.finish = finish
        // Earlier builds kept a list for each home here, where the app cannot erase it.
        for key in UserDefaults.standard.dictionaryRepresentation().keys where key.hasPrefix("panels.share.managers.") {
            UserDefaults.standard.removeObject(forKey: key)
        }
        guard let client else { return }
        if let suggestion, suggestion != ShareSuggestion.identifier(home: client.baseURL, owner: .chief) {
            // A cached row cannot establish that a suggested Manager is still active.
            destination = .choose
            pendingSuggestion = suggestion
        } else {
            managers = saved.managers(for: client.baseURL)
        }
    }

    var destinationName: String {
        switch destination {
        case .choose: ""
        case .chief: RoleName.boss
        case .manager(let manager): InlineMarkdown.label(manager.title)
        }
    }
    /// Sending, or waiting to send: the note and the destinations hold still.
    var isBusy: Bool { phase == .waiting || phase == .sending }
    /// The kind of the first item still preparing, which a waiting Send names.
    var preparingKind: ShareItem.Kind? { items.first { $0.preparing }?.kind }

    var canSend: Bool {
        guard client != nil, destination != .choose, !isBusy else { return false }
        return !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || items.contains { $0.error == nil }
    }

    /// Shows every shared item at once, then prepares them while the Manager list refreshes.
    /// Neither holds Send.
    func load(_ providers: [NSItemProvider], titles: [String?] = []) async {
        guard let client else { return }
        let placeholders = ShareItems.placeholders(providers)
        items = placeholders
        let preparation = Task { [weak self] in
            await ShareItems.prepare(providers, as: placeholders, titles: titles) { index, item in self?.items[index] = item }
        }
        self.preparation = preparation
        async let refreshed: Void = refreshManagers(client)
        await preparation.value
        await refreshed
    }

    private func refreshManagers(_ client: ShareClient) async {
        do {
            let client = try await client.current()
            let fresh = try await client.activeManagers()
            managers = fresh
            managersNote = nil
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
                    if phase == .ready { destination = .manager(current) }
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

    func send() async {
        guard canSend, let client else { return }
        if items.contains(where: \.preparing) {
            let requested = senderMessageID
            phase = .waiting
            await preparation?.value
            guard senderMessageID == requested else { return }
            phase = .ready
            guard canSend else { return }
        }
        phase = .sending
        let owner: ConversationOwner, destinationID: String
        switch destination {
        case .choose: return
        case .chief: owner = .chief; destinationID = "chief"
        case .manager(let manager): owner = .manager(manager.id); destinationID = manager.id
        }
        do {
            let client = try await client.current()
            let body: ConversationSendBody
            if let frozenBody { body = frozenBody }
            else {
                let included = items.filter { $0.error == nil }
                let text = ([message.trimmingCharacters(in: .whitespacesAndNewlines)] + included.compactMap(\.text))
                    .filter { !$0.isEmpty }.joined(separator: "\n\n")
                var finished = uploads
                let pieces: [ConversationSend.Piece]
                do {
                    pieces = try await client.uploadFiles(included.compactMap(\.piece), in: ShareFiles.directory,
                        destination: UploadDestination(kind: owner == .chief ? "chief" : "manager", id: destinationID, expectedConversationId: nil),
                        uploads: &finished)
                    uploads = finished
                } catch { uploads = finished; throw error }
                let outgoing = ConversationSend(conversationId: nil,
                    content: (text.isEmpty ? [] : [ConversationSend.Piece(text: text)]) + pieces,
                    senderMessageId: senderMessageID, sentAtUnixMilliseconds: Int64(sentAt.timeIntervalSince1970 * 1000))
                body = try ConversationSendBody(outgoing)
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
                phase = .failed("Not delivered: " + ConversationDelivery.refusalText(delivery.refusalReason) + ".")
                resetDelivery()
            case "suppressed":
                phase = .failed("Not delivered: " + (delivery.reason ?? "no longer applicable") + ".")
                resetDelivery()
            default:
#if os(iOS)
                // Finish the donation before iOS can dismiss the extension.
                if delivery.accepted {
                    await ShareSuggestion.donate(home: client.baseURL, owner: owner)
                }
#endif
                ShareFiles.clear()
                finish()
            }
        } catch {
            let result = mayHaveArrived ? ConversationDelivery.unconfirmedNote + "." : "Not sent."
            if ServerConnectionFailure(error) == nil { phase = .failed(result + " " + error.localizedDescription) }
            else { phase = .failed(mayHaveArrived ? result : result + " Your home could not be reached.") }
        }
    }

    /// A refused message, or one with new text or another destination, is a new message.
    private func resetDelivery() {
        senderMessageID = UUID().uuidString
        sentAt = Date()
        uploads = [:]
        frozenBody = nil
        mayHaveArrived = false
    }
}
