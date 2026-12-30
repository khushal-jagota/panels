import Foundation
import Observation
import SwiftUI

@MainActor @Observable final class AppStore {
    var baseURL: URL
#if canImport(UIKit)
    let smallPictures = SmallPictures()
    let connectionCatalog = ConnectionCatalog()
#endif
    private let session: URLSession
    @ObservationIgnored private var live: LiveSocket
    private let liveTransport: (any LiveSocketTransport)?
    @ObservationIgnored lazy var resources = ResourceOwner(api: client)
    @ObservationIgnored lazy var memory = StaffMemory(resources: resources) { [unowned self] in client }
    let pageEdits = PageSessionRoute()
    /// Edits of Worker types that this home does not have yet. No other home gets them.
    private let workerTypes = WorkerTypeEditors()
    func workerTypeEditor(_ type: String) -> WorkerTypeEditor {
        _ = baseURL
        return workerTypes.editor(type) { [resources] in
            let server = resources.server
            // The editor can outlive a rename. Resolve the client when a read or save starts.
            let current: @MainActor () throws -> APIClient = { [weak self] in
                guard let self, self.resources.server == server else { throw CancellationError() }
                return self.client
            }
            let handle = resources.handle(SettingsResources.workerType(type)), types = resources.handle(SettingsResources.workerTypes)
            return .init(read: { try await current().workerType(type) },
                         save: { try await current().saveWorkerType($0, editedFrom: $1) },
                         saved: { record in
                             handle.accept(record)
                             if types.value != nil { Task { await types.refreshNow() } }
                         })
        }
    }
    func saveWorkerTypes() async { await workerTypes.saveAll() }
    func modelCatalog(_ owner: ConversationOwner = .chief, machineID: String?) -> ResourceHandle<TicketBackendCatalog> {
        // Reading the address moves each screen to the new home's list after a server switch.
        _ = baseURL
        return resources.handle(ModelResources.catalog(owner, machineID: machineID))
    }

    var restartingWorkers: Set<String> = []
    private(set) var deletedManager: DeletedManager?
    var sidebarCards = SidebarCards()
    let updateActions = UpdateActionsState()
    let serverConnection: ServerConnection
    private(set) var homeCompatibility: HomeCompatibility
    var contentCovered: Bool {
        serverConnection.isCovered || NativeBuildGate.requiresUpdate(baseURL) || homeCompatibility.requiresUpdate ||
            updateActions.cover(updateStatus, connected: updateConnected) != nil
    }
    // Review sessions end on a server switch. A skip send can outlive its session.
    @ObservationIgnored var reviewSkipStores: [String: ReviewSkipStore] = [:]
    var client: APIClient { APIClient(baseURL: baseURL, session: session, serverConnection: serverConnection, live: live, homeCompatibility: homeCompatibility) }
    /// Workspace rows from the last view that carried the rail windows. A scope
    /// without them, such as Review alone, keeps the last coherent Workspace.
    var managers: [ManagerSummary] = []
    var tickets: [TicketSummary] = []
    var workspaceLoaded = false
    var workspaceSettled: [ManagerSummary] = []
    private(set) var workspaceView: ViewSnapshot?
    var workspaceHidden: [String: Int] = [:]
    private var chiefResource: ResourceHandle<ChiefDetail> { resources.handle(ChiefResources.settings) }
    var updateResource: ResourceHandle<RegularStaffUpdateStatus> { resources.handle(UpdateResources.status) }
    var agentsAskFirst: ResourceHandle<AgentsAskFirst> { resources.handle(AgentsAskFirst.resource) }
    var joinedMachines: [MachineCatalog.Machine] { machines.filter { $0.isHome != true } }
    var healthResources: [ResourceHandle<ExecutorHealth>] {
        joinedMachines.map { resources.handle(ChiefResources.executorHealth($0.machineId)) }
    }
    private var machinesResource: ResourceHandle<MachineCatalog> { resources.handle(ChiefResources.machines) }
    var machines: [MachineCatalog.Machine] { machinesResource.value?.machines ?? [] }
    private var driversResource: ResourceHandle<DriverCatalog> { resources.handle(DriverResources.catalog) }
    var drivers: DriverCatalog? { driversResource.value }
    /// Only a home without a driver catalog can skip the role check.
    var pickerDrivers: DriverCatalog? {
        drivers ?? (driversResource.failure?.status == 404 ? DriverCatalog(drivers: []) : nil)
    }
    private var accountsResource: ResourceHandle<AgentAccounts> { resources.handle(AgentAccountResources.list) }
    /// Nil on a home that does not know accounts.
    var agentAccounts: AgentAccounts? { accountsResource.value }
    func refreshAgentAccounts() async { await accountsResource.refreshNow() }
    func machineName(_ id: String?) -> String {
        (id.flatMap { id in machines.first { $0.machineId == id } } ?? machines.first { $0.isHome == true })?.name ?? "this machine"
    }
    func backendLabel(_ key: String) -> String { DriverCatalog.label(key, in: drivers) }
    var chief: ChiefDetail? { chiefResource.value }
    var chiefSignal: ConversationSignal?
    var reviewQueueResource: ResourceHandle<ReviewQueueResponse> { resources.handle(ReviewResources.queue) }
    var review: ReviewResponse? { reviewQueueResource.value?.reviewResponse(current: !reviewQueueResource.isStale) }
    private(set) var viewFreshAt: Date?
    var counts: ViewCounts?
    /// Nil on older homes or before live updates arrive.
    private(set) var workingTickets: [ViewWorkingTicket]?
    /// Last resolved crews per parent ID, so a card keeps its crew while a remote machine's health is pending.
    @ObservationIgnored private var lastWorkingCrews: [String: [String]?]?
    /// A count saved with the checkpoint is not shown as current.
    var runningWorkerCount: Int? { followsChanges ? counts?.runningConversations : nil }
    private(set) var view: ViewSnapshot?
    func executorHealth(_ machineId: String?) -> ExecutorHealth? {
        guard let machineId, joinedMachines.contains(where: { $0.machineId == machineId }) else { return nil }
        return resources.handle(ChiefResources.executorHealth(machineId)).value
    }

