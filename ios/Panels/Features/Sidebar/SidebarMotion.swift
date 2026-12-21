import CoreGraphics

/// The Sidebar's two rules for a finger: where the panel sits under it, and which way a
/// release sends it. Offsets run from 0 (hidden) to the panel width (fully open).
enum SidebarMotion {
    /// A release faster than this, in points per second, goes the way the finger moved.
    static let flickSpeed: CGFloat = 300

    /// True when a release leaves the Sidebar open. A flick goes its own way; a slower
    /// release goes to the nearer side.
    static func opens(offset: CGFloat, velocity: CGFloat, width: CGFloat) -> Bool {
        if abs(velocity) > flickSpeed { return velocity > 0 }
        return offset > width / 2
    }

    /// Follow the finger between hidden and fully open.
    static func position(_ raw: CGFloat, width: CGFloat) -> CGFloat {
        min(width, max(0, raw))
    }
}
