import SwiftUI
import UIKit

/// The actions of a Ticket, a Manager and The Boss. The ••• sheets and the long-press menus take
/// each name, symbol and rule from here, so both show the same ones.
enum PageAction: String, Identifiable, Sendable {
    case copy, copyLink, backlog, resume, settle, reopen, archive, restore, moveMachine, startingBranch, recheckCleanup, removeBlocker, delete, deleteManager
    var id: String { rawValue }

    var title: String {
        switch self {
        case .copy: "Copy"
        case .copyLink: "Copy link"
        case .backlog: "Backlog ticket"
        case .resume: "Resume ticket"
        case .settle: "Settle"
        case .reopen: "Reopen"
        case .archive: "Archive…"
        case .restore: "Restore"
        case .moveMachine: "Move machine…"
        case .startingBranch: "Starting branch"
        case .recheckCleanup: "Recheck Worker cleanup"
        case .removeBlocker: "Remove blocker"
        case .delete: "Delete ticket…"
        case .deleteManager: "Delete…"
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
        case .reopen, .restore: "arrow.uturn.backward"
        case .archive: "archivebox"
        case .moveMachine: "arrow.left.arrow.right"
        case .startingBranch: "arrow.triangle.branch"
        case .recheckCleanup: "checkmark.shield"
        case .removeBlocker: "xmark"
        case .delete, .deleteManager: "trash"
        }
    }
    var destructive: Bool { self == .delete || self == .deleteManager }

    /// A finished Ticket stays on its machine. Its branch and its cleanup still matter.
    static func ticket(canChange: Bool, backlogged: Bool) -> [[PageAction]] {
        [(canChange ? [backlogged ? .resume : .backlog, .moveMachine] : []) + [.startingBranch], [.recheckCleanup]]
    }
    /// `settled` is nil for The Boss. An archived Manager is also settled. Delete is last and alone.
    static func agent(settled: Bool?, archived: Bool = false) -> [[PageAction]] {
        switch settled {
        case nil: [[.moveMachine]]
        case _ where archived: [[.restore], [.deleteManager]]
        case false?: [[.settle, .archive, .moveMachine], [.deleteManager]]
        case true?: [[.reopen, .archive], [.deleteManager]]
        }
    }

    /// The long-press menus, as groups with a line between them. Delete is last and alone.
    static func ticketMenu(_ group: WorkerGroup) -> [[PageAction]] {
        [[.copy, .copyLink]] + ticket(canChange: group != .done, backlogged: group == .backlogged) + [[.delete]]
    }
    static func agentMenu(settled: Bool?) -> [[PageAction]] { [[.copy, .copyLink]] + agent(settled: settled) }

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
    func pageActionMenu(_ groups: [[PageAction]], radius: CGFloat = PanelsTheme.Radius.md,
                        can: (PageAction) -> Bool, run: @escaping (PageAction) -> Void) -> some View {
        // Read here, so the row redraws its menu when a choice becomes possible again.
        modifier(PageActionMenu(groups: groups, off: Set(groups.joined().filter { !can($0) }), radius: radius, run: run))
    }
}

private struct PageActionMenu: ViewModifier {
    let groups: [[PageAction]]
    let off: Set<PageAction>
    let radius: CGFloat
    let run: (PageAction) -> Void
    @State private var latest = Latest()

    func body(content: Content) -> some View {
        latest.run = run
        return content
            .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: radius))
            .contextMenu { Items(groups: groups, off: off, latest: latest).equatable() }
            .menuOrder(.fixed)
    }

    /// The row redraws on each live update. The menu must not: a tap during its redraw is lost.
    /// So it compares only what it shows, and it finds the newest `run` here.
    @MainActor final class Latest { var run: (PageAction) -> Void = { _ in } }

    struct Items: View, Equatable {
        let groups: [[PageAction]]
        let off: Set<PageAction>
        let latest: Latest
        nonisolated static func == (old: Items, new: Items) -> Bool { old.groups == new.groups && old.off == new.off }
        var body: some View {
            ForEach(groups, id: \.first) { group in
                Section {
                    ForEach(group) { action in
                        Button(action.title, systemImage: action.systemImage, role: action.destructive ? .destructive : nil) { latest.run(action) }
                            .disabled(off.contains(action))
                    }
                }
            }
        }
    }
}

/// Runs the long-press actions of all rows and cards. The shell owns it, so an answer still
/// shows after the User leaves the page or closes the Sidebar.
@MainActor @Observable final class RowActions {
    /// What a menu opens in a sheet.
    struct Opened: Identifiable {
        let action: PageAction
        let target: Principal
        var machineID: String?
        var id: String { "\(action.id)-\(target.id)" }
    }

    fileprivate(set) var opened: Opened?
    /// Rows whose write runs now.
    private var writing: Set<String> = []
    private var rechecking: Set<String> = []
    private var deleting = false