    var resolvedWorkingCrews: [String: [String]?]? {
        WorkingCrewsResolver.resolve(
            tickets: workingTickets,
            connected: followsChanges,
            machineState: { [self] machineId in
                if machinesResource.value == nil && machinesResource.failure == nil {
                    return .pending
                }
                guard joinedMachines.contains(where: { $0.machineId == machineId }) else { return .away }
                let handle = resources.handle(ChiefResources.executorHealth(machineId))
                if let health = handle.value {
                    return health.activityKnown ? .present : .away
                }
                return handle.failure == nil ? .pending : .away
            },
            previous: lastWorkingCrews
        )
    }

    func rememberWorkingCrews(_ crews: [String: [String]?]?) {
        guard followsChanges, let crews else { return }
        lastWorkingCrews = crews
    }
    var updateStatus: RegularStaffUpdateStatus? { updateResource.value }
    var updateFailure: ServerReadFailure? { updateResource.failure }
    var updateConnected: Bool {
        // Update status is unversioned, so a blocked phone uses that answer while the socket is
        // closed.
        updateFailure == nil && (followsChanges ||
            (homeCompatibility.requiresUpdate && updateStatus != nil))
    }
    var errors: [String: ServerReadFailure] = [:]
    var serverUnreachable: Bool {
        errors.values.contains { $0.isServerUnreachable } || chiefResource.failure?.isServerUnreachable == true ||
            updateResource.failure?.isServerUnreachable == true || reviewQueueResource.failure?.isServerUnreachable == true
    }
    var isLoading = false
    /// Whether the navigation view is current. This is the view's own mark: the connection can be
    /// good while the view still waits for its snapshot (`serverConnection.state`).
    enum ViewState: Equatable {
        case opening
        case current
        case reopening
    }
    private(set) var viewState = ViewState.opening {
        didSet { serverConnection.liveUpdates(arriving: followsChanges) }
    }
    /// Without live updates a failed read waits for the connection and offers no Try again of its
    /// own.
    var followsChanges: Bool { viewState == .current }
    private(set) var connectionSession = 0
    private(set) var revision = 0
    private var hasRun = false
    private(set) var recordStamps: [RecordKey: String] = [:]
    private(set) var presentation: NavigationPresentation?
    private(set) var viewRequest = ViewRequest(windows: NavigationScope.baseWindows)
    private var demands: [String: [ViewWindowRequest]] = [:]
    private var selections: [(name: String, owner: ViewOwner)] = []
    private var running = false
    private var runGeneration = 0
    private struct ViewStream { let id: Int; let request: ViewRequest; let task: Task<ViewStreamEnd, Never> }
    /// At most two streams are open, and two only while the replacement waits for its snapshot.
    private var activeStream: ViewStream?
    private var pendingStream: ViewStream?
    private var replacementScheduled = false
    private var freshStreamRequested = false
    private var streamsOpened = 0
    private var pulls: [UUID: (after: Int, landed: AsyncStream<Void>.Continuation)] = [:]
    private var streamRequest: ViewRequest? { activeStream?.request }
    private var reconnectRequested = false
    private var viewWait: Task<Void, Never>?
    private var viewReading = false
    private var viewReadsStarted = 0

    init(baseURL: URL, session: URLSession = .shared, serverConnection: ServerConnection? = nil, liveTransport: (any LiveSocketTransport)? = nil) {
        let connection = serverConnection ?? ServerConnection(server: baseURL)
        let homeCompatibility = HomeCompatibility()
        self.homeCompatibility = homeCompatibility
        self.session = session
        self.serverConnection = connection
        self.liveTransport = liveTransport
        self.live = LiveSocket(api: APIClient(baseURL: baseURL, session: session, serverConnection: connection, homeCompatibility: homeCompatibility), transport: liveTransport)
        self.baseURL = baseURL
        connection.followMove = { [weak self] reply in
            guard let self, let question = await self.checkSavedHome(first: reply) else { return }
            self.moveQuestion = question
        }
        connection.replaceSocket = { [weak self] in
            guard let live = self?.live else { return }
            Task { await live.replace() }
        }
        connection.serverAnswered = { [weak self] in
            guard let self else { return }
            Outbox.shared.serverAnswered(LocalStore.server(self.baseURL))
        }
        restore()
    }

