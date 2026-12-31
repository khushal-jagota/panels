import SwiftUI

extension EnvironmentValues {
    @Entry var pageReply: PageReply? = nil
}

/// An expanded page shares the draft and destination of the message under it.
enum PageReply: View {
    case chat(ConversationModel)
    case review(ReviewItem, Bool, ReviewMessageDecision, ReviewMessageActions, ReviewMessageActions.Resolution)

    var body: some View {
        switch self {
        case .chat(let model):
            if let owner = model.composer.persistenceOwner {
                ConversationComposer(model: model.composer, owner: owner, chatTurn: model)
            }
        case .review(let item, let active, let decision, let actions, let resolve):
            ReviewMessageDock(item: item, isActive: active, decision: decision, actions: actions, onSkip: nil, onResolve: resolve)
                .environment(\.inReviewCard, false)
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
                    Text(answer.name).foregroundStyle(RegularStaffTheme.Web.tertiary).font(.system(size: side * 0.16))
                    Text(PageAnswers.oneLine(answer.words)).font(.system(size: side * 0.19))
                        .lineLimit(answer.words.contains(" ") ? 2 : 1).minimumScaleFactor(0.75)
                } else {
                    let lines = answers.prefix(answers.count > 5 ? 4 : 5)
                    ForEach(lines.indices, id: \.self) { index in
                        let answer = lines[index]
                        Text("\(Text(answer.name).foregroundStyle(RegularStaffTheme.Web.tertiary)) \(PageAnswers.oneLine(answer.words))")
                    }
                    if lines.count < answers.count {
                        Text("\(answers.count - lines.count) more").foregroundStyle(RegularStaffTheme.Web.tertiary)
                    }
                }
            }
            .font(.system(size: side * 0.135)).foregroundStyle(RegularStaffTheme.Web.text)
            .lineLimit(1).multilineTextAlignment(.leading)
            .padding(.horizontal, side * 0.08)
            .frame(width: side, height: side, alignment: .leading)
            .background(RegularStaffTheme.Web.surface2, in: RoundedRectangle(cornerRadius: 10))
            .overlay { RoundedRectangle(cornerRadius: 10).stroke(RegularStaffTheme.border) }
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
                        if sections.isEmpty { Text("No answers now.").foregroundStyle(RegularStaffTheme.Web.text) }
                        ForEach(sections.indices, id: \.self) { index in
                            section(sections[index], width: room.size.width - 36)
                        }
                    }
                    .padding(18).frame(maxWidth: .infinity, alignment: .leading)
                    .background(RegularStaffTheme.Web.surface2, in: RoundedRectangle(cornerRadius: 14))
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
                        Rectangle().fill(RegularStaffTheme.Web.border).frame(height: 1).gridCellUnsizedAxes(.horizontal)
                    }
                    let name = Text(answer.name).foregroundStyle(RegularStaffTheme.Web.tertiary)
                    let words = Text(answer.words).fontWeight(.medium)
                        .lineLimit(nil).fixedSize(horizontal: false, vertical: true)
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
            .font(.subheadline).lineLimit(nil)
        }
        .foregroundStyle(RegularStaffTheme.Web.strong)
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
