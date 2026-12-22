import Foundation

/// A proposal in parts: what a card draws. `web/src/components/proposalCard` draws the same data.
struct ProposalCard: Codable, Equatable, Sendable {
    let structure: [ProposalPart]
    /// `layout` is a list of parts. `html` is the address of the author's own HTML.
    let design: PageJSON?
    /// By part id. Files and HTML have the address that opens them.
    let values: [String: PageJSON]
    /// After an edit, the HTML parts are from before it.
    let editedAt: Double?

    var designAddress: String? { design?["html"].string }
}

/// An unknown kind fails to decode, so a card from a newer home falls back to the plain text.
struct ProposalPart: Codable, Equatable, Sendable, Identifiable {
    enum Kind: String, Codable, Sendable { case text, number, choice, table, images, file, html, items }
    let id: String
    let kind: Kind
    let label: String
    var unit: String? = nil
    var columns: [String]? = nil
    var parts: [ProposalPart]? = nil
}

struct CardImage: Equatable, Sendable {
    let caption: String
    let address: String
}

extension PageJSON {
    var cardImages: [CardImage] { array.map { CardImage(caption: $0["caption"].text, address: $0["address"].text) } }
    var cardRows: [[String]] { array.map { $0.array.map(\.text) } }
    var cardItems: [[String: PageJSON]] { array.map { if case .object(let values) = $0 { values } else { [:] } } }
}
