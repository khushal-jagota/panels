import SwiftUI

/// The decisions on the opened proposals of one chat. A row that leaves the screen loses its cell, so
/// the thread keeps them.
@MainActor @Observable final class FiledProposalDecisions {
    @ObservationIgnored private var states: [String: TicketDecisionState] = [:]
    func of(_ ticketID: String) -> TicketDecisionState {
        if let state = states[ticketID] { return state }
        let state = TicketDecisionState()
        states[ticketID] = state
        return state
    }
}

/// Follows the Ticket of each opened proposal and shows the approval sheet, also when the row is off screen.
struct FiledProposalDecisionHosts: View {
    let model: ConversationModel
    let openedRows: ConversationOpenedRows
    let decisions: FiledProposalDecisions

    var body: some View {
        let opened = Set(model.threadLayout.compactMap { row in
            row.filedProposal(in: model.conversationID).flatMap { openedRows.isOpen(row).wrappedValue ? $0.ticketID : nil }
        })
        ForEach(opened.sorted(), id: \.self) { FiledProposalDecisionHost(ticketID: $0, decision: decisions.of($0)) }
    }
}

private struct FiledProposalDecisionHost: View {
    let ticketID: String
    let decision: TicketDecisionState
    @Environment(AppStore.self) private var store
    private var resource: ResourceHandle<TicketRead> { store.resources.handle(TicketResources.detail(ticketID)) }

    var body: some View {
        Group {
            if let ticket = resource.value?.detail, let workflow = ticket.workflow {
                Color.clear.modifier(TicketDecisionHost(presentation: TicketPresentation(ticket: ticket, manifest: workflow), decision: decision) {
                    await resource.refreshNow(); await store.refresh()
                })
            }
        }
        .resourceDemand(resource)
    }
}

/// The proposal under its line, as it was filed. While it waits, it has the decisions of the Ticket page.
struct ConversationFiledProposal: View {
    let filed: FiledProposal
    @Environment(AppStore.self) private var store
    @Environment(FiledProposalDecisions.self) private var decisions
    private var resource: ResourceHandle<TicketRead> { store.resources.handle(TicketResources.detail(filed.ticketID)) }
    private var opened: ResourceHandle<FiledProposalBody> { store.resources.handle(TicketResources.filedProposal(filed)) }

    var body: some View {
        let ticket = resource.value?.detail
        Group {
            if let answer = opened.value {
                VStack(alignment: .leading, spacing: 12) { proposal(answer, ticket: ticket) }
            } else if let error = opened.error {
                LoadErrorView(message: error) { await opened.refresh() }
            } else { ProgressView().frame(maxWidth: .infinity, minHeight: 44) }
        }
        .padding(.horizontal, 8).padding(.top, 6).padding(.bottom, 12)
        .resourceDemand(opened)
        .onChange(of: ticket?.recordSha256) { old, _ in
            if old != nil { Task { await opened.refreshNow() } }
        }
    }

    @ViewBuilder private func proposal(_ answer: FiledProposalBody, ticket: TicketDetail?) -> some View {
        let waiting = answer.waiting(in: ticket)
        let decision = decisions.of(filed.ticketID)
        VStack(alignment: .leading, spacing: 12) {
            ProposalContent(card: answer.card, text: answer.value, pages: answer.pages, bleed: 0)
                .environment(\.answersScope, decision.pending ? nil : waiting.map { AnswersScope(server: LocalStore.server(store.baseURL), ticketID: filed.ticketID, proposal: $0) })
            if !answer.filesWithoutCopy.isEmpty {
                Text("No copy was kept of \(answer.filesWithoutCopy.joined(separator: ", ")). The file can be different now, so it has no link here.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if let waiting { CommandRunLine(proposal: waiting, ticketID: filed.ticketID) }
        }
        .modifier(ProseLinkNavigation(dock: waiting.map { .ticketProposal(ticketID: filed.ticketID, source: $0) } ?? .conversation(.ticket(filed.ticketID))))
        if let ticket, let waiting, ticket.managerArchivedAt == nil, let workflow = ticket.workflow {
            if waiting.isBrief {
                WorkerSetupLine(ticket: ticket) { await resource.refreshNow(); await store.refresh() }
            }
            TicketDecisionDock(presentation: TicketPresentation(ticket: ticket, manifest: workflow), proposal: waiting, decision: decision)
        }
    }
}
