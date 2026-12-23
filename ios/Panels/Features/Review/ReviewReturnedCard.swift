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
    @State private var chat = ConversationModel()
    private var composer: ComposerDraft { chat.composer }
    @State private var ticket: TicketDetail?
    @State private var missing = false
    @State private var failedRead: ReviewFailedRead?
    @State private var capturing = false
    @State private var finished = false
    @State private var whyOpen = false
    @Environment(AppStore.self) private var store

    init(item: ReviewItem, isActive: Bool, returned: ReturnedDecision?, motion: ReviewCardMotion,
         onSkip: @escaping (CGFloat?) -> Void, onResolve: @escaping (_ afterExit: (() -> Void)?) -> Void) {
        self.item = item; self.isActive = isActive; self.motion = motion; self.onSkip = onSkip; self.onResolve = onResolve
        _returned = State(initialValue: returned)
    }

    private var owner: ConversationOwner { .ticket(item.ticketId) }
    private var deleted: Bool { missing || returned?.text == ReturnedDecision.deleted }
    /// Without the Ticket there is no conversation to send to. The banner explains a loss.
    private var failureNote: String? {
        guard ticket == nil, !deleted, store.followsChanges else { return nil }
        return failedRead?.note(contact: store.client.serverConnection?.contact)
    }
    private var locked: Bool { capturing || finished || composer.preparingPhoto }

    var body: some View {
        ReviewCardFrame(title: ticket?.title ?? item.title, recap: ticket?.recap, recapTarget: item.recapTarget, motion: motion,
                        locked: locked, onSkip: onSkip) {
            VStack(alignment: .leading, spacing: 14) {
                if let failureNote {
                    Text(failureNote).textSelection(.enabled).panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.Web.error)
                    Button("Try again") { Task { await load() } }.panelsScaledFont(size: 13)
                }
                if deleted {
                    HStack(alignment: .bottom, spacing: UndeliveredSign.gap) {
                        Text(composer.draft).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).systemCopyText(composer.draft)
                        if let why { UndeliveredSign(undelivered: why, open: $whyOpen) }
                    }
                    if !composer.attachments.isEmpty { ConversationAttachmentTray(pieces: composer.attachments, conversationText: false) }
                }
            }
        } dock: {
            ReviewDock {
                if !deleted {
                    ConversationComposer(model: composer, owner: owner, reviewReply: true, placeholder: "Message…", sendReply: send,
                                         replySendDisabled: ticket == nil, undelivered: why, onCaptureChanged: { capturing = $0 })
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
            chat.restore(owner: owner, api: store.client, draftID: returned.draftID)
            if ticket == nil { ticket = await store.resources.held(TicketResources.detail(item.ticketId))?.detail }
            await load()
        }
    }

    private func load() async {
        let contact = store.client.serverConnection?.contact
        failedRead = nil
        do { ticket = try await store.client.ticket(item.ticketId) }
        catch let error as APIError where error.meansTicketDeleted { missing = true }
        catch { if !Task.isCancelled { failedRead = ReviewFailedRead(error, contact: contact) } }
    }

    private var manifest: ReviewWorkerManifest? { ticket?.workflow.map(ReviewWorkerManifest.init(workflow:)) }
    /// The view does not carry each Ticket, so the Ticket read here can know more.
    private func reason(_ returned: ReturnedDecision) -> String? {
        if deleted { return ReturnedDecision.deleted }
        guard let ticket, let manifest, let proposalID = item.proposalID,
              let stage = manifest.stages.first(where: { $0.id == ticket.stage }) else { return returned.reason(nil, on: ticket) }
        let version = ProposalVersion(ticketID: item.ticketId, field: item.field, createdAt: item.waitingSince, proposalID: proposalID)
        return returned.reason(version.settledReason(gate: stage.gatingField, pending: ticket.pendingProposal?.createdAt), on: ticket)
    }
    /// The sign stays while the note changes: it speaks of the decision, not of these words.
    private var why: Undelivered? { returned.map { Undelivered(decision: $0.title(ends: ends), reason: reason($0)) } }
    private var ends: Bool {
        guard let manifest,
              let stage = manifest.stages.first(where: { $0.gatingField == item.field }) else { return false }
        return manifest.isFinalApproval(at: stage.id)
    }
    private func send() {
        guard !finished, let ticket else { return }
        chat.conversationID = ticket.conversationId
        Haptics.prepare(.success)
        Task {
            guard await chat.send(to: owner) else { return }
            Haptics.play(.success)
            finish()
        }
    }
    /// Sent or dismissed: the decision leaves the phone, and its note with it.
    private func finish() {
        guard !finished, let returned else { return }
        // The store shows its own failure, and the card stays.
        guard (try? LocalStore.shared.outgoing.dismissDecision(server: LocalStore.server(store.baseURL), id: returned.id)) != nil else { return }
        finished = true
        onResolve(nil)
    }
}
