import SwiftUI

/// An ask card: a worker's question, answered with Send answer, or a permission ask,
/// answered with one of its own options. The answer is saved in the outbox and the card
/// leaves at once. A key request shows the form Chat shows, which saves and declines
/// straight to the server. An ask answered elsewhere leaves when the queue drops it.
struct ReviewAskCard: View {
    let item: ReviewItem
    let isActive: Bool
    @Bindable var decision: ReviewAskDecision
    let refusal: String?
    let motion: ReviewCardMotion
    let onSkip: (CGFloat?) -> Void
    let onResolve: (_ afterExit: (() -> Void)?) -> Void
    @Environment(AppStore.self) private var store
    @State private var finished = false
    @Environment(\.openRoute) private var openRoute

    var body: some View {
        ReviewCardFrame(title: item.title, recap: item.recap, recapTarget: item.recapTarget, motion: motion, locked: finished || decision.preparing, onSkip: onSkip,
                        refresh: { await load() }) {
            if let request = item.keyRequest {
                ConversationCredentialCard(request: request, drafts: decision.credentialDrafts, readOnly: false,
                                           requester: "From \(InlineMarkdown.label(item.title))")
            } else if decision.foundNoAsk {
                // Large credential requests can exceed the Review queue's inline body limit.
                if let owner = item.owner, let id = item.conversationId {
                    Button("Open conversation") { openRoute(.conversation(owner: owner, id: id)) }
                        .buttonStyle(ReviewButtonStyle())
                }
            } else {
                AgentAskForm(decision: decision, refusal: refusal, review: true,
                             current: { !finished && isActive }, reload: load, resolved: finish)
                    .modifier(DecisionForegroundFade())
            }
        } dock: {
            ReviewDock {
                ReviewButtonRow {
                    Button("Skip") { Haptics.play(.tap); onSkip(nil) }
                        .buttonStyle(ReviewButtonStyle()).disabled(finished || decision.preparing).accessibilityIdentifier("review.skip")
                    if item.keyRequest == nil, decision.permission == nil, decision.userInput != nil {
                        Button("Send answer") {
                            decision.submitAnswer(api: store.client, current: { isActive && !finished }, resolved: finish)
                        }
                        .buttonStyle(ReviewButtonStyle(primary: true)).disabled(finished || !decision.available || !decision.complete)
                        .accessibilityIdentifier("review.ask.send")
                    }
                }
            }
        }
        .modifier(ProseLinkNavigation(dock: .conversation(item.owner ?? .chief)))
        .task(id: "\(isActive):\(store.connectionSession):\(item.pendingAsk?.askIdentity ?? "")") {
            if isActive { await load() }
        }
        .onDisappear { decision.credentialDrafts.clearSecrets() }
    }

    private func load() async {
        await decision.load(item: item, api: store.client, viewFreshAt: store.viewFreshAt)
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        Haptics.play(.success)
        onResolve(nil)
    }
}

/// Send answer, from either screen. The decision itself also runs in the host tests, which have no haptics.
extension ReviewAskDecision {
    func submitAnswer(api: APIClient, current: @escaping () -> Bool, resolved: @escaping () -> Void) {
        Task {
            let shown = error
            if await sendAnswer(api: api, current: current) { resolved() }
            else { Haptics.playError(shown: shown, now: error) }
        }
    }
}

/// The same offered choices and question editors appear in Review and in the chat.
struct AgentAskForm: View {
    @Bindable var decision: ReviewAskDecision
    var refusal: String? = nil
    var review = false
    var textLimit: CGFloat = 180
    /// The chat box records, or turns speech into text.
    var recording = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var textHeight: CGFloat = 48
    @State private var recordingQuestions: Set<String> = []
    @State private var declining: ReviewAskState.UserInput?
    @ScaledMetric(relativeTo: .body) private var codeSize = PanelsTheme.Item.codeSize
    let current: () -> Bool
    let reload: () async -> Void
    let resolved: () -> Void
    var optionsMeasured: ((CGFloat) -> Void)?
    @Environment(AppStore.self) private var store

