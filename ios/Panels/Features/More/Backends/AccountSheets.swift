import SwiftUI

/// One row of Backends: a program, or one of its accounts while it has several.
struct BackendRow: Identifiable {
    let backend: String
    let label: String
    let checksForUpdates: Bool
    /// Nil on a home that does not know accounts.
    var account: AgentAccounts.Account?
    /// Names show only while the program has several accounts.
    var several = false

    var id: String { several ? PickerRow.id(backend, account: account?.accountId) : backend }
    var isFirst: Bool { account?.isFirst ?? true }
    /// The account in a request. The first one goes without a name, as before accounts.
    var requestAccount: String? { isFirst ? nil : account?.accountId }
    var name: String? { several ? account?.name : nil }
    /// In a sentence, and for VoiceOver.
    var fullLabel: String { name.map { "\(label) \($0)" } ?? label }
    /// In a sheet title, where the long form does not fit.
    var title: String { name ?? label }
}

/// The name of a new account, after the warning.
struct AddAccountSheet: View {
    let row: BackendRow
    let added: (AgentAccounts.Account) -> Void
    @Environment(AppStore.self) private var store
    @State private var name = ""
    @State private var present: String
    @State private var action = SheetAction()
    @FocusState private var focused: Bool

    init(row: BackendRow, added: @escaping (AgentAccounts.Account) -> Void) {
        self.row = row; self.added = added
        _present = State(initialValue: row.account?.name ?? "")
    }

    private var newName: String { AgentAccounts.trimmed(name) }
    private var presentName: String { AgentAccounts.trimmed(present) }
    private var taken: Bool {
        guard !newName.isEmpty else { return false }
        return row.several ? store.agentAccounts?.isTaken(newName, in: row.backend) == true : newName.lowercased() == presentName.lowercased()
    }

    var body: some View {
        SheetForm(title: "Add account", confirmTitle: "Continue", canConfirm: !newName.isEmpty && !taken && (row.several || !presentName.isEmpty),
                  action: action, confirm: add) {
            Section {
                TextField("Work", text: $name).focused($focused)
                    .onChange(of: name) { _, text in name = AgentAccounts.typed(text) }
                    .accessibilityLabel("Name of the new account").accessibilityIdentifier("account.new-name")
            } header: { SettingsHeading("Name of the new account") } footer: {
                if taken { AccountNameTaken() }
            }
            if !row.several {
                Section {
                    TextField("Personal", text: $present)
                        .onChange(of: present) { _, text in present = AgentAccounts.typed(text) }
                        .accessibilityLabel("Name of your present account").accessibilityIdentifier("account.present-name")
                } header: { SettingsHeading("Name of your present account") }
            }
        }
        .presentationDetents([.medium, .large])
        .onAppear { focused = true }
    }

    private func add() {
        let client = store.client, program = row.backend, name = newName, presentName = self.presentName, several = row.several
        action.start(recorded: {
            try await client.agentAccounts().isTaken(name, in: program)
        }, {
            if !several, let first = row.account, first.name != presentName { try await client.renameAccount(first.accountId, name: presentName) }
            try await client.addAccount(program, name: name)
        }, onSuccess: {
            Task {
                await store.refreshAgentAccounts()
                if let account = store.agentAccounts?.of(program).first(where: { $0.name.lowercased() == name.lowercased() }) { added(account) }
            }
        })
    }
}

private struct AccountNameTaken: View {
    var body: some View { Text("Another account has this name.").foregroundStyle(PanelsTheme.error).accessibilityIdentifier("account.name-taken") }
}

/// What the removal does, and the new default when a person must choose it.
struct RemoveAccountSheet: View {
    let account: AgentAccounts.Account
    /// How much each account has left, for the list of the new default.
    let left: (String) -> String?
    let removed: () -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var use: AccountUse?
    @State private var readError: String?
    @State private var newDefault: String?
    @State private var action = SheetAction()

