import SwiftUI

/// Under an open page with a form that wants answers: it sends them to the agent.
struct AnswersBar: View {
    let scope: AnswersScope
    let page: String
    let owner: ConversationOwner
    /// A live page in a chat, which takes one answer and sends it with its own message.
    var chatPage: ChatPage? = nil
    @Environment(AppStore.self) private var store
    @Environment(ReviewSession.self) private var session: ReviewSession?
    @Environment(\.artifactDock) private var dock
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var sending = false
    @State private var error: String?
    @State private var press = PressedWords()

    var body: some View {
        let current = { KeptAnswers.shared.summary(scope, page: page) }
        let answers = current()
        let sent = chatPage.map { $0.answered != nil } ?? (answers.count > 0 && answers.sent == answers.text)
        VStack(alignment: .leading, spacing: 4) {
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .trailing, spacing: PanelsTheme.Space.sm)) : AnyLayout(HStackLayout(alignment: .bottom, spacing: PanelsTheme.Space.md))
            layout {
                if sent {
                    Label("Sent", systemImage: "checkmark")
                } else if answers.count > 0 {
                    AnswersTile(current: current)
                    Button("Send answers") {
                        let words = current().text
                        guard !words.isEmpty, press.take(shown: answers.text, now: words) else { return }
                        Task { await send(words) }
                    }
                        .buttonStyle(ReviewButtonStyle(primary: true) { press.press($0, words: answers.text) }).fixedSize()
                        .disabled(sending)
                        .accessibilityIdentifier("artifact-send-answers")
                }
            }
            if let error = chatPage?.error ?? error { Text(error).textSelection(.enabled).foregroundStyle(PanelsTheme.Web.error) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .panelsScaledFont(size: 13)
        .padding(.horizontal, chatPage == nil ? 18 : 0).padding(.vertical, 8)
        .background(chatPage == nil ? PanelsTheme.Web.surface : .clear)
    }

    private func send(_ text: String) async {
        sending = true
        defer { sending = false }
        guard scope.server == LocalStore.server(store.baseURL),
              KeptAnswers.shared.summary(scope, page: page).text == text else { return }
        var reviewID = scope.reviewMessageID
        if case .reviewMessage(let id) = dock, chatPage != nil { reviewID = id }
        do {
            let conversation: String?
            if let chatPage { conversation = chatPage.link.file.conversation }
            else { conversation = try await store.conversationID(of: owner) }
            var finished: Int?
            if let reviewID {
                guard let item = session?.waitingCard(reviewID), item.addressCurrent, item.owner == owner,
                      item.conversationId == conversation, let sequence = item.messageSequence else { return }
                if let chatPage, chatPage.link.sequence != sequence { return }
                finished = sequence
            }
            if let chatPage {
                Haptics.play(await chatPage.send(text, to: owner, api: store.client, finished: finished) ? .success : .error)
                return
            }
            let id = UUID().uuidString
            var message = ConversationSend(conversationId: conversation, content: [.init(text: text)],
                senderMessageId: id, sentAtUnixMilliseconds: Int64(Date().timeIntervalSince1970 * 1000))
            message.mode = "steer"
            if finished != nil { message.ownerReadThroughSequence = 0 }
            try Outbox.shared.enqueue(PendingWork(id: id, created: .now, kind: .message, owner: owner, message: message, finishedSequence: finished), api: store.client)
            KeptAnswers.shared.sent(text, in: scope, page: page)
            error = nil
            Haptics.play(.success)
        } catch {
            self.error = ServerActionFailure.readMessage(error)
            Haptics.play(.error)
        }
    }
}

/// Both views use only the fields the app will send.
struct AnswersTile: View {
    let current: () -> KeptAnswers.Summary?
    @ScaledMetric(relativeTo: .body) private var side = ConversationAttachmentTile.thumbnailSide
    @Environment(\.colorScheme) private var scheme
    @State private var open = false

