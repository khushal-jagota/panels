import Foundation
import UniformTypeIdentifiers

/// The HTML of an author's design, filled with the values of one card. It stands in a sealed page,
/// which can load nothing of the home, so all that it needs goes into it.
struct CardDesignSource {
    let card: ProposalCard
    let page: SealedPage
    /// The text of `card.css`.
    let cardCSS: String

    /// The files that a link in the design can open, as the card spells them.
    var files: Set<String> { Set(Self.links(card.structure, card.values)) }

    func read(_ design: String, theme: SealedPage.Theme, files: CardFiles) async throws -> String {
        async let template = files.html(design)
        var pictures: [String: String] = [:], pages: [String: String] = [:]
        for address in Set(card.pictureAddresses) {
            let kind = UTType(filenameExtension: (address as NSString).pathExtension)?.preferredMIMEType ?? "image/png"
            pictures[address] = "data:\(kind);base64,\(try await files.picture(address).base64EncodedString())"
        }
        for address in Set(Self.addresses(card, .html)) {
            pages[address] = page.frame(try await files.html(address), theme: theme, holds: .part)
        }
        let picture: (String) -> String = { pictures[$0] ?? "" }
        let parts = CardPartHTML(edited: card.editedAt != nil, picture: picture, page: { pages[$0] ?? "" })
        return try await "<style>\(cardCSS)</style>\(CardDesign(picture: picture, part: parts.standard).fill(template, card: card))"
    }

    private static func each<Found>(_ parts: [ProposalPart], _ values: [String: PageJSON], _ find: (ProposalPart, PageJSON) -> [Found]) -> [Found] {
        parts.flatMap { part -> [Found] in
            guard let value = values[part.id] else { return [] }
            return part.kind == .items ? value.cardItems.flatMap { each(part.parts ?? [], $0, find) } : find(part, value)
        }
    }
    fileprivate static func addresses(_ card: ProposalCard, _ kind: ProposalPart.Kind) -> [String] {
        each(card.structure, card.values) { part, value in
            guard part.kind == kind else { return [] }
            return kind == .html ? [value["address"].text] : value.cardImages.map(\.address)
        }
    }
    private static func links(_ parts: [ProposalPart], _ values: [String: PageJSON]) -> [String] {
        each(parts, values) { part, value in
            switch part.kind {
            case .text: CardMarkdownHTML.links(value.text)
            case .table: value.cardRows.joined().flatMap(CardMarkdownHTML.links)
            case .file: [value["address"].text]
            default: []
            }
        }
    }
}

extension ProposalCard {
    /// The design comes first.
    var htmlAddresses: [String] { [designAddress].compactMap(\.self) + CardDesignSource.addresses(self, .html) }
    var pictureAddresses: [String] { CardDesignSource.addresses(self, .images) }
}

/// Reads what a card names by its address at the home. The card itself has no connection.
struct CardFiles: Sendable {
    let html: @Sendable (String) async throws -> String
    let picture: @Sendable (String) async throws -> Data
}
