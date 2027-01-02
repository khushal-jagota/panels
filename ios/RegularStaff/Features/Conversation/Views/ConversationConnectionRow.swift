import SwiftUI

struct PermissionCard: View {
    let title: String
    let subtitle: String?
    var connection: ConversationBody?
    var command: String?
    var key = false
    var review = false
    var result: String?
    var failure: String?
    var failed = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.conversationRowTap) private var rowTap
    @State private var expanded: Bool?
    @State private var all = false
    @State private var height: CGFloat = 0
    @State private var labelWidth: CGFloat = 0

    private var card: ConnectionCard? { connection?.card }
    private var parts: [PermissionPart] {
        if card?.type == "subagent_ask", let detail = card?.detail { return PermissionPart.agentRequest(title: title, detail: detail) }
        if let connection { return connection.requestParts }
        return PermissionPart.agentRequest(title: title, detail: command)
    }
    private var reply: [String: Any]? {
        guard let card, card.tool == "write_answer", ["whatsapp_personal", "imessage"].contains(card.service),
              let input = card.input else { return nil }
        return (try? JSONSerialization.jsonObject(with: Data(input.utf8))) as? [String: Any]
    }

    private var animation: Animation? { reduceMotion ? nil : .easeOut(duration: 0.25) }
    private var limit: CGFloat { review ? 360 : 180 }
    private var open: Bool { expanded ?? (result == nil || failed || failure != nil) }
    private var cut: Bool { !all && height > limit }
    private var hasData: Bool { reply != nil || !parts.isEmpty }
    private var canExpand: Bool { hasData || failure != nil || (result != nil && subtitle?.isEmpty == false) }

    var body: some View {
        VStack(alignment: .leading, spacing: result == nil ? 16 : 4) {
            if canExpand {
                Button { rowTap?.hold(); withAnimation(animation) { expanded = !open } } label: { header }
                    .buttonStyle(.plain)
                    .accessibilityValue(open ? "Expanded" : "Collapsed")
                    .accessibilityIdentifier("review.ask.data")
            } else { header }
            if open {
                if result != nil, let subtitle { Text(subtitle).font(.footnote).foregroundStyle(RegularStaffTheme.Web.secondary) }
                if let failure { Text(failure).font(.footnote).foregroundStyle(RegularStaffTheme.Web.error) }
                if hasData { request }
            }
        }
        .animation(animation, value: result)
        .onChange(of: result) { _, _ in expanded = nil; all = false }
        .onChange(of: failure) { _, problem in if problem != nil { expanded = true } }
    }

    @ViewBuilder private var mark: some View {
        if let card, !card.service.isEmpty, card.type != "script" {
            ConnectionIcon(service: card.service, name: card.serviceName, size: result == nil ? 22 : 16)
        } else if card?.type == "cloud_setup" || title == "Use the internet" {
            Image(systemName: card?.type == "cloud_setup" ? "cloud" : "globe")
        } else {
            ConversationItemIcon(mark: .icon(key ? .key : title == "Change files" ? .edit : .exec), size: result == nil ? 18 : 16)
        }
    }

    private var header: some View {
        HStack(spacing: result == nil ? 12 : 8) {
            mark.foregroundStyle(RegularStaffTheme.Web.secondary)
                .frame(width: result == nil ? 36 : 16, height: result == nil ? 36 : 16)
                .background(result == nil ? RegularStaffTheme.Web.code : .clear, in: RoundedRectangle(cornerRadius: 10))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                if let result {
                    (Text(title).fontWeight(.medium).foregroundColor(RegularStaffTheme.Web.strong) +
                        Text("  " + result).foregroundColor(failed ? RegularStaffTheme.Web.error : RegularStaffTheme.Web.secondary)).font(.footnote)
                        .accessibilityLabel(title + ", " + result)
                } else {
                    Text(title).regularStaffScaledFont(size: 16, weight: .semibold).foregroundStyle(RegularStaffTheme.Web.strong)
                    if let subtitle, !subtitle.isEmpty {
                        Text(subtitle).font(.footnote).foregroundStyle(RegularStaffTheme.Web.secondary)
                    }
                }
            }.multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            if canExpand {
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(RegularStaffTheme.Web.tertiary)
                    .rotationEffect(.degrees(open ? 90 : 0)).accessibilityHidden(true)
            }
        }.frame(minHeight: 44).contentShape(Rectangle())
    }

    private var request: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                if let reply { bubbles(reply) }
                else {
                    ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                        if let row = part.row {
                            field(row, part)
                        } else if let strong = part.strong { Text(strong).fontWeight(.medium) }
                        else {
                            if let label = part.label, !label.isEmpty { Text(label).font(.footnote).foregroundStyle(RegularStaffTheme.Web.secondary) }
                            Text(part.code ?? part.text ?? "").font(part.code != nil || part.mono == true ? .system(.footnote, design: .monospaced) : .subheadline)
                        }
                    }
                }
            }
            .font(.subheadline).foregroundStyle(RegularStaffTheme.Web.text).textSelection(.enabled)
            .padding(.horizontal, 14).padding(.vertical, 9)
            .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            .frame(maxHeight: all ? nil : limit, alignment: .top).clipped()
            .mask {
                if cut { VStack(spacing: 0) { Color.black; LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: 48) } }
                else { Color.black }
            }
            if cut {
                let count = parts.first { $0.code != nil }?.code?.components(separatedBy: "\n").count ?? 0
                Button { rowTap?.hold(); withAnimation(animation) { all = true } } label: {
                    Text(count > 1 ? "Show all \(count) lines" : "Show all").font(.footnote)
                        .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain).foregroundStyle(RegularStaffTheme.Web.secondary)
            }
        }
        .background(RegularStaffTheme.Web.recessed, in: RoundedRectangle(cornerRadius: 10))
        .accessibilityElement(children: .contain).accessibilityIdentifier("review.ask.detail")
    }

    private func field(_ row: String, _ part: PermissionPart) -> some View {
        let file = title == "Change files" && (card == nil || card?.type == "subagent_ask")
        let branch = title.hasPrefix("Push to ") && (part.v == "New commits" || part.v == "Deleted")
        let item = file || branch || card?.type == "permission_change" || card?.isCommand == true
        let lines = row.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false)
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
        return VStack(alignment: .leading, spacing: 4) {
            layout {
                if item {
                    HStack(spacing: 6) {
                        if file { Image(systemName: "doc").accessibilityHidden(true) }
                        if branch { Image(systemName: "arrow.triangle.branch").accessibilityHidden(true) }
                        if card?.isCommand == true, part.v == "Key" { ConversationItemIcon(mark: .icon(.key), size: 16) }
                        Text(branch ? String(lines[0]) : row)
                    }.frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Text(row).font(.footnote).foregroundStyle(RegularStaffTheme.Web.secondary)
                        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { labelWidth = max(labelWidth, min($0, 110)) }
                        .frame(minWidth: typeSize.isAccessibilitySize ? nil : labelWidth, alignment: .leading)
                }
                Text(part.value()).font(item ? .footnote : .subheadline)
                    .foregroundStyle((file || branch) && part.v == "Deleted" ? RegularStaffTheme.Web.error : RegularStaffTheme.Web.text)
                    .frame(maxWidth: item ? nil : .infinity, alignment: .leading)
            }
            if branch, lines.count == 2, !lines[1].isEmpty {
                Text(String(lines[1])).font(.system(.footnote, design: .monospaced)).foregroundStyle(RegularStaffTheme.Web.secondary)
            }
        }.accessibilityElement(children: .combine)
    }

    @ViewBuilder private func bubbles(_ reply: [String: Any]) -> some View {
        if let original = reply["original"] as? String, !original.isEmpty {
            Text(HiddenCharacters.visible(original)).padding(10).background(RegularStaffTheme.Web.cardFill, in: RoundedRectangle(cornerRadius: 14))
                .padding(.trailing, 32).accessibilityLabel((reply["author"] as? String ?? "In reply to") + ", " + HiddenCharacters.visible(original))
        }
        if let file = reply["fileId"] as? String {
            let name = HiddenCharacters.visible(reply["filename"] as? String ?? "File")
            ConversationFileTile(piece: .init(piece: "file", text: nil, fileName: name), conversationID: nil, connectionFile: file)
            if let size = reply["size"] { Text(verbatim: "\(size) bytes").font(.footnote) }
        }
        if let answer = reply["reply"] as? String, !answer.isEmpty {
            Text(HiddenCharacters.visible(answer)).foregroundStyle(RegularStaffTheme.Web.surface)
                .padding(10).background(RegularStaffTheme.Web.text, in: RoundedRectangle(cornerRadius: 14))
                .padding(.leading, 32).frame(maxWidth: .infinity, alignment: .trailing)
        }
    }
}

