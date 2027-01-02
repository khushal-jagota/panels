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
        if let card, !card.service.isEmpty {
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
                    let parts = parts
                    ForEach(Array(parts.enumerated()), id: \.offset) { index, part in
                        if let row = part.row {
                            field(row, part)
                        } else if let strong = part.strong { Text(strong).fontWeight(.medium) }
                        else {
                            VStack(alignment: .leading, spacing: 2) {
                                if let label = part.label, !label.isEmpty { Text(label).font(.footnote).foregroundStyle(RegularStaffTheme.Web.secondary) }
                                Text(part.code ?? part.text ?? "").font(part.code != nil || part.mono == true ? .system(.footnote, design: .monospaced) : .subheadline)
                            }
                            .padding(.top, index > 0 && (parts[index - 1].row != nil || parts[index - 1].text != nil) ? 6 : 0)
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
                Button { rowTap?.hold(); withAnimation(animation) { all = true } } label: {
                    Text("Show all").font(.footnote)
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
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
        return layout {
            if item {
                HStack(spacing: 6) {
                    if file { Image(systemName: "doc").accessibilityHidden(true) }
                    if branch { Image(systemName: "arrow.triangle.branch").accessibilityHidden(true) }
                    if let service = part.serviceId { ConnectionIcon(service: service, name: row, size: 16) }
                    else if card?.isCommand == true, part.v == "Key" { ConversationItemIcon(mark: .icon(.key), size: 16) }
                    Text(row)
                }.frame(maxWidth: .infinity, alignment: .leading)
            } else {
                Text(row).font(.footnote).foregroundStyle(RegularStaffTheme.Web.secondary)
                    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { labelWidth = max(labelWidth, min($0, 110)) }
                    .frame(minWidth: typeSize.isAccessibilitySize ? nil : labelWidth, alignment: .leading)
            }
            Text(part.value()).font(item ? .footnote : .subheadline)
                .foregroundStyle((file || branch) && part.v == "Deleted" ? RegularStaffTheme.Web.error : RegularStaffTheme.Web.text)
                .frame(maxWidth: item ? nil : .infinity, alignment: .leading)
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

private struct ManagerSetup: Decodable, Sendable {
    struct Job: Decodable, Sendable {
        struct Account: Decodable, Sendable { let state, serviceName: String }
        let name, purpose: String
        let services: [String]
        let asked, declined: Bool
        let selected: Account?
    }
    struct Script: Decodable, Sendable, Identifiable {
        let id, name, text: String
        let on: Bool
        let hired: HiredScriptState
        let everySeconds: Int
        let timing: SavedSchedule.Timing?
        var cadence: String { timing?.line ?? (everySeconds == 60 ? "Every minute" : "Every \(everySeconds / 60) minutes") }
    }
    let jobs: [Job]
    let scripts: [Script]
    let done: Bool
}

private struct SetupEdit: Encodable, Sendable {
    var job: String?
    var account: String?
    var decline: Bool?
    var script: String?
    var text: String?
    var on: Bool?
    var done: Bool?
}

private extension APIClient {
    func changeManagerSetup(_ manager: String, edit: SetupEdit) async throws {
        let path = try url("/api/managers").appending(component: manager).appending(component: "setup")
        var request = try self.request(path)
        request.httpMethod = "POST"
        request.timeoutInterval = RequestLimits.standard
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(edit)
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
    }
}

struct ManagerSetupCards: View {
    let manager: String
    let title: String
    let readOnly: Bool
    @Environment(AppStore.self) private var store
    @State private var action = SheetAction()
    @State private var connecting: ConnectRequest?
    @State private var selectedJob = ""
    private var setup: ResourceHandle<ManagerSetup> {
        store.resources.handle(ResourceRegistration<ManagerSetup>(key: "/api/managers/\(manager)/setup", versioned: false,
            signalRefreshInterval: ResourceLimits.fallbackSeconds))
    }
    private var accounts: ResourceHandle<ConnectionAccounts> { store.resources.handle(ConnectionResources.accounts) }

    private func save(_ edit: SetupEdit) {
        action.start({
            try await store.client.changeManagerSetup(manager, edit: edit)
            await setup.refreshNow()
            await store.resources.handle(WatchResources.all).refreshNow()
        }, onSuccess: {})
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let value = setup.value {
                ForEach(value.jobs.filter(\.asked), id: \.name) { job in connection(job) }
                if !value.scripts.isEmpty { scripts(value) }
            } else if setup.error != nil {
                Button("Retry setup") { Task { await setup.refreshNow() } }
            } else { ProgressView() }
            if let error = action.error { Text(error).font(.footnote).foregroundStyle(RegularStaffTheme.Web.error) }
        }
        .disabled(action.busy)
        .resourceDemand(setup).resourceDemand(accounts)
        .task(id: store.baseURL) { await store.connectionCatalog.load(using: store.client) }
        .sheet(item: $connecting) { request in
            ConnectSheet(request, store: store, ending: { id in
                AnyView(Color.clear.frame(height: 1).onAppear { save(SetupEdit(job: selectedJob, account: id)) })
            })
        }
    }

    @ViewBuilder private func connection(_ job: ManagerSetup.Job) -> some View {
        let heading = "Connect your " + job.name.lowercased()
        if job.declined {
            Text(heading + " · Not connected").font(.footnote)
        } else if let selected = job.selected, selected.state == "active" {
            Text(heading + " · " + selected.serviceName + " is connected").font(.footnote)
        } else {
            VStack(alignment: .leading, spacing: 10) {
                PermissionCard(title: heading, subtitle: job.purpose)
                if !readOnly {
                    ForEach(job.services, id: \.self) { service in
                        let listed = store.connectionCatalog.index?.byID[service]
                        let name = listed?.name ?? service
                        let matches = accounts.value?.accounts.filter { $0.service == service } ?? []
                        ForEach(matches) { account in
                            Button(account.name ?? name) {
                                if account.state == "active" { save(SetupEdit(job: job.name, account: account.accountId)) }
                                else { selectedJob = job.name; connecting = .again(account, in: listed) }
                            }.buttonStyle(ReviewButtonStyle())
                        }
                        Button {
                            selectedJob = job.name
                            connecting = ConnectRequest(service: service, name: name, ways: listed?.ways ?? [])
                        } label: {
                            HStack {
                                ConnectionIcon(service: service, name: name, size: 18)
                                Text(matches.isEmpty ? name : "Another \(name) account")
                            }
                        }.buttonStyle(ReviewButtonStyle(primary: true))
                    }
                    Button("No") { save(SetupEdit(job: job.name, decline: true)) }.buttonStyle(ReviewButtonStyle())
                }
            }
        }
    }

    @ViewBuilder private func scripts(_ value: ManagerSetup) -> some View {
        let count = value.scripts.filter(\.on).count
        if value.done {
            Text("Scripts · " + (count == 0 ? "All off" : count == value.scripts.count ? "All on" : "\(count) of \(value.scripts.count) on")).font(.footnote)
        } else {
            VStack(alignment: .leading, spacing: 12) {
                PermissionCard(title: "Switch on the scripts that you want", subtitle: HiredScriptState.warning)
                ForEach(value.scripts) { script in
                    DisclosureGroup {
                        ScrollView(.horizontal) {
                            Text(verbatim: script.text).font(.system(.footnote, design: .monospaced)).textSelection(.enabled).padding(10)
                        }.background(RegularStaffTheme.raised, in: RoundedRectangle(cornerRadius: 8))
                    } label: { Text(script.name).font(.headline) }
                    Text(script.hired.state == "failed" ? "It is off. \(title) repairs it, and then you can switch it on." : script.cadence + ". " + script.hired.description).font(.footnote)
                    Toggle(isOn: Binding(get: { script.on }, set: { save(SetupEdit(script: script.id, text: script.text, on: $0)) })) {
                        Text(script.hired.label)
                    }.accessibilityLabel(script.name).disabled(readOnly)
                }
                if !readOnly {
                    Button("Done") { save(SetupEdit(done: true)) }.buttonStyle(ReviewButtonStyle(primary: true))
                }
            }
        }
    }
}
