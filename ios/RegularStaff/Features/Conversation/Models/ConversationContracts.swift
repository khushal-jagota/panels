import Foundation

enum ConversationLens: String, CaseIterable, Sendable { case focus, team, full }
struct ConversationSnapshot: Codable, Sendable {
    let page: ConversationPage
    let status: ConversationStatus
    var coverage: ConversationCoverage? = nil
    /// A home older than Team sends none: it serves Focus and Full.
    var supportedLenses: [String]? = nil
}
struct ConversationCoverage: Codable, Equatable, Sendable { let throughSequence: Int }
struct ConversationPage: Codable, Sendable {
    let items: [ConversationItem]
    let older: ConversationCursor?
    var projectionVersion: Int? = nil
    var scope: ConversationCursor.Scope? = nil
    var newer: ConversationCursor? = nil
    enum CodingKeys: String, CodingKey { case items, older, projectionVersion, scope, newer }
}
extension ConversationPage {
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        items = try ConversationItem.lossyList(values, forKey: .items)
        older = try values.decodeIfPresent(ConversationCursor.self, forKey: .older)
        projectionVersion = try values.decodeIfPresent(Int.self, forKey: .projectionVersion)
        scope = try values.decodeIfPresent(ConversationCursor.Scope.self, forKey: .scope)
        newer = try values.decodeIfPresent(ConversationCursor.self, forKey: .newer)
    }
}
struct ConversationCursor: Codable, Sendable {
    let projectionVersion: Int
    let lens: String
    let scope: Scope
    let order: Order
    struct Scope: Codable, Hashable, Sendable {
        let kind: String
        let key: String?
        private enum CodingKeys: String, CodingKey { case kind, key }
        func encode(to encoder: any Encoder) throws {
            var values = encoder.container(keyedBy: CodingKeys.self)
            try values.encode(kind, forKey: .kind)
            if let key { try values.encode(key, forKey: .key) }
            else { try values.encodeNil(forKey: .key) }
        }
    }
    struct Order: Codable, Equatable, Sendable { let sequence: Int; let slot: Int }
}
struct ConversationItem: Equatable, Codable, Identifiable, Sendable {
    let kind: String
    let key: String
    let senderMessageId: String?
    let turnKey: String?
    let sourceSequence: Int?
    var body: ConversationDeliveredBody?
    var linkedMedia: [String: LinkedMedia?]? = nil
    struct LinkedMedia: Codable, Equatable, Sendable {
        let kind: String
        let width: Int?
        let height: Int?
    }
    var order: ConversationCursor.Order? = nil
    var rowKind: String? = nil
    var workGroupKey: String? = nil
    var parentTaskKey: String? = nil
    var foldRule: String? = nil
    var settled: Bool? = nil
    var stopped: Bool? = nil
    var startedAtUnixMilliseconds: Int64? = nil
    var ending: String? = nil
    var durationSeconds: Double? = nil
    var toolCallCount: Int? = nil
    var foldedMessageCount: Int? = nil
    var latestMessageKey: String? = nil
    var isLatest: Bool? = nil
    var entryCount: Int? = nil
    var latestEntryKey: String? = nil
    var callSummary: CallSummary? = nil
    struct CallSummary: Equatable, Codable, Sendable {
        struct Kind: Equatable, Codable, Sendable { let kind: String; let count: Int }
        let kinds: [Kind]
        let failedCount: Int
    }
    var id: String { senderMessageId ?? key }
    var historyScope: ConversationCursor.Scope? {
        guard kind == "turn" || kind == "work_group" else { return nil }
        return .init(kind: kind, key: key)
    }
}
extension ConversationItem {
    /// The items of one page or frame. An item that this build cannot read takes its place
    /// as a row that says so, so one new row shape never costs the whole update.
    private struct Header: Decodable {
        let key: String
        let turnKey: String?
        let sourceSequence: Int?
        let order: ConversationCursor.Order?
    }
    private struct Skip: Decodable { init(from decoder: Decoder) throws {} }
    static func lossyList<Key: CodingKey>(_ values: KeyedDecodingContainer<Key>, forKey key: Key) throws -> [ConversationItem] {
        var list = try values.nestedUnkeyedContainer(forKey: key)
        var items: [ConversationItem] = []
        while !list.isAtEnd {
            if let item = try? list.decode(ConversationItem.self) { items.append(item); continue }
            guard let header = try? list.decode(Header.self) else { _ = try list.decode(Skip.self); continue }
            let body = ConversationBody(kind: "unsupported", content: nil, title: unsupportedText, detail: nil, state: nil,
                ending: nil, errorSummary: nil, refusalDetail: nil, reason: nil, questions: nil)
            items.append(ConversationItem(kind: "row", key: header.key, senderMessageId: nil, turnKey: header.turnKey,
                sourceSequence: header.sourceSequence, body: .init(kind: "inline", value: body, reference: nil),
                order: header.order, rowKind: "unsupported"))
        }
        return items
    }
    static let unsupportedText = "This item needs a newer version of the app."
}
struct ConversationDeliveredBody: Equatable, Codable, Sendable {
    let kind: String
    let value: ConversationBody?
    let reference: ConversationBodyReference?
}
struct ConversationBodyReference: Equatable, Codable, Sendable {
    let bodyId: String
    let version: String
    let byteCount: Int
    let mediaType: String
}
struct ConversationBodyChunk: Decodable, Sendable {
    let text: String
    let nextOffset: Int?
}
private func otherSenderLabel(_ label: String?) -> String? {
    guard let label, !["You", "owner"].contains(label) else { return nil }
    return label == "User" ? "You" : label
}

