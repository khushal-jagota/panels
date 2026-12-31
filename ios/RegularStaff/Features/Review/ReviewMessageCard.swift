import SwiftUI

/// The waiting messages of one conversation, in order, with one reply box and one Mark read.
/// A message that arrives while the User looks at the page has a card of its own.
/// The read and reply logic is ReviewMessageDecision's.
struct ReviewMessageCard: View {
    let box: ReviewBox
    /// The first message that still waits.
    let item: ReviewItem
    let isActive: Bool
    /// Owned by the session so the next message can be read ahead, like proposals.
    let decision: ReviewMessageDecision
    /// The server's reason for refusing this card's latest Mark read.
    let refusal: String?
    let onResolve: ReviewMessageActions.Resolution
    @Environment(AppStore.self) private var store
    @Environment(\.reviewEnded) private var ended
    @State private var actions = ReviewMessageActions()
    @Environment(ReviewSession.self) private var session: ReviewSession?
    private var pages: ChatPages { decision.pages }
    private var live: ReviewItem { store.reviewMessageFacts(item) }

    var body: some View {
        ReviewCardFrame {
            VStack(alignment: .leading, spacing: 14) {
                if let refusal {
                    ReviewInlineNote(tone: .refused, title: "Refused", text: refusal)
                }
                if decision.loaded {
                    if box.arrived {
                        Text("New message").regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize, weight: .semibold).foregroundStyle(RegularStaffTheme.Web.secondary)
                    }
                    ForEach(decision.messages) { message in
                        let part = box.items.first { $0.messageSequence == message.sequence } ?? item
                        let waiting = session?.waitingCard(part.id)
                        let canAnswer = live.addressCurrent && waiting?.conversationId == item.conversationId && waiting?.messageSequence == message.sequence
                        if message.sequence != decision.messages.first?.sequence {
                            Rectangle().fill(RegularStaffTheme.Web.tertiary.opacity(0.45)).frame(width: 24, height: 0.5)
                                .padding(.vertical, 2).accessibilityHidden(true)
                        }
                        ReviewMessageContent(message: message, conversationID: item.conversationId ?? "", owner: canAnswer ? item.owner : nil, pages: pages)
                            .accessibilityIdentifier("review.message.\(message.sequence)")
                            // A file that opens from a message names it, so its answers go with that message.
                            .modifier(ProseLinkNavigation(dock: .reviewMessage(itemID: part.id)))
                    }
                    if !live.addressCurrent {
                        Text("Historical conversation, read only").regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize).foregroundStyle(RegularStaffTheme.Web.tertiary)
                    }
                } else if decision.error == nil, decision.windowBound == nil { ScreenLoadingView(title: "messages") }
                if let error = decision.error {
                    Text(error).textSelection(.enabled).regularStaffScaledFont(size: 13).foregroundStyle(RegularStaffTheme.Web.error).cardError(error)
                    if !decision.loaded { Button("Try again") { Task { await decision.load(item: live, members: box.items, api: store.client) } }.regularStaffScaledFont(size: 13) }
                }
            }
        } dock: {
            ReviewMessageDock(item: item, isActive: isActive, decision: decision, actions: actions, onSkip: nil, onResolve: onResolve)
                .id(ObjectIdentifier(pages))
        }
        .environment(\.pageReply, .review(item, isActive, decision, actions, onResolve))
        .modifier(ProseLinkNavigation(dock: .reviewMessage(itemID: item.id)))
        .onChange(of: decision.movesDrafts) { _, moves in if !moves { decision.gather() } }
        .onChange(of: isActive && decision.loaded ? decision.messages.last?.sequence : nil, initial: true) { _, through in
            if let through, through > 0 { decision.present(through: through) }
        }
        .onChange(of: decision.messages.flatMap { message in (message.answeredPages ?? []).map { AnsweredPage.key(sequence: message.sequence, place: $0) } }, initial: true) { _, keys in
            pages.add(answered: keys)
        }
        .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL)), initial: true) { _, _ in
            pages.readSent(server: LocalStore.server(store.baseURL), conversationID: item.conversationId, store: .shared)
        }
        .onChange(of: isActive && decision.loaded && decision.error == nil ? decision.acceptedReplyThrough : nil, initial: true) { _, through in
            if let through {
                actions.finishReply(through: through, onResolve: onResolve) { decision.clearAcceptedDraft() }
            }
        }
    }
}

