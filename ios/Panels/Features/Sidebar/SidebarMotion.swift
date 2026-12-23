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