struct ConversationBody: Equatable, Codable, Sendable {
    let kind: String
    let content: [Piece]?
    let title: String?
    let detail: String?
    let state: String?
    let ending: String?
    let errorSummary: String?
    let refusalDetail: String?
    let reason: String?
    let questions: [Question]?
    var senderLabel: String? = nil
    var sender: Principal? = nil
    var recipient: Principal? = nil
    var workerStep: WorkerStep? = nil
    /// Regular Staff added this text from the memory, with so many pages.
    var memoryPages: Int? = nil
    struct MemoryActivity: Equatable, Codable, Sendable {
        struct Step: Equatable, Codable, Sendable {
            let label, preview: String
            let lines: [String]
            let slug, ended: String?
            let running, failed: Bool?
        }
        let label, preview: String
        let running: Bool
        let steps: [Step]
    }
    var memory: MemoryActivity? = nil
    var answerFate: String? = nil
    var toOwner: Bool? = nil
    var deliveryFailure: String? = nil
    var savedSessionMissing: Bool? = nil
    var toolName: String? = nil
    var launchesSubagent: Bool? = nil
    var taskId: String? = nil
    var taskDescription: String? = nil
    var taskStatus: String? = nil
    var model: String? = nil
    var reasoningEffort: String? = nil
    var replyText: String? = nil
    var noticeText: String? = nil
    var managerId: String? = nil
    var ticketId: String? = nil
    var ticketTitle: String? = nil
    var fieldLabel: String? = nil
    /// The whole text of a filed proposal. Older lines do not have it.
    var text: String? = nil
    var decision: String? = nil
    var status: String? = nil
    var toolCallId: String? = nil
    var toolKind: String? = nil
    var startedDetail: String? = nil
    var cappedDetailSequence: Int? = nil
    var automaticCompactionResult: String? = nil
    var askId: String? = nil
    var answeredOptionLabel: String? = nil
    var answeredByDangerousMode: Bool? = nil
    var answers: [Answer]? = nil
    var failureDetail: String? = nil
    var deadReason: String? = nil
    var name: String? = nil
    var provider: String? = nil
    var use: String? = nil
    var help: String? = nil
    var helpUrl: String? = nil
    var requestId: String? = nil
    var delivery: RequestDelivery? = nil
    // A credential request's public metadata (CredentialRequestRowBody). It never holds a secret.
    var authKind: String? = nil
    var headerName: String? = nil
    var fields: [RequestField]? = nil
    var replacement: RequestReplacement? = nil
    var credential: RequestCredential? = nil
    var cardId: String? = nil
    var card: ConnectionCard? = nil
    var words: ConnectionCardWords? = nil
    struct Answer: Equatable, Codable, Sendable { let questionId: String; let answers: [String] }
    struct WorkerStep: Equatable, Codable, Sendable {
        let decisions: [StepDecision]
        let brief: String
        let briefAttachments: [Piece]
    }
    struct StepDecision: Equatable, Codable, Sendable {
        let decision: String
        let fieldLabel: String
        let decidedBy: Principal
        let decidedByLabel: String
        let note: String?
        let attachments: [Piece]
        /// Focus shows the owner's decisions that carry a note.
        let inFocus: Bool
    }
    struct Principal: Equatable, Codable, Sendable { let kind: String; let id: String }
    struct RequestDelivery: Equatable, Codable, Sendable { var attemptId: String? = nil; let status: String; let refusalReason: String? }
    struct RequestField: Equatable, Codable, Sendable { let name: String; let file: Bool }
    struct RequestReplacement: Equatable, Codable, Sendable { let credentialId: String; let name: String; let revision: Int }
    struct RequestCredential: Equatable, Codable, Sendable {
        let id: String
        let reference: Reference
        let revision: Int
        struct Reference: Equatable, Codable, Sendable { let name: String }
    }
    var answerSentence: String? { answerSentence(machineName: nil) }
    func answerSentence(machineName: String?) -> String? {
        switch answerFate {
        case "saved": "The home saved your answer. Delivery to \(machineName ?? "the worker machine") is pending."
        case "applied": "\(machineName ?? "The worker machine") applied your answer."
        case "unconfirmed": "The home saved your answer. The original request is gone, so the app cannot confirm delivery."
        default: nil
        }
    }
    struct Piece: Equatable, Codable, Sendable {
        let piece: String
        let text: String?
        let fileName: String?
        var storedFileId: String? = nil
        var caption: String? = nil
        var mediaType: String? = nil
        var byteCount: Int? = nil
        var width: Int? = nil
        var height: Int? = nil
        var isImage: Bool { piece == "image" || mediaType?.hasPrefix("image/") == true }
        var isVideo: Bool { mediaType?.hasPrefix("video/") == true }
    }
    struct Question: Equatable, Codable, Sendable { let question: String }
    var shownText: String {
        if let content { return content.compactMap(\.text).joined(separator: "\n") }
        switch kind {
        case "agent_turn_started": return reason ?? ""
        case "safety_check_refused":
            return ["Safety check blocked", toolName, reason].compactMap { $0 }.joined(separator: ". ")
        case "background_task_started", "background_task_ended":
            let label = launchesSubagent == true ? "Subagent" : "Background task"
            let state = taskStatus ?? (kind == "background_task_started" ? "started" : "ended")
            return "\(label) \(state). " + (taskDescription ?? "Task")
        case "model_changed": return [model, reasoningEffort].compactMap { $0 }.joined(separator: " ")
        case "context_compacted": return "Context compacted"
        case "command_reply": return replyText ?? ""
        case "system_notice": return noticeText ?? ""
        case "ticket_created": return title ?? ""
        case "proposal_filed": return "Proposed " + (fieldLabel ?? "")
        case "proposal_decided": return (decision == "approve" ? "Approved " : "Sent back ") + (fieldLabel ?? "")
        case "turn_stopped": return "Stopped without a recorded ending"
        case "turn_ended":
            if ending == "failed" { return errorSummary ?? "The turn failed." }
            if ending == "interrupted" { return "Stopped" }
            return automaticCompactionResult == "not_compacted" ? "Automatic compaction did not complete." : ""
        case "connection_card": return [words?.settled, words?.title, words?.line, card?.serviceName].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n")
        case "credential_request": return [name, provider, use, help].compactMap { $0 }.joined(separator: "\n")
        default: break
        }
        return title ?? questions?.map(\.question).joined(separator: "\n") ?? errorSummary ?? detail ?? (kind == "deferred" ? "Long message — open on the web to read in full" : "")
    }
    var isPrompt: Bool { kind.hasPrefix("prompt") }
    /// A message recorded before prompts carried their sender has only the owner's label.
    var isOwnerPrompt: Bool {
        guard isPrompt else { return false }
        if let sender { return sender.kind == "owner" }
        return otherSenderLabel(senderLabel) == nil
    }
    var isFromRegularStaff: Bool {
        guard isPrompt, !isOwnerPrompt else { return false }
        if memoryPages != nil { return true }
        if let sender { return sender.kind == "system" }
        return (senderLabel ?? "").trimmingCharacters(in: .whitespaces).range(of: #"^Panels\b"#, options: .regularExpression) != nil
    }
}
struct ConversationStatus: Equatable, Codable, Sendable {
    let authority: String
    let turnRunning: Bool?
    let liveOutput: ConversationLiveOutput?
    let rest: Rest
    var stoppedWithoutEnding: Bool? = nil
    var runtimeEpoch: String? = nil
    var pendingPermission: RequestIdentity? = nil
    var pendingUserInput: RequestIdentity? = nil
    var backgroundTasks: [BackgroundTask]? = nil
    var diagnosticsExpired: Bool? = nil
    var liveToolKey: String? = nil
    var liveToolProgress: ConversationBodyReference? = nil
    var activity: ConversationActivity? = nil
    var waitingMessagesRevision: Int? = nil
    /// The live pages that have their answer, each as `AnsweredPage.key`.
    var answeredPages: [String]? = nil

