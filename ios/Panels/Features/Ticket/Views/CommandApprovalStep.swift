import SwiftUI

/// The question for a command of this Ticket, in its open step. It is the card of the chat, so an
/// answer here is an answer there.
struct CommandApprovalStep: View {
    let ticket: TicketDetail
    @Environment(AppStore.self) private var store
    @State private var decision = ReviewAskDecision()
    private var resource: ResourceHandle<TicketCommandApproval> { store.resources.handle(TicketResources.commandApproval(ticket.id)) }

    var body: some View {
        Group {
            if let card = resource.value?.card, let permission = card.connectionPermission, Outbox.shared.closedCards[permission.askId] == nil {
                AgentAskForm(decision: decision, textLimit: 280, current: { true }, reload: {}, resolved: { Haptics.play(.success) })
                    .onChange(of: permission, initial: true) { _, permission in
                        // The card can stand in the chat of another agent. The home finds it by its ID.
                        decision.loadConnection(.init(isRunning: true, pendingPermissionAsk: permission, pendingUserInput: nil),
                                                id: ticket.conversationId ?? "ticket:\(ticket.id)", owner: .ticket(ticket.id), api: store.client)
                    }
                    .id(permission.askId)
                    .accessibilityElement(children: .contain).accessibilityIdentifier("ticket-command-approval")
            }
        }
        .resourceDemand(resource)
    }
}