extension AppStore {
    /// The page refreshes each conversation once and keeps the saved text on screen.
    func reviewMessageFacts(_ item: ReviewItem) -> ReviewItem {
        var current = review?.items.first { $0.id == item.id } ?? item
        current.ownerReadThroughSequence = max(current.ownerReadThroughSequence, item.ownerReadThroughSequence)
        // The owner reference distinguishes a replaced or cleared conversation from missing data.
        if let owner = item.owner, let reference = currentConversationID(owner) {
            current.addressCurrent = reference == item.conversationId
        }
        return current
    }
}

extension ReviewMessageActions {
    func markReadWithFeedback(_ decision: ReviewMessageDecision, onResolve: @escaping Resolution) {
        Haptics.play(.press); Haptics.prepare(.success)
        let shown = decision.error
        markRead(decision, onResolve: onResolve) { saved in
            if saved { Haptics.play(.success) }
            else { Haptics.playError(shown: shown, now: decision.error) }
        }
    }
    func send(_ decision: ReviewMessageDecision, destinationIsCurrent: @escaping () -> Bool,
              onResolve: @escaping ReviewMessageActions.Resolution) {
        guard !finished else { return }
        decision.send(destinationIsCurrent: destinationIsCurrent) { through in
            self.finishReply(through: through, onResolve: onResolve) { decision.clearAcceptedDraft() }
        }
    }
    /// A reply is saved. `clearDraft` runs once the exit completes, so the composer keeps
    /// its geometry until then.
    func finishReply(through: Int, onResolve: ReviewMessageActions.Resolution, clearDraft: @escaping () -> Void) {
        guard !finished else { return }
        Haptics.play(.success)
        finish(onResolve: onResolve, coverage: .messages(through: through), afterExit: clearDraft)
    }
}

/// The message's dock: the `Reply…` composer with its inline send, then Skip and Mark read.
/// The card and an artifact opened from it each mount one on the card's shared
/// ReviewMessageDecision, so a reply typed in either is the same draft.
struct ReviewMessageDock: View {
    let item: ReviewItem
    let isActive: Bool
    let decision: ReviewMessageDecision
    let actions: ReviewMessageActions
    /// Off where the run on screen is one that no screen showed.
    var markReadAllowed = true
    let onSkip: (() -> Void)?
    let onResolve: ReviewMessageActions.Resolution
    @Environment(AppStore.self) private var store
    @Environment(\.reviewEnded) private var ended
    private var live: ReviewItem { store.reviewMessageFacts(item) }

