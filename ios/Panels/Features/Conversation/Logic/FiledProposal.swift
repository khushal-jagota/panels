import Foundation

/// The line of a filed proposal in a chat.
struct FiledProposal: Equatable {
    let ticketID: String
    let conversationID: String
    let sequence: Int
}

/// What the line opens. The home decides which files the links open and whether the proposal waits.
struct FiledProposalBody: Decodable, Sendable {
    let value: String
    let proposalId: Int?
    let filesWithoutCopy: [String]
    /// A card that this app cannot read leaves the text to show.
    let card: ProposalCard?
    let pages: [ShownPage]?

    private enum CodingKeys: String, CodingKey { case value, proposalId, filesWithoutCopy, card, pages }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        value = try values.decode(String.self, forKey: .value)
        proposalId = try values.decodeIfPresent(Int.self, forKey: .proposalId)
        filesWithoutCopy = try values.decode([String].self, forKey: .filesWithoutCopy)
        card = try? values.decodeIfPresent(ProposalCard.self, forKey: .card)
        pages = try values.decodeIfPresent([ShownPage].self, forKey: .pages)
    }

    func waiting(in ticket: TicketDetail?) -> TicketProposal? {
        ticket?.pendingProposal.flatMap { $0.proposalID == proposalId ? $0 : nil }
    }
}

extension ConversationRow {
    /// Nil also for a line from before its text was kept.
    func filedProposal(in conversationID: String?) -> FiledProposal? {
        guard let conversationID, let body, body.kind == "proposal_filed", let ticketID = body.ticketId, body.text?.isEmpty == false,
              let sequence = item?.sourceSequence else { return nil }
        return FiledProposal(ticketID: ticketID, conversationID: conversationID, sequence: sequence)
    }
}
