import Foundation

/// A message or an answer that did not go, or that may have arrived. Every screen takes the sign,
/// the words and the actions from here.
struct Undelivered: Equatable, Sendable {
    enum Cause: Equatable, Sendable {
        case refused
        /// The agent or the home cannot take a file of it. Without that file it can go.
        case file
        case savedSessionMissing
        /// Another device answered the live page first.
        case pageAnswered
        /// `sameID`: it goes again under its own ID, and the home drops a repeat.
        case unconfirmed(sameID: Bool)
        /// A decision that came back, with its title: "Not sent back".
        case decision(title: String)
    }
    enum Place: Equatable, Sendable {
        case chat
        /// An older conversation, or a message that this phone does not hold.
        case history
        /// The words are back in a message box of Review.
        case box
        case answer
        case share
    }
    enum Action: Equatable, Sendable {
        case tryAgain, sendAgain, newConversation, edit, chooseModel, copyMessage, copyError, dismiss
        var title: String {
            switch self {
            case .tryAgain: "Try again"
            case .sendAgain: "Send again"
            case .newConversation: "New conversation"
            case .edit: "Edit"
            case .chooseModel: "Choose another model"
            case .copyMessage: "Copy message"
            case .copyError: "Copy error"
            case .dismiss: "Dismiss"
            }
        }
    }
    struct Sign: Equatable, Sendable {
        let icon: String
        /// Red. The other tone is quiet.
        let failure: Bool
        /// What a tap does. Nil opens the menu.
        let action: Action?
        let label: String
    }

    let cause: Cause
    /// The full words of the home or the backend, for "Copy error".
    let error: String
    var place = Place.chat
    /// The menu can start a new conversation: this one is the active one.
    var offersNewConversation = false
    /// It answers a live page, and the words alone in a message box would lose that page.
    var answersPage = false
    /// The chat that keeps a share after the sheet closes.
    var staysIn: String?

    /// `note` is the outbox's note or a reason of the home, with or without "Not delivered. ".
    init(cause: Cause, note: String, place: Place = .chat) {
        self.cause = cause
        self.place = place
        error = Self.reason(in: note)
    }

    /// A decision that came back: "Not sent back. A newer version came in. This is it."
    init(decision title: String, reason: String?) {
        cause = .decision(title: title)
        place = .box
        error = reason ?? ""
    }

    static func reason(in note: String) -> String {
        note.replacingOccurrences(of: #"^(?:Not (?:delivered|sent)\b[\s·:.]*)+"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
    /// A saved or shown note: "Not sent. The file is gone."
    static func note(_ status: String, _ reason: String) -> String {
        status + ". " + reason.prefix(1).uppercased() + reason.dropFirst()
    }
    /// Earlier releases saved these notes with a dot between the two parts.
    static func rereadNote(_ saved: String) -> String {
        for status in ["Not sent", "Not delivered"] where saved.hasPrefix(status + " \u{B7} ") {
            return note(status, String(saved.dropFirst(status.count + 3)))
        }
        return saved
    }
    static func sentence(_ words: String) -> String {
        guard let last = words.last else { return "" }
        return words.prefix(1).uppercased() + words.dropFirst() + (".!?".contains(last) ? "" : ".")
    }

    var unconfirmed: Bool { if case .unconfirmed = cause { true } else { false } }
    var title: String {
        if case .decision(let title) = cause { return title }
        return unconfirmed ? "May have arrived" : "Not delivered"
    }
    /// The text at the top of the menu.
    var head: String {
        let rest: String
        switch cause {
        case .unconfirmed(let sameID):
            rest = place == .answer ? "If you send it again, it still counts once."
                : place == .history ? ""
                : "If you send it again, it \(sameID ? "cannot" : "can") arrive twice."
        case .savedSessionMissing:
            rest = offersNewConversation ? ConversationDelivery.savedSessionMissing : ConversationDelivery.savedSessionMissingReason
        case .decision: rest = Self.sentence(error)
        case .refused, .file, .pageAnswered:
            rest = Self.sentence(error)
        }
        let kept = unconfirmed ? "" : staysIn.map { " If you close this, it stays in your chat with \($0)." } ?? ""
        return "\(title). \(rest)".trimmingCharacters(in: .whitespaces) + kept
    }

    var actions: [Action] {
        if case .decision = cause { return [] }
        let model: [Action] = cause == .refused && offersAnotherModel ? [.chooseModel] : []
        switch place {
        case .share: return []
        case .answer: return unconfirmed ? [.sendAgain] : [.copyError]
        case .history: return unconfirmed ? [.copyMessage] : [.copyMessage, .copyError]
        case .box where !unconfirmed: return model + [.copyError, .dismiss]
        case .chat, .box:
            switch cause {
            case .unconfirmed: return [.sendAgain, .copyMessage, .dismiss]
            case .refused where answersPage: return [.tryAgain] + model + [.copyMessage, .copyError, .dismiss]
            case .pageAnswered: return [.copyMessage, .dismiss]
            case .refused: return [.tryAgain, .edit] + model + [.copyMessage, .copyError, .dismiss]
            case .file: return [.edit, .copyMessage, .copyError, .dismiss]
            case .decision: return []
            case .savedSessionMissing:
                return (offersNewConversation && !answersPage ? [.newConversation] : []) + (answersPage ? [] : [.edit]) + [.copyMessage, .copyError, .dismiss]
            }
        }
    }

    var sign: Sign {
        if unconfirmed { return Sign(icon: "questionmark", failure: false, action: nil, label: "May have arrived. Show why") }
        switch cause {
        case .refused where place == .chat:
            return Sign(icon: "arrow.clockwise", failure: true, action: .tryAgain, label: "Not delivered. Try again")
        case .file where place == .chat:
            return Sign(icon: "pencil", failure: true, action: .edit, label: "Not delivered. Edit")
        default:
            return Sign(icon: "exclamationmark", failure: true, action: nil, label: "\(title). Show why")
        }
    }

    /// Another model can take a message whose model or backend did not start.
    private var offersAnotherModel: Bool {
        let lowered = error.lowercased()
        // Messages that failed before the app took the web's words keep the old words.
        let words = ["model_resolution_failed", "backend_did_not_start"].map { ConversationDelivery.refusalText($0) }
        return (words + ["backend could not start", "model is unavailable"]).contains { lowered.contains($0) }
    }
}