    var body: some View {
        ReviewDock {
            if live.addressCurrent, let owner = item.owner {
                let server = LocalStore.server(store.baseURL)
                let back = decision.returnedWords
                let draft = decision.replyAnswers.including(decision.composer.draft), attachments = decision.composer.attachments
                if let unconfirmed = decision.unconfirmed {
                    UnconfirmedBubble(message: unconfirmed, run: act)
                        .disabled(decision.busy || actions.finished)
                        .transition(.opacity)
                }
                ConversationComposer(model: decision.composer, owner: owner, reviewDecision: decision, reviewReply: true, placeholder: "Reply…",
                                     sendReply: {
                                         actions.send(decision, destinationIsCurrent: {
                                             LocalStore.server(store.baseURL) == server && store.reviewMessageFacts(item).addressCurrent
                                         }, onResolve: onResolve)
                                     }, replySendError: decision.sendError,
                                     undelivered: back?.sign(draft: draft, attachments: attachments),
                                     triesAgain: back?.triesAgain(draft: draft, attachments: attachments) == true,
                                     actUndelivered: act, onCaptureChanged: { actions.capturing = $0; decision.pages.recording = $0 })
                    .disabled(!decision.loaded || decision.messages.isEmpty || decision.busy || actions.finished
                              || decision.accepted || ended != nil)
                    .opacity(ended == nil ? 1 : 0.5)
                ReviewDecisionRow(held: actions.capturing) {
                    skipButton
                    Button("Mark read") { actions.markReadWithFeedback(decision, onResolve: onResolve) }
                        .buttonStyle(ReviewButtonStyle()).accessibilityIdentifier("review.markRead")
                        .disabled(!markReadAllowed || decision.holdsDraft || decision.markReadThrough == 0 || decision.busy || actions.capturing || actions.finished)
                }
            } else {
                ReviewDecisionRow { skipButton }
            }
        }
        .onChange(of: live.addressCurrent, initial: true) { _, current in decision.updateAddressCurrent(current) }
        // A reply the server refuses after it was sent; a refused reply that loads with the
        // card stays silent.
        .onChange(of: decision.attempt?.state) { old, state in
            guard isActive, old != nil, old != .failed, state == .failed else { return }
            Haptics.play(.error)
        }
        .onChange(of: decision.sendError) { _, error in if isActive, error != nil { Haptics.play(.error) } }
        .onChange(of: decision.acceptedReplyThrough) { _, through in
            if isActive, let through { actions.finishReply(through: through, onResolve: onResolve) { decision.clearAcceptedDraft() } }
        }
    }

    private func act(_ action: Undelivered.Action) {
        switch action {
        case .dismiss: decision.dismissAttempt()
        case .sendAgain:
            Task {
                await decision.sendAgain { through in
                    actions.finishReply(through: through, onResolve: onResolve) { decision.clearAcceptedDraft() }
                }
            }
        default: break
        }
    }

    @ViewBuilder private var skipButton: some View {
        if let onSkip {
            Button("Skip") { Haptics.play(.tap); onSkip() }
                .buttonStyle(ReviewButtonStyle()).accessibilityIdentifier("review.skip")
                .disabled(actions.locks(decision))
        }
    }
}

private struct ReviewMessageContent: View {
    let message: ReviewUnreadMessage
    let conversationID: String
    let owner: ConversationOwner?
    let pages: ChatPages
    @Environment(AppStore.self) private var store
    var body: some View {
        let pieces = message.pieces
        PicturedMessage(source: .init(pieces: pieces.map { .init(piece: $0.piece, text: $0.text, fileName: $0.fileName, storedFileId: $0.storedFileId, caption: $0.caption, mediaType: $0.mediaType) },
                                      conversationID: conversationID, baseURL: store.baseURL),
                        textSize: .conversation, spacing: RegularStaffTheme.Space.md, bleed: 16,
                        livePages: .init(pages: pages, conversationID: conversationID, sequence: message.sequence, owner: owner)) { index in
            if let id = pieces[index].storedFileId { ReviewAttachment(conversationID: conversationID, id: id, piece: pieces[index]).id(id) }
        }
    }
}

private struct ReviewAttachment: View {
    let conversationID: String
    let id: String
    let piece: ReviewUnreadMessage.Piece
    @Environment(AppStore.self) private var store
    @State private var showing = false
    private var name: String { piece.fileName ?? "File" }

    var body: some View {
        Button { showing = true } label: {
            Text(name).accessibilityLabel("Open \(name)").systemCopyText(piece.fileName ?? id)
        }
        .fullScreenCover(isPresented: $showing) {
            ConversationMediaViewer(name: name, opening: .chat(name, image: false, video: false),
                                    page: FileOpening.sealedPage(try? store.client.conversationFileURL(conversationID, storedFileID: id), name: name)) { arriving in
                try await store.client.downloadConversationFile(conversationID, storedFileID: id, fileName: name, media: false, arriving: arriving)
            }
        }
    }
}