    enum CodingKeys: String, CodingKey {
        case authority, turnRunning, liveOutput, rest, stoppedWithoutEnding, runtimeEpoch, pendingPermission
        case pendingUserInput, backgroundTasks, diagnosticsExpired, liveToolKey, liveToolProgress, activity
        case waitingMessagesRevision, answeredPages
    }

    var requests: [RequestIdentity] {
        guard authority == "current", turnRunning == true else { return [] }
        return [pendingPermission, pendingUserInput].compactMap { $0 }
    }

    struct RequestIdentity: Equatable, Codable, Sendable {
        let kind: String
        let requestId: String
        let rowKey: String
        let sourceSequence: Int
    }
    struct BackgroundTask: Equatable, Codable, Sendable {
        let taskId: String
        let taskDescription: String
    }
    struct LatestTurn: Equatable, Codable, Sendable {
        let startedAtUnixMilliseconds: Int64?
    }
    struct BackgroundWork: Equatable, Codable, Sendable {
        let key: String
        let startedAtUnixMilliseconds: Int64
        let durationSeconds: Double?
        let hiddenInFocus: Bool
    }
    struct Rest: Equatable, Codable, Sendable {
        let latestHappened: Happened?
        let latestOwnerMessageSequence: Int?
        let latestTool: Happened?
        let permissionTitleExcerpt: String?
        let planProgress: Plan
        var latestOwnerMessagePreview: String? = nil
        var latestTurn: LatestTurn? = nil
        var backgroundWork: BackgroundWork? = nil
    }
    struct Happened: Equatable, Codable, Sendable {
        let kind: String
        let excerpt: String?
        let title: String?
        var senderLabel: String? = nil
    }
    struct Plan: Equatable, Codable, Sendable { let currentTextExcerpt: String? }
    var line: String {
        if authority != "current" { return "Connection status unavailable" }
        if let title = rest.permissionTitleExcerpt { return title }
        if activity == .working { return rest.planProgress.currentTextExcerpt ?? rest.latestTool?.title ?? "Working…" }
        return rest.latestHappened?.excerpt ?? "Conversation"
    }
    var waitingRequest: RequestIdentity? {
        [pendingPermission, pendingUserInput]
            .compactMap { $0 }
            .sorted { $0.sourceSequence < $1.sourceSequence }
            .last
    }
    var waitingWords: String {
        switch waitingRequest?.kind {
        case "permission": return UserAttentionLabel.permission
        case "user_input": return UserAttentionLabel.answer
        default: return ConversationActivity.waitingForYou.busyWords
        }
    }
}
extension ConversationStatus {
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        authority = try c.decode(String.self, forKey: .authority)
        turnRunning = try c.decodeIfPresent(Bool.self, forKey: .turnRunning)
        liveOutput = try c.decodeIfPresent(ConversationLiveOutput.self, forKey: .liveOutput)
        rest = try c.decode(Rest.self, forKey: .rest)
        stoppedWithoutEnding = try c.decodeIfPresent(Bool.self, forKey: .stoppedWithoutEnding)
        runtimeEpoch = try c.decodeIfPresent(String.self, forKey: .runtimeEpoch)
        pendingPermission = try c.decodeIfPresent(RequestIdentity.self, forKey: .pendingPermission)
        pendingUserInput = try c.decodeIfPresent(RequestIdentity.self, forKey: .pendingUserInput)
        backgroundTasks = try c.decodeIfPresent([BackgroundTask].self, forKey: .backgroundTasks)
        diagnosticsExpired = try c.decodeIfPresent(Bool.self, forKey: .diagnosticsExpired)
        liveToolKey = try c.decodeIfPresent(String.self, forKey: .liveToolKey)
        liveToolProgress = try c.decodeIfPresent(ConversationBodyReference.self, forKey: .liveToolProgress)
        waitingMessagesRevision = try c.decodeIfPresent(Int.self, forKey: .waitingMessagesRevision)
        answeredPages = try c.decodeIfPresent([String].self, forKey: .answeredPages)
        // An older server sends no activity, and this build may not name a newer one; the turn,
        // its asks and background tasks then decide.
        guard authority == "current" else { activity = nil; return }
        if let sent = try? c.decodeIfPresent(ConversationActivity.self, forKey: .activity) { activity = sent }
        else if turnRunning == true { activity = pendingPermission != nil || pendingUserInput != nil ? .waitingForYou : .working }
        else { activity = backgroundTasks?.isEmpty == false ? .background : .idle }
    }
}
struct ConversationReadBoundary: Equatable, Sendable {
    let conversationID: String
    let throughSequence: Int
}

