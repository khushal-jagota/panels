import SwiftUI

/// The rare Ticket actions.
struct TicketActionsSheet: View {
    let ticketID: String
    let ticket: TicketDetail?
    let manifest: TicketWorkerType?
    let client: APIClient
    var loadError: String? = nil
    let onDeleted: () -> Void
    let refresh: () async -> Void
    @State private var action = SheetAction()
    @State private var running: String?
    @State private var progress: String?
    @State private var opened: PageAction?
    @State private var moveStarted = false
    /// The last recheck's answer. The sheet stays open to show it, and stays usable while the check runs.
    @State private var cleanup: String?
    @State private var cleanupFailed = false
    @State private var rechecking = false
    @State private var rechecks = 0
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let live = store.presentation?.ticketsById[ticketID]
        let state = TicketActionState(ticket: ticket, manifest: manifest, liveTerminal: live?.terminal)
        return SheetForm(title: "Ticket", action: action) {
            Section {
                if state.showsChanges {
                    row("Ask for a recap", systemImage: "arrow.clockwise", id: "recap", work: askForRecap)
                        .disabled(state.disabled(.change))
                }
                ForEach(PageAction.ticket(canChange: state.showsChanges, backlogged: ticket?.isBacklogged ?? live?.isBacklogged ?? false).flatMap { $0 }) { item in
                    if item == .backlog || item == .resume {
                        row(item.title, systemImage: item.systemImage, id: "backlog", work: setBacklog)
                            .disabled(state.disabled(.change))
                    } else { pageAction(item).disabled(state.disabled(item == .moveMachine ? .change : .maintenance)) }
                }
                Button { copyLink() } label: { Label(PageAction.copyLink.title, systemImage: PageAction.copyLink.systemImage) }
                    .disabled(state.disabled(.copyLink))
                    .foregroundStyle(.primary).accessibilityIdentifier("ticket-action-copy-link")
            } footer: {
                if let reason = state.reason(store.serverConnection.loss, server: ServerConnectionBanner.serverName(store.baseURL)) {
                    Text(reason)
                } else if ticket == nil, let loadError {
                    Text(loadError)
                    ScreenRetryButton(retry: refresh)
                }
                if let cleanup { Text(cleanup).textSelection(.enabled).foregroundStyle(cleanupFailed ? PanelsTheme.error : PanelsTheme.muted).accessibilityIdentifier("ticket-cleanup-result") }
            }
            Section {
                Button(role: .destructive) {
                    guard let ticket else { return }
                    Task { if await client.deleteTicketAfterQuestion(ticketID, title: InlineMarkdown.label(ticket.title), progress: { progress = $0 }) { onDeleted() } }
                } label: {
                    if let progress {
                        HStack { ProgressView(); Text(progress) }
                    } else {
                        Label(PageAction.delete.title, systemImage: PageAction.delete.systemImage)
                    }
                }
                .tint(PanelsTheme.error)
                .foregroundStyle(PanelsTheme.error)
                .disabled(state.disabled(.maintenance))
                .accessibilityIdentifier("ticket-action-delete")
            }
        }
        .presentationDetents([.medium, .large])
        .task(id: rechecks) { if rechecks > 0 { await recheckCleanup() } }
        .sheet(item: $opened, onDismiss: { if moveStarted { dismiss() } }) { opened in
            if opened == .moveMachine {
                WorkMoveSheet(owner: WorkMoveOwner(Principal(kind: "ticket", id: ticketID)), currentMachineID: ticket?.machineId) { moveStarted = true }
            } else {
                StartingBranchSheet(current: ticket?.startingBranch) { branch in
                    try await client.setStartingBranch(ticketID, branch: branch)
                    await refresh()
                }
            }
        }
        .disabled(progress != nil)
        .interactiveDismissDisabled(progress != nil || action.busy)
    }

    private func row(_ title: String, systemImage: String, id: String, work: @escaping () async throws -> Void) -> some View {
        Button {
            running = id
            Task { if await action.run(work) { dismiss() } }
        } label: {
            HStack { Label(title, systemImage: systemImage); Spacer(); if action.busy && running == id { ProgressView() } }
        }.foregroundStyle(.primary).accessibilityIdentifier("ticket-action-\(id)")
    }

    private func pageAction(_ item: PageAction) -> some View {
        Button {
            guard item == .recheckCleanup else { opened = item; return }
            rechecking = true; cleanup = nil; rechecks += 1; Haptics.play(.press)
        } label: {
            HStack {
                Label(item.title, systemImage: item.systemImage)
                Spacer()
                switch item {
                case .moveMachine: if let ticket { value(TicketMachine.name(ticket.locale, machineId: ticket.machineId, machines: store.machines)) }
                case .startingBranch: if let ticket { value(ticket.startingBranch ?? "Project default") }
                case .recheckCleanup: if rechecking { ProgressView() }
                default: EmptyView()
                }
            }.contentShape(Rectangle())
        }.disabled(item == .recheckCleanup && rechecking).foregroundStyle(.primary).accessibilityIdentifier("ticket-action-\(item.id)")
    }

    private func value(_ text: String) -> some View {
        Text(text).foregroundStyle(PanelsTheme.muted).lineLimit(1).truncationMode(.middle)
    }

    /// The check can take a minute, so it does not hold the sheet as the other actions do.
    private func recheckCleanup() async {
        do {
            let answer = try await client.recheckWorkerCleanup(ticketID)
            guard !Task.isCancelled else { return }
            cleanup = answer; cleanupFailed = false; Haptics.play(.success)
        } catch {
            guard !Task.isCancelled else { return }
            cleanup = ServerActionFailure.message(error); cleanupFailed = true; Haptics.play(.error)
        }
        rechecking = false
    }

    private func askForRecap() async throws {
        let delivery = try await client.requestRecap(target: Principal(kind: "ticket", id: ticketID))
        if let note = delivery.recapNote { throw APIError(status: 0, message: note) }
        await refresh()
    }

    private func setBacklog() async throws {
        guard let ticket else { return }
        try await client.setTicketBacklogged(ticket, backlogged: !ticket.isBacklogged)
        await refresh()
    }

    private func copyLink() {
        PageAction.copyLink(to: Principal(kind: "ticket", id: ticketID), baseURL: client.baseURL)
        dismiss()
    }
}

