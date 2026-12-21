import SwiftUI
import UIKit

/// The rare Ticket actions.
struct TicketActionsSheet: View {
    let ticket: TicketDetail
    let canChange: Bool
    let client: APIClient
    let onDeleted: () -> Void
    let refresh: () async -> Void
    @State private var action = SheetAction()
    @State private var running: String?
    @State private var deletion: TicketDeletion?
    @State private var progress: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        SheetForm(title: "Ticket", action: action) {
            Section {
                if canChange {
                    row("Ask for a recap", systemImage: "arrow.clockwise", id: "recap", work: askForRecap)
                    row(ticket.isBacklogged ? "Resume ticket" : "Backlog ticket", systemImage: ticket.isBacklogged ? "play" : "pause", id: "backlog", work: setBacklog)
                }
                Button { copyLink() } label: { Label("Copy link", systemImage: "doc.on.doc") }
                    .foregroundStyle(.primary).accessibilityIdentifier("ticket-action-copy-link")
            }
            Section {
                Button(role: .destructive) {
                    perform("Checking Ticket…") { await client.previewDeletion(ticket.id) }
                } label: {
                    if let progress {
                        HStack { ProgressView(); Text(progress) }
                    } else {
                        Label("Delete ticket", systemImage: "trash")
                    }
                }
                .tint(PanelsTheme.error)
                .foregroundStyle(PanelsTheme.error)
                .accessibilityIdentifier("ticket-action-delete")
            }
        }
        .presentationDetents([.medium])
        .disabled(progress != nil)
        .interactiveDismissDisabled(progress != nil || action.busy)
        .alert(deletion?.title ?? "", isPresented: Binding(
            get: { deletion != nil }, set: { if !$0 { deletion = nil } }
        ), presenting: deletion) { result in
            switch result {
            case .confirm(let preview, _):
                Button("Cancel", role: .cancel) {}
                Button(preview.stopRequired ? "Stop and delete" : "Delete", role: .destructive) {
                    perform(preview.stopRequired ? "Stopping Worker and deleting Ticket…" : "Deleting Ticket…") {
                        await client.deleteTicket(ticket.id, confirmed: preview)
                    }
                }
            case .unknown:
                Button("Cancel", role: .cancel) {}
                Button("Check again") {
                    perform("Checking Ticket…") { await client.previewDeletion(ticket.id, reason: .check) }
                }
            case .refused, .deleted:
                Button("Close", role: .cancel) {}
            }
        } message: { result in Text(result.message) }
    }

    private func perform(_ label: String, work: @escaping @MainActor () async -> TicketDeletion) {
        guard progress == nil else { return }
        progress = label
        Task {
            let result = await work()
            progress = nil
            if case .deleted = result { onDeleted() }
            else { deletion = result }
        }
    }

    private func row(_ title: String, systemImage: String, id: String, work: @escaping () async throws -> Void) -> some View {
        Button {
            running = id
            Task { if await action.run(work) { dismiss() } }
        } label: {
            HStack { Label(title, systemImage: systemImage); Spacer(); if action.busy && running == id { ProgressView() } }
        }.foregroundStyle(.primary).accessibilityIdentifier("ticket-action-\(id)")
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
        var components = URLComponents(url: client.baseURL, resolvingAgainstBaseURL: false)
        components?.fragment = "/workspace/\(ticket.id)"
        UIPasteboard.general.url = components?.url
        Haptics.play(.success); dismiss()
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
