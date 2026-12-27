import CoreGraphics
import ImageIO

/// The one size of a picture or film among text, as `web/src/lib/pictureSize.ts` and `pictureStrip.ts` have it.
struct PictureBox: Equatable, Sendable {
    static let height: CGFloat = 160
    /// A phone screen is too narrow to recognize at the height of a computer screen.
    static let uprightHeight: CGFloat = 240
    static let gap: CGFloat = 10
    /// The shape of a picture whose size nobody knows yet: a computer screen.
    private static let usual = CGSize(width: 1600, height: 1000)
    /// A taller picture shows its top. A whole phone screen is wider than this.
    static let tallestShape: CGFloat = 0.42
    /// How much of the next picture the reader must see at the edge, and how much it must hide.
    private static let peek: CGFloat = 20

    let width: CGFloat
    let height: CGFloat
    /// Only the top shows.
    let cut: Bool

    var size: CGSize { CGSize(width: width, height: height) }

    /// The picture at the top of an item fills this box.
    static let cover = Self(width: 240, height: 160, cut: false)
    private init(width: CGFloat, height: CGFloat, cut: Bool) { self.width = width; self.height = height; self.cut = cut }

    /// The whole size of a picture file, as a person sees it.
    static func size(_ source: CGImageSource) -> CGSize? {
        guard let facts = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = facts[kCGImagePropertyPixelWidth] as? Double, let height = facts[kCGImagePropertyPixelHeight] as? Double,
              width > 0, height > 0 else { return nil }
        let isTurned = (facts[kCGImagePropertyOrientation] as? Int ?? 1) >= 5
        return isTurned ? CGSize(width: height, height: width) : CGSize(width: width, height: height)
    }

    /// The limit alone, for a picture inside an author's design (`pictureLimitStyle` of the web).
    static func limitStyle(_ size: CGSize?) -> String {
        let box = Self(size)
        if box.cut { return "width: \(Int(box.width))px; height: \(Int(box.height))px; max-height: none" }
        return "max-height: \(Int(size.map { $0.width < $0.height } == true ? uprightHeight : height))px"
    }

    /// `column` is the room that the text has.
    init(_ size: CGSize?, column: CGFloat = .infinity, scale: CGFloat = 1) {
        let own = size.flatMap { $0.width > 0 && $0.height > 0 ? $0 : nil } ?? Self.usual
        let shape = max(Self.tallestShape, own.width / own.height)
        let limit = (shape < 1 ? Self.uprightHeight : Self.height) * scale
        let drawn = max(1, min(column, limit * shape, own.width))
        width = drawn.rounded(); height = max(1, (drawn / shape).rounded())
        cut = own.width / own.height < Self.tallestShape
    }

    /// Each picture whole and in its own shape, a little smaller if the edge then cuts one, so that the
    /// reader sees that there is more. `clip` is where the strip ends: a card lets it run to its own edge.
    static func strip(_ sizes: [CGSize?], column: CGFloat, clip: CGFloat) -> [Self] {
        if sizes.count == 1 { return [Self(sizes[0], column: column)] }
        let widest = column - gap - peek
        func at(_ scale: CGFloat) -> [Self] { sizes.map { Self($0, column: widest * scale, scale: scale) } }
        var good: [Self]?
        for step in 0...7 {
            let boxes = at(1 - 0.02 * CGFloat(step)), seen = peeks(boxes, clip)
            if seen.all { return boxes }
            if seen.first, good == nil { good = boxes }
        }
        return good ?? at(1)
    }

    static func starts(_ boxes: [Self]) -> [CGFloat] {
        var at: CGFloat = 0
        return boxes.map { box in defer { at += box.width + gap }; return at }
    }

    /// Whether the edge cuts a picture at the start, and wherever the reader stops.
    private static func peeks(_ boxes: [Self], _ clip: CGFloat) -> (first: Bool, all: Bool) {
        let starts = starts(boxes), total = (starts.last ?? 0) + (boxes.last?.width ?? 0)
        func seen(_ from: CGFloat) -> Bool {
            let edge = from + clip
            return edge >= total || zip(starts, boxes).contains { $0 + peek <= edge && edge <= $0 + $1.width - peek }
        }
        return (seen(0), starts.allSatisfy(seen))
    }

    /// The pictures that a strip loads: the ones in view and the next one.
    static func loads(_ boxes: [Self], from offset: CGFloat, clip: CGFloat) -> Range<Int> {
        let starts = starts(boxes)
        let first = zip(starts, boxes).enumerated().first { $1.0 + $1.1.width > offset }?.offset ?? 0
        let last = starts.lastIndex { $0 < offset + clip } ?? 0
        return min(first, last)..<min(boxes.count, max(first, last) + 2)
    }
}
