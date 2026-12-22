import SwiftUI

/// The rare Ticket actions.
struct TicketActionsSheet: View {
    let ticket: TicketDetail
    let canChange: Bool
    let client: APIClient
    let onDeleted: () -> Void
    let refresh: () async -> Void
    @State private var action = SheetAction()
    @State private var running: String?
    @State private var deletion = TicketDeletionRun()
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
        SheetForm(title: "Ticket", action: action) {
            Section {
                if canChange {
                    row("Ask for a recap", systemImage: "arrow.clockwise", id: "recap", work: askForRecap)
                }
                ForEach(PageAction.ticket(canChange: canChange, backlogged: ticket.isBacklogged).flatMap { $0 }) { item in
                    if item == .backlog || item == .resume {
                        row(item.title, systemImage: item.systemImage, id: "backlog", work: setBacklog)
                    } else { pageAction(item) }
                }
                Button { copyLink() } label: { Label(PageAction.copyLink.title, systemImage: PageAction.copyLink.systemImage) }
                    .foregroundStyle(.primary).accessibilityIdentifier("ticket-action-copy-link")
            } footer: {
                if let cleanup { Text(cleanup).textSelection(.enabled).foregroundStyle(cleanupFailed ? PanelsTheme.error : PanelsTheme.muted).accessibilityIdentifier("ticket-cleanup-result") }
            }
            Section {
                Button(role: .destructive) {
                    deletion.start(ticket.id, client: client, onDeleted: onDeleted)
                } label: {
                    if let progress = deletion.progress {
                        HStack { ProgressView(); Text(progress) }
                    } else {
                        Label(PageAction.delete.title, systemImage: PageAction.delete.systemImage)
                    }
                }
                .tint(PanelsTheme.error)
                .foregroundStyle(PanelsTheme.error)
                .accessibilityIdentifier("ticket-action-delete")
            }
        }
        .presentationDetents([.medium, .large])
        .task(id: rechecks) { if rechecks > 0 { await recheckCleanup() } }
        .sheet(item: $opened, onDismiss: { if moveStarted { dismiss() } }) { opened in
            if opened == .moveMachine {
                WorkMoveSheet(owner: WorkMoveOwner(Principal(kind: "ticket", id: ticket.id)), currentMachineID: ticket.machineId) { moveStarted = true }
            } else {
                StartingBranchSheet(current: ticket.startingBranch) { branch in
                    try await client.setStartingBranch(ticket.id, branch: branch)
                    await refresh()
                }
            }
        }
        .disabled(deletion.progress != nil)
        .interactiveDismissDisabled(deletion.progress != nil || action.busy)
        .modifier(TicketDeletionAlert(run: deletion))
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
                case .moveMachine: value(TicketMachine.name(ticket.locale, machineId: ticket.machineId, machines: store.machines))
                case .startingBranch: value(ticket.startingBranch ?? "Project default")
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
            let answer = try await client.recheckWorkerCleanup(ticket.id)
            guard !Task.isCancelled else { return }
            cleanup = answer; cleanupFailed = false; Haptics.play(.success)
        } catch {
            guard !Task.isCancelled else { return }
            cleanup = error.localizedDescription; cleanupFailed = true; Haptics.play(.error)
        }
        rechecking = false
    }

    private func askForRecap() async throws {
        let delivery = try await client.requestTicketRecap(ticket.id)
        if let note = delivery.note { throw APIError(status: 0, message: note) }
        await refresh()
    }

    private func setBacklog() async throws {
        try await client.setTicketBacklogged(ticket, backlogged: !ticket.isBacklogged)
        await refresh()
    }

    private func copyLink() {
        PageAction.copyLink(to: Principal(kind: "ticket", id: ticket.id), baseURL: client.baseURL)
        dismiss()
    }
}

/// Deletes a Ticket: check, ask, delete. The ••• sheet and the long-press menu share it.
@MainActor @Observable final class TicketDeletionRun {
    /// What runs now. Nil while the question waits for an answer.
    private(set) var progress: String?
    fileprivate var result: TicketDeletion?
    private var request: (id: String, client: APIClient, onDeleted: () -> Void)?

    /// The Ticket that a check or a delete runs for.
    var ticketID: String? { progress == nil ? nil : request?.id }

    func start(_ id: String, client: APIClient, onDeleted: @escaping () -> Void) {
        guard progress == nil else { return }
        request = (id, client, onDeleted)
        check(.initial)
    }

    fileprivate func check(_ reason: APIClient.DeletionRead) {
        perform("Checking Ticket…") { await $1.previewDeletion($0, reason: reason) }
    }

    fileprivate func delete(_ preview: TicketDeletionPreview) {
        perform(preview.stopRequired ? "Stopping Worker and deleting Ticket…" : "Deleting Ticket…") {
            await $1.deleteTicket($0, confirmed: preview)
        }
    }

    private func perform(_ label: String, work: @escaping @MainActor (String, APIClient) async -> TicketDeletion) {
        guard progress == nil, let request else { return }
        progress = label
        Task {
            let result = await work(request.id, request.client)
            progress = nil
            if case .deleted = result { request.onDeleted() }
            else { self.result = result }
        }
    }
}

struct TicketDeletionAlert: ViewModifier {
    let run: TicketDeletionRun
    func body(content: Content) -> some View {
        content.alert(run.result?.title ?? "", isPresented: Binding(
            get: { run.result != nil }, set: { if !$0 { run.result = nil } }
        ), presenting: run.result) { result in
            switch result {
            case .confirm(let preview, _):
                Button("Cancel", role: .cancel) {}
                Button(preview.stopRequired ? "Stop and delete" : "Delete", role: .destructive) { run.delete(preview) }
            case .unknown:
                Button("Cancel", role: .cancel) {}
                Button("Check again") { run.check(.check) }
            case .refused, .deleted:
                Button("Close", role: .cancel) {}
            }
        } message: { result in Text(result.message) }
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

    var message: String {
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
        case .refused(let reason): return reason
        case .unknown: return "Regular Staff lost the connection before it could check the result. Check again when you reconnect."
        case .deleted: return ""
        }
    }
}
