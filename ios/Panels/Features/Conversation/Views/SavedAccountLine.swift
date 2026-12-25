import SwiftUI

extension AppStore {
    /// What a new conversation of this owner starts with.
    func savedChoice(_ owner: ConversationOwner) -> EmployeeConfiguration? {
        switch owner {
        case .chief: chief?.launchDefaults
        case .manager(let id): resources.handle(ManagerResources.detail(id)).value?.manager.launchConfiguration
        case .ticket(let id):
            (resources.handle(TicketResources.detail(id)).value?.detail).map {
                EmployeeConfiguration(employeeBackend: $0.employeeBackend, employeeLaunchModel: $0.employeeLaunchModel,
                                      employeeLaunchReasoningEffort: $0.employeeLaunchReasoningEffort, employeeAccountId: $0.employeeAccountId)
            }
        }
    }
    func refreshSavedChoice(_ owner: ConversationOwner) async {
        switch owner {
        case .chief: await resources.handle(ChiefResources.settings).refreshNow()
        case .manager(let id): await resources.handle(ManagerResources.detail(id)).refreshNow()
        case .ticket(let id): await resources.handle(TicketResources.detail(id)).refreshNow()
        }
    }
}

extension ConversationOwner {
    /// A Manager and The Boss can save an account for the next conversation. A task keeps its account.
    var savesNextAccount: Bool { if case .ticket = self { false } else { true } }
    var launchDefaultsID: String? {
        switch self { case .chief: "chief"; case .manager(let id): id; case .ticket: nil }
    }
}

extension APIClient {
    /// The choice for the next conversation of a Manager or The Boss. The present one keeps its account.
    func saveNextConversation(_ choice: EmployeeConfiguration, for managerID: String) async throws {
        var body: [String: String?] = ["employee_backend": choice.employeeBackend, "employee_launch_model": choice.employeeLaunchModel]
        body["employee_launch_reasoning_effort"] = .some(choice.employeeLaunchReasoningEffort)
        if let account = choice.employeeAccountId { body["employee_account_id"] = .some(account) }
        var request = try self.request(try url("/api/managers/\(managerID)/launch-defaults"))
        request.httpMethod = "PUT"
        request.timeoutInterval = RequestLimits.standard
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
    }
}

/// What the line above the message box says about the accounts of a conversation.
struct SavedAccountNote: Equatable {
    let text: String
    /// Another account waits for the next conversation.
    let hasNext: Bool

    /// `present` is the account of the open conversation. Without one, `saved` starts the next.
    init?(accounts: AgentAccounts?, owner: ConversationOwner, hasConversation: Bool, present: String?, saved: EmployeeConfiguration?, chosen: String?) {
        guard let accounts else { return nil }
        guard hasConversation else {
            guard chosen == nil, let removed = accounts.removedName(saved?.employeeAccountId) else { return nil }
            text = Self.removed(removed); hasNext = false
            return
        }
        guard owner.savesNextAccount, let present else { return nil }
        let removed = accounts.removedName(present)
        if let saved, let next = saved.employeeAccountId, next != present, accounts.removedName(next) == nil,
           let name = accounts.of(saved.employeeBackend).first(where: { $0.accountId == next })?.name {
            let stays = accounts.of(saved.employeeBackend).first { $0.accountId == present }?.name
            text = (removed == nil ? stays.map { "This conversation stays on \($0). " } ?? "" : "") + "The next one uses \(name)."
            hasNext = true
            return
        }
        guard let removed else { return nil }
        text = Self.removed(removed); hasNext = false
    }
    private static func removed(_ name: String) -> String { "The account \"\(name)\" was removed. Choose another one in the model menu." }
}

struct SavedAccountLine: View {
    let model: ConversationModel
    let owner: ConversationOwner
    @Environment(AppStore.self) private var store
    @State private var busy = false
    @State private var error: String?

    private var saved: EmployeeConfiguration? { store.savedChoice(owner) }
    /// An old conversation says nothing about the next one.
    private var isCurrent: Bool { store.currentConversationID(owner).map { $0 == model.conversationID } ?? true }
    private var note: SavedAccountNote? {
        guard isCurrent else { return nil }
        return SavedAccountNote(accounts: store.agentAccounts, owner: owner, hasConversation: model.conversationID != nil,
                                present: model.accountID, saved: saved, chosen: model.conversationID == nil ? model.accountID : nil)
    }
    private var managerID: String? { if case .manager(let id) = owner { id } else { nil } }

    var body: some View {
        Group {
            if let note {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                    Text(note.text).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
                        .frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("saved-account-note")
                    if let error { Text(error).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.error) }
                    if note.hasNext {
                        HStack(spacing: PanelsTheme.Space.sm) {
                            Spacer()
                            // A removed account cannot be saved again.
                            if store.agentAccounts?.removedName(model.accountID) == nil {
                                Button("Undo", action: undo).disabled(busy).accessibilityIdentifier("saved-account-undo")
                            }
                            Button("New conversation") { model.asksForNewConversation = true }.buttonStyle(.bordered)
                                .accessibilityIdentifier("saved-account-new-conversation")
                        }.font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.text)
                    }
                }
                .padding(.horizontal, AgentPageLayout.gutter).padding(.bottom, PanelsTheme.Space.sm)
            }
        }
        .modifier(ManagerDemand(id: managerID))
    }

    private func undo() {
        guard let saved, let id = owner.launchDefaultsID, let present = model.accountID else { return }
        let client = store.client
        busy = true; error = nil
        Task {
            defer { busy = false }
            do {
                try await client.saveNextConversation(.init(employeeBackend: saved.employeeBackend, employeeLaunchModel: saved.employeeLaunchModel,
                                                            employeeLaunchReasoningEffort: saved.employeeLaunchReasoningEffort, employeeAccountId: present), for: id)
                await store.refreshSavedChoice(owner)
            } catch { self.error = ServerActionFailure.message(error) }
        }
    }
}

private struct ManagerDemand: ViewModifier {
    let id: String?
    @Environment(AppStore.self) private var store
    func body(content: Content) -> some View {
        if let id { content.resourceDemand(store.resources.handle(ManagerResources.detail(id))) } else { content }
    }
}
