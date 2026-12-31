import Foundation

struct PendingWork: Codable, Identifiable, Sendable {
    enum Kind: String, Codable { case message, approval, sendBack, voice, markRead, askAnswer }
    enum State: String, Codable { case recording, waiting, sent, failed }
    let id: String
    let created: Date
    let kind: Kind
    var state: State = .waiting
    var note: String = ""
    var owner: ConversationOwner?
    var message: ConversationSend?
    var ticketID: String?
    var proposal: TicketProposal?
    var approval: ReviewApproval?
    var guidance: String?
    /// A video decision keeps its captured local intent until upload references can freeze.
    var decisionIntent: DecisionCommand?
    var decisionConversationID: String?
    /// Mutable upload facts are overlaid from OutgoingMetadata, never written into this payload.
    var videoDelivery: VideoDeliveryState?
    var protectedDecisionBody: Data?
    /// Build 21 can create revision commands before Update; older saved commands still require a
    /// new review.
    var usesProposalRevision: Bool?
    var protectedProposalCreatedAt: Double?
    var audioFile: String?
    var audioDuration: TimeInterval? = nil
    var draftID: String?
    var decisionDraftUpdatedAt: Date?
    /// The words in the note box, when the message also carries answers from a page.
    var decisionNoteAlone: String?
    /// New approvals carry the attachment version even when no saved version matches; older saved
    /// decisions use content comparison.
    struct DecisionAttachmentVersion: Codable, Sendable { let updatedAt: Date? }
    var decisionAttachmentVersion: DecisionAttachmentVersion?
    var decisionAttachments: [ConversationSend.Piece]?
    var completed: Date?
    var priorMessageIDs: [String]?
    var refusedConversationID: String?
    /// The persisted key predates recovery for messages without photos.
    var rejectedPhotoDraft: RejectedMessageDraft?
    var ticketTitle: String?
    var proposalFieldLabel: String?
    var readConversationID: String?
    var readThroughSequence: Int?
    /// An individual message finished out of order. On replies the mark waits for acceptance.
    var finishedSequence: Int?
    var askAnswer: AskAnswer?
    var answerDraftUpdatedAt: Date?
    var reviewAskWaitingSince: Double?
    var notificationName: String?
    var displayText: String {
        message?.content.compactMap { $0.text ?? $0.fileName }.joined(separator: "\n") ?? (kind == .approval ? "Approve" : kind == .sendBack ? "Send back" : "Voice recording")
    }
}

/// The question and the chosen labels are saved with it, because the ask can be gone by the time
/// the answer is sent.
struct AskAnswer: Codable, Sendable, Equatable {
    struct Question: Codable, Sendable, Equatable {
        let id: String
        let prompt: String
        let answers: [String]
        let labels: [String]
        var attachments: [ConversationSend.Piece]?
        var draftID: String?
        var textVersion: Date?
        var attachmentVersion: Date?
    }
    enum Request: Codable, Sendable, Equatable {
        case permission(askID: String, optionID: String)
        case userInput(requestID: String)
        case decline(requestID: String)
        case connection(cardID: String, answer: String)

        var id: String {
            switch self {
            case .permission(let id, _), .userInput(let id), .decline(let id), .connection(let id, _): id
            }
        }
    }
    let conversationID: String
    let request: Request
    var questions: [Question]
    var isDecline: Bool { if case .decline = request { true } else { false } }
    var hasAttachments: Bool { questions.contains { $0.attachments?.isEmpty == false } }

    var lateMessageText: String {
        questions.map { "Answer to \"\($0.prompt)\": \($0.labels.joined(separator: ", "))" }.joined(separator: "\n")
    }
}

struct RejectedMessageDraft: Codable, Sendable {
    let id: String
    let originalText: String?
    let clearedTextUpdatedAt: Date?
    let clearedAttachmentsUpdatedAt: Date?
}

/// The name is from builds that uploaded only videos.
struct VideoDeliveryState: Codable, Sendable {
    var uploads: [String: String] = [:]
    var frozenContent: [ConversationSend.Piece]?
    var frozenDecisionBody: Data?
}