struct CloudSetupLink: View {
    let ticket: String
    @Environment(AppStore.self) private var store
    var body: some View {
        if let url = URL(string: "#/workspace/" + ticket, relativeTo: store.baseURL)?.absoluteURL {
            Link("Set up", destination: url).buttonStyle(ReviewButtonStyle(primary: true))
        }
    }
}

struct ConversationConnectionRow: View {
    let row: ConversationBody
    let model: ConversationModel
    let readOnly: Bool
    @State private var answered: ConversationBody?
    @State private var action = SheetAction()
    @State private var connecting: ConnectRequest?
    @State private var tooLate: String?
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let current = answered ?? row
        if let card = current.card, let words = current.words {
            let refused = current.delivery?.status == "refused"
            let failed = card.outcome == "failed" || current.state == "canceled"
            let note = CredentialRequestEntry.deliveryNote(current)?.text
            let result = words.settled.map { [$0, note].compactMap { $0 }.joined(separator: " ") }
            VStack(alignment: .leading, spacing: 12) {
                PermissionCard(title: words.title, subtitle: words.line ?? card.reason, connection: current,
                               result: result, failure: failed ? words.detail : nil, failed: failed || refused)
                if current.state == "pending", !card.isKnown { Text(ConnectionCard.elsewhere).font(.footnote) }
                if !readOnly {
                    if current.state == "pending", card.type == "sign_in" || card.type == "cloud_setup" {
                        ReviewButtonRow {
                            Button("No") { press { try await store.client.answerConnectionCard(row.cardId ?? "", answer: "decline") } }
                                .buttonStyle(ReviewButtonStyle()).accessibilityIdentifier("connection-decline")
                            if let ticket = card.ticketId { CloudSetupLink(ticket: ticket) }
                            else {
                                Button("Connect") { Haptics.play(.press); connecting = store.connectRequest(card) }
                                    .buttonStyle(ReviewButtonStyle(primary: true)).accessibilityIdentifier("connection-connect")
                            }
                        }
                    }
                    if current.state == "changed" {
                        Button("Undo") { press { try await store.client.undoConnectionChange(row.cardId ?? "") } }
                            .buttonStyle(ReviewButtonStyle()).accessibilityIdentifier("connection-undo")
                    }
                    if card.isKnown, refused {
                        Button("Retry") { press { try await store.client.retryConnectionDelivery(row.cardId ?? "") } }
                            .buttonStyle(ReviewButtonStyle())
                    }
                }
                if let tooLate { Text(tooLate).font(.footnote).foregroundStyle(RegularStaffTheme.Web.error) }
                if let error = action.error { Text(error).font(.footnote).foregroundStyle(RegularStaffTheme.Web.error) }
            }
            .disabled(action.busy)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: result)
            .accessibilityElement(children: .contain).accessibilityIdentifier("connection-card")
            .sheet(item: $connecting) { ConnectSheet($0, store: store) }
            .onChange(of: row) { _, _ in answered = nil }
            .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL)), initial: true) { _, _ in readTooLate() }
        }
    }

    private func press(_ work: @escaping () async throws -> ConversationBody) { action.start({ answered = try await work() }, onSuccess: {}) }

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