    var body: some View {
        SheetForm(title: "Remove \(account.name)?", confirmTitle: "Remove", canConfirm: use != nil && (use?.needsChoice != true || newDefault != nil),
                  confirmColor: PanelsTheme.error, action: action, confirm: remove) {
            if let use {
                Section {
                    if let stops = use.stops {
                        (Text(stops.bold).fontWeight(.semibold) + Text(" " + stops.names)).foregroundStyle(PanelsTheme.text)
                    }
                    ForEach(use.lines, id: \.self) { Text($0) }
                    if use.newDefaultChoices.count == 1 { Text("\(use.newDefaultChoices[0].name) becomes the default.") }
                }
                .foregroundStyle(PanelsTheme.muted).textSelection(.enabled)
                .listRowBackground(Color.clear).listRowSeparator(.hidden).listRowInsets(EdgeInsets(top: 4, leading: 4, bottom: 4, trailing: 4))
                if use.needsChoice {
                    Section {
                        ForEach(use.newDefaultChoices) { choice in
                            CheckRow(label: choice.name, detail: left(choice.accountId), selected: newDefault == choice.accountId) { newDefault = choice.accountId }
                                .accessibilityIdentifier("account.new-default.\(choice.accountId)")
                        }
                    } header: { SettingsHeading("New default") }
                }
            } else {
                ReadPlaceholder(label: "Reading what uses it…", error: readError) { await read() }
            }
        }
        .presentationDetents([.medium, .large])
        .task { await read() }
    }

    @MainActor private func read() async {
        readError = nil
        do { use = try await store.client.accountUse(account.accountId) }
        catch { if !Task.isCancelled { readError = ServerActionFailure.message(error) } }
    }

    private func remove() {
        let client = store.client, id = account.accountId, choice = use?.needsChoice == true ? newDefault : nil
        action.start({ try await client.removeAccount(id, newDefault: choice) }, onSuccess: {
            Task { await store.refreshAgentAccounts(); removed() }
            dismiss()
        })
    }
}

/// The text of the home after a sign-out that failed for good.
struct RemovalNoticeRow: View {
    let notice: AgentAccounts.RemovalNotice
    @Environment(AppStore.self) private var store
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
            HStack(alignment: .top, spacing: PanelsTheme.Space.sm) {
                MoreSelectableText(notice.text, style: .footnote, color: PanelsTheme.muted).frame(maxWidth: .infinity, alignment: .leading)
                Button { close() } label: {
                    Image(systemName: "xmark").font(.footnote.weight(.semibold)).foregroundStyle(PanelsTheme.muted)
                        .frame(width: 44, height: 32).contentShape(Rectangle())
                }
                .buttonStyle(.borderless).disabled(busy).accessibilityLabel("Close").accessibilityIdentifier("account.notice-close")
            }
            if let error { MoreSelectableText(error, style: .footnote, color: PanelsTheme.error) }
        }
    }

    private func close() {
        busy = true; error = nil
        Task {
            defer { busy = false }
            do { try await store.client.closeRemovalNotice(notice.noticeId); await store.refreshAgentAccounts() }
            catch { self.error = ServerActionFailure.message(error) }
        }
    }
}

/// The alerts of a row: the warning before a new account, the new name, and a refused change.
struct AccountAlerts: ViewModifier {
    @Binding var warning: BackendRow?
    @Binding var renaming: BackendRow?
    @Binding var failure: String?
    let accept: (BackendRow) -> Void
    @Environment(AppStore.self) private var store
    @State private var name = ""

    private var canRename: Bool {
        guard let renaming else { return false }
        return !AgentAccounts.trimmed(name).isEmpty
            && store.agentAccounts?.isTaken(name, in: renaming.backend, except: renaming.account?.accountId) != true
    }

    func body(content: Content) -> some View {
        content
            .alert("Add a \(warning?.label ?? "") account?", isPresented: shown($warning), presenting: warning) { row in
                Button("Cancel", role: .cancel) {}
                Button("I accept") { accept(row) }
            } message: { _ in
                Text("You use several accounts at your own discretion. Check the provider's terms first. A new account starts without the settings, plugins and connections of your first one.")
            }
            .alert("Rename account", isPresented: shown($renaming), presenting: renaming) { row in
                TextField("Account name", text: $name)
                    .onChange(of: name) { _, text in name = AgentAccounts.typed(text) }
                Button("Cancel", role: .cancel) {}
                Button("Save") { rename(row) }.disabled(!canRename)
            }
            .onChange(of: renaming?.id) { _, _ in name = renaming?.account?.name ?? "" }
            .alert("Not saved", isPresented: shown($failure), presenting: failure) { _ in Button("OK") {} } message: { Text($0) }
    }

    private func shown<Value>(_ value: Binding<Value?>) -> Binding<Bool> {
        Binding(get: { value.wrappedValue != nil }, set: { if !$0 { value.wrappedValue = nil } })
    }

    private func rename(_ row: BackendRow) {
        guard let id = row.account?.accountId else { return }
        let name = AgentAccounts.trimmed(self.name), client = store.client
        Task {
            do { try await client.renameAccount(id, name: name); await store.refreshAgentAccounts(); Haptics.play(.success) }
            catch { failure = ServerActionFailure.message(error); Haptics.play(.error) }
        }
    }
}