    /// The same selected origin is available before SwiftUI creates a scene.
    nonisolated static var configuredBaseURL: URL? {
#if DEBUG
        if let at = ProcessInfo.processInfo.arguments.firstIndex(of: "--conversation-stub"), ProcessInfo.processInfo.arguments.indices.contains(at + 1),
           let local = SettingsServerAddress.fixtureOrigin(ProcessInfo.processInfo.arguments[at + 1]) {
            // A SpringBoard notification response does not keep XCTest's launch arguments, so the
            // DEBUG fixture selection must be persisted.
            SettingsServerAddress.save(local)
            return local
        }
        if ProcessInfo.processInfo.arguments.contains("--conversation-smoke") {
            return URL(string: "http://127.0.0.1:1")!
        }
#endif
        return SettingsServerAddress.saved()
    }

    /// A failed check never replaces local work with setup.
    static func openSavedHome(session: URLSession = .shared) -> AppStore? {
        configuredBaseURL.map { AppStore(baseURL: $0, session: session) }
    }

    /// A background reply can finish a check while the scene is suspended.
    func adoptSavedMove() {
        guard let saved = SettingsServerAddress.selection(), let proof = saved.location,
              saved.address != baseURL, SettingsServerAddress.latest(baseURL) == proof.address else { return }
        homeChanges += 1
        configure(baseURL: proof.address)
    }

    struct MoveQuestion {
        let original: SavedHome
        let announcement: HomeLocation.Answer
        let destination: URL
    }

    var moveQuestion: MoveQuestion?

    func checkSavedHome(first: HomeLocation.Reply? = nil) async -> MoveQuestion? {
        guard let saved = SettingsServerAddress.selection(), saved.address == baseURL,
              baseURL.scheme == "https", !NativeBuildGate.requiresUpdate(baseURL) else { return nil }
        let change = homeChanges
        let probe = HomeLocation.probeSession(session)
        do {
            if let known = saved.location {
                guard let first else {
                    try await client.verifyHome(fresh: false)
                    return nil
                }
                let proof = try await known.resolve(session: probe, first: first)
                guard change == homeChanges else { return nil }
                try SettingsServerAddress.confirm(proof, replacing: saved)
                if proof.address != baseURL { configure(baseURL: proof.address) }
            } else {
                let answer: HomeLocation.Reply
                if let first { answer = first }
                else { answer = try await HomeLocation.ask(baseURL, session: probe) }
                guard !Task.isCancelled, change == homeChanges, saved == SettingsServerAddress.selection() else { return nil }
                switch answer {
                case .active(let proof): try SettingsServerAddress.confirm(proof, replacing: saved)
                case .moved(let announcement, let destination):
                    return MoveQuestion(original: saved, announcement: announcement, destination: destination)
                }
            }
        } catch {
        }
        return nil
    }

    enum HomeChange: Equatable {
        case changed
        case kept(HomeCheck.Problem)
        case dropped
    }
    private var homeChanges = 0

    /// The new home answers first. Saved work stays on this iPhone, apart for each home.
    func changeHome(to home: URL, move: MoveQuestion? = nil) async -> HomeChange {
        homeChanges += 1
        let change = homeChanges
        if let move {
            guard home == move.destination else { return .dropped }
            return await acceptMove(move, change: change)
        }
        // For the same address, a new start of its live updates would wait for the next
        // foreground.
        if home.absoluteString == baseURL.absoluteString { return .changed }
        if LocalStore.origin(home) == LocalStore.origin(baseURL) { return .changed }
        // A Connect link can open its question before the launch check finds a move. Ask the old
        // address alongside the normal check; only its own hint can carry the drafts.
        async let answer = HomeCheck.ask(home, session: session)
        if let saved = SettingsServerAddress.selection(), saved.address == baseURL, saved.location == nil,
           saved.address.scheme == "https",
           case .moved(let announcement, let destination)? = try? await HomeLocation.ask(saved.address, session: HomeLocation.probeSession(session)),
           LocalStore.origin(destination) == LocalStore.origin(home) {
            let question = MoveQuestion(original: saved, announcement: announcement, destination: destination)
            return await acceptMove(question, change: change)
        }
        let checked = await answer
        guard change == homeChanges, !Task.isCancelled else { return .dropped }
        switch checked {
        case .failed(let problem): return .kept(problem)
        case .ready(let newDeviceID, let proof):
            let previous = SettingsServerAddress.selection()
            let same = proof.map { previous?.accepts($0) == true } ?? false
            if same && newDeviceID != nil { return .kept(.refused) }
            do {
                try SettingsServerAddress.select(SavedHome(address: home, location: proof), newDeviceID: newDeviceID)
            } catch { return .kept(.unreachable) }
            DeviceRemoval.startAgain()
            configure(baseURL: home)
#if os(iOS)
            // The share sheet and its suggestions must not name Managers of the old home.
            if !same { ShareSuggestion.forgetHome() }
#endif
            return .changed
        }
    }

