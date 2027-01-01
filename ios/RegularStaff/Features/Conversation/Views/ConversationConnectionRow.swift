import SwiftUI

/// A connection card in the thread: a sign-in to make, an ask, its end, or a change of permissions.
/// The open ask has its answers above the message box.
struct ConversationConnectionRow: View {
    let row: ConversationBody
    let model: ConversationModel
    let readOnly: Bool
    @Binding var open: Bool
    /// The home's answer to a press here, until the thread brings the same.
    @State private var answered: ConversationBody?
    @State private var action = SheetAction()
    @State private var connecting: ConnectRequest?
    @State private var tooLate: String?
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize

    private var body_: ConversationBody { answered ?? row }

    var body: some View {
        if let card = body_.card, let words = body_.words {
            let waits = body_.state == "pending"
            let failed = body_.delivery?.status == "refused"
            let mark: ConversationItemMark = if failed { .icon(.info) }
                else if body_.state == "allowed_by_dangerous_mode" { .icon(.shield) }
                else if card.isCommand { .icon(.exec) }
                else if card.isKnown { .service(card.service, card.serviceName) }
                else { .icon(.regularStaff) }
            let line = ConversationItemLine(mark: mark, status: waits ? .waiting : .done,
                                            label: label(card, words), preview: preview(card, words),
                                            ended: failed ? "Not delivered" : nil, failed: failed)
            ConversationItemRow(line: line, open: $open) {
                VStack(alignment: .leading, spacing: 4) {
                    details(card, words, waits: waits, fallback: line.words)
                    if card.isKnown, failed, !readOnly {
                        note("The result did not reach the agent.", color: RegularStaffTheme.PageKit.attention)
                        Button("Retry delivery") { press { try await store.client.retryConnectionDelivery(row.cardId ?? "") } }
                            .buttonStyle(ThreadKeyButtonStyle()).padding(.leading, 24)
                    }
                    if let tooLate { note(tooLate, color: RegularStaffTheme.PageKit.attention) }
                    if let error = action.error { note(error, color: RegularStaffTheme.error) }
                }
            }
            .disabled(action.busy)
            .accessibilityElement(children: .contain).accessibilityIdentifier("connection-card")
            .sheet(item: $connecting) { ConnectSheet($0, store: store) }
            .onChange(of: row) { _, _ in answered = nil }
            .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL)), initial: true) { _, _ in readTooLate() }
        }
    }

    @ViewBuilder private func details(_ card: ConnectionCard, _ words: ConnectionCardWords, waits: Bool, fallback: String) -> some View {
        if !card.isKnown {
            ConversationItemWords(words.detail ?? words.line ?? words.title)
            if waits { note(ConnectionCard.elsewhere, color: RegularStaffTheme.Item.system) }
        } else if card.type == "sign_in", waits, !readOnly {
            ConversationItemWords(card.reason ?? words.line ?? words.title)
            buttons {
                Button("Decline") { press { try await store.client.answerConnectionCard(row.cardId ?? "", answer: "decline") } }
                    .buttonStyle(ThreadKeyButtonStyle()).accessibilityIdentifier("connection-decline")
                Button("Connect") { Haptics.play(.press); connecting = store.connectRequest(card) }
                    .buttonStyle(ThreadKeyButtonStyle(primary: true)).accessibilityIdentifier("connection-connect")
            }
        } else if card.type == "permission_change" {
            ConversationItemWords(words.detail ?? fallback)
            if body_.state == "changed", !readOnly {
                buttons {
                    Button("Undo") { press { try await store.client.undoConnectionChange(row.cardId ?? "") } }
                        .buttonStyle(ThreadKeyButtonStyle()).accessibilityIdentifier("connection-undo")
                }
            }
        } else if let text = card.text {
            ConversationItemWords { RegularStaffSelectableTextWrapper(text: HiddenCharacters.visible(text), monospaced: true) }
        } else {
            let details = [words.detail, words.line].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n\n")
            let fields = ConnectionRequestData(card).fields
            ConversationItemWords {
                VStack(alignment: .leading, spacing: 8) {
                    if !details.isEmpty { RegularStaffSelectableTextWrapper(text: details) }
                    else if fields.isEmpty { RegularStaffSelectableTextWrapper(text: fallback) }
                    ConnectionRequestFields(fields) { RegularStaffSelectableTextWrapper(text: $0) }
                }
            }
        }
    }

    private func label(_ card: ConnectionCard, _ words: ConnectionCardWords) -> String {
        switch card.type {
        case "sign_in": words.settled ?? "Needs a sign-in"
        case "cloud_setup": words.settled ?? "Needs a setup"
        case "permission_change": words.title
        case "action", "script", "command": words.settled ?? UserAttentionLabel.permission
        default: words.settled ?? words.title
        }
    }
    private func preview(_ card: ConnectionCard, _ words: ConnectionCardWords) -> String? {
        switch card.type {
        case "sign_in": card.serviceName
        case "cloud_setup": words.title
        case "permission_change": words.settled ?? words.line
        case "action", "script", "command": words.title
        default: words.settled == nil ? words.line : nil
        }
    }
    private func note(_ text: String, color: Color) -> some View {
        Text(text).regularStaffScaledFont(size: RegularStaffTheme.Item.metaSize, relativeTo: .footnote).foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true).padding(.leading, 24)
    }
    private func buttons<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        return layout { content() }
            .frame(maxWidth: .infinity, alignment: typeSize.isAccessibilitySize ? .leading : .trailing)
            .padding(.leading, 24).padding(.trailing, 8).padding(.bottom, 8)
    }
    private func press(_ work: @escaping () async throws -> ConversationBody) { action.start({ answered = try await work() }, onSuccess: {}) }

    /// An answer that waited on this phone and reached a closed card.
    private func readTooLate() {
        guard let id = model.conversationID, let card = row.cardId else { return }
        tooLate = (try? LocalStore.shared.outgoing.summaries(server: LocalStore.server(store.baseURL), conversationID: id))?
            .last { $0.askID == card && $0.refused }?.note
    }
}

/// The fields of a request, each on its own: a small name, and its value below.
struct ConnectionRequestFields<Value: View>: View {
    let fields: [ConnectionRequestData.Field]
    let value: (String) -> Value

    init(_ fields: [ConnectionRequestData.Field], @ViewBuilder value: @escaping (String) -> Value) {
        self.fields = fields
        self.value = value
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Two fields can have the same look, so the place tells them apart.
            ForEach(Array(fields.enumerated()), id: \.offset) { _, field in
                VStack(alignment: .leading, spacing: 1) {
                    Text(field.name).regularStaffScaledFont(size: RegularStaffTheme.Item.captionSize, relativeTo: .footnote, weight: .medium)
                        .foregroundStyle(RegularStaffTheme.Item.system).fixedSize(horizontal: false, vertical: true)
                    value(field.value)
                }
            }
        }
    }
}
