import Foundation
import ImageIO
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
        // A picture is large, so a short name stands for it while the text fills.
        struct Picture { let name: String, data: String, size: CGSize? }
        var pictures: [String: Picture] = [:], pages: [String: FiledHTML] = [:]
        for (at, address) in card.pictureAddresses.enumerated() where pictures[address] == nil {
            let kind = UTType(filenameExtension: (address as NSString).pathExtension)?.preferredMIMEType ?? "image/png"
            let data = try await files.picture(address)
            pictures[address] = Picture(name: "panels-picture-\(at)-\(UUID().uuidString)", data: "data:\(kind);base64,\(data.base64EncodedString())",
                                        size: CGImageSourceCreateWithData(data as CFData, nil).flatMap(PictureBox.size))
        }
        for address in Set(Self.pages(card)) {
            pages[address] = try await files.html(address)
        }
        // The stricter access counts for a card with the HTML of more than one agent.
        let filed = try await template, isClosed = filed.isClosed || pages.values.contains(where: \.isClosed)
        // A part is a frame with scripts of ours, and they do not run there. The standard look has the same parts.
        if isClosed, !pages.isEmpty { throw StandardLook() }
        let frames = pages.mapValues { page.frame($0.text, theme: theme, holds: .part, films: $0.films) }
        let picture: (String) -> String = { pictures[$0]?.name ?? "" }
        let parts = CardPartHTML(edited: card.editedAt != nil, picture: picture, page: { frames[$0] ?? "" }, size: { pictures[$0]?.size })
        var filled = CardDesign(picture: picture, part: parts.standard).fill(filed.text, card: card)
        // The frame says which picture a person pressed (insideFrame.js).
        for (at, address) in card.pictureAddresses.enumerated() {
            guard let picture = pictures.removeValue(forKey: address) else { continue }
            for quote in ["\"", "'"] {
                filled = filled.replacingOccurrences(of: "src=\(quote)\(picture.name)\(quote)", with: "data-panels-picture=\"\(at)\" src=\(quote)\(picture.data)\(quote)")
            }
            filled = filled.replacingOccurrences(of: picture.name, with: picture.data)
        }
        var result = FiledHTML(text: "<style>\(cardCSS)</style>\(filled)", isClosed: isClosed)
        result.films = filed.films + pages.values.flatMap(\.films)
        return result
    }

    private static func each<Found>(_ parts: [ProposalPart], _ values: [String: PageJSON], _ find: (ProposalPart, PageJSON) -> [Found]) -> [Found] {
        parts.flatMap { part -> [Found] in
            guard let value = values[part.id] else { return [] }
            return part.kind == .items ? value.cardItems.flatMap { each(part.parts ?? [], $0, find) } : find(part, value)
        }
    }
    /// In the order of the parts, for the large view too.
    fileprivate static func pictures(_ card: ProposalCard) -> [StripPicture] {
        each(card.structure, card.values) { part, value in part.kind == .images ? value.cardImages.map { StripPicture($0, label: part.label) } : [] }
    }
    fileprivate static func pages(_ card: ProposalCard) -> [String] {
        each(card.structure, card.values) { part, value in part.kind == .html ? [value["address"].text] : [] }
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
    var htmlAddresses: [String] { [designAddress].compactMap(\.self) + CardDesignSource.pages(self) }
    var pictures: [StripPicture] { CardDesignSource.pictures(self) }
    var pictureAddresses: [String] { pictures.map(\.key) }
}

extension StripPicture {
    init(_ image: CardImage, label: String) {
        self.init(source: .card(image.address), name: image.caption.isEmpty ? label : image.caption, caption: image.caption,
                  fileName: (image.address as NSString).lastPathComponent)
    }
}

struct CardFiles: Sendable {
    let html: @Sendable (String) async throws -> FiledHTML
    let picture: @Sendable (String) async throws -> Data
}
