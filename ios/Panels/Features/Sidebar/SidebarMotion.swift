import CoreGraphics

enum SidebarMotion {
    static let flickSpeed: CGFloat = 300

    static func opens(offset: CGFloat, velocity: CGFloat, width: CGFloat) -> Bool {
        if abs(velocity) > flickSpeed { return velocity > 0 }
        return offset > width / 2
    }

    static func position(_ raw: CGFloat, width: CGFloat) -> CGFloat {
        min(width, max(0, raw))
    }
}

/// The widths of the Sidebar that stays beside the page on an opened iPhone Duo.
enum SidebarWidth {
    static let start: CGFloat = 264
    static let range: ClosedRange<CGFloat> = 232...396
    /// Only the faces.
    static let faces: CGFloat = 84
    /// Below this, a drag snaps to the faces.
    static let snap: CGFloat = 158
    /// Below this, the Review card shows only its count and icon.
    static let words: CGFloat = 252
    /// The stops that VoiceOver moves between.
    private static let stops: [CGFloat] = [faces, 232, start, 300, 340, 396]

    static func dragged(to raw: CGFloat) -> CGFloat {
        raw < snap ? faces : min(range.upperBound, max(range.lowerBound, raw.rounded()))
    }

    static func next(after width: CGFloat, wider: Bool) -> CGFloat {
        (wider ? stops.first { $0 > width } : stops.last { $0 < width }) ?? width
    }
}
