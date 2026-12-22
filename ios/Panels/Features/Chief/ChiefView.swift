import SwiftUI
import UIKit

struct ChiefView: View {
    let editOwner: PageSessionRoute
    @Environment(AppStore.self) private var store
    private var resource: ResourceHandle<ChiefRoster> { store.resources.handle(ChiefResources.roster) }
    /// Starts the reads that `settled` waits for, when the Chief is chosen.
    static func open(resources: ResourceOwner) -> [OpenedRead] {
        [resources.handle(ChiefResources.roster).open()] + HolderFirstReads(.chief, resources: resources).open()
    }
    private var chief: ChiefRosterEntry? { resource.value?.chiefOfStaff }
    private var error: String? { resource.error }
    private var firstReads: HolderFirstReads { HolderFirstReads(.chief, resources: store.resources) }
    /// The Tickets and sections show together, once each of their reads has answered.
    private var settled: Bool { chief != nil && firstReads.answered }
    private let mover = WorkMoveOwner(Principal(kind: "chief", id: "chief"))
    @State private var moveOpen = false
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: PanelsTheme.Space.xl) {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.md) {
                    AgentPageTitle(title: chief?.label ?? store.chief?.label ?? "The Boss", owner: .chief)
                    AgentRecap(recap: chief?.recap ?? store.chief?.recap ?? "", requestedAt: chief?.recapRequestedAt ?? store.chief?.recapRequestedAt)
                        .modifier(RecapMenu(target: Principal(kind: "chief", id: "chief"), refresh: load))
                        .modifier(ProseLinkNavigation(dock: .conversation(.chief)))
                    WorkMoveLine(owner: mover) { moveOpen = true }
                }
                if settled { AfterSidebarClose { HolderContent(holder: .chief, editOwner: editOwner) } }
            }.padding(.horizontal, AgentPageLayout.gutter).padding(.bottom, PanelsTheme.Space.xl)
        }
        .navigationTitle("").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                AgentPageMenu(target: Principal(kind: "chief", id: "chief"), settled: nil) { await load(); await store.refresh() }
            }
        }
        .panelsScreen()
        .modifier(WorkMoveHost(owner: mover, currentMachineID: store.chief?.machineId, isPresented: $moveOpen))
        .conversationNavigation(owner: .chief, conversationID: nil, refreshError: error, retry: { await load() })
        .resourceDemand(resource)
        .holderFirstReads(firstReads)
        .reload(onChangeOf: store.chiefStamp()) { await resource.revalidate() }
        .navigationDemand("chief", windows: [NavigationScope.children(of: .chief)])
        .panelsRefreshable { await load() }
        .screenLoadState("The Boss", hasContent: settled, error: error) { await load() }
        .accessibilityIdentifier("chief-screen")
    }

    private func load() async { await resource.refresh() }

}

struct HolderTickets: View {
    let holder: PageHolder
    let first: ResourceHandle<ActiveTickets>
    @Environment(AppStore.self) private var store
    @State private var through: [String: Int] = [:]
    @State private var loadingMore = false
    @State private var actions = RowActions()
    private func handles(_ filter: TicketFilter) -> [ResourceHandle<TicketsResponse>] {
        stride(from: 0, through: through[filter.rawValue] ?? 0, by: 30).map {
            store.resources.handle(HolderTicketResources.page(holder, filter: filter, offset: $0))
        }
    }
    private var allHandles: [ResourceHandle<TicketsResponse>] { [TicketFilter.backlogged, .done].flatMap(handles) }
    private func response(_ filter: TicketFilter) -> TicketsResponse? {
        let pages = handles(filter).compactMap(\.value)
        guard let last = pages.last else { return nil }
        var seen: Set<String> = []
        return TicketsResponse(tickets: pages.flatMap(\.tickets).filter { seen.insert($0.id).inserted }, page: last.page)
    }
    private var avatars: ResourceHandle<AvatarsResponse> { store.resources.handle(AvatarResources.all) }
    private var markColour: Color {
        let owner = holder.id.map(AvatarOwner.manager) ?? .chief
        guard let look = AvatarDrafts.shared.shown(owner, in: avatars.value),
              let index = AvatarCatalog.colours.firstIndex(of: look.colour) else { return PanelsTheme.accent }
        return PanelsTheme.PageKit.avatarColours[index].fill
    }

