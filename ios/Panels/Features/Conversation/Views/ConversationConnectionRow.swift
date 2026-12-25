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
        if let card = body_.card {
            let waits = body_.state == "pending"
            let line = ConversationItemLine(mark: .service(card.service, card.serviceName), status: waits ? .waiting : .done,
                                            label: ConnectionCardWords.ended(body_), preview: ConnectionCardWords.preview(body_))
            VStack(alignment: .leading, spacing: 4) {
                if card.type == "sign_in", waits, !readOnly {
                    ConversationItemRow(line: line, open: .constant(true), note: card.reason) {
                        buttons {
                            Button("Decline") { press { try await store.client.answerConnectionCard(row.cardId ?? "", answer: "decline") } }
                                .buttonStyle(ThreadKeyButtonStyle()).accessibilityIdentifier("connection-decline")
                            Button("Connect") { Haptics.play(.press); connecting = store.connectRequest(card) }
                                .buttonStyle(ThreadKeyButtonStyle(primary: true)).accessibilityIdentifier("connection-connect")
                        }
                    }
                } else if card.type == "permission_change" {
                    ConversationItemRow(line: line, open: $open) {
                        VStack(alignment: .leading, spacing: 0) {
                            ConversationItemWords(ConnectionCardWords.before(card))
                            if body_.state == "changed", !readOnly {
                                buttons {
                                    Button("Undo") { press { try await store.client.undoConnectionChange(row.cardId ?? "") } }
                                        .buttonStyle(ThreadKeyButtonStyle()).accessibilityIdentifier("connection-undo")
                                }
                            }
                        }
                    }
                } else if body_.state == "allowed_by_dangerous_mode" {
                    twoLines(line)
                } else {
                    let details = details(card)
                    if details.isEmpty { ConversationItemRow(line: line) }
                    else { ConversationItemRow(line: line, open: $open) { ConversationItemWords(details) } }
                }
                if body_.delivery?.status == "refused", !readOnly {
                    note("The result did not reach the agent.", color: PanelsTheme.PageKit.attention)
                    Button("Retry delivery") { press { try await store.client.retryConnectionDelivery(row.cardId ?? "") } }
                        .buttonStyle(ThreadKeyButtonStyle()).padding(.leading, 24)
                }
                if let tooLate { note(tooLate, color: PanelsTheme.PageKit.attention) }
                if let error = action.error { note(error, color: PanelsTheme.error) }
            }
            .disabled(action.busy)
            .accessibilityElement(children: .contain).accessibilityIdentifier("connection-card")
            .sheet(item: $connecting) { ConnectSheet($0, store: store) }
            .onChange(of: row) { _, _ in answered = nil }
            .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL)), initial: true) { _, _ in readTooLate() }
        }
    }

    private func details(_ card: ConnectionCard) -> String {
        var parts = [card.failure, ConnectionRequestData(card).text].compactMap { $0 }.filter { !$0.isEmpty }
        if card.type == "script" { parts.append("It uses \(card.serviceName), \(card.account).") }
        return parts.joined(separator: "\n\n")
    }
    private func note(_ text: String, color: Color) -> some View {
        Text(text).panelsScaledFont(size: PanelsTheme.Item.metaSize, relativeTo: .footnote).foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true).padding(.leading, 24)
    }
    private func buttons<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        return layout { content() }
            .frame(maxWidth: .infinity, alignment: typeSize.isAccessibilitySize ? .leading : .trailing)
            .padding(.leading, 24).padding(.trailing, 8).padding(.bottom, 8)
    }
    /// These words name the switch, so they never end in dots.
    private func twoLines(_ line: ConversationItemLine) -> some View {
        HStack(alignment: .top, spacing: 8) {
            ConversationItemIcon(mark: .icon(.shield)).foregroundStyle(PanelsTheme.Item.quiet).padding(.top, 1)
            VStack(alignment: .leading, spacing: 2) {
                Text(line.label).foregroundStyle(PanelsTheme.Item.label)
                Text(line.preview ?? "").foregroundStyle(PanelsTheme.Item.system)
            }.fixedSize(horizontal: false, vertical: true)
        }
        .panelsScaledFont(size: PanelsTheme.Item.labelSize, relativeTo: .footnote).padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }

    private func press(_ work: @escaping () async throws -> ConversationBody) { action.start({ answered = try await work() }, onSuccess: {}) }

    /// An answer that waited on this phone and reached a closed card.
    private func readTooLate() {
        guard let id = model.conversationID, let card = row.cardId else { return }
        tooLate = (try? LocalStore.shared.outgoing.summaries(server: LocalStore.server(store.baseURL), conversationID: id))?
            .last { $0.askID == card && $0.refused }?.note
    }
}