    var body: some View {
        let answers = current()?.sections.flatMap(\.answers) ?? []
        Button { open = true } label: {
            VStack(alignment: .leading, spacing: 0) {
                if answers.count == 1, let answer = answers.first {
                    Text(answer.name).foregroundStyle(PanelsTheme.Web.tertiary).font(.system(size: side * 0.16))
                    Text(PageAnswers.oneLine(answer.words)).font(.system(size: side * 0.19)).lineLimit(2)
                } else {
                    let lines = answers.prefix(answers.count > 5 ? 4 : 5)
                    ForEach(lines.indices, id: \.self) { index in
                        let answer = lines[index]
                        Text("\(Text(answer.name).foregroundStyle(PanelsTheme.Web.tertiary)) \(PageAnswers.oneLine(answer.words))")
                    }
                    if lines.count < answers.count {
                        Text("\(answers.count - lines.count) more").foregroundStyle(PanelsTheme.Web.tertiary)
                    }
                }
            }
            .font(.system(size: side * 0.135)).foregroundStyle(PanelsTheme.Web.text)
            .lineLimit(1).multilineTextAlignment(.leading)
            .padding(.horizontal, side * 0.08)
            .frame(width: side, height: side, alignment: .leading)
            .background(PanelsTheme.Web.surface2, in: RoundedRectangle(cornerRadius: 10))
            .overlay { RoundedRectangle(cornerRadius: 10).stroke(PanelsTheme.border) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Your answers")
        .accessibilityValue(answers.count == 1 ? "1 answer" : "\(answers.count) answers")
        .accessibilityIdentifier("answers-tile")
        .fullScreenCover(isPresented: $open) {
            AnswersView(current: current).environment(\.colorScheme, scheme).preferredColorScheme(.dark)
        }
    }
}

private struct AnswersView: View {
    let current: () -> KeptAnswers.Summary?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let sections = current()?.sections ?? []
        VStack(spacing: 8) {
            HStack {
                Text("Your answers").font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                Button { dismiss() } label: {
                    Image(systemName: "xmark").frame(width: 40, height: 40).background(.white.opacity(0.1), in: Circle())
                }
                .accessibilityLabel("Close")
            }
            .foregroundStyle(.white)
            GeometryReader { room in
                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        if sections.isEmpty { Text("No answers now.").foregroundStyle(PanelsTheme.Web.text) }
                        ForEach(sections.indices, id: \.self) { index in
                            section(sections[index], width: room.size.width - 36)
                        }
                    }
                    .padding(18).frame(maxWidth: .infinity, alignment: .leading)
                    .background(PanelsTheme.Web.surface2, in: RoundedRectangle(cornerRadius: 14))
                    .frame(minHeight: room.size.height)
                }
                .scrollBounceBehavior(.basedOnSize)
            }
        }
        .padding(.horizontal, 16).padding(.bottom, 12)
        .background(Color(white: 0.043).ignoresSafeArea())
        .accessibilityAction(.escape) { dismiss() }
    }

    private func section(_ section: PageAnswers.Section, width: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if !section.title.isEmpty {
                Text(section.title).font(.body.weight(.medium)).accessibilityAddTraits(.isHeader)
            }
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 16, verticalSpacing: 10) {
                ForEach(section.answers.indices, id: \.self) { index in
                    let answer = section.answers[index]
                    if index > 0 {
                        Rectangle().fill(PanelsTheme.Web.border).frame(height: 1).gridCellUnsizedAxes(.horizontal)
                    }
                    let name = Text(answer.name).foregroundStyle(PanelsTheme.Web.tertiary)
                    let words = Text(answer.words).fontWeight(.medium)
                    if typeSize.isAccessibilitySize {
                        VStack(alignment: .leading, spacing: 4) { name; words }
                    } else {
                        GridRow {
                            name.frame(maxWidth: width * 0.4, alignment: .leading).fixedSize(horizontal: true, vertical: false)
                            words.frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
            }
            .font(.subheadline)
        }
        .foregroundStyle(PanelsTheme.Web.strong)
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
