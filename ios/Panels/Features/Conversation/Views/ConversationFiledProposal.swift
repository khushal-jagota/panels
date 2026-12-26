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
            row.filedProposal.flatMap { openedRows.isOpen(row).wrappedValue ? $0.ticketID : nil }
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

    var body: some View {
        let ticket = resource.value?.detail
        let waiting = filed.waiting(in: ticket)
        let decision = decisions.of(filed.ticketID)
        VStack(alignment: .leading, spacing: 12) {
            if let ticket, let waiting {
                VStack(alignment: .leading, spacing: 12) {
                    ProposalContent(card: waiting.card, text: waiting.body, pages: waiting.pages, bleed: 0)
                        .environment(\.answersScope, decision.pending ? nil : AnswersScope(server: LocalStore.server(store.baseURL), ticketID: ticket.id, proposal: waiting))
                    CommandRunLine(proposal: waiting, ticketID: ticket.id)
                }
                .modifier(ProseLinkNavigation(dock: .ticketProposal(ticketID: ticket.id, source: waiting)))
                if ticket.managerArchivedAt == nil, let workflow = ticket.workflow {
                    if waiting.isBrief {
                        WorkerSetupLine(ticket: ticket) { await resource.refreshNow(); await store.refresh() }
                    }
                    TicketDecisionDock(presentation: TicketPresentation(ticket: ticket, manifest: workflow), proposal: waiting, decision: decision)
                }
            } else {
                SettledProposal(filed: filed, field: ticket?.workflow?.fields.first { $0.label == filed.fieldLabel }?.id)
                    .modifier(ProseLinkNavigation(dock: .conversation(.ticket(filed.ticketID))))
            }
        }
        .padding(.horizontal, 8).padding(.top, 6).padding(.bottom, 12)
    }
}

/// The Ticket keeps the card of a proposal that ended its stage. A replaced one shows as plain text.
private struct SettledProposal: View {
    let filed: FiledProposal
    let field: String?
    @Environment(AppStore.self) private var store

    var body: some View {
        if let field {
            let resource = store.resources.handle(TicketResources.field(filed.ticketID, field))
            let result = resource.value.flatMap { filed.became($0.value) ? $0 : nil }
            ProposalContent(card: result?.card, text: filed.text, pages: result?.pages, bleed: 0).resourceDemand(resource)
        } else {
            ProposalContent(card: nil, text: filed.text, pages: nil, bleed: 0)
        }
    }
}
