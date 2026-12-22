import SwiftUI

/// A refused decision with a note that no waiting proposal can show. The note is in the message
/// box, so that the owner can send it to the Worker, change it or copy it.
struct ReviewReturnedCard: View {
    let item: ReviewItem
    let isActive: Bool
    let motion: ReviewCardMotion
    let onSkip: (CGFloat?) -> Void
    let onResolve: (_ afterExit: (() -> Void)?) -> Void
    /// Kept while the card leaves, after its decision left the outbox.
    @State private var returned: ReturnedDecision?
    @State private var composer = ConversationModel()
    @State private var ticket: TicketDetail?
    @State private var missing = false
    @State private var capturing = false
    @State private var finished = false
    @Environment(AppStore.self) private var store

    init(item: ReviewItem, isActive: Bool, returned: ReturnedDecision?, motion: ReviewCardMotion,
         onSkip: @escaping (CGFloat?) -> Void, onResolve: @escaping (_ afterExit: (() -> Void)?) -> Void) {
        self.item = item; self.isActive = isActive; self.motion = motion; self.onSkip = onSkip; self.onResolve = onResolve
        _returned = State(initialValue: returned)
    }

    private var owner: ConversationOwner { .ticket(item.ticketId) }
    private var deleted: Bool { missing || returned?.text == ReturnedDecision.deleted }
    private var locked: Bool { capturing || finished || composer.preparingPhoto }

    var body: some View {
        ReviewCardFrame(title: ticket?.title ?? item.title, recap: ticket?.recap, recapTarget: item.recapTarget, motion: motion,
                        locked: locked, onSkip: onSkip) {
            VStack(alignment: .leading, spacing: 14) {
                if let returned {
                    ReviewInlineNote(tone: .info, title: returned.title, text: deleted ? ReturnedDecision.deleted : returned.text)
                }
                if deleted {
                    Text(composer.draft).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).systemCopyText(composer.draft)
                    if !composer.attachments.isEmpty { ConversationAttachmentTray(pieces: composer.attachments, conversationText: false) }
                }
            }
        } dock: {
            ReviewDock {
                if !deleted {
                    ConversationComposer(model: composer, owner: owner, reviewReply: true, placeholder: "Message…", sendReply: send,
                                         replySendDisabled: ticket == nil, onCaptureChanged: { capturing = $0 })
                        .disabled(finished)
                }
                ReviewButtonRow {
                    Button("Skip") { Haptics.play(.tap); onSkip(nil) }
                        .buttonStyle(ReviewButtonStyle()).accessibilityIdentifier("review.skip")
                    Button("Dismiss") { Haptics.play(.press); finish() }
                        .buttonStyle(ReviewButtonStyle()).accessibilityIdentifier("review.dismiss")
                }
                .disabled(locked)
            }
        }
        // The Ticket says whether it still exists, and which conversation takes the note.
        .task(id: "\(isActive):\(store.connectionSession)") {
            guard isActive, let returned else { return }
            composer.restore(owner: owner, api: store.client, draftID: returned.draftID, recoverConversationID: false)
            do { ticket = try await store.client.ticket(item.ticketId) }
            catch let error as APIError where error.meansTicketDeleted { missing = true }
            catch {}
        }
    }

    private func send() {
        guard !finished, let ticket else { return }
        composer.conversationID = ticket.conversationId
        Haptics.prepare(.success)
        Task {
            guard await composer.send(to: owner, using: store.client) else { return }
            Haptics.play(.success)
            finish()
        }
    }
    /// Sent or dismissed: the decision leaves the phone, and its note with it.
    private func finish() {
        guard !finished, let returned else { return }
        finished = true
        onResolve { composer.draft = ""; composer.attachments = [] }
        do { try Outbox.shared.removeFailed(returned.id, server: LocalStore.server(store.baseURL)) }
        catch {} // The store shows its own failure, and the card comes back.
    }
}
