import SwiftUI

/// Under an open page with a form that wants answers: it sends them to the agent.
struct AnswersBar: View {
    let scope: AnswersScope
    let page: String
    let owner: ConversationOwner
    /// A live page in a chat, which takes one answer and sends it with its own message.
    var chatPage: ChatPage? = nil
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var sending = false
    @State private var error: String?
    @State private var press = PressedWords()

    var body: some View {
        let answers = KeptAnswers.shared.summary(scope, page: page)
        let sent = chatPage.map { $0.answered != nil } ?? (answers.count > 0 && answers.sent == answers.text)
        VStack(alignment: .leading, spacing: 4) {
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .trailing, spacing: PanelsTheme.Space.sm)) : AnyLayout(HStackLayout(spacing: PanelsTheme.Space.md))
            layout {
                AnswersText(text: sent ? "Sent" : answers.count == 0 ? "No answers yet" : answers.shown)
                Button("Send answers") {
                    let words = KeptAnswers.shared.summary(scope, page: page).text
                    guard press.take(shown: answers.text, now: words) else { return }
                    Task { await send(words) }
                }
                    .buttonStyle(ReviewButtonStyle(primary: true) { press.press($0, words: answers.text) }).fixedSize()
                    .disabled(sending || sent || answers.count == 0)
                    .accessibilityIdentifier("artifact-send-answers")
            }
            if let error = chatPage?.error ?? error { Text(error).textSelection(.enabled).foregroundStyle(PanelsTheme.Web.error) }
        }
        .panelsScaledFont(size: 13)
        .padding(.horizontal, chatPage == nil ? 18 : 0).padding(.vertical, 8)
        .background(chatPage == nil ? PanelsTheme.Web.surface : .clear)
    }

    private func send(_ text: String) async {
        sending = true
        defer { sending = false }
        if let chatPage {
            Haptics.play(await chatPage.send(text) ? .success : .error)
            return
        }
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

/// The words that go to the agent. Long ones scroll.
struct AnswersText: View {
    let text: String
    @State private var height: CGFloat = 0
    @ScaledMetric(relativeTo: .footnote) private var limit: CGFloat = 98

    var body: some View {
        let room = min(limit, 160)
        VStack(alignment: .leading, spacing: 4) {
            ScrollView {
                Text(text).panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.Web.tertiary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicatorsFlash(onAppear: true)
            .scrollIndicatorsFlash(trigger: text)
            .frame(height: min(height, room))
            .accessibilityIdentifier("answers-text")
            if height > room {
                Text("Scroll to see all").panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).foregroundStyle(PanelsTheme.Web.tertiary)
            }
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
