import SwiftUI
import UIKit

/// The actions of a Ticket, a Manager and The Boss. The ••• sheets and the long-press menus take
/// each name, symbol and rule from here, so both show the same ones.
enum PageAction: String, Identifiable, Sendable {
    case copy, copyLink, backlog, resume, settle, reopen, moveMachine, startingBranch, recheckCleanup, removeBlocker, delete
    var id: String { rawValue }

    var title: String {
        switch self {
        case .copy: "Copy"
        case .copyLink: "Copy link"
        case .backlog: "Backlog ticket"
        case .resume: "Resume ticket"
        case .settle: "Settle"
        case .reopen: "Reopen"
        case .moveMachine: "Move machine…"
        case .startingBranch: "Starting branch"
        case .recheckCleanup: "Recheck Worker cleanup"
        case .removeBlocker: "Remove blocker"
        case .delete: "Delete ticket…"
        }
    }
    var systemImage: String {
        switch self {
        case .copy: "doc.on.doc"
        case .copyLink: "link"
        case .backlog: "pause"
        case .resume: "play"
        // A bare checkmark in a menu reads as "selected".
        case .settle: "checkmark.circle"
        case .reopen: "arrow.uturn.backward"
        case .moveMachine: "arrow.left.arrow.right"
        case .startingBranch: "arrow.triangle.branch"
        case .recheckCleanup: "checkmark.shield"
        case .removeBlocker: "xmark"
        case .delete: "trash"
        }
    }

    /// A finished Ticket stays on its machine. Its branch and its cleanup still matter.
    static func ticket(canChange: Bool, backlogged: Bool) -> [[PageAction]] {
        [(canChange ? [backlogged ? .resume : .backlog, .moveMachine] : []) + [.startingBranch], [.recheckCleanup]]
    }
    /// `settled` is nil for The Boss.
    static func agent(settled: Bool?) -> [PageAction] {
        switch settled {
        case nil: [.moveMachine]
        case false?: [.settle, .moveMachine]
        case true?: [.reopen]
        }
    }

    /// The long-press menus, as groups with a line between them. Delete is last and alone.
    static func ticketMenu(_ group: WorkerGroup) -> [[PageAction]] {
        [[.copy, .copyLink]] + ticket(canChange: group != .done, backlogged: group == .backlogged) + [[.delete]]
    }
    static func agentMenu(settled: Bool?) -> [[PageAction]] { [[.copy, .copyLink], agent(settled: settled)] }

    @MainActor static func copyLink(to target: Principal, baseURL: URL) {
        var url = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)
        url?.fragment = switch target.kind {
        case "chief": "/workspace/chief-of-staff"
        case "manager": "/workspace/manager/\(target.id)"
        default: "/workspace/\(target.id)"
        }
        UIPasteboard.general.url = url?.url
        Haptics.play(.success)
    }
}

extension View {
    /// The system's long-press menu on a row or a card. The system cancels the touch that opens it,
    /// so the release does not open the page, and a swipe still scrolls the list.
    /// The order is fixed: a menu that opens upward must not put Delete first.
    func pageActionMenu(_ groups: [[PageAction]], radius: CGFloat = PanelsTheme.Radius.md, run: @escaping (PageAction) -> Void) -> some View {
        contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: radius))
            .contextMenu {
                ForEach(groups, id: \.first) { group in
                    Section {
                        ForEach(group) { action in
                            Button(action.title, systemImage: action.systemImage, role: action == .delete ? .destructive : nil) { run(action) }
                        }
                    }
                }
            }
            .menuOrder(.fixed)
    }
}

/// Runs the long-press actions of a list. The list owns it, because an action can move or remove its row.
@MainActor @Observable final class RowActions {
    enum Opened: Identifiable {
        case move(Principal, machineID: String?), startingBranch(String, current: String?)
        var id: String {
            switch self {
            case .move(let target, _): "move-\(target.id)"
            case .startingBranch(let id, _): "branch-\(id)"
            }
        }
    }
    struct Answer { let title, message: String }

    private var running: Set<String> = []
    fileprivate var opened: Opened?
    fileprivate var answer: Answer?
    fileprivate let deletion = TicketDeletionRun()

    func isBusy(_ id: String) -> Bool { running.contains(id) || deletion.ticketID == id }

    /// `machineID` is the current machine of a Ticket. A Manager's comes from the server.
    func run(_ action: PageAction, on target: Principal, title: String, machineID: String? = nil,
             store: AppStore, refresh: @escaping () async -> Void) {
        let client = store.client, id = target.id
        switch action {
        case .copy:
            UIPasteboard.general.string = title
            Haptics.play(.success)
        case .copyLink:
            PageAction.copyLink(to: target, baseURL: client.baseURL)
        case .moveMachine where target.kind == "manager":
            work(action, id) { [self] in
                let content: ManagerDocumentContent = try await client.get(ManagerResources.content(id).key)
                opened = .move(target, machineID: content.machineId)
            }
        case .moveMachine:
            opened = .move(target, machineID: machineID)
        case .startingBranch:
            work(action, id) { [self] in opened = .startingBranch(id, current: try await client.ticket(id).startingBranch) }
        case .backlog, .resume:
            work(action, id) {
                try await client.setTicketBacklogged(client.ticket(id), backlogged: action == .backlog)
                await refresh()
            }
        case .settle, .reopen:
            work(action, id) {
                try await client.setManagerSettled(id, settled: action == .settle)
                await refresh()
            }
        case .recheckCleanup:
            work(action, id) { [self] in answer = Answer(title: action.title, message: try await client.recheckWorkerCleanup(id)) }
        case .delete:
            deletion.start(id, client: client) { Task { await refresh() } }
        case .removeBlocker: break // The Ticket page removes its own blockers.
        }
    }

    private func work(_ action: PageAction, _ id: String, _ body: @escaping @MainActor () async throws -> Void) {
        guard running.insert(id).inserted else { return }
        Haptics.play(.press)
        Task {
            defer { running.remove(id) }
            do { try await body(); Haptics.play(.success) }
            catch { answer = Answer(title: action.title, message: error.localizedDescription); Haptics.play(.error) }
        }
    }
}

/// Shows what the long-press actions of a list open: a sheet, an answer or the Delete question.
struct RowActionsHost: ViewModifier {
    @Bindable var actions: RowActions
    let refresh: () async -> Void
    @Environment(AppStore.self) private var store

    func body(content: Content) -> some View {
        content
            .sheet(item: $actions.opened) { opened in
                switch opened {
                case .move(let target, let machineID):
                    WorkMoveSheet(owner: WorkMoveOwner(target), currentMachineID: machineID)
                case .startingBranch(let id, let current):
                    StartingBranchSheet(current: current) { branch in
                        try await store.client.setStartingBranch(id, branch: branch)
                        await refresh()
                    }
                }
            }
            .alert(actions.answer?.title ?? "", isPresented: Binding(
                get: { actions.answer != nil }, set: { if !$0 { actions.answer = nil } }
            ), presenting: actions.answer) { _ in
                Button("OK", role: .cancel) {}
            } message: { Text($0.message) }
            .modifier(TicketDeletionAlert(run: actions.deletion))
    }
}