protocol ConversationServing: Sendable {
    func markConversationRead(_ id: String, through: Int) async throws -> Int
    func conversationSnapshot(_ id: String, lens: ConversationLens, transcript: Bool) async throws -> ConversationSnapshot
    /// The whole text. `start` is the part that the phone has already.
    func conversationLiveText(_ id: String, reference: ConversationBodyReference, after start: String) async throws -> String
    func conversationReceipts(_ id: String, messageIDs: [String]) async throws -> [ConversationReceipt]
    func conversationPage(_ id: String, cursor: ConversationCursor) async throws -> ConversationPage
    func conversationScope(_ id: String, lens: ConversationLens, scope: ConversationCursor.Scope) async throws -> ConversationPage
    func conversationBody(_ id: String, reference: ConversationBodyReference) async throws -> ConversationBody
}

struct ConversationConfiguration: Decodable, Sendable {
    let machineId: String?
    let backendKey: String
    /// Older servers omit it.
    let accountId: String?
    /// Older servers omit this field; then Steer stays offered.
    let supportsSteer: Bool
    let model: String?
    let reasoningEffort: String?
    var machineWaitingReason: String?
    var heldPrompts: [HeldPrompt] = []
    var pendingMessages: [PendingMessage] = []
    let latestSequence: Int?
    let ownerReadThroughSequence: Int?
    struct HeldPrompt: Equatable, Decodable, Sendable {
        let heldPromptId: String
        let senderMessageId: String?
        let body: ConversationBody
        var content: [ConversationBody.Piece] { body.content ?? [] }
        var queueSender: String? { otherSenderLabel(body.senderLabel) }
        /// What the conversation switches to when this message runs. Older servers omit it.
        var selectionChange: SelectionChange? = nil
        var taken: PendingMessage? { senderMessageId.map { PendingMessage(senderMessageId: $0, body: body) } }
        var queueLabel: String {
            content.compactMap { part in
                if part.piece == "text" { return part.text }
                return part.fileName ?? (part.isImage ? "Image message" : "File message")
            }.filter { !$0.isEmpty }.joined(separator: ", ")
        }
        var text: String { content.compactMap(\.text).joined(separator: "\n") }
    }
    struct SelectionChange: Equatable, Decodable, Sendable {
        var accountId: String? = nil
        let model: String
        let reasoningEffort: String?
    }
    struct PendingMessage: Equatable, Decodable, Sendable {
        let senderMessageId: String
        let body: ConversationBody
    }
    enum CodingKeys: String, CodingKey { case machineId, backendKey, accountId, supportsSteer, model, reasoningEffort, machineWaitingReason, heldPrompts, pendingMessages, latestSequence, ownerReadThroughSequence }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        machineId = try values.decodeIfPresent(String.self, forKey: .machineId)
        latestSequence = try values.decodeIfPresent(Int.self, forKey: .latestSequence)
        ownerReadThroughSequence = try values.decodeIfPresent(Int.self, forKey: .ownerReadThroughSequence)
        backendKey = try values.decode(String.self, forKey: .backendKey)
        accountId = try values.decodeIfPresent(String.self, forKey: .accountId)
        supportsSteer = try values.decodeIfPresent(Bool.self, forKey: .supportsSteer) ?? true
        model = try values.decodeIfPresent(String.self, forKey: .model)
        reasoningEffort = try values.decodeIfPresent(String.self, forKey: .reasoningEffort)
        machineWaitingReason = try values.decodeIfPresent(String.self, forKey: .machineWaitingReason)
        heldPrompts = try values.decodeIfPresent([HeldPrompt].self, forKey: .heldPrompts) ?? []
        pendingMessages = try values.decodeIfPresent([PendingMessage].self, forKey: .pendingMessages) ?? []
    }
}
extension ConversationBody {
    private enum WaitingKeys: String, CodingKey { case senderLabel, sender, recipient, content, text }
    /// The server writes a message of plain text as `text`, and any other message as `content`
    /// pieces.
    fileprivate init(waiting decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: WaitingKeys.self)
        let content = try values.decodeIfPresent([Piece].self, forKey: .content)
            ?? [.init(piece: "text", text: try values.decode(String.self, forKey: .text), fileName: nil)]
        self.init(kind: "prompt", content: content, title: nil, detail: nil,
            state: nil, ending: nil, errorSummary: nil, refusalDetail: nil, reason: nil, questions: nil,
            senderLabel: try values.decodeIfPresent(String.self, forKey: .senderLabel),
            sender: try values.decodeIfPresent(Principal.self, forKey: .sender),
            recipient: try values.decodeIfPresent(Principal.self, forKey: .recipient))
    }
    /// Whether a lens shows this message before it has a row. Full shows each message, Team also
    /// another agent's, and every lens the owner's, as on the web.
    func isShownWaiting(in lens: ConversationLens) -> Bool {
        lens == .full || isOwnerPrompt || (lens == .team && sender != nil)
    }
}
extension ConversationConfiguration.PendingMessage {
    private enum Keys: String, CodingKey { case senderMessageId }
    init(from decoder: Decoder) throws {
        senderMessageId = try decoder.container(keyedBy: Keys.self).decode(String.self, forKey: .senderMessageId)
        body = try ConversationBody(waiting: decoder)
    }
}
extension ConversationConfiguration.HeldPrompt {
    private enum Keys: String, CodingKey { case heldPromptId, senderMessageId, selectionChange }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Keys.self)
        heldPromptId = try values.decode(String.self, forKey: .heldPromptId)
        senderMessageId = try values.decodeIfPresent(String.self, forKey: .senderMessageId)
        body = try ConversationBody(waiting: decoder)
        selectionChange = try values.decodeIfPresent(ConversationConfiguration.SelectionChange.self, forKey: .selectionChange)
    }
}
struct ConversationRow: Identifiable, Equatable {
    let id: String
    let text: String
    let own: Bool
    let note: String?
    var senderLabel: String? = nil
    var messageID: String? = nil
    var undelivered: Undelivered? = nil
    var saved: OutgoingStore.Summary? = nil
    var sendingFile = false
    var item: ConversationItem? = nil
    enum Presentation: Equatable { case message, narration, turn, workGroup, tool, system, credential, ticket }
    var body: ConversationBody? = nil
    var pieces: [ConversationBody.Piece] = []
    var presentation: Presentation = .message
    var breakBefore = false
    /// What the line of a finished turn says, with the quiet turns that share it.
    var worked: WorkedLine? = nil
    var scopeExpanded = false
    var scopeLoading = false
    var attachments: [ConversationSend.Piece] = []
}