    private var from: String {
        switch decision.owner {
        case .ticket: "the Worker"
        case .manager: "the Manager"
        default: RoleName.boss
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: review ? 12 : 4) {
            if decision.state?.waiting == true {
                if review {
                    HStack(spacing: 6) {
                        Text(decision.permission == nil ? UserAttentionLabel.answer : UserAttentionLabel.permission)
                            .fontWeight(.semibold).foregroundStyle(PanelsTheme.Web.secondary)
                        Text("· From \(from)").foregroundStyle(PanelsTheme.Web.tertiary)
                    }.panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize, weight: .medium)
                }

                if decision.deliveryUncertain {
                    Text("Delivery is uncertain. Retry checks the receipt before sending the same \(decision.savedDecline ? "decline" : "answer").")
                    Button(decision.retryTitle) {
                        guard current() else { return }
                        Task { await decision.retry(api: store.client) }
                    }.buttonStyle(ReviewButtonStyle())
                } else if !review && decision.saved {
                    Image(systemName: "checkmark.circle.fill").accessibilityHidden(true)
                } else if let permission = decision.permission {
                    permissionView(permission)
                } else if let input = decision.userInput {
                    if review {
                        ForEach(input.questions, id: \.questionId) { question in questionView(question) }
                        if decision.canDecline { declineButton(input) }
                    } else if input.questions.indices.contains(decision.chatQuestionIndex) {
                        if input.questions.count > 1 {
                            Picker("Question", selection: $decision.chatQuestionIndex) {
                                ForEach(input.questions.indices, id: \.self) { number in
                                    let ready = decision.isAnswered(input.questions[number])
                                    Text("\(number + 1) · \(ready ? "Answered" : "Needs answer")").tag(number)
                                }
                            }.pickerStyle(.segmented)
                        }
                        let question = input.questions[decision.chatQuestionIndex]
                        requestText { questionView(question) }.id(question.questionId)
                        filesNote(question)
                        // A listed choice can complete the answer without a draft in the box.
                        if decision.canDecline || !question.takesWords {
                            ReviewButtonRow {
                                if decision.canDecline { declineButton(input) }
                                if !question.takesWords {
                                    Button("Send answer", action: sendAnswer)
                                        .buttonStyle(ReviewButtonStyle(primary: true))
                                        .disabled(!decision.complete)
                                        .accessibilityIdentifier("chat.ask.send")
                                }
                            }
                        }
                    }
                }
            } else if decision.error == nil {
                // While the connection is down the banner gives the reason, and the request reads again on return.
                if decision.readLost, store.followsChanges {
                    Text("This request did not load.").foregroundStyle(PanelsTheme.Web.secondary)
                    Button("Try again") { Task { await reload() } }.frame(minHeight: 44)
                } else { ProgressView("Loading request") }
            }
            if let note = decision.feedback ?? (decision.deliveryUncertain ? nil : refusal) {
                InlineProse(note).textSelection(.enabled).panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize)
                    .foregroundStyle(decision.saved ? PanelsTheme.Web.secondary : PanelsTheme.Web.error)
                    .cardError(note)
                if !decision.loaded {
                    Button("Try again") { Task { await reload() } }.frame(minHeight: 44)
                }
            }
        }
        .disabled(decision.loaded && ((!decision.available && !decision.deliveryUncertain) || !current()))
        .padding(.horizontal, 16)
        .padding(.vertical, review ? 16 : 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .panelsCard(PanelsTheme.Web.cardFill, radius: PanelsTheme.Web.cardRadius)
        .padding(.horizontal, review ? 0 : ConversationLayout.cardInset)
        .padding(.bottom, review ? 0 : 6)
        .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL))) { _, _ in
            decision.refreshOperation()
        }
        .onChange(of: decision.userInput) { _, _ in declining = nil }
        .onChange(of: decision.available) { _, available in if !available { declining = nil } }
    }

    private func declineButton(_ input: ReviewAskState.UserInput) -> some View {
        Button("Decline") {
            guard decision.declineLosesAnswer else { decline(input); return }
            Haptics.play(.tap)
            declining = input
        }
        .buttonStyle(ReviewButtonStyle())
        .disabled(!decision.declineReady || recording || !recordingQuestions.isEmpty)
        .accessibilityIdentifier(review ? "review.ask.decline" : "chat.ask.decline")
        .alert("Decline this question?", isPresented: Binding(get: { declining == input }, set: { if !$0 { declining = nil } })) {
            Button("Decline", role: .destructive) { decline(input) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The staff member goes on without your answer. What you entered is deleted.")
        }
    }

    private func decline(_ input: ReviewAskState.UserInput) {
        guard current() else { return }
        let shown = decision.error
        if decision.decline(input, api: store.client) { resolved() }
        else { Haptics.playError(shown: shown, now: decision.error) }
    }

    @ViewBuilder private func filesNote(_ question: ReviewAskState.Question) -> some View {
        if decision.filesRefused(for: question) {
            Text("This question takes words only. Remove the attached files to answer it.")
                .panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).foregroundStyle(PanelsTheme.Web.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("ask.files.refused")
        }
    }

    @ViewBuilder private func requestText<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        if review { content() }
        else {
            ScrollView {
                VStack(alignment: .leading, spacing: 4, content: content)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { textHeight = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: min(textHeight, textLimit))
            .clipped()
        }
    }

    @ViewBuilder private func options<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        if review { content() }
        else {
            let size: GridItem.Size = typeSize.isAccessibilitySize ? .flexible() : .adaptive(minimum: 96)
            LazyVGrid(columns: [GridItem(size)], spacing: 4, content: content)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { optionsMeasured?($0) }
        }
    }

    @ViewBuilder private func permissionView(_ permission: ReviewAskState.Permission) -> some View {
        requestText {
            InlineProse(permission.title).textSelection(.enabled).panelsScaledFont(size: PanelsTheme.TypeScale.readingSize, weight: .medium).foregroundStyle(PanelsTheme.Web.strong)
                .fixedSize(horizontal: false, vertical: true)
            if let detail = permission.detail, !detail.isEmpty {
                Text(detail).font(.system(size: codeSize, design: .monospaced)).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                    .background(PanelsTheme.Web.code, in: RoundedRectangle(cornerRadius: 8))
                    .accessibilityIdentifier("review.ask.detail")
            }
        }
        if permission.options.isEmpty {
            Text("No answers are available. Stop the turn to cancel this request.")
                .foregroundStyle(PanelsTheme.Web.secondary)
            if review, let owner = decision.owner, let id = decision.conversationID {
                Button("Open conversation") { openRoute(.conversation(owner: owner, id: id)) }
                    .buttonStyle(ReviewButtonStyle())
            }
        }
        options {
            ForEach(permission.orderedOptions, id: \.optionId) { option in
                Button {
                    guard current() else { return }
                    let shown = decision.error
                    if decision.answerPermission(option, askID: permission.askId, api: store.client) { resolved() }
                    else { Haptics.playError(shown: shown, now: decision.error) }
                } label: {
                    Text(InlineMarkdown.label(option.label)).lineLimit(nil).fixedSize(horizontal: false, vertical: true)
                }
                .buttonStyle(ReviewButtonStyle(primary: option.optionKind == "allow_once"))
                .accessibilityIdentifier(option.optionKind == "allow_once" ? "review.ask.approve" : "review.ask.option.\(option.optionId)")
            }
        }
    }

    @Environment(\.openRoute) private var openRoute

    @ViewBuilder private func questionView(_ question: ReviewAskState.Question) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                if let header = question.header, !header.isEmpty {
                    InlineProse(header).textSelection(.enabled).panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).foregroundStyle(PanelsTheme.Web.tertiary)
                }
                InlineProse(question.question).textSelection(.enabled).panelsScaledFont(size: PanelsTheme.TypeScale.readingSize, weight: .medium).foregroundStyle(PanelsTheme.Web.strong)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 4)
            }
            VStack(spacing: 8) {
                ForEach(question.options, id: \.label) { option in
                    let chosen = (decision.selected[question.questionId] ?? []).contains(option.label)
                    Button { Haptics.play(.selection); decision.toggle(option.label, in: question) } label: {
                        HStack(alignment: .top, spacing: 10) {
                            Image(systemName: question.multiSelect ? (chosen ? "checkmark.square.fill" : "square") : (chosen ? "largecircle.fill.circle" : "circle"))
                                .foregroundStyle(chosen ? PanelsTheme.accent : PanelsTheme.Web.tertiary)
                                .padding(.top, 1)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(InlineMarkdown.label(option.label)).font(ConversationTypography.body.weight(.semibold)).foregroundStyle(PanelsTheme.Web.strong)
                                if let description = option.description, !description.isEmpty {
                                    Text(InlineMarkdown.label(description)).panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).foregroundStyle(PanelsTheme.Web.secondary)
                                }
                            }
                            Spacer(minLength: 0)
                        }
                        .multilineTextAlignment(.leading)
                        .padding(.horizontal, 13).padding(.vertical, 11)
                        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                        .background(chosen ? PanelsTheme.chosenAnswer : PanelsTheme.Web.answer, in: RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(chosen ? PanelsTheme.chosenAnswerEdge : Color.clear, lineWidth: 1))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(chosen ? .isSelected : [])
                    .accessibilityIdentifier("review.ask.option.\(option.label)")
                    .systemCopyText([option.label, option.description].compactMap { $0 }.map(InlineMarkdown.label).joined(separator: "\n"))
                }
            }
            if review, let editor = decision.editors[question.questionId], let owner = decision.owner {
                ConversationComposer(model: editor, owner: owner, reviewReply: true,
                                     placeholder: question.options.isEmpty ? "Type your answer…" : "Or answer in your own words…",
                                     sendReply: sendAnswer, replySendDisabled: !decision.complete,
                                     onCaptureChanged: { capturing in
                                         if capturing { recordingQuestions.insert(question.questionId) }
                                         else { recordingQuestions.remove(question.questionId) }
                                     }, answeringQuestion: true)
                    .onDisappear { recordingQuestions.remove(question.questionId) }
                    .onChange(of: editor.draft) { _, _ in decision.wordsChanged(in: question) }
                    .onChange(of: editor.attachments) { _, _ in decision.wordsChanged(in: question) }
                filesNote(question)
            } else if review {
                Text(question.multiSelect ? "Choose one or more listed answers." : "Choose one listed answer.")
                    .panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).foregroundStyle(PanelsTheme.Web.secondary)
            }
        }
    }

    private func sendAnswer() {
        decision.submitAnswer(api: store.client, current: current, resolved: resolved)
    }
}
