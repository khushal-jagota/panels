import SwiftUI

/// Settings › Archived: each archived Manager, the last archived first. Its name opens its page to read.
struct ArchivedManagersView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var restoring: String?
    @State private var failure: (id: String, message: String)?
    /// Rows that left here, until the list is read again.
    @State private var gone: Set<String> = []
    @State private var deleting: ArchivedManagers.Row?
    private var resource: ResourceHandle<ArchivedManagers> { store.resources.handle(ManagerResources.archived) }
    private var rows: [ArchivedManagers.Row]? { resource.value?.managers.filter { !gone.contains($0.id) } }

    var body: some View {
        List {
            if let rows {
                if !rows.isEmpty {
                    Section { ForEach(rows) { row($0) } }.listRowBackground(PanelsTheme.raised)
                }
            } else if let error = resource.error {
                LoadErrorView(message: error) { await resource.refresh() }.listRowBackground(Color.clear)
            }
        }
        .overlay {
            if let rows, rows.isEmpty {
                Text("Nothing is archived.").foregroundStyle(PanelsTheme.faint).transition(.opacity)
            } else if rows == nil, resource.error == nil {
                ScreenLoadingView(title: "archived Managers")
            }
        }
        .animation((reduceMotion ? PanelsTiming.state : .move).animation, value: rows?.map(\.id))
        .panelsNavigationTitle("Archived Managers").panelsScreen()
        .resourceDemand(resource)
        .panelsRefreshable { await resource.refresh() }
        .onChange(of: store.deletedManager) { _, deleted in if let deleted { leave(deleted.id) } }
        .sheet(item: $deleting) { ManagerRetirementSheet(.delete, managerID: $0.id, store: store) }
        .accessibilityIdentifier("archived-managers")
    }

    private func row(_ manager: ArchivedManagers.Row) -> some View {
        let title = InlineMarkdown.label(manager.title)
        return VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: PanelsTheme.Space.md) {
                Button { openRoute(.orchestrator(manager.id)) } label: {
                    HStack(spacing: 11) {
                        FeltAvatarView(owner: .manager(manager.id), size: 32, role: .settled)
                        Text(title).foregroundStyle(PanelsTheme.strong).lineLimit(2).multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityLabel("Open \(title)")
                HStack(spacing: PanelsTheme.Space.xs) {
                    RestoreManagerButton(restoring: restoring == manager.id) { restore(manager.id) }
                        .accessibilityLabel("Restore \(title)")
                    Menu {
                        Button("Delete…", systemImage: "trash", role: .destructive) { deleting = manager }
                    } label: {
                        Image(systemName: "ellipsis").foregroundStyle(PanelsTheme.faint).frame(width: 30, height: 44).contentShape(Rectangle())
                    }.accessibilityLabel("Actions for \(title)")
                }
                .opacity(restoring == nil || restoring == manager.id ? 1 : 0.4).disabled(restoring != nil)
            }
            Group {
                if let archivedAt = manager.archivedAt {
                    Text(ManagerRetirementWords.archived(archivedAt, done: manager.done)).foregroundStyle(PanelsTheme.faint)
                }
                if failure?.id == manager.id, let message = failure?.message {
                    Text(message).textSelection(.enabled).foregroundStyle(PanelsTheme.error)
                }
            }.font(PanelsTheme.TypeScale.small).padding(.leading, 43)
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("archived-\(manager.id)")
    }

    private func restore(_ id: String) {
        guard restoring == nil else { return }
        restoring = id; failure = nil
        Haptics.play(.press)
        Task {
            let refused = await store.restoreManager(id)
            restoring = nil
            Haptics.play(refused == nil ? .success : .error)
            if let refused { failure = (id, refused) } else { leave(id) }
        }
    }

    private func leave(_ id: String) {
        gone.insert(id)
        Task {
            await resource.refresh()
            if resource.failure == nil { gone.remove(id) }
        }
    }
}