    @State private var extraPages: [WorkerGroup: Int] = [:]
    @State private var retained: [WorkerGroup: (source: ResourceEntry, pages: [ActiveTickets.Page])] = [:]
    private func pages(_ group: WorkerGroup) -> [ResourceHandle<ActiveTickets>] {
        var result = [first]
        for _ in 0..<(extraPages[group] ?? 0) {
            guard let next = result.last?.value?.pages[group]?.next else { break }
            result.append(store.resources.handle(ActiveTickets.read(holder, group: group, after: next)))
        }
        return result
    }
    private var activeHandles: [ResourceHandle<ActiveTickets>] {
        [first] + WorkerGroup.active.flatMap { pages($0).dropFirst() }
    }
    @ViewBuilder private func activeSection(_ group: WorkerGroup) -> some View {
        let handles = pages(group)
        let loaded = handles.compactMap { $0.value?.pages[group] }
        if let page = loaded.first, page.total > 0 {
            let previous = retained[group]
            let saved = previous?.source === first.entry ? previous?.pages ?? [] : []
            let rows = store.withLiveMarks(ActiveTickets.rows(loaded, retaining: saved))
            WorkerDisclosure(group: group, count: page.total,
                             unreadCount: rows.filter { $0.conversationSignal?.messageForOwner == true }.count,
                             initiallyExpanded: group.initiallyExpanded) {
                WorkerRows(tickets: WorkerGroup.ordered(rows), markColour: markColour, actions: actions, refresh: refresh)
                if let next = loaded.last?.next, handles.count == loaded.count {
                    moreButton {
                        extraPages[group] = loaded.count
                        await store.resources.handle(ActiveTickets.read(holder, group: group, after: next)).refresh()
                    }
                }
            }
            .onChange(of: handles.map { $0.entry.publication }, initial: true) {
                guard handles.count == loaded.count else { return }
                retained[group] = loaded.count > 1 ? (first.entry, loaded) : nil
            }
        }
    }
    private var backlogged: TicketsResponse? { response(.backlogged) }
    private var done: TicketsResponse? { response(.done) }
    private var error: String? { activeHandles.compactMap(\.error).first ?? allHandles.compactMap(\.error).first }

    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
            ForEach(WorkerGroup.active) { group in activeSection(group) }
            WorkerDisclosure(group: .backlogged, count: backlogged?.page.matchCount ?? 0, unreadCount: store.withLiveMarks(backlogged?.tickets ?? []).filter { $0.conversationSignal?.messageForOwner == true }.count) {
                WorkerRows(tickets: WorkerGroup.ordered(store.withLiveMarks(backlogged?.tickets ?? [])), markColour: markColour, actions: actions, refresh: refresh)
                if let page = backlogged?.page { loadMoreButton(page: page, filter: .backlogged) }
            }
            WorkerDisclosure(group: .done, count: done?.page.matchCount ?? 0, unreadCount: store.withLiveMarks(done?.tickets ?? []).filter { $0.conversationSignal?.messageForOwner == true }.count) {
                WorkerRows(tickets: WorkerGroup.ordered(store.withLiveMarks(done?.tickets ?? [])), markColour: markColour, actions: actions, refresh: refresh)
                if let page = done?.page { loadMoreButton(page: page, filter: .done) }
            }
        }
        .modifier(RowActionsHost(actions: actions, refresh: refresh))
        .resourceDemand(avatars)
        .resourceDemand(allHandles)
        // HolderFirstReads keeps the first page mounted across anchor changes.
        .resourceDemand(Array(activeHandles.dropFirst()))
        .reload(onChangeOf: holder.kind == .chief ? store.chiefStamp() : store.managerStamp(holder.id!)) { await revalidate() }
        if let error { LoadErrorView(message: error) { await load() } }
    }

    @ViewBuilder private func loadMoreButton(page: PageFacts, filter: TicketFilter) -> some View {
        if let offset = page.nextOffset {
            moreButton { await loadMore(filter: filter, offset: offset) }
        }
    }

    private func moreButton(_ action: @escaping @MainActor () async -> Void) -> some View {
        Button {
            Task {
                guard !loadingMore else { return }
                loadingMore = true; defer { loadingMore = false }
                await action()
            }
        } label: {
            HStack {
                Text("Load more")
                if loadingMore { RingSpinner(size: .compact).accessibilityHidden(true) }
            }.font(PanelsTheme.TypeScale.small).frame(minHeight: 44).frame(maxWidth: .infinity)
        }.disabled(loadingMore)
            .accessibilityValue(loadingMore ? "Loading more Tickets" : "")
    }

    private func load() async {
        await withTaskGroup(of: Void.self) { group in
            for handle in allHandles { group.addTask { await handle.refresh() } }
            for handle in activeHandles { group.addTask { await handle.refresh() } }
        }
    }

    private func refresh() async { await load(); await store.refresh() }

    private func revalidate() async {
        await withTaskGroup(of: Void.self) { group in
            for handle in allHandles { group.addTask { await handle.revalidate() } }
        }
    }

    private func loadMore(filter: TicketFilter, offset: Int) async {
        through[filter.rawValue] = offset
        let handle = store.resources.handle(HolderTicketResources.page(holder, filter: filter, offset: offset))
        await handle.refresh()
    }
}