extension APIClient {
    /// Checks, asks and deletes. The ••• sheet and the long-press menu share it. The question has its
    /// own window, so it shows over any page or sheet. True when the Ticket is gone.
    /// `progress` gets the work that runs now, and nil while the question waits.
    @MainActor func deleteTicketAfterQuestion(_ id: String, title: String, progress: (String?) -> Void = { _ in }) async -> Bool {
        defer { progress(nil) }
        progress("Checking Ticket…")
        var result = await previewDeletion(id)
        while true {
            progress(nil)
            let message = result.message(for: title)
            switch result {
            case .deleted: return true
            case .refused:
                await ConnectQuestion.tell(result.title, message)
                return false
            case .confirm(let preview, _):
                guard await ConnectQuestion.confirm(result.title, message, button: preview.stopRequired ? "Stop and delete" : "Delete", style: .destructive) else { return false }
                progress(preview.stopRequired ? "Stopping Worker and deleting Ticket…" : "Deleting Ticket…")
                result = await deleteTicket(id, confirmed: preview)
            case .unknown:
                guard await ConnectQuestion.confirm(result.title, message, button: "Check again") else { return false }
                progress("Checking Ticket…")
                result = await previewDeletion(id, reason: .check)
            }
        }
    }
}

private extension TicketDeletion {
    var title: String {
        switch self {
        case .confirm(let preview, _): "Delete “\(InlineMarkdown.label(preview.title))”?"
        case .refused: "Ticket not deleted"
        case .unknown: "Deletion status unknown"
        case .deleted: "Ticket deleted"
        }
    }

    /// The question has the title in its heading. The other answers name the Ticket here.
    func message(for name: String) -> String {
        switch self {
        case .confirm(let preview, let changed):
            var text = changed ? "The Ticket changed. Check the details again.\n\n" : ""
            if preview.stopRequired { text += "Regular Staff will stop the Worker first. " }
            text += "This permanently deletes the Ticket, its artifacts and any work you did not push. You cannot undo this."
            if !preview.blocks.isEmpty {
                let titles = preview.blocks.map { "“\(InlineMarkdown.label($0.title))”" }.formatted()
                text += "\n\nThis removes a block on \(titles). Work can start if all other checks pass."
            }
            return text
        case .refused(let reason): return "“\(name)”\n\n\(reason)"
        case .unknown: return "“\(name)”\n\nRegular Staff lost the connection before it could check the result. Check again when you reconnect."
        case .deleted: return ""
        }
    }
}
