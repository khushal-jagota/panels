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
        let picked = model.accountID != nil || (model.backendKey != nil && model.backendKey != saved?.employeeBackend)
        return SavedAccountNote(accounts: store.agentAccounts, owner: owner, program: model.backendKey, hasConversation: model.conversationID != nil,
                                present: model.accountID, saved: saved, chosen: picked,
                                switchingFrom: model.canSwitchAccount(in: store.drivers) ? model.runningAccountID : nil,
                                running: model.lastKnownStatus?.turnRunning == true)
    }
    private var managerID: String? { if case .manager(let id) = owner { id } else { nil } }

    var body: some View {
        Group {
            if let note {
                VStack(alignment: .leading, spacing: RegularStaffTheme.Space.xs) {
                    Text(note.text).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
                        .frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("saved-account-note")
                    if let error { Text(error).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.error) }
                    if note.hasNext {
                        HStack(spacing: RegularStaffTheme.Space.sm) {
                            Spacer()
                            Button("Undo", action: undo).disabled(busy).accessibilityIdentifier("saved-account-undo")
                            Button("New conversation") { model.asksForNewConversation = true }.buttonStyle(.bordered)
                                .accessibilityIdentifier("saved-account-new-conversation")
                        }.font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.text)
                    }
                }
                .padding(.horizontal, AgentPageLayout.gutter).padding(.bottom, RegularStaffTheme.Space.sm)
            }
        }
        .modifier(ManagerDemand(id: managerID))
    }

    private func undo() {
        guard let saved, let id = owner.launchDefaultsID, let accounts = store.agentAccounts else { return }
        guard let present = accounts.accountToRestore(model.accountID) else { error = "Choose an account in the model menu."; return }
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
