import SwiftUI

/// The page actions button for Chief and Manager pages. It opens the actions sheet.
struct AgentPageMenu: View {
    let target: Principal
    let settled: Bool?
    let refresh: () async -> Void
    @State private var open = false
    var body: some View {
        Button { open = true } label: { Image(systemName: "ellipsis") }
            .accessibilityLabel("Page actions").accessibilityIdentifier("agent-page-menu")
            .sheet(isPresented: $open) {
                AgentActionsSheet(target: target, settled: settled, refresh: refresh)
            }
    }
}

/// The rare page actions. Each waits for the server inside the sheet and shows its failure inline.
struct AgentActionsSheet: View {
    let target: Principal
    let settled: Bool?
    let refresh: () async -> Void
    @Environment(AppStore.self) private var store
    @State private var action = SheetAction()
    @State private var running: String?
    @State private var opened: PageAction?
    @State private var moveStarted = false
    @Environment(\.dismiss) private var dismiss
    /// The Review card that opens this sheet did not read the Manager, so the sheet does.
    private var content: ResourceHandle<ManagerDocumentContent>? {
        target.kind == "manager" ? store.resources.handle(ManagerResources.content(target.id)) : nil
    }
    private var machineID: String? { target.kind == "chief" ? store.chief?.machineId : content?.value?.machineId }

    var body: some View {
        SheetForm(title: target.kind == "chief" ? "The Boss" : "Manager", action: action) {
            Section {
                row("Ask for a recap", systemImage: "arrow.clockwise", id: "recap", work: askForRecap)
                ForEach(PageAction.agent(settled: settled)) { item in
                    if item == .moveMachine { moveRow }
                    else { row(item.title, systemImage: item.systemImage, id: "settle", work: setSettled) }
                }
                Button { copyLink() } label: { Label(PageAction.copyLink.title, systemImage: PageAction.copyLink.systemImage) }
                    .foregroundStyle(.primary).accessibilityIdentifier("agent-action-copy-link")
            }
        }.presentationDetents([.medium])
            .resourceDemand([content].compactMap { $0 })
            .sheet(item: $opened, onDismiss: { if moveStarted { dismiss() } }) { _ in
                WorkMoveSheet(owner: WorkMoveOwner(target), currentMachineID: machineID) { moveStarted = true }
            }
    }

    private var moveRow: some View {
        let item = PageAction.moveMachine
        return Button { opened = item } label: {
            HStack {
                Label(item.title, systemImage: item.systemImage)
                Spacer()
                if let name = store.machines.first(where: { $0.machineId == machineID })?.name {
                    Text(name).foregroundStyle(PanelsTheme.muted).lineLimit(1)
                }
            }.contentShape(Rectangle())
        }.foregroundStyle(.primary).accessibilityIdentifier("agent-action-\(item.id)")
    }

    private func row(_ title: String, systemImage: String, id: String, work: @escaping () async throws -> Void) -> some View {
        Button {
            running = id
            Task { if await action.run(work) { dismiss() } }
        } label: {
            HStack { Label(title, systemImage: systemImage); Spacer(); if action.busy && running == id { ProgressView() } }
        }.foregroundStyle(.primary).accessibilityIdentifier("agent-action-\(id)")
    }

    private func askForRecap() async throws {
        let result = try await store.client.requestRecap(target: target)
        await refresh()
        if let note = result.note { throw APIError(status: 0, message: note) }
    }

    private func setSettled() async throws {
        guard let settled else { return }
        try await store.client.setManagerSettled(target.id, settled: !settled)
        await refresh()
    }

    private func copyLink() {
        PageAction.copyLink(to: target, baseURL: store.baseURL)
        dismiss()
    }
}
