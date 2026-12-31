import CoreGraphics
import Foundation
import Observation

/// A picture or film that a text shows.
struct StripPicture: Equatable, Sendable {
    enum Source: Equatable, Sendable {
        /// A file of a conversation. `sent` is the phone's own copy, which shows until the home has one.
        case stored(conversation: String, file: String, sent: ConversationSend.Piece? = nil)
        case folder(ArtifactTarget)
        /// A file of a proposal card. It never changes at its address.
        case card(String)
        case sending(ConversationSend.Piece)
    }
    struct Facts: Equatable, Sendable { var size: CGSize?; var isFilm: Bool }

    let source: Source
    var name: String
    var caption = ""
    var fileName: String?
    var isFilm = false
    var size: CGSize?
    /// A link in a text without facts from the home. The strip asks what it is.
    var isUnread = false

    /// One picture has one key, also when two texts show it.
    var key: String {
        switch source {
        case .stored(let conversation, let file, _): Self.path(conversation, file)
        case .folder(let target): "folder:" + target.id
        case .card(let address): address
        case .sending(let piece): "sending:\(piece.fileName ?? "")|\(piece.uploadId ?? "")|\(piece.savedFile?.id ?? "")|\(piece.data?.count ?? 0)"
        }
    }

    func with(_ facts: Facts?) -> Self {
        guard let facts else { return self }
        var copy = self
        copy.size = size ?? facts.size
        if isUnread { copy.isFilm = facts.isFilm }
        return copy
    }

    /// Whether a link in the words names this picture, also by the name of an attached file.
    func isAt(_ url: URL, baseURL: URL) -> Bool {
        switch source {
        case .stored: if ConversationFileLink(url, baseURL: baseURL, label: "")?.id == key { return true }
        case .folder(let target): if ArtifactTarget.from(url, baseURL: baseURL)?.id == target.id { return true }
        case .card(let address): if URL(string: address, relativeTo: baseURL)?.absoluteURL == url.absoluteURL { return true }
        case .sending: break
        }
        return fileName != nil && url.lastPathComponent == fileName && ArtifactLink.sameServer(url, baseURL) && url.pathComponents.count == 2
    }

    static func path(_ conversation: String, _ file: String) -> String { "/api/conversation/conversations/\(conversation)/files/\(file)" }

    /// The picture of a Markdown image. A picture on another site stays in the words.
    init?(address: String, alt: String, baseURL: URL, linked: [String: ConversationItem.LinkedMedia?]? = nil) {
        guard let url = URL(string: address, relativeTo: baseURL)?.absoluteURL else { return nil }
        let words = alt.trimmingCharacters(in: .whitespacesAndNewlines)
        if let file = ConversationFileLink(url, baseURL: baseURL, label: words) {
            let known = linked?[file.id] ?? nil
            self.init(source: .stored(conversation: file.conversation, file: file.file), name: words.isEmpty ? "Picture" : words, caption: words,
                      isFilm: known?.kind == "video", size: Self.size(known?.width, known?.height), isUnread: known == nil)
        } else if let target = ArtifactTarget.from(url, baseURL: baseURL, title: words.isEmpty ? nil : words),
                  ArtifactInlineMedia.isPhoto(target) || ArtifactInlineMedia.isVideo(target) {
            self.init(source: .folder(target), name: target.title, caption: words, isFilm: ArtifactInlineMedia.isVideo(target))
        } else { return nil }
    }

    /// An attached picture or film, or nil for another file.
    init?(_ piece: ConversationBody.Piece, conversationID: String?, sent: ConversationSend.Piece? = nil) {
        let opening = FileOpening.chat(piece.fileName ?? "", image: piece.isImage, video: piece.isVideo)
        guard opening == .image || opening == .video, let conversationID, let file = piece.storedFileId else { return nil }
        self.init(source: .stored(conversation: conversationID, file: file, sent: sent), name: piece.fileName ?? "Picture", caption: piece.caption ?? "", fileName: piece.fileName,
                  isFilm: opening == .video, size: Self.size(piece.width, piece.height))
    }

    init?(sending piece: ConversationSend.Piece) {
        guard piece.piece == "image" else { return nil }
        self.init(source: .sending(piece), name: piece.fileName ?? "Picture", fileName: piece.fileName, size: Self.size(piece.width, piece.height))
    }

    init(source: Source, name: String, caption: String = "", fileName: String? = nil, isFilm: Bool = false, size: CGSize? = nil, isUnread: Bool = false) {
        self.source = source; self.name = name; self.caption = caption; self.fileName = fileName
        self.isFilm = isFilm; self.size = size; self.isUnread = isUnread
    }

    static func size(_ width: Int?, _ height: Int?) -> CGSize? {
        guard let width, let height, width > 0, height > 0 else { return nil }
        return CGSize(width: width, height: height)
    }

    static func unnamed(_ picture: Self, _ place: Int) -> String { "\(picture.isFilm ? "Film" : "Picture") \(place)" }
}

