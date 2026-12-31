import Foundation

/// What happened to one saved message or answer. The outbox gives this one answer to every screen.
/// A message that goes normally says nothing.
enum MessageState: Equatable, Sendable {
    case quiet
    /// It goes by itself. The line shows and leaves with the banner.
    case waits(ConnectionWait)
    /// A photo, a video or a file takes a while.
    case sendingFile
    case undelivered(Undelivered)

    static let sendingNotice: TimeInterval = 3
    /// A short fault that clears by itself says nothing.
    static let unconfirmedNotice: TimeInterval = 60

    var undelivered: Undelivered? { if case .undelivered(let value) = self { value } else { nil } }
    /// The one line under the last message that waits.
    var line: String? {
        switch self {
        case .waits(let wait): wait.line
        case .sendingFile: "Sending…"
        case .quiet, .undelivered: nil
        }
    }
}

extension OutgoingStore.Summary {
    /// The home may hold it already, so it has no Edit and never goes again by itself. The home
    /// said so, or five tries got no clear answer.
    var possiblyArrived: Bool { mayHaveReachedServer || deliveryUncertain }
    private var waiting: Bool { state == PendingWork.State.waiting.rawValue }
    private var saysUnconfirmed: Bool { possiblyArrived && [PendingWork.Kind.message.rawValue, PendingWork.Kind.askAnswer.rawValue].contains(kind) }
    /// Its card comes back to Review: at once after a refusal, and together with its sign when it
    /// possibly arrived.
    func comesBack(now: Date) -> Bool {
        saysUnconfirmed ? now >= created.addingTimeInterval(MessageState.unconfirmedNotice) : refused
    }
    func comesBackLater(than now: Date) -> Date? {
        saysUnconfirmed && !comesBack(now: now) ? created.addingTimeInterval(MessageState.unconfirmedNotice) : nil
    }

    func messageState(banner: ConnectionBannerState?, now: Date, hasFiles: Bool = false, missingFile: Bool = false) -> MessageState {
        let answer = kind == PendingWork.Kind.askAnswer.rawValue
        if possiblyArrived {
            guard now >= created.addingTimeInterval(MessageState.unconfirmedNotice) else { return .quiet }
            return .undelivered(Undelivered(cause: .unconfirmed(sameID: mayHaveReachedServer), note: note, place: answer ? .answer : .chat))
        }
        if refused {
            let file = missingFile || Undelivered.reason(in: note).lowercased() == ConversationDelivery.refusalText("attachment_not_supported").lowercased()
            let pageAnswered = Undelivered.reason(in: note).lowercased() == ConversationDelivery.refusalText("page_answered").lowercased()
            var undelivered = Undelivered(cause: savedSessionMissing ? .savedSessionMissing : pageAnswered ? .pageAnswered : file ? .file : .refused,
                                          note: note, place: answer ? .answer : .chat)
            undelivered.answersPage = answersPage != nil
            return .undelivered(undelivered)
        }
        guard waiting else { return .quiet }
        if let wait = ConnectionWait(banner) { return .waits(wait) }
        return hasFiles && now >= created.addingTimeInterval(MessageState.sendingNotice) ? .sendingFile : .quiet
    }
    /// When the answer above changes by itself, with no new fact.
    func nextMessageState(after now: Date, hasFiles: Bool) -> Date? {
        let due = possiblyArrived ? created.addingTimeInterval(MessageState.unconfirmedNotice)
            : waiting && hasFiles ? created.addingTimeInterval(MessageState.sendingNotice) : nil
        return due.flatMap { $0 > now ? $0 : nil }
    }
}

/// "Sending…" and "may have arrived" start some time after the message was made. A screen reads
/// its answer again at that moment.
@MainActor final class MessageStateChange {
    private var task: Task<Void, Never>?
    func schedule(_ date: Date?, _ read: @escaping @MainActor () -> Void) {
        task?.cancel()
        task = date.map { date in
            Task {
                do { try await Task.sleep(for: .seconds(max(0, date.timeIntervalSinceNow) + 0.05)) } catch { return }
                read()
            }
        }
    }
}

extension [ConversationSend.Piece] {
    var words: String { compactMap(\.text).joined(separator: "\n") }
    var files: [ConversationSend.Piece] { filter { $0.piece != "text" } }
    func hasWords(_ draft: String) -> Bool {
        words.trimmingCharacters(in: .whitespacesAndNewlines) == draft.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// A refused message whose words are back in a box of Review.
struct ReturnedWords: Equatable {
    let undelivered: Undelivered
    let content: [ConversationSend.Piece]

    private func matches(_ draft: String, _ attachments: [ConversationSend.Piece]) -> Bool {
        content.hasWords(draft) && content.files == attachments
    }
    /// The sign in the box. It leaves when the User changes the words. For a file it stays until
    /// that file is out of the box.
    func sign(draft: String, attachments: [ConversationSend.Piece]) -> Undelivered? {
        if undelivered.cause == .file, content.files.contains(where: { attachments.contains($0) }) { return undelivered }
        return matches(draft, attachments) ? undelivered : nil
    }
    func triesAgain(draft: String, attachments: [ConversationSend.Piece]) -> Bool {
        undelivered.cause == .refused && matches(draft, attachments)
    }
}
/// A message that possibly arrived, above the empty box of Review.
struct UnconfirmedMessage: Equatable {
    let id: String
    let text: String
    let undelivered: Undelivered
}
extension Undelivered {
    func at(_ place: Place) -> Undelivered { var copy = self; copy.place = place; return copy }
}
extension PendingWork {
    var hasMissingFile: Bool { message?.content.contains { $0.savedFile?.isOnPhone == false } == true }
}
