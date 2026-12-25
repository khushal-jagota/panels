import SwiftUI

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

struct AgentActionsSheet: View {
    let target: Principal
    let settled: Bool?
    let refresh: () async -> Void
    @Environment(AppStore.self) private var store
    @Environment(RowActions.self) private var actions
    @State private var action = SheetAction()
    @State private var running: String?
    @State private var opened: PageAction?
    @State private var moveStarted = false
    @State private var retirement: ManagerRetirementModel?
    @State private var asks = false
    @State private var askHeight: CGFloat?
    @Environment(\.dismiss) private var dismiss
    private var content: ResourceHandle<ManagerDocumentContent>? {
        target.kind == "manager" ? store.resources.handle(ManagerResources.content(target.id)) : nil
    }
    private var archived: Bool { target.kind == "manager" && store.archivedAt(target.id) != nil }
    private var machineID: String? { target.kind == "chief" ? store.chief?.machineId : content?.value?.machineId }

    var body: some View {
        SheetForm(title: target.kind == "chief" ? RoleName.boss : RoleName.manager, action: action, page: question) {
            let groups = PageAction.agent(settled: settled, archived: archived)
            Section {
                if !archived { row("Ask for a recap", systemImage: "arrow.clockwise", id: "recap", work: askForRecap) }
                ForEach(groups[0]) { item in
                    switch item {
                    case .moveMachine: moveRow
                    case .archive: archiveRow
                    case .restore: row(item.title, systemImage: item.systemImage, id: item.id, work: restore)
                    default: row(item.title, systemImage: item.systemImage, id: "settle", work: setSettled)
                    }
                }
                Button { copyLink() } label: { Label(PageAction.copyLink.title, systemImage: PageAction.copyLink.systemImage) }
                    .foregroundStyle(.primary).accessibilityIdentifier("agent-action-copy-link")
            }
            if groups.count > 1 { Section { deleteRow } }
        }.presentationDetents([asks ? askHeight.map { .height($0) } ?? .medium : .medium])
            .resourceDemand([content].compactMap { $0 })
            .sheet(item: $opened, onDismiss: { if moveStarted { dismiss() } }) { _ in
                WorkMoveSheet(owner: WorkMoveOwner(target), currentMachineID: machineID) { moveStarted = true }
            }
    }

    private var question: SheetPage {
        SheetPage(shown: $asks, busy: retirement?.busy == true) {
            AnyView(Group { if let retirement { ManagerRetirementQuestion(model: retirement, pushed: true, height: $askHeight) { dismiss() } } })
        }
    }

    /// The sheet closes at the press. A failure comes as an alert.
    private var archiveRow: some View {
        let item = PageAction.archive
        return Button {
            let title = InlineMarkdown.label(store.presentation?.managersById[target.id]?.title ?? RoleName.manager)
            actions.run(item, on: target, title: title, client: store.client) { [store] in await store.managerArchived(target.id) }
            dismiss()
        } label: { Label(item.title, systemImage: item.systemImage) }
            .foregroundStyle(.primary).accessibilityIdentifier("agent-action-\(item.id)")
            .disabled(!actions.can(item, target.id))
    }

    private var deleteRow: some View {
        let item = PageAction.deleteManager
        return Button {
            retirement = ManagerRetirementModel(managerID: target.id, client: store.client, finish: { [store] in store.managerDeleted(target.id, ticketIDs: $0) })
            askHeight = nil; asks = true
        } label: { Label(item.title, systemImage: item.systemImage) }
            .foregroundStyle(PanelsTheme.error).accessibilityIdentifier("agent-action-\(item.id)")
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
        if let note = result.recapNote { throw APIError(status: 0, message: note) }
    }

    private func setSettled() async throws {
        guard let settled else { return }
        try await store.client.setManagerSettled(target.id, settled: !settled)
        await refresh()
    }

    private func restore() async throws {
        if let failure = await store.restoreManager(target.id) { throw APIError(status: 0, message: failure) }
    }

    private func copyLink() {
        PageAction.copyLink(to: target, baseURL: store.baseURL)
        dismiss()
    }
}