    private func acceptMove(_ move: MoveQuestion, change: Int) async -> HomeChange {
        guard change == homeChanges, !Task.isCancelled, move.original.address == baseURL,
              move.original == SettingsServerAddress.selection() else { return .dropped }
        let home = move.destination
        do {
            let reply = try await HomeLocation.ask(home, session: HomeLocation.probeSession(session))
            guard case .active(let proof) = reply, proof.id == move.announcement.server_id,
                  proof.number > move.announcement.move_number else { return .kept(.unreachable) }
            guard change == homeChanges, !Task.isCancelled,
                  move.original == SettingsServerAddress.selection() else { return .dropped }
            try SettingsServerAddress.select(SavedHome(address: home, location: proof), originalAddress: baseURL)
            configure(baseURL: home)
            return .changed
        } catch { return .kept(.unreachable) }
    }

    private func configure(baseURL: URL) {
        let sameHome = LocalStore.server(self.baseURL) == LocalStore.server(baseURL)
        moveQuestion = nil
        closeStreams()
        endPulls(through: .max)
        let previous = live
        Task { await previous.retire() }
        runGeneration += 1
        displayGeneration += 1
        displaySaveTask?.cancel(); displaySaveTask = nil; pendingDisplays = [:]; lastDisplaySave = .distantPast
        // The address becomes the new home here, in memory and on disk together. Everything
        // below belongs to the new home.
        self.baseURL = baseURL
        serverConnection.configure(server: baseURL)
        homeCompatibility = HomeCompatibility()
        live = LiveSocket(api: APIClient(baseURL: baseURL, session: session, serverConnection: serverConnection, homeCompatibility: homeCompatibility), transport: liveTransport)
        resources.configure(api: client)
        viewState = .opening
        guard !sameHome else { return }
#if canImport(UIKit)
        smallPictures.reset()
        connectionCatalog.reset()
#endif
        sidebarCards = SidebarCards()
        memory.reset()
        for id in archives.leaving.union(archives.failures.keys) { archives.forget(id) }
        updateActions.reset()
        workerTypes.close()
        managers = []; tickets = []; workspaceLoaded = false; workspaceHidden = [:]; workspaceSettled = []; workspaceView = nil; chiefSignal = nil; counts = nil; workingTickets = nil; lastWorkingCrews = nil; view = nil
        presentation = nil; recordStamps = [:]; viewFreshAt = nil
        errors = [:]
        updateScope(opening: false)
        restore()
    }

    /// After Remove: nothing this store started may save again.
    func retire() {
        // A new home that answers late must not be saved after the erase.
        homeChanges += 1
        runGeneration += 1
        displayGeneration += 1
        displaySaveTask?.cancel(); displaySaveTask = nil; pendingDisplays = [:]
        workerTypes.close()
        // The change signal asks again by itself, so it stops here too.
        resources.stop()
        closeStreams()
    }

    // MARK: Saved views

    /// The reduced saved display is replaceable and must never supply a stream base.
    private var pendingDisplays: [String: ViewSnapshot] = [:]
    private var displaySaveTask: Task<Void, Never>?
    private var displayEncodingTask: Task<Void, Never>?
    private var lastDisplaySave = Date.distantPast
    private var displayGeneration = 0
    private var displayCheckpointSequence = 0
    private func savedViewID(_ name: String) -> String { SettingsServerAddress.storage(baseURL).absoluteString + "/api/navigation/view/snapshot#" + name }

    private func restore() {
        let server = LocalStore.server(baseURL)
        var restored = Date.distantPast
        for name in ["workspace", "latest"] {
            guard let record = try? LocalStore.shared.record(server: server, kind: "cache", id: savedViewID(name)),
                  record.updated > Date.now.addingTimeInterval(-DisplayCacheConfiguration.maximumAge), record.updated >= restored,
                  let snapshot = try? APIClient.decoder().decode(ViewSnapshot.self, from: record.payload),
                  snapshot.wireVersion == NavigationViewVersion.wire,
                  snapshot.projectionVersion == NavigationViewVersion.projection else { continue }
            admit(snapshot.savedDisplay, persist: false, request: nil)
            viewFreshAt = record.updated; restored = record.updated
        }
    }