/// The pictures of a message, and what the message holds without them.
struct MessagePictures: Equatable {
    enum Part: Equatable {
        case words(String)
        /// The place of another file in the message.
        case file(Int)
    }
    struct Source: Equatable {
        var pieces: [ConversationBody.Piece] = []
        /// The words of a message without pieces.
        var text = ""
        var attachments: [ConversationSend.Piece] = []
        var linked: [String: ConversationItem.LinkedMedia?]?
        /// The User's own message: its attachments stand above its words.
        var own = false
        var conversationID: String?
        let baseURL: URL
    }
    private(set) var parts: [Part] = []
    private(set) var pictures: [StripPicture] = []

    var words: String { parts.compactMap { if case .words(let text) = $0 { text } else { nil } }.joined(separator: "\n") }

    init(_ source: Source) {
        let pieces = source.pieces.isEmpty && !source.text.isEmpty ? [.init(piece: "text", text: source.text, fileName: nil)] : source.pieces
        let files = pieces.indices.filter { pieces[$0].piece != "text" }
        let sent = Dictionary(uniqueKeysWithValues: files.enumerated().map { ($1, source.attachments.indices.contains($0) ? source.attachments[$0] : nil) })
        if source.pieces.isEmpty { pictures = source.attachments.compactMap(StripPicture.init(sending:)) }
        let order = source.own ? files + pieces.indices.filter { pieces[$0].piece == "text" } : Array(pieces.indices)
        func picture(_ at: Int) -> StripPicture? { StripPicture(pieces[at], conversationID: source.conversationID, sent: sent[at] ?? nil) }
        func stands(_ at: Int) -> Bool { pieces[at].piece == "text" ? !(pieces[at].text ?? "").isEmpty : picture(at) == nil }
        for (place, at) in order.enumerated() {
            let piece = pieces[at], more = order[(place + 1)...].contains(where: stands)
            if piece.piece == "text" {
                let lifted = PictureText.lift(piece.text ?? "", wordsBefore: !parts.isEmpty, wordsAfter: more, firstPlace: pictures.count,
                                              picture: { StripPicture(address: $0, alt: $1, baseURL: source.baseURL, linked: source.linked) }, unnamed: StripPicture.unnamed)
                pictures += lifted.items
                if !lifted.text.isEmpty { parts.append(.words(lifted.text)) }
            } else if let picture = picture(at) {
                pictures.append(picture)
                // The words before an attached picture keep its place.
                if more, case .words(let text)? = parts.last {
                    parts[parts.count - 1] = .words(text + "\n\n[\(StripPicture.unnamed(picture, pictures.count))](<\(picture.key)>)")
                }
            } else { parts.append(.file(at)) }
        }
    }

}

extension ConversationRow {
    /// A reply that the agent still writes.
    var isArriving: Bool { item == nil && id.hasPrefix("live:") }

    func pictures(_ conversationID: String?, baseURL: URL) -> MessagePictures {
        MessagePictures(.init(pieces: pieces, text: isArriving ? ArrivingReply.words(text).words : text, attachments: attachments, linked: item?.linkedMedia, own: own,
                              conversationID: conversationID, baseURL: baseURL))
    }
}

/// Reads a text again only when it changed.
final class PictureMemo<Source: Equatable, Result> {
    private var last: (source: Source, result: Result)?
    func read(_ source: Source, _ make: (Source) -> Result) -> Result {
        if let last, last.source == source { return last.result }
        let result = make(source)
        last = (source, result)
        return result
    }
}

/// The pictures of one text or card, and the one that is open.
@MainActor @Observable final class PictureSet {
    private(set) var pictures: [StripPicture] = []
    private(set) var facts: [String: StripPicture.Facts] = [:]
    var opened: Int?

    /// What each picture turned out to be, so that its next strip has its place at once.
    private static var seen: [String: StripPicture.Facts] = [:]

    var shown: [StripPicture] { shown(pictures) }
    func shown(_ pictures: [StripPicture]) -> [StripPicture] { pictures.map { $0.with(facts[$0.key] ?? Self.seen[$0.key]) } }

    func show(_ pictures: [StripPicture]) { if pictures != self.pictures { self.pictures = pictures } }

    func learn(_ picture: StripPicture, _ found: StripPicture.Facts) {
        guard picture.isUnread || picture.size == nil, facts[picture.key] != found else { return }
        if Self.seen.count > 500 { Self.seen = [:] }
        Self.seen[picture.key] = found
        facts[picture.key] = found
    }

    func open(_ picture: StripPicture) { opened = pictures.firstIndex { $0.key == picture.key } }
    func open(_ url: URL, baseURL: URL) -> Bool {
        guard let at = pictures.firstIndex(where: { $0.isAt(url, baseURL: baseURL) }) else { return false }
        opened = at
        return true
    }
}

/// Keep runs of ordinary pictures together on either side of a comparison.
struct PictureGroup: Identifiable {
    let range: Range<Int>
    let comparison: Bool
    var id: Int { range.lowerBound }

    static func groups(_ pictures: [StripPicture]) -> [Self] {
        var groups: [Self] = [], start = 0
        for index in pictures.indices.dropLast() where pictures[index].caption == "Compare before" &&
            pictures[index + 1].caption == "Compare after" && !pictures[index].isFilm && !pictures[index + 1].isFilm {
            if start < index { groups.append(Self(range: start..<index, comparison: false)) }
            start = index + 2
            groups.append(Self(range: index..<start, comparison: true))
        }
        if start < pictures.count { groups.append(Self(range: start..<pictures.count, comparison: false)) }
        return groups
    }
}