    func isBusy(_ id: String) -> Bool { writing.contains(id) }

    /// The same rules as the web menu. A cleanup check can take a minute, and the row stays open for it.
    func can(_ action: PageAction, _ id: String) -> Bool {
        switch action {
        case .copy, .copyLink: true
        case .moveMachine, .startingBranch, .settle, .reopen, .archive, .restore, .removeBlocker, .deleteManager: !isBusy(id)
        case .backlog, .resume, .recheckCleanup: !isBusy(id) && !rechecking.contains(id)
        case .delete: !isBusy(id) && !rechecking.contains(id) && !deleting
        }
    }

    /// `machineID` is the current machine of a Ticket or The Boss. A Manager's comes from the server.
    func run(_ action: PageAction, on target: Principal, title: String, machineID: String? = nil,
             client: APIClient, refresh: @escaping () async -> Void) {
        let id = target.id
        guard can(action, id) else { return }
        switch action {
        case .copy:
            UIPasteboard.general.string = title
            Haptics.play(.success)
        case .copyLink:
            PageAction.copyLink(to: target, baseURL: client.baseURL)
        case .moveMachine, .startingBranch, .archive, .deleteManager:
            opened = Opened(action: action, target: target, machineID: machineID)
        case .backlog, .resume:
            write(action, id, title) {
                try await client.setTicketBacklogged(client.ticket(id), backlogged: action == .backlog)
                await refresh()
            }
        case .settle, .reopen:
            write(action, id, title) {
                try await client.setManagerSettled(id, settled: action == .settle)
                await refresh()
            }
        case .recheckCleanup:
            rechecking.insert(id)
            Haptics.play(.press)
            Task {
                let answer: String
                do { answer = try await client.recheckWorkerCleanup(id); Haptics.play(.success) }
                catch { answer = ServerActionFailure.message(error); Haptics.play(.error) }
                rechecking.remove(id)
                await tell(action, title, answer)
            }
        case .delete:
            deleting = true; writing.insert(id)
            Task {
                if await client.deleteTicketAfterQuestion(id, title: title) { await refresh() }
                deleting = false; writing.remove(id)
            }
        case .restore, .removeBlocker: break // Their pages run them.
        }
    }

    private func write(_ action: PageAction, _ id: String, _ title: String, _ body: @escaping @MainActor () async throws -> Void) {
        writing.insert(id)
        Haptics.play(.press)
        Task {
            var failure: String?
            do { try await body(); Haptics.play(.success) }
            catch { failure = ServerActionFailure.message(error); Haptics.play(.error) }
            writing.remove(id)
            if let failure { await tell(action, title, failure) }
        }
    }

    /// The answer can come long after the tap, so it names its row.
    private func tell(_ action: PageAction, _ title: String, _ answer: String) async {
        await ConnectQuestion.tell(action.title, "“\(title)”\n\n\(answer)")
    }
}

/// Shows the sheets of the long-press menus. The shell holds it once.
struct RowActionSheets: ViewModifier {
    @Bindable var actions: RowActions
    let store: AppStore
    private var client: APIClient { store.client }

    func body(content: Content) -> some View {
        content.sheet(item: $actions.opened) { opened in
            let id = opened.target.id
            if opened.action == .startingBranch {
                LoadedSheet { try await client.ticket(id) } content: { ticket in
                    StartingBranchSheet(current: ticket.startingBranch) { try await client.setStartingBranch(id, branch: $0) }
                }
            } else if opened.action == .archive || opened.action == .deleteManager {
                ManagerRetirementSheet(opened.action == .archive ? .archive : .delete, managerID: id, store: store)
            } else if opened.target.kind == "manager" {
                LoadedSheet { () async throws -> ManagerDocumentContent in try await client.get(ManagerResources.content(id).key) } content: {
                    WorkMoveSheet(owner: WorkMoveOwner(opened.target), currentMachineID: $0.machineId)
                }
            } else {
                WorkMoveSheet(owner: WorkMoveOwner(opened.target), currentMachineID: opened.machineID)
            }
        }
    }
}

/// A sheet that opens at once and first reads the value that its form starts from.
private struct LoadedSheet<Value: Sendable, Form: View>: View {
    let read: () async throws -> Value
    @ViewBuilder let content: (Value) -> Form
    @State private var value: Value?
    @State private var error: String?

    var body: some View {
        if let value { content(value) } else {
            Group {
                if let error { LoadErrorView(message: error) { await load() }.padding(PanelsTheme.Space.lg) }
                else { ProgressView() }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .presentationDetents([.medium])
            .task { await load() }
        }
    }

    private func load() async {
        do { value = try await read(); error = nil }
        catch { if !Task.isCancelled { self.error = ServerReadFailure.note(error) ?? "This did not load." } }
    }
}
