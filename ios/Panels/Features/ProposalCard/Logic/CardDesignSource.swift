import Foundation
import UniformTypeIdentifiers

/// The filled HTML stands in a sealed page, which can load nothing of the home, so all that it
/// needs goes into it.
struct CardDesignSource {
    let card: ProposalCard
    let page: SealedPage
    let cardCSS: String
    /// This design cannot run closed.
    struct StandardLook: Error {}

    var files: Set<String> { Set(Self.links(card.structure, card.values)) }

    func read(_ design: String, theme: SealedPage.Theme, files: CardFiles) async throws -> FiledHTML {
        async let template = files.html(design)
        var pictures: [String: String] = [:], pages: [String: FiledHTML] = [:]
        for address in Set(card.pictureAddresses) {
            let kind = UTType(filenameExtension: (address as NSString).pathExtension)?.preferredMIMEType ?? "image/png"
            pictures[address] = "data:\(kind);base64,\(try await files.picture(address).base64EncodedString())"
        }
        for address in Set(Self.addresses(card, .html)) {
            pages[address] = try await files.html(address)
        }
        // The stricter access counts for a card with the HTML of more than one agent.
        let filed = try await template, isClosed = filed.isClosed || pages.values.contains(where: \.isClosed)
        // A part is a frame with scripts of ours, and they do not run there. The standard look has the same parts.
        if isClosed, !pages.isEmpty { throw StandardLook() }
        let frames = pages.mapValues { page.frame($0.text, theme: theme, holds: .part) }
        let picture: (String) -> String = { pictures[$0] ?? "" }
        let parts = CardPartHTML(edited: card.editedAt != nil, picture: picture, page: { frames[$0] ?? "" })
        return FiledHTML(text: "<style>\(cardCSS)</style>\(CardDesign(picture: picture, part: parts.standard).fill(filed.text, card: card))", isClosed: isClosed)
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

struct CardFiles: Sendable {
    let html: @Sendable (String) async throws -> FiledHTML
    let picture: @Sendable (String) async throws -> Data
}
