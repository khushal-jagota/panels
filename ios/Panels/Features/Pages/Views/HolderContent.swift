import SwiftUI

struct HolderContent: View {
    let holder: PageHolder
    let editOwner: PageSessionRoute
    @Environment(AppStore.self) private var store
    @State private var pageSession: PageSession?
    private var holderStamp: String? { holder.kind == .chief ? store.chiefStamp() : store.managerStamp(holder.id ?? "") }
    private var documentBlocks: [PageJSON] { (pageSession?.page?["blocks"].array ?? []).filter { $0.type != "tickets" } }
    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.xl) {
            HolderTickets(holder: holder, first: store.resources.handle(ActiveTickets.read(holder)))
            if let session = pageSession {
                if !documentBlocks.isEmpty {
                    PageBlocks(blocks: documentBlocks, session: session)
                        .accessibilityIdentifier("holder-document")
                }
                PageSaveFailure(session: session)
                if let error = session.readError { LoadErrorView(message: error) { await session.refresh() } }
            }
        }.task(id: "\(store.baseURL):\(holder.pagePath)") { await follow() }
            .reload(onChangeOf: holderStamp) { await pageSession?.refresh(afterServerChange: true) }
            .modifier(ProseLinkNavigation(dock: .conversation(holder.conversationOwner)))
    }
    private func follow() async {
        let session = editOwner.holder(holder, api: store.client, resources: store.resources); pageSession = session
        session.acquire()
        defer { session.release() }
        await session.readAfterFirst()
        do { try await Task.sleep(for: .seconds(365 * 24 * 60 * 60)) } catch { }
    }
}

@MainActor struct HolderFirstReads {
    let active: ResourceHandle<ActiveTickets>
    let tickets: [ResourceHandle<TicketsResponse>]
    let page: ResourceHandle<HolderPage>
    let readings: ResourceHandle<PageReadings>
    init(_ holder: PageHolder, resources: ResourceOwner) {
        active = resources.handle(ActiveTickets.read(holder))
        tickets = [TicketFilter.backlogged, .done].map { resources.handle(HolderTicketResources.page(holder, filter: $0, offset: 0)) }
        page = resources.handle(PageResources.holder(holder))
        readings = resources.handle(PageResources.holderReadings(holder, part: 0))
    }
    var answered: Bool { active.answered && tickets.allSatisfy(\.answered) && page.answered }
    func open() -> [OpenedRead] { [active.open()] + tickets.map { $0.open() } + [page.open()] }
}

extension View {
    func holderFirstReads(_ reads: HolderFirstReads) -> some View {
        resourceDemand(reads.active).resourceDemand(reads.tickets).resourceDemand(reads.page).resourceDemand(reads.readings)
    }
}
