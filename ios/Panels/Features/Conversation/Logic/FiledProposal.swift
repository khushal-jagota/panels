import Foundation

/// A proposal as its line in the chat holds it.
struct FiledProposal: Equatable {
    let ticketID: String
    let text: String
    /// In seconds.
    let filedAt: Double

    /// The proposal that waits, if it is this one. An agent can file the same text again, and the line of
    /// the earlier filing is older than the proposal that waits.
    func waiting(in ticket: TicketDetail?) -> TicketProposal? {
        guard let proposal = ticket?.pendingProposal, proposal.body == text, filedAt >= proposal.createdAt else { return nil }
        return proposal
    }
}

extension ConversationRow {
    /// Nil also for a line from before its text was kept.
    var filedProposal: FiledProposal? {
        guard let body, body.kind == "proposal_filed", let ticketID = body.ticketId, let text = body.text, !text.isEmpty,
              let filedAt = item?.createdAt else { return nil }
        return FiledProposal(ticketID: ticketID, text: text, filedAt: filedAt)
    }
}
