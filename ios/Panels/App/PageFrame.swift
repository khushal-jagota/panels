import SwiftUI
import UIKit

/// How the shell shows its page: alone, or beside the Sidebar on an opened iPhone Duo.
@MainActor @Observable final class PageFrame {
    /// The Sidebar stays beside the page.
    private(set) var beside = false
    /// The owner of the chat that is open inside the top page.
    var openChat: ConversationOwner?
    @ObservationIgnored var closeChat: () -> Void = {}
    /// Opens a Manager or The Boss as the Sidebar does.
    @ObservationIgnored var select: (AppDestination) -> Void = { _ in }

    func setBeside(_ next: Bool) { if beside != next { beside = next } }

    /// Only an opened iPhone Duo is a phone with room in both directions. An iPad is not a phone,
    /// and a large iPhone held sideways has a compact height.
    static func fits(idiom: UIUserInterfaceIdiom, width: UserInterfaceSizeClass?, height: UserInterfaceSizeClass?) -> Bool {
        idiom == .phone && width == .regular && height == .regular
    }
}

extension PanelsTheme.Web {
    /// The ground around an open page takes the color of its Manager, as `StageSeams` does on the
    /// web: the deep step over the stage, at `--frame-strength`.
    static func pageGround(_ colour: ColourSteps, scheme: ColorScheme) -> Color {
        guard scheme == .light else { return Color(hex: 0x090909).mix(with: colour.deep, by: 0.7, in: .device) }
        let parts = colour.css[3].dropFirst("oklch(".count).dropLast().split(separator: " ").compactMap { Double($0) }
        return Color(hex: Paper.ground).mix(with: Color(css: "oklch(0.885 \(min(parts[1] * 0.34, 0.055)) \(parts[2]))"), by: 0.45, in: .device)
    }
}

/// The page lies as an inset panel beside the Sidebar. Only values change, so the page stack
/// keeps its identity when the phone opens or closes.
struct PagePanel: ViewModifier {
    let beside: Bool
    /// The Sidebar's width.
    let sidebar: CGFloat
    static let gap: CGFloat = 8

    func body(content: Content) -> some View {
        content
            .padding(.leading, beside ? sidebar + Self.gap : 0)
            .padding([.top, .bottom, .trailing], beside ? Self.gap : 0)
            .ignoresSafeArea(.container, edges: beside ? .all : [])
    }
}

/// The ground around that panel. It lies over the page, so no other iPhone gets a clip.
struct PageGround: Shape {
    var sidebar: CGFloat
    var animatableData: CGFloat { get { sidebar } set { sidebar = newValue } }

    nonisolated func path(in rect: CGRect) -> Path {
        let page = CGRect(x: rect.minX + sidebar + 8, y: rect.minY + 8,
                          width: max(0, rect.width - sidebar - 16), height: max(0, rect.height - 16))
        var path = Path(CGRect(x: rect.minX + sidebar, y: rect.minY, width: max(0, rect.width - sidebar), height: rect.height))
        // The outer corners follow the screen's round corners, 8 points in.
        path.addPath(UnevenRoundedRectangle(topLeadingRadius: 12, bottomLeadingRadius: 12, bottomTrailingRadius: 47,
                                            topTrailingRadius: 47, style: .continuous).path(in: page))
        return path
    }
}

extension View {
    /// A page's content on an opened iPhone Duo is at most 720 points wide, in the middle.
    func besideWidth(_ beside: Bool) -> some View {
        frame(maxWidth: beside ? 720 : nil).frame(maxWidth: beside ? .infinity : nil)
    }
}
