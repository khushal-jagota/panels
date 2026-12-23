import Foundation
import Observation

enum DecisionSheet: String, Identifiable { case approve, reviewer; var id: String { rawValue } }

@MainActor @Observable final class TicketDecisionState {
    typealias Snapshot = ReviewDecision.Snapshot
    let noteAttachments = ComposerDraft()
    var sheet: DecisionSheet?
    var noteFocused = false
    var busyAction: String?
    var error: String?
    var savedDecision: OutgoingStore.Summary?
    var returned: ReturnedDecision? { savedDecision.flatMap { $0.refused ? ReturnedDecision($0) : nil } }
    var snapshot: Snapshot?
    var current: TicketDetail?
    private var server: String? { noteAttachments.filesDraft.server }
    private var preparing = false

    var pending: Bool {
        savedDecision.map { !$0.refused } ?? false
    }

    func load(presentation: TicketPresentation, proposal: TicketProposal, api: APIClient) {
        current = presentation.ticket
        if !matches(presentation: presentation, proposal: proposal, api: api) {
            sheet = nil
            noteAttachments.restoreNote(api: api, ticket: presentation.ticket, proposal: proposal, takesRefused: true)
            busyAction = nil; error = nil; snapshot = nil; preparing = false
        }
        refresh(ticketID: presentation.ticket.id, proposal: proposal)
    }

    func matches(presentation: TicketPresentation, proposal: TicketProposal, api: APIClient) -> Bool {
        let id = DecisionGuidance.draftIdentity(ticketID: presentation.ticket.id, proposal: proposal)
        return server == LocalStore.server(api.baseURL) && noteAttachments.voiceDraftID == id + ":guidance"
    }

    func refresh(ticketID: String, proposal: TicketProposal) {
        guard let server else { return }
        let facts = (try? LocalStore.shared.outgoing.decisionSummaries(server: server, ticketID: ticketID)) ?? []
        savedDecision = facts.last {
            $0.proposalField == proposal.field && $0.proposalID == proposal.proposalID && $0.proposalCreatedAt == proposal.createdAt
        }
        if !pending && !preparing { busyAction = nil }
    }

    func undo() async {
        guard let server, let savedDecision, savedDecision.canUndo else { return }
        _ = try? await Outbox.shared.undoDecision(savedDecision.id, server: server)
    }

    func capture(presentation: TicketPresentation, proposal: TicketProposal, api: APIClient) -> Snapshot {
        let value = Snapshot(api: api, ticket: presentation.ticket, proposal: proposal,
            manifest: ReviewWorkerManifest(workflow: presentation.manifest), final: presentation.finalApproval,
            note: noteAttachments, text: noteAttachments.draft, fallbackLabel: proposal.field)
        snapshot = value
        return value
    }

    func approve(_ snapshot: Snapshot, ceiling: String? = nil, holder: Principal? = nil, isCurrent: () -> Bool) async throws {
        try await save(snapshot, sendBack: false, ceiling: ceiling, holder: holder, isCurrent: isCurrent)
    }

    func sendBack(_ snapshot: Snapshot) async throws {
        guard snapshot.proposal.allowsSendBack, snapshot.ticket.canSendBack else { return }
        try await save(snapshot, sendBack: true)
    }

    private func save(_ snapshot: Snapshot, sendBack: Bool, ceiling: String? = nil, holder: Principal? = nil,
                      isCurrent: () -> Bool = { true }) async throws {
        let changed = APIError(status: 0, message: "The proposal changed. Review it again.")
        func sameNote() -> Bool { server == snapshot.server && noteAttachments.voiceDraftID == snapshot.identity + ":guidance" }
        guard sameNote() else { throw changed }
        guard busyAction == nil else { throw CancellationError() }
        busyAction = sendBack ? "back" : "approve"
        preparing = true
        error = nil
        defer { if sameNote() { preparing = false } }
        do {
            try await snapshot.save(note: noteAttachments, sendBack: sendBack, ceiling: ceiling, holder: holder, changed: changed, isCurrent: {
                sameNote() && current.map(snapshot.matches) == true && isCurrent()
            }, didSave: {
                if sameNote() { refresh(ticketID: snapshot.ticket.id, proposal: snapshot.proposal) }
            })
        } catch {
            guard sameNote() else { throw changed }
            busyAction = nil
            self.error = error.localizedDescription
            throw error
        }
    }
}