    private func checkpointNavigation(_ snapshot: ViewSnapshot) {
        // "workspace" is the last view that lists the Managers. "latest" is for a newer view without them.
        if snapshot.window("rail_parents") != nil { pendingDisplays = ["workspace": snapshot] }
        else { pendingDisplays["latest"] = snapshot }
        let delay = max(0, DisplayCacheConfiguration.checkpointInterval - Date().timeIntervalSince(lastDisplaySave))
        guard displaySaveTask == nil else { return }
        let generation = displayGeneration
        displaySaveTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            guard let self, generation == self.displayGeneration else { return }
            self.displaySaveTask = nil
            await self.saveNavigationDisplay()
        }
    }
    func saveNavigationDisplay() async {
        displaySaveTask?.cancel(); displaySaveTask = nil
        // An explicit checkpoint also waits for the automatic checkpoint already
        // in progress, so a following disk barrier includes its admitted bytes.
        await displayEncodingTask?.value
        let displays = pendingDisplays
        guard !displays.isEmpty else { return }
        pendingDisplays = [:]; lastDisplaySave = .now
        displayCheckpointSequence += 1
        let sequence = displayCheckpointSequence, generation = displayGeneration
        let server = LocalStore.server(baseURL)
        let ids = displays.keys.reduce(into: [String: String]()) { $0[$1] = savedViewID($1) }
        let task = Task { [weak self] in
            let encoded = await Task.detached(priority: .utility) {
                let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase; encoder.outputFormatting = .sortedKeys
                return displays.compactMap { name, snapshot -> (String, Data)? in
                    guard let data = try? encoder.encode(snapshot.savedDisplay) else { return nil }
                    return (name, data)
                }
            }.value
            guard let self, generation == self.displayGeneration, sequence == self.displayCheckpointSequence else { return }
            // The newer view is saved last, so it has the later date.
            for (name, data) in encoded.sorted(by: { $0.0 > $1.0 }) {
                guard let id = ids[name] else { continue }
                LocalStore.shared.enqueueCacheResponse(server: server, id: id, data: data)
            }
        }
        displayEncodingTask = task
        await task.value
        if sequence == displayCheckpointSequence { displayEncodingTask = nil }
    }

    // MARK: Scope

    /// A withdrawal only narrows the next stream, so leaving a screen puts no view read in front
    /// of the next screen's own.
    func setNavigationDemand(_ name: String, _ windows: [ViewWindowRequest]?) {
        guard demands[name] != windows else { return }
        demands[name] = windows
        updateScope(opening: windows != nil)
    }

    /// When the current stream already carries the record and windows, the new scope waits for
    /// the next stream so no view read precedes the page's first read.
    func setNavigationDemand(_ name: String, selected owner: ViewOwner, windows: [ViewWindowRequest] = []) {
        let unchanged = demands[name] == windows && selections.last.map { $0.name == name && $0.owner == owner } == true
        guard !unchanged else { return }
        let covered = followsChanges && recordStamps[RecordKey(kind: owner.kind, id: owner.id)] != nil
            && windows.allSatisfy { streamRequest?.windows.contains($0) == true }
        demands[name] = windows
        selections.removeAll { $0.name == name }
        selections.append((name, owner))
        updateScope(opening: !covered)
    }

    func withdrawNavigationDemand(_ name: String) {
        guard demands[name] != nil || selections.contains(where: { $0.name == name }) else { return }
        demands[name] = nil
        selections.removeAll { $0.name == name }
        updateScope(opening: false)
    }

    private func updateScope(opening: Bool) {
        let next = NavigationScope.request(demands: demands, selected: selections.last?.owner, previous: viewRequest)
        guard next != viewRequest else { return }
        viewRequest = next
        guard running, opening else { return }
        replaceStream()
    }

    /// A current stream stays followed until the new one's snapshot lands, as the web does.
    private func replaceStream(fresh: Bool = false) {
        guard running else { return }
        if fresh { freshStreamRequested = true }
        guard activeStream != nil, followsChanges else {
            pendingStream?.task.cancel(); pendingStream = nil
            if let activeStream { activeStream.task.cancel() } else { reopenView() }
            return
        }
        guard !replacementScheduled else { return }
        replacementScheduled = true
        Task {
            replacementScheduled = false
            guard running else { return }
            guard let active = activeStream else { reopenView(); return }
            let fresh = freshStreamRequested
            freshStreamRequested = false
            // A replacement that took over meanwhile may already carry this scope.
            guard fresh || active.request != viewRequest else { return }
            pendingStream?.task.cancel()
            pendingStream = openStream(viewRequest)
        }
    }

    private func openStream(_ request: ViewRequest) -> ViewStream {
        streamsOpened += 1
        let id = streamsOpened, api = client
        return ViewStream(id: id, request: request, task: Task { await self.consume(request, api: api, stream: id) })
    }

    private func closeStreams() {
        activeStream?.task.cancel(); pendingStream?.task.cancel()
        activeStream = nil; pendingStream = nil
    }

    private func admit(_ snapshot: ViewSnapshot, persist: Bool = true, request: ViewRequest?) {
        let presentation = NavigationPresentation(snapshot.content.records)
        if let managers = presentation.workspaceManagers(in: snapshot), let tickets = presentation.workspaceTickets(in: snapshot) {
            self.managers = managers; self.tickets = tickets; workspaceLoaded = true; workspaceView = snapshot
            workspaceHidden = Dictionary(snapshot.content.windows.filter { $0.request.section == "rail_tickets" && $0.request.group == "all" }
                .map { ($0.request.owner?.id ?? "chief", max(0, $0.total - $0.members.count)) }, uniquingKeysWith: { first, _ in first })
        }
        if let settled = presentation.workspaceSettledManagers(in: snapshot) { workspaceSettled = settled }
        forgetArchivedManagers()
        chiefSignal = presentation.chief?.signal.conversationSignal
        counts = snapshot.content.counts
        workingTickets = snapshot.content.workingTickets
        rememberWorkingCrews(resolvedWorkingCrews)
        let stamps = Dictionary(snapshot.content.records.compactMap { record in record.stamp.map { (record.key, $0) } }, uniquingKeysWith: { _, latest in latest })
        if stamps != recordStamps { recordStamps = stamps }
        self.presentation = presentation
        view = snapshot
        if persist { viewFreshAt = .now; checkpointNavigation(snapshot) }
    }

    /// Outer nil means that this view does not carry the owner. Inner nil is a
    /// known cleared link, and must not fall back to a saved conversation.
    func currentConversationID(_ owner: ConversationOwner) -> String?? {
        switch owner {
        case .chief:
            guard let chief = presentation?.chief else { return nil }
            return .some(chief.conversationId)
        case .manager(let id):
            guard let manager = presentation?.managersById[id] else { return nil }
            return .some(manager.conversationId)
        case .ticket(let id):
            guard let ticket = presentation?.ticketsById[id] else { return nil }
            return .some(ticket.conversationId)
        }
    }

    func archivedAt(_ managerID: String) -> Double? {
        if let row = presentation?.managersById[managerID] { return row.archivedAt }
        if let page = resources.handle(ManagerResources.detail(managerID)).value { return page.archivedAt }
        return resources.handle(ManagerResources.archived).value?.managers.first { $0.id == managerID }?.archivedAt
    }

    func archivedManager(of owner: ConversationOwner) -> (managerID: String, at: Double)? {
        switch owner {
        case .chief: return nil
        case .manager(let id): return archivedAt(id).map { (id, $0) }
        case .ticket(let id):
            guard let ticket = resources.handle(TicketResources.detail(id)).value?.detail,
                  let managerID = ticket.managerId, let at = ticket.managerArchivedAt else { return nil }
            return (managerID, at)
        }
    }

    func managerDeleted(_ id: String, ticketIDs: [String]) {
        deletedManager = DeletedManager(id: id, ticketIDs: ticketIDs)
        resources.invalidate([ManagerResources.archived.key])
        Task { await refresh() }
    }

    let archives = ManagerArchives()

    func archiveManager(_ id: String) async {
        await archives.archive(id, client: client) {
            await managerArchived(id)
            forgetArchivedManagers()
        }
    }

    private func forgetArchivedManagers() {
        archives.forgetArchived(stillListed: Set((managers + workspaceSettled).map(\.id)))
    }

    private func managerArchived(_ id: String) async {
        resources.invalidate([ManagerResources.archived.key])
        // An archived Manager has no live row when its page opens from Settings.
        await resources.handle(ManagerResources.detail(id)).refresh()
        await refresh()
    }

    /// The live view can bring the restored Manager's row a moment later.
    func restoreManager(_ id: String) async -> String? {
        if let failure = await client.restoreManager(id) { return failure }
        archives.forget(id)
        await resources.handle(ManagerResources.detail(id)).refresh()
        resources.invalidate([ManagerResources.archived.key])
        await refresh()
        return nil
    }

    // MARK: Reload identities

    func ticketStamp(_ id: String) -> String? { recordStamps[RecordKey(kind: "ticket", id: id)] }

    func permitsApproval(server: String, ticket: TicketDetail, proposal: TicketProposal) -> Bool {
        guard LocalStore.server(baseURL) == server else { return false }
        guard let view, let presentation else { return true }
        let item = ReviewItem(reviewItemType: "proposal", ticketId: ticket.id, field: proposal.field,
            title: ticket.title, waitingSince: proposal.createdAt, proposalID: proposal.proposalID)
        return presentation.proposalWaits(item, in: view) != false &&
            !view.content.records.contains { record in
                guard case let .ticket(id, row) = record, id == ticket.id, let holder = row.ceilingHolder else { return false }
                return row.stage != ticket.stage || holder.kind != ticket.ceilingHolder.kind || holder.id != ticket.ceilingHolder.id
            }
    }

    func managerStamp(_ id: String) -> String? { ownerStamp(RecordKey(kind: "manager", id: id), children: .manager(id)) }

    func chiefStamp() -> String? {
        ownerStamp(RecordKey(kind: "chief", id: "chief"), children: .chief).map { $0 + "\n" + (chief.map { $0.label + "\u{1f}" + $0.recap } ?? "") }
    }

    private func ownerStamp(_ key: RecordKey, children owner: ViewOwner) -> String? {
        let identity = NavigationScope.children(of: owner).identity
        guard let own = recordStamps[key], let window = view?.content.windows.first(where: { $0.request.identity == identity }) else { return nil }
        return ([own, String(window.total)] + window.members.map { $0.id + "=" + (recordStamps[$0] ?? "") }).joined(separator: "\n")
    }

    func withLiveMarks<Row: LiveMarkedWorker>(_ rows: [Row]) -> [Row] {
        guard let presentation else { return rows }
        return rows.map { row in
            guard let live = presentation.ticketsById[row.id] else { return row }
            var row = row
            if let group = live.group { row.group = group }
            row.stage = live.stage
            row.awaitingApproval = live.awaitingApproval
            row.awaitingAgentApproval = live.awaitingAgentApproval
            if let signal = live.signal.conversationSignal { row.conversationSignal = signal }
            if let state = live.agentState { row.agentState = state }
            return row
        }
    }

    // MARK: Following the view

    /// A brief inactive moment, such as Control Center, keeps the streams open; only the
    /// background ends them.
    nonisolated static func follows(_ phase: ScenePhase) -> Bool { phase != .background }

    /// SwiftUI starts the next run before the cancelled one unwinds, so a run clears shared
    /// stream state only while it is the newest run.
    func run() async {
        runGeneration += 1
        let generation = runGeneration
        running = true
        serverConnection.begin()
        let chief = chiefResource, updates = updateResource, drivers = driversResource, accounts = accountsResource, machines = machinesResource, reviewQueue = reviewQueueResource
        chief.acquire(); updates.acquire(); drivers.acquire(); accounts.acquire(); machines.acquire(); reviewQueue.acquire()
        resources.start()
        // Close an earlier run's streams here, so a new run never follows beside them.
        closeStreams()
        viewState = .opening
        let updateReads = Task {
            await UpdateStatusRefresh.follow(current: { updates.value }, refresh: { await updates.refresh() })
        }
        if hasRun { connectionSession += 1 }
        hasRun = true
        defer {
            updateReads.cancel()
            chief.release(); updates.release(); drivers.release(); accounts.release(); machines.release(); reviewQueue.release()
            if runGeneration == generation {
                Task { await saveNavigationDisplay() }
                serverConnection.pause()
                resources.stop(); running = false; closeStreams(); viewState = .opening
                endPulls(through: .max)
            }
        }
        // A socket from before the app left the screen can be dead and still look open.
        await live.replace()
        await followView(generation)
    }

    fileprivate enum ViewStreamEnd { case cancelled, ended(admitted: Bool), refused(admitted: Bool), failed }

    /// Mirrors web/src/lib/navigation/views/owner.ts: one stream per scope generation. A gap, an
    /// obsolete frame, a reset or a closed stream needs a fresh snapshot, which a new stream
    /// sends first.
    private func followView(_ generation: Int) async {
        var failures = 0
        while !Task.isCancelled, generation == runGeneration {
            reconnectRequested = false
            let stream = activeStream ?? openStream(viewRequest)
            activeStream = stream
            let end = await withTaskCancellationHandler { await stream.task.value } onCancel: { stream.task.cancel() }
            if Task.isCancelled || generation != runGeneration { return }
            if activeStream?.id != stream.id { failures = 0; continue }
            activeStream = nil
            if let pending = pendingStream {
                pendingStream = nil
                activeStream = pending
            }
            switch end {
            case .cancelled:
                if followsChanges { viewState = .opening }
                continue
            case .ended(let admitted), .refused(let admitted):
                // A stream that was current reconnects after a second for its fresh
                // snapshot, as the web does: the server closes on change-log gaps, and a
                // repeating gap must not become a loop of full snapshots.
                if admitted { failures = 0 } else { failures += 1 }
            case .failed:
                guard serverConnection.isConnected else {
                    failures = 0; viewState = .reopening
                    continue
                }
                failures += 1
            }
            if failures > 0 { viewState = .reopening } else if followsChanges { viewState = .opening }
            if activeStream != nil { continue }
            await waitForNextView(.seconds(1 << min(max(failures, 1) - 1, 3)))
        }
    }

    private func waitForNextView(_ delay: Duration) async {
        guard !reconnectRequested else { return }
        let wait = Task { _ = try? await Task.sleep(for: delay) }
        viewWait = wait
        await withTaskCancellationHandler { await wait.value } onCancel: { wait.cancel() }
        if viewWait == wait { viewWait = nil }
    }
    private func reopenView() { reconnectRequested = true; viewWait?.cancel() }

    private func consume(_ request: ViewRequest, api: APIClient, stream: Int) async -> ViewStreamEnd {
        let end = await follow(request, api: api, stream: stream)
        if pendingStream?.id == stream { pendingStream = nil }
        // Another stream follows a cancelled one at once, so a pull waits for that one.
        if case .cancelled = end { return end }
        endPulls(through: stream)
        return end
    }

    private func follow(_ request: ViewRequest, api: APIClient, stream: Int) async -> ViewStreamEnd {
        let generation = runGeneration
        // Frames apply to this stream's own snapshot, never to a restored or older view.
        var current: ViewSnapshot?
        var admitted = false
        do {
            for try await (frame, _) in api.navigationViewEvents(request) {
                guard !Task.isCancelled, generation == runGeneration, api.baseURL == baseURL else { return .cancelled }
                if let generation = frame.scopeGeneration, generation != request.scopeGeneration { return .refused(admitted: admitted) }
                guard case .success(let next) = NavigationViewFrames.apply(current, frame) else { return .refused(admitted: admitted) }
                current = next
                if case .checkpoint = frame {
                    if activeStream?.id == stream { viewFreshAt = .now }
                    continue
                }
                if case .snapshot = frame, let pending = pendingStream, pending.id == stream {
                    let replaced = activeStream
                    activeStream = pending; pendingStream = nil
                    replaced?.task.cancel()
                }
                guard activeStream?.id == stream else { continue }
                if case .snapshot = frame {
                    admit(next, request: request)
                    admitted = true
                    endPulls(through: stream)
                    if viewState == .reopening { connectionSession += 1 }
                    viewState = .current
                    errors["Navigation"] = nil
                    Task { await Outbox.shared.drain(api: api); await Outbox.shared.readOpenResults(api: api) }
                } else {
                    admit(next, request: request)
                    Task { await Outbox.shared.readOpenResults(api: api) }
                }
                // A page that waited for the next stream was carried by another screen's
                // window. Once its record leaves this stream, open one with it selected.
                if let owner = selections.last?.owner, request.selected != owner,
                   recordStamps[RecordKey(kind: owner.kind, id: owner.id)] == nil { return .cancelled }
            }
            return Task.isCancelled || generation != runGeneration ? .cancelled : .ended(admitted: admitted)
        } catch {
            if Task.isCancelled || generation != runGeneration || api.baseURL != baseURL { return .cancelled }
            if activeStream?.id == stream { errors["Navigation"] = ServerReadFailure(error) }
            return .failed
        }
    }

    func pull() async {
        guard !Task.isCancelled else { return }
        resources.invalidate([chiefResource.key, updateResource.key, machinesResource.key, reviewQueueResource.key]
            + healthResources.map(\.key))
        isLoading = view == nil && chief == nil
        defer { isLoading = false }
        let api = client
        async let settingsRead: () = readSettings(probing: false)
        if running {
            // A replacement stream already on its way for the current scope brings the fresh
            // snapshot, so a quick second pull shares it and no third stream opens. The same
            // holds for a first stream that waits for a lost connection.
            let after: Int
            if let pending = pendingStream, pending.request == viewRequest { after = pending.id - 1 }
            else if let active = activeStream, !followsChanges { after = active.id - 1 }
            else { after = streamsOpened; replaceStream(fresh: true) }
            serverConnection.tryNow()
            await streamLanded(after: after)
        } else { await readView(from: api) }
        await settingsRead
        guard !Task.isCancelled, api.baseURL == baseURL else { return }
        if errors.isEmpty { Task { await Outbox.shared.drain(api: api) } }
    }

    /// Offline, the stream of this pull fails with the try that the pull asked for, and the pull ends.
    private func streamLanded(after: Int) async {
        let id = UUID()
        let (landed, continuation) = AsyncStream<Void>.makeStream()
        pulls[id] = (after, continuation)
        let limit = Task {
            do { try await Task.sleep(for: .seconds(RequestLimits.standard)) } catch { return }
            continuation.finish()
        }
        defer { limit.cancel(); pulls[id] = nil }
        for await _ in landed {}
    }
    private func endPulls(through stream: Int) {
        for pull in pulls.values where pull.after < stream { pull.landed.finish() }
    }

    func refresh(afterWrite: Bool = true) async {
        guard !Task.isCancelled else { return }
        if afterWrite { resources.invalidate([chiefResource.key, reviewQueueResource.key]) }
        isLoading = view == nil && chief == nil
        defer { isLoading = false }
        if !followsChanges { serverConnection.tryNow(); reopenView() }
        let api = client
        async let settingsRead: () = readSettings(probing: false)
        if !running { await readView(from: api) }
        await settingsRead
        guard !Task.isCancelled, api.baseURL == baseURL else { return }
        if errors.isEmpty { Task { await Outbox.shared.drain(api: api) } }
    }

    func readSettings(probing: Bool) async {
        if probing { await resources.reconcile() }
        else {
            async let chief: Void = chiefResource.refresh()
            async let updates: Void = updateResource.refresh()
            async let machines: Void = machinesResource.refresh()
            async let reviewQueue: Void = reviewQueueResource.refresh()
            await machines
            await withTaskGroup(of: Void.self) { group in
                for handle in healthResources { group.addTask { await handle.refresh() } }
            }
            _ = await (chief, updates, reviewQueue)
        }
    }

    /// A read that starts after this call covers it, so concurrent callers wait for that read
    /// instead of repeating it.
    private func readView(from api: APIClient) async {
        let wanted = viewReadsStarted
        while viewReading {
            do { try await Task.sleep(for: .milliseconds(50)) } catch { return }
        }
        guard viewReadsStarted == wanted, !Task.isCancelled, api.baseURL == baseURL else { return }
        viewReading = true
        viewReadsStarted += 1
        defer { viewReading = false }
        let request = viewRequest
        let generation = runGeneration
        do {
            let (snapshot, _) = try await api.navigationViewSnapshot(request)
            guard !Task.isCancelled, generation == runGeneration, api.baseURL == baseURL else { return }
            guard snapshot.scopeGeneration == request.scopeGeneration else { throw APIError(status: 0, message: "The navigation view answered another scope.") }
            admit(snapshot, request: request)
            errors["Navigation"] = nil
        } catch {
            guard !Task.isCancelled, generation == runGeneration, api.baseURL == baseURL else { return }
            errors["Navigation"] = ServerReadFailure(error)
        }
    }

}
