import SwiftUI

struct ReviewChiefMessage: View {
    let isActive: Bool
    @Environment(AppStore.self) private var store
    @State private var message = ReviewChiefMessageModel()

    var body: some View {
        let back = message.returnedWords
        let draft = message.composer.draft, attachments = message.composer.attachments
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
            if let unconfirmed = message.unconfirmed {
                UnconfirmedBubble(message: unconfirmed, run: act).disabled(message.busy).transition(.opacity)
            }
            ConversationComposer(model: message.composer, owner: .chief, reviewReply: true,
                placeholder: "Message the Boss…", sendReply: {
                    let shown = message.error
                    Task { if await message.send() { Haptics.play(.success) } else { Haptics.playError(shown: shown, now: message.error) } }
                },
                replySendDisabled: message.sendBlocked,
                undelivered: back?.sign(draft: draft, attachments: attachments),
                triesAgain: back?.triesAgain(draft: draft, attachments: attachments) == true, actUndelivered: act)
                .disabled(message.busy)
            if let error = message.storageError ?? message.error {
                Text(error).textSelection(.enabled).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.error).cardError(error)
            }
            if message.storageError != nil {
                Button("Retry") { message.refreshAttempt() }
                    .frame(minHeight: 44)
            }
        }
        .accessibilityIdentifier("review.chief")
        .task(id: "\(store.baseURL)|\(isActive)") {
            guard isActive else { return }
            message.restore(api: store.client)
        }
        .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL))) { _, _ in
            guard isActive else { return }
            message.refreshAttempt()
        }
        // A refusal that is there as the page opens stays silent.
        .onChange(of: message.attempt?.refused) { old, refused in
            if isActive, old == false, refused == true { Haptics.play(.error) }
        }
    }

    private func act(_ action: Undelivered.Action) {
        switch action {
        case .dismiss: message.dismissAttempt()
        case .sendAgain: Task { await message.sendAgain() }
        default: break
        }
    }
}
