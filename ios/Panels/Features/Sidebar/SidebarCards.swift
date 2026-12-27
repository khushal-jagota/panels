import Foundation
import Observation

struct SidebarCard: Identifiable, Equatable {
    enum Kind { case problem, version, notice, setup, otherDevice, cleanup }
    enum Size { case large, medium, slim }
    enum Phase: Equatable { case rest, running(String), done }
    enum Action: Equatable {
        case install, retryServer, retryMachines
        case perform(StepAction)
        case setUpMemory
        /// Nil shows the page with every stopped connection.
        case connections(ConnectionAccount?)
    }

    final class StepAction: Equatable {
        let run: @MainActor () -> Void
        init(_ run: @escaping @MainActor () -> Void) { self.run = run }
        static func == (lhs: StepAction, rhs: StepAction) -> Bool { lhs === rhs }
    }

    let id: String
    let kind: Kind
    let size: Size
    var picture: String?
    var title: String
    var line: String?
    var pill: String?
    var action: Action?
    var phase: Phase = .rest
    var expiresAt: Date?
    /// The stopped sign-ins of this card. The × hides these and no later ones.
    var stops: [String] = []
    static let confirmationSeconds: TimeInterval = 8

    var isStep: Bool { kind == .setup || kind == .otherDevice || kind == .cleanup }
    var canClose: Bool { isStep || !stops.isEmpty }
    /// The web app names its pictures the same way.
    var pictureFile: String? {
        picture.flatMap { Bundle.main.path(forResource: $0, ofType: "webp", inDirectory: "sidebar-cards") }
    }
    var priority: Int {
        if phase == .done { return 2 }
        switch kind {
        case .problem: return 0
        case .version: return 1
        case .notice: return 3
        case .setup: return 4
        case .otherDevice: return 5
        case .cleanup: return 6
        }
    }
}

/// Recreating the drawer never advances the queue.
@MainActor @Observable final class SidebarCards {
    private let defaults: UserDefaults
    private var chosenStep: String?
    private var canChoose = true
    private var finished = Set<String>()
    private var requests: [SidebarCard] = []
    private(set) var visible: SidebarCard?
    private(set) var hiddenStops: [String]
    private static let hiddenStopsKey = "sidebar.hidden-stops"
    var confirmation: String? { visible?.phase == .done ? visible?.id : nil }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        hiddenStops = defaults.stringArray(forKey: Self.hiddenStopsKey) ?? []
    }

    func show(_ cards: [SidebarCard]) {
        requests = cards
        // A cover can temporarily withdraw a receipt. Only a new active
        // request with the same ID can make that confirmation eligible again.
        for card in cards where card.phase != .done { finished.remove(card.id) }
        visible = cards.filter { card in
            !finished.contains(card.id) && (!card.isStep ||
                ((canChoose || chosenStep == card.id) && !defaults.bool(forKey: "sidebar.dismissed." + card.id)))
        }.min { $0.priority < $1.priority }
        if let visible, visible.kind != .notice, canChoose {
            canChoose = false
            if visible.isStep { chosenStep = visible.id }
        }
    }

    func dismiss() {
        guard let visible, visible.canClose else { return }
        if visible.isStep {
            defaults.set(true, forKey: "sidebar.dismissed." + visible.id)
        } else {
            hiddenStops = (hiddenStops + visible.stops).suffix(100)
            defaults.set(hiddenStops, forKey: Self.hiddenStopsKey)
            requests.removeAll { $0.id == visible.id }
        }
        show(requests)
    }

    func expire(_ id: String) {
        guard confirmation == id else { return }
        finished.insert(id)
        show(requests)
    }
}

extension SidebarCard {
    /// It stays until the memory is on or the person closes it.
    static func memory(_ view: MemoryView?) -> SidebarCard? {
        guard let view, view.available, !view.agents.isEmpty, [.new, .unfinished].contains(view.setupState) else { return nil }
        let isNew = view.setupState == .new
        return SidebarCard(id: "self-improving-staff", kind: .setup, size: .medium, picture: "self-improving", title: "Give your staff a memory",
                           line: isNew ? "Say things once." : "Not on yet.", pill: isNew ? "Set up" : "Continue", action: .setUpMemory)
    }

    static func stopped(_ accounts: [ConnectionAccount], hidden: [String]) -> SidebarCard? {
        func stop(_ account: ConnectionAccount) -> String { "\(account.accountId):\(Int(account.stoppedAt ?? 0))" }
        let stopped = accounts.filter { $0.isStopped && !hidden.contains(stop($0)) }
        guard let first = stopped.first else { return nil }
        let names = ConnectedService.group(stopped).map(\.name)
        var card = SidebarCard(id: "connections-stopped", kind: .problem, size: .large, picture: "connections-stopped",
                               title: names.count == 1 ? "\(stopped.count) \(names[0]) accounts stopped" : "\(names.count) services stopped",
                               line: names.count < 3 ? names.joined(separator: " and ") : names.prefix(2).joined(separator: ", ") + " and \(names.count - 2) more",
                               pill: "See them", action: .connections(nil), stops: stopped.map(stop))
        if stopped.count == 1 {
            card.picture = "connection-stopped"; card.title = "\(names[0]) stopped"; card.line = "Your agents cannot use it"
            card.pill = "Sign in again"; card.action = .connections(first)
        }
        return card
    }
}

extension PanelsUpdateStatus {
    /// An observed restart gets the full hold when its cover leaves. On a fresh
    /// launch, only the unexpired part of the server receipt counts.
    func sidebarReceipt(observed: String?, now: Date = .now) -> SidebarCard? {
        guard let attempt, attempt.state == "done", attempt.toSha == appSha, !appSha.isEmpty,
              state != "updating", writesAdmitted == true,
              machines.allSatisfy({ machine in
                  machine.attemptId != attempt.attemptId ||
                      (machine.state == "current" && machine.changed != true &&
                       (machine.targetBuildId == nil || machine.buildId == machine.targetBuildId))
              }) else { return nil }
        var card = SidebarCard(id: "updated-" + attempt.attemptId, kind: .version, size: .medium,
                               picture: "update", title: "Updated", phase: .done)
        if observed != attempt.attemptId {
            guard let date = Self.timestamp(attempt.completedAt) else { return nil }
            let deadline = date.addingTimeInterval(SidebarCard.confirmationSeconds)
            guard deadline > now else { return nil }
            card.expiresAt = deadline
        }
        return card
    }

    func sidebarCard(busy: Bool) -> SidebarCard? {
        let progress: SidebarCard.Phase = busy || state == "updating" ? .running("Updating…") : .rest
        if state == "failed" || (state != "updating" && machineFailure != nil) {
            let machine = state == "failed" ? nil : machineFailure
            let retry = machine?.canRetry ?? canRetryServer
            return SidebarCard(id: "failure", kind: .problem, size: .large, picture: "cant-reach",
                               title: machine?.title ?? copy.failed.card, pill: retry ? copy.failed.retry : nil,
                               action: retry ? (machine == nil ? .retryServer : .retryMachines) : nil, phase: progress)
        }
        if isOffered || state == "updating" {
            let behind = phoneIsBehind(Int(NativeBuildGate.build))
            return SidebarCard(id: "update", kind: .version, size: .medium, picture: "update",
                               title: "Update Regular Staff", line: behind ? copy.phone.behind : "Ready now. About a minute.",
                               pill: "Update", action: .install, phase: progress)
        }
        if state == "check_unavailable" {
            return SidebarCard(id: "check", kind: .notice, size: .slim, title: "Can’t check for updates")
        }
        return nil
    }
}