struct ConversationReceipt: Decodable, Sendable {
    let senderMessageId: String
    let fate: String
    var sourceSequence: Int? = nil
}
struct ConversationRetainedRange: Encodable, Sendable {
    let scope: ConversationCursor.Scope
    let first: ConversationCursor.Order
    let last: ConversationCursor.Order
}
extension ConversationServing {
    func conversationScope(_ id: String, lens: ConversationLens, scope: ConversationCursor.Scope) async throws -> ConversationPage {
        throw APIError(status: 501, message: "Conversation history is unavailable.")
    }
    func conversationReceipts(_ id: String, messageIDs: [String]) async throws -> [ConversationReceipt] { [] }
}

/// A reset or gap needs a fresh snapshot.
struct ConversationTailChanges: Decodable, Sendable {
    struct ScopeChanges: Decodable, Sendable { let scope: ConversationCursor.Scope; let itemKeys: [String]; let removedKeys: [String] }
    let lens: String
    let fromSequence: Int
    let coverage: ConversationCoverage
    let upserts: [ConversationItem]
    let scopeChanges: [ScopeChanges]
    let removedKeys: [String]
    let invalidatedScopes: [ConversationCursor.Scope]
    let status: ConversationStatus
    enum CodingKeys: String, CodingKey { case lens, fromSequence, coverage, upserts, scopeChanges, removedKeys, invalidatedScopes, status }
}
extension ConversationTailChanges {
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        lens = try values.decode(String.self, forKey: .lens)
        fromSequence = try values.decode(Int.self, forKey: .fromSequence)
        coverage = try values.decode(ConversationCoverage.self, forKey: .coverage)
        upserts = try ConversationItem.lossyList(values, forKey: .upserts)
        scopeChanges = try values.decode([ScopeChanges].self, forKey: .scopeChanges)
        removedKeys = try values.decode([String].self, forKey: .removedKeys)
        invalidatedScopes = try values.decode([ConversationCursor.Scope].self, forKey: .invalidatedScopes)
        status = try values.decode(ConversationStatus.self, forKey: .status)
    }
}
enum ConversationTailFrame: Sendable {
    case snapshot(ConversationSnapshot)
    case changes(ConversationTailChanges)
    case reset
}
extension ConversationTailFrame {
    init?(_ event: LiveEvent) throws {
        switch event.kind {
        case "snapshot": self = .snapshot(try APIClient.decoder().decode(ConversationSnapshot.self, from: event.data))
        case "changes": self = .changes(try APIClient.decoder().decode(ConversationTailChanges.self, from: event.data))
        case "reset": self = .reset
        default: return nil
        }
    }
}

struct ConversationLiveOutput: Equatable, Codable, Sendable {
    let turnKey: String
    let reference: ConversationBodyReference
}
extension ConversationServing {
    func conversationLiveText(_ id: String, reference: ConversationBodyReference, after start: String) async throws -> String { "" }
}

struct OwnerSendOutcome: Decodable, Sendable {
    let refusalReason: String?
    let reason: String?
    let savedSessionMissing: Bool?
}

enum ConversationQueueChange { case steer, sendNow, discard }
struct ConversationHeldChange: Decodable, Sendable {
    let promoted: Bool?
    var succeeded: Bool {
        discarded == true || (promoted == true && (fate == "started" || fate == "injected"))
    }
    let fate: String?
    let discarded: Bool?
    let refusalReason: String?
    let reason: String?
}
