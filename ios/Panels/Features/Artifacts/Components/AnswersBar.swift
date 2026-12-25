import SwiftUI

/// Under an open page with a form that wants answers: it sends them to the agent.
struct AnswersBar: View {
    let scope: AnswersScope
    let page: String
    let owner: ConversationOwner
    @Environment(AppStore.self) private var store
    @State private var sending = false
    @State private var error: String?

    var body: some View {
        let answers = KeptAnswers.shared.summary(scope, page: page)
        let sent = answers.count > 0 && answers.sent == answers.text
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: PanelsTheme.Space.md) {
                Text(sent ? "Sent" : answers.count == 0 ? "No answers yet" : answers.count == 1 ? "1 answer" : "\(answers.count) answers")
                    .foregroundStyle(PanelsTheme.Web.tertiary).frame(maxWidth: .infinity, alignment: .leading)
                Button("Send answers") { Task { await send(answers.text) } }
                    .buttonStyle(ReviewButtonStyle(primary: true)).fixedSize()
                    .disabled(sending || sent || answers.count == 0)
                    .accessibilityIdentifier("artifact-send-answers")
            }
            if let error { Text(error).textSelection(.enabled).foregroundStyle(PanelsTheme.Web.error) }
        }
        .panelsScaledFont(size: 13)
        .padding(.horizontal, 18).padding(.vertical, 8)
        .background(PanelsTheme.Web.surface)
    }

    private func send(_ text: String) async {
        sending = true
        defer { sending = false }
        do {
            let conversation = try await store.conversationID(of: owner)
            let id = UUID().uuidString
            var message = ConversationSend(conversationId: conversation, content: [.init(text: text)],
                senderMessageId: id, sentAtUnixMilliseconds: Int64(Date().timeIntervalSince1970 * 1000))
            message.mode = "steer"
            try Outbox.shared.enqueue(PendingWork(id: id, created: .now, kind: .message, owner: owner, message: message), api: store.client)
            KeptAnswers.shared.sent(text, in: scope, page: page)
            error = nil
            Haptics.play(.success)
        } catch {
            self.error = ServerActionFailure.readMessage(error)
            Haptics.play(.error)
        }
    }
}

extension AppStore {
    func conversationID(of owner: ConversationOwner) async throws -> String? {
        switch owner {
        case .ticket(let id): return try await resources.read(TicketResources.detail(id)).detail.conversationId
        case .manager(let id): return try await resources.read(ManagerResources.detail(id)).manager.conversationId
        case .chief: return try await client.chiefConversation().conversationId
        }
    }
}
