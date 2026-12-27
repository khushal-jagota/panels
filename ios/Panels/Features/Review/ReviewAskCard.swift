import SwiftUI

/// A key request saves and declines straight to the server.
struct ReviewAskCard: View {
    let item: ReviewItem
    let isActive: Bool
    @Bindable var decision: ReviewAskDecision
    let onResolve: (_ afterExit: (() -> Void)?) -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.reviewEnded) private var ended
    @State private var finished = false
    @Environment(\.openRoute) private var openRoute

    var body: some View {
        ReviewCardFrame {
            if let request = item.keyRequest {
                ConversationCredentialCard(request: request, drafts: decision.credentialDrafts, readOnly: false,
                                           requester: item.ownerKind == "chief" ? nil : "From \(InlineMarkdown.label(item.title))")
                    .disabled(ended != nil)
            } else if item.unknownCard != nil || decision.foundNoAsk {
                if let words = item.unknownCard?.words {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(words.title).panelsScaledFont(size: PanelsTheme.TypeScale.readingSize, weight: .medium).foregroundStyle(PanelsTheme.Web.strong)
                        if let line = words.line { Text(line).font(ConversationTypography.body).foregroundStyle(PanelsTheme.Web.secondary) }
                        Text(ConnectionCard.elsewhere).panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).foregroundStyle(PanelsTheme.Web.tertiary)
                    }.fixedSize(horizontal: false, vertical: true)
                }
                // Large credential requests can exceed the Review queue's inline body limit.
                if let owner = item.owner, let id = item.conversationId {
                    Button("Open conversation") { openRoute(.conversation(owner: owner, id: id)) }
                        .buttonStyle(ReviewButtonStyle())
                }
            } else {
                AgentAskForm(decision: decision, review: true, alsoWaiting: item.alsoWaiting,
                             current: { !finished && isActive && ended == nil }, reload: load, resolved: finish)
                    .modifier(DecisionForegroundFade())
            }
        } dock: {
            ReviewDock {
                ReviewDecisionRow {
                    if item.keyRequest == nil, decision.unconfirmed {
                        Button("Send again") { Haptics.play(.tap); Task { await decision.sendAgain(api: store.client) } }
                            .buttonStyle(ReviewButtonStyle(primary: true)).disabled(finished)
                            .accessibilityIdentifier("review.ask.sendAgain")
                    } else if item.keyRequest == nil, decision.permission == nil, decision.userInput != nil {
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
        guard ended == nil || !decision.loaded else { return }
        await decision.load(item: item, api: store.client, viewFreshAt: store.viewFreshAt)
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        Haptics.play(.success)
        onResolve(nil)
    }
}

/// The decision itself also runs in the host tests, which have no haptics.
extension ReviewAskDecision {
    func submitAnswer(api: APIClient, current: @escaping () -> Bool, resolved: @escaping () -> Void) {
        Task {
            let shown = error
            if await sendAnswer(api: api, current: current) { resolved() }
            else { Haptics.playError(shown: shown, now: error) }
        }
    }
}

struct AgentAskForm: View {
    @Bindable var decision: ReviewAskDecision
    var review = false
    var alsoWaiting: [String] = []
    var textLimit: CGFloat = 180
    var recording = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var textHeight: CGFloat = 48
    @State private var recordingQuestions: Set<String> = []
    @State private var declining: ReviewAskState.UserInput?
    /// The choice whose sign shows its menu.
    @State private var openSign: String?
    @ScaledMetric(relativeTo: .body) private var codeSize = PanelsTheme.Item.codeSize
    let current: () -> Bool
    let reload: () async -> Void
    let resolved: () -> Void
    var optionsMeasured: ((CGFloat) -> Void)?
    @Environment(AppStore.self) private var store

    private var from: String {
        switch decision.owner {
        case .ticket: "the task"
        case .manager: "the Manager"
        default: RoleName.boss
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: review ? 12 : 4) {
            if decision.state?.waiting == true {
                if review {
                    let line = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 6))
                    line {
                        Text(decision.permission == nil ? UserAttentionLabel.answer : decision.permission?.connection?.card?.type == "sign_in" ? decision.permission!.title : UserAttentionLabel.permission)
                            .fontWeight(.semibold).foregroundStyle(PanelsTheme.Web.secondary)
                        if decision.owner != .chief { Text("From \(from)").foregroundStyle(PanelsTheme.Web.tertiary) }
                    }.panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize, weight: .medium)
                }

                if !review, decision.saved || decision.unconfirmed, let answer = decision.foldedAnswer(banner: store.serverConnection.banner) {
                    folded(answer)
                } else if let permission = decision.permission {
                    if let card = permission.connection?.card { connectionView(permission, card) } else { permissionView(permission) }
                } else if let input = decision.userInput {
                    if review {
                        ForEach(input.questions, id: \.questionId) { question in questionView(question) }
                        if decision.canDecline { declineButton(input) }
                    } else if input.questions.indices.contains(decision.chatQuestionIndex) {
                        if input.questions.count > 1 {
                            Picker("Question", selection: $decision.chatQuestionIndex) {
                                ForEach(input.questions.indices, id: \.self) { number in
                                    let ready = decision.isAnswered(input.questions[number])
                                    Text("\(number + 1) \(ready ? "Answered" : "Needs answer")").tag(number)
                                }
                            }.pickerStyle(.segmented)
                        }
                        let question = input.questions[decision.chatQuestionIndex]
                        requestText { questionView(question) }.id(question.questionId)
                        filesNote(question)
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
            if let note = decision.error {
                InlineProse(note).textSelection(.enabled).panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize)
                    .foregroundStyle(PanelsTheme.Web.error)
                    .cardError(note)
                if !decision.loaded {
                    Button("Try again") { Task { await reload() } }.frame(minHeight: 44)
                }
            }
        }
        .disabled(decision.loaded && ((!decision.available && !decision.unconfirmed) || !current()))
        .padding(.horizontal, review ? 0 : 16)
        .padding(.vertical, review ? 0 : 8)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        // The question fades while its card folds. Without this it draws over the Working line.
        .clipShape(RoundedRectangle(cornerRadius: review ? 0 : PanelsTheme.Web.cardRadius, style: .continuous))
        .background { if !review { Color.clear.panelsCard(PanelsTheme.Web.cardFill, radius: PanelsTheme.Web.cardRadius) } }
        .padding(.horizontal, review ? 0 : ConversationLayout.cardInset)
        .padding(.bottom, review ? 0 : 6)
        .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL))) { _, _ in
            decision.refreshOperation()
        }
        .animation(reduceMotion ? nil : PanelsTiming.move.animation, value: decision.saved)
        .animation(reduceMotion ? nil : PanelsTiming.move.animation, value: decision.undelivered)
        // A refusal that is there as the question opens stays silent.
        .onChange(of: decision.operation?.refused) { old, refused in
            if current(), old == false, refused == true { Haptics.play(.error) }
        }
        .onChange(of: decision.userInput) { _, _ in declining = nil }
        .onChange(of: decision.available) { _, available in if !available { declining = nil } }
    }

    /// The answered question in one line: "Rye. Answered.".
    private func folded(_ answer: String) -> some View {
        HStack(spacing: 8) {
            Text(answer).font(ConversationTypography.body).foregroundStyle(PanelsTheme.Web.strong).lineLimit(2)
                .frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
                .accessibilityIdentifier("ask.answered")
            if decision.unconfirmed { sign("folded") }
        }
    }
    @ViewBuilder private func sign(_ id: String) -> some View {
        if let undelivered = decision.undelivered {
            UndeliveredSign(undelivered: undelivered, open: Binding(get: { openSign == id }, set: { openSign = $0 ? id : nil }), run: act)
                .transition(reduceMotion ? .identity : .opacity.combined(with: .scale(scale: 0.6)))
        }
    }
    private func act(_ action: Undelivered.Action) {
        switch action {
        case .sendAgain: if current() { Task { await decision.sendAgain(api: store.client) } }
        case .copyError: UIPasteboard.general.string = decision.undelivered?.error; Haptics.play(.success)
        default: break
        }
    }

    private func declineButton(_ input: ReviewAskState.UserInput) -> some View {
        Button("Decline") {
            guard decision.declineLosesAnswer else { decline(input); return }
            Haptics.play(.tap)
            declining = input
        }
        .buttonStyle(ReviewButtonStyle())
        .disabled(!decision.declineReady || recording || !recordingQuestions.isEmpty)
        .overlay(alignment: .trailing) { if decision.savedAnswer?.isDecline == true { sign("decline").padding(.trailing, 7) } }
        .accessibilityIdentifier(review ? "review.ask.decline" : "chat.ask.decline")
        .alert("Decline this question?", isPresented: Binding(get: { declining == input }, set: { if !$0 { declining = nil } })) {
            Button("Decline", role: .destructive) { decline(input) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Work goes on without your answer. What you entered is deleted.")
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

    @ViewBuilder private func requestText<Content: View>(whole: Bool = false, @ViewBuilder content: () -> Content) -> some View {
        if review || whole { content() }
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
            if let note = CommandNote.of(permission.detail) {
                (Text("Regular Staff: ").fontWeight(.semibold) + Text(note))
                    .panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).foregroundStyle(PanelsTheme.Web.strong)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let detail = permission.detail, !detail.isEmpty { codeBox(detail) }
        }
        if permission.options.isEmpty {
            Text("No answers are available. Stop the turn to cancel this request.")
                .foregroundStyle(PanelsTheme.Web.secondary)
            if review, let owner = decision.owner, let id = decision.conversationID {
                Button("Open conversation") { openRoute(.conversation(owner: owner, id: id)) }
                    .buttonStyle(ReviewButtonStyle())
            }
        }
        options { answers(permission) }
    }

    private func answers(_ permission: ReviewAskState.Permission) -> some View {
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
                .disabled(decision.unconfirmed)
                .overlay(alignment: .trailing) { if decision.hasSign(option) { sign(option.optionId).padding(.trailing, 7) } }
            }
    }

    private func codeBox(_ text: String) -> some View {
        Text(text).font(.system(size: codeSize, design: .monospaced)).textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(PanelsTheme.Web.code, in: RoundedRectangle(cornerRadius: 8))
            .accessibilityIdentifier("review.ask.detail")
    }

    // MARK: An ask of a connection

    @State private var showsData = false
    @State private var connecting: ConnectRequest?
    /// The home drops the request while the sheet still shows the end of the sign-in.
    @State private var connected = false

    @ViewBuilder private func connectionView(_ permission: ReviewAskState.Permission, _ card: ConnectionCard) -> some View {
        if card.type == "sign_in" {
            HStack(spacing: 10) {
                ConnectionIcon(service: card.service, name: card.serviceName)
                Text(card.serviceName).font(ConversationTypography.body.weight(.semibold)).foregroundStyle(PanelsTheme.Web.strong)
            }
            if let account = card.accountName {
                Text(account).panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).foregroundStyle(PanelsTheme.Web.tertiary)
            }
            if let reason = card.reason, !reason.isEmpty { InlineProse(reason).font(ConversationTypography.body).foregroundStyle(PanelsTheme.Web.secondary) }
            if !alsoWaiting.isEmpty {
                Text(alsoWaiting.formatted(.list(type: .and)) + (alsoWaiting.count == 1 ? " also waits for this." : " also wait for this."))
                    .panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).foregroundStyle(PanelsTheme.Web.tertiary)
            }
            ReviewButtonRow {
                answers(permission)
                Button("Connect") { Haptics.play(.tap); connecting = store.connectRequest(card) }
                    .buttonStyle(ReviewButtonStyle(primary: true)).accessibilityIdentifier("review.ask.connect")
            }
            .sheet(item: $connecting, onDismiss: { if connected { resolved() } }) {
                // The card behind the sheet takes no answer any more, but the sheet still does.
                ConnectSheet($0, store: store, onConnected: { connected = true }).environment(\.isEnabled, true)
            }
        } else {
            // The card itself scrolls at these sizes. A second scroll in it would hide who gets the request.
            requestText(whole: typeSize.isAccessibilitySize) {
                Text(permission.title).panelsScaledFont(size: PanelsTheme.TypeScale.readingSize, weight: .medium).foregroundStyle(PanelsTheme.Web.strong)
                    .fixedSize(horizontal: false, vertical: true)
                if let line = permission.detail {
                    Text(line).panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).foregroundStyle(PanelsTheme.Web.tertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if card.type == "action" { connectionData(card, permission.connection?.words) }
                if let text = card.text {
                    codeBox(HiddenCharacters.visible(text))
                    if let note = permission.connection?.words?.detail {
                        Text(note).font(ConversationTypography.body).foregroundStyle(PanelsTheme.Web.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            if let text = card.text, !review, !typeSize.isAccessibilitySize, textHeight > textLimit + 1 {
                let lines = text.trimmingCharacters(in: .newlines).components(separatedBy: "\n").count
                Text("\(lines > 1 ? "\(lines) lines." : "One long line.") Scroll to read all of it.")
                    .panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).foregroundStyle(PanelsTheme.Web.strong)
            }
            VStack(spacing: 6) { answers(permission) }
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { optionsMeasured?($0) }
        }
    }

    /// The mail or the data, in a row that opens. A request outside the tool list has no other
    /// words, so it shows whole.
    @ViewBuilder private func connectionData(_ card: ConnectionCard, _ words: ConnectionCardWords?) -> some View {
        let fields = ConnectionRequestData(card).fields
        let isWhole = card.tool == nil
        let opens = !isWhole && !fields.isEmpty
        let row = HStack(spacing: 8) {
            ConnectionIcon(service: card.service, name: card.serviceName, size: 16)
            VStack(alignment: .leading, spacing: 1) {
                Text(words?.about ?? "The request")
                    .fontWeight(.medium).foregroundStyle(PanelsTheme.Item.label).lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                // A bcc is at the end, so nothing is cut.
                if let recipients = words?.recipients { Text(recipients).foregroundStyle(PanelsTheme.Item.system).fixedSize(horizontal: false, vertical: true) }
            }.multilineTextAlignment(.leading)
            Spacer(minLength: 0)
            if opens {
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(PanelsTheme.Item.system)
                    .rotationEffect(.degrees(showsData ? 90 : 0))
            }
        }
        .panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize, relativeTo: .footnote)
        .frame(minHeight: 44).contentShape(Rectangle())
        if opens {
            Button { withAnimation(reduceMotion ? nil : PanelsTiming.move.animation) { showsData.toggle() } } label: { row }
                .buttonStyle(.plain).accessibilityValue(showsData ? "Expanded" : "Collapsed").accessibilityIdentifier("review.ask.data")
        } else { row }
        if !fields.isEmpty, isWhole || showsData {
            ConnectionRequestFields(fields) {
                Text($0).font(.system(size: codeSize, design: .monospaced)).textSelection(.enabled)
                    .foregroundStyle(PanelsTheme.Item.quiet).fixedSize(horizontal: false, vertical: true)
            }
                .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                .background(PanelsTheme.Web.code, in: RoundedRectangle(cornerRadius: 8))
                .accessibilityElement(children: .contain).accessibilityIdentifier("review.ask.detail")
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
                    let chosen = decision.isChosen(option.label, in: question)
                    let signed = decision.hasSign(option.label, in: question)
                    let refused = chosen && decision.undelivered?.unconfirmed == false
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
                        .padding(.leading, 13).padding(.trailing, signed ? 46 : 13).padding(.vertical, 11)
                        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                        .background(refused ? .clear : chosen ? PanelsTheme.chosenAnswer : PanelsTheme.Web.answer, in: RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(chosen ? PanelsTheme.chosenAnswerEdge : Color.clear, lineWidth: 1))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(chosen ? .isSelected : [])
                    .accessibilityIdentifier("review.ask.option.\(option.label)")
                    .systemCopyText([option.label, option.description].compactMap { $0 }.map(InlineMarkdown.label).joined(separator: "\n"))
                    .overlay(alignment: .trailing) { if signed { sign(question.questionId + option.label).padding(.trailing, 9) } }
                }
            }
            if review, let words = decision.unconfirmedWords(question) {
                folded(words)
            } else if review, let editor = decision.editors[question.questionId], let owner = decision.owner {
                let back = decision.boxSign(question)
                ConversationComposer(model: editor, owner: owner, reviewReply: true,
                                     placeholder: question.options.isEmpty ? "Type your answer…" : "Or answer in your own words…",
                                     sendReply: sendAnswer, replySendDisabled: !decision.complete,
                                     undelivered: back, triesAgain: back?.cause == .refused, actUndelivered: act,
                                     onCaptureChanged: { capturing in
                                         if capturing { recordingQuestions.insert(question.questionId) }
                                         else { recordingQuestions.remove(question.questionId) }
                                     }, answeringQuestion: true)
                    .disabled(decision.unconfirmed)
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
