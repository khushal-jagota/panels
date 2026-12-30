import SwiftUI
import UIKit

/// How the shell shows its page: alone, or beside the Sidebar on an opened iPhone Duo.
@MainActor @Observable final class PageFrame {
    /// The Sidebar stays beside the page.
    private(set) var beside = false
    /// The chats that are open inside their pages, by their place in the path.
    var chats: [Int: ConversationOwner] = [:]
    /// The place of the chat on the top page.
    var openChatAt: Int?
    /// The owner of the chat that is open inside the top page.
    var openChat: ConversationOwner? { openChatAt.flatMap { chats[$0] } }
    @ObservationIgnored var closeChat: () -> Void = {}
    /// The page belongs to Review, so a task goes back to its card.
    var inReview = false
    /// The place on screen. A page that disappears for another place finds the new place here.
    @ObservationIgnored var place = AppDestination.review
    /// Opens a Manager or The Boss as the Sidebar does.
    @ObservationIgnored var select: (AppDestination) -> Void = { _ in }

    func setBeside(_ next: Bool) { if beside != next { beside = next } }

    @ObservationIgnored private var layout: Bool?
    @ObservationIgnored private var turned = Date.distantPast
    /// The shell calls this before it draws, so a page that this turn makes knows about it.
    func turns(to beside: Bool) {
        if let layout, layout != beside { turned = .now }
        layout = beside
    }
    /// The phone opened or closed just now, and what is on screen keeps its place.
    var turning: Bool { Date.now.timeIntervalSince(turned) < 2 }

    /// Only an opened iPhone Duo is a phone with room in both directions. An iPad is not a phone,
    /// and a large iPhone held sideways has a compact height.
    static func fits(idiom: UIUserInterfaceIdiom, width: UserInterfaceSizeClass?, height: UserInterfaceSizeClass?) -> Bool {
        idiom == .phone && width == .regular && height == .regular
    }
}

extension GeometryProxy {
    /// Where an upright fold divides this view while an iPhone Duo is half open.
    var fold: CGFloat? {
        #if canImport(SwiftUI, _version: 8.0.85)
        if #available(iOS 27.1, *) {
            return reservedRegions(kind: .division).first { $0.isActive && $0.frame.height > $0.frame.width }?.frame.midX
        }
        #endif
        return nil
    }
}

extension EnvironmentValues {
    /// iOS shows the page's bar buttons in a strip at the side, as on an iPhone Duo.
    @Entry var barAtSide = false
}

/// A bar button's icon. In the strip at the side iOS also needs a title.
struct BarIcon: View {
    let title: String
    let systemImage: String
    @Environment(\.barAtSide) private var barAtSide
    init(_ title: String, systemImage: String) { self.title = title; self.systemImage = systemImage }

    var body: some View {
        if barAtSide { Label(title, systemImage: systemImage) } else { Image(systemName: systemImage) }
    }
}

extension View {
    @ViewBuilder func readsBarSide() -> some View {
        #if canImport(SwiftUI, _version: 8.0.85)
        if #available(iOS 27.1, *) { modifier(ReadsBarSide()) } else { self }
        #else
        self
        #endif
    }
}

#if canImport(SwiftUI, _version: 8.0.85)
@available(iOS 27.1, *) private struct ReadsBarSide: ViewModifier {
    @Environment(\.toolbarVerticalEdge) private var edge
    func body(content: Content) -> some View { content.environment(\.barAtSide, edge != nil) }
}
#endif

/// Review draws its own bar. On an iPhone Duo the Sidebar button goes to the strip instead.
struct ReviewSidebarButton<InBar: View, OverPage: View>: ViewModifier {
    let beside: Bool
    @ViewBuilder let inBar: () -> InBar
    @ViewBuilder let overPage: () -> OverPage
    @Environment(\.barAtSide) private var atSide

    func body(content: Content) -> some View {
        content
            .toolbar(atSide ? .automatic : .hidden, for: .navigationBar)
            .toolbar { if atSide, !beside { ToolbarItem(placement: .topBarLeading) { inBar() } } }
            .overlay(alignment: .topLeading) { if !atSide, !beside { overPage() } }
    }
}

extension RegularStaffTheme.Web {
    /// The softer deep steps of `[data-stage-seams]` in `assets/tokens.css`.
    private static let softGrounds = ["colour-1": "oklch(0.255 0.0650 355)", "colour-4": "oklch(0.240 0.0400 170.0)",
                                      "colour-6": "oklch(0.255 0.0850 263.9)", "colour-13": "oklch(0.242 0.0550 300.8)"]
    /// The ground around an open page takes the color of its Manager, as `StageSeams` does on the
    /// web: the deep step over the stage, at `--frame-strength`.
    static func pageGround(_ key: String, scheme: ColorScheme) -> Color {
        let colour = RegularStaffTheme.PageKit.avatarColours[FeltPainter.Look.colourIndex(key)]
        guard scheme == .light else {
            return Color(hex: 0x090909).mix(with: softGrounds[key].map(Color.init(css:)) ?? colour.deep, by: 0.7, in: .device)
        }
        let parts = colour.css[3].dropFirst("oklch(".count).dropLast().split(separator: " ").compactMap { Double($0) }
        return Color(hex: Paper.ground).mix(with: Color(css: "oklch(0.885 \(min(parts[1] * 0.34, 0.055)) \(parts[2]))"), by: 0.45, in: .device)
    }
}

/// The page lies as an inset panel beside the Sidebar. Only values change, so the page stack
/// keeps its identity when the phone opens or closes.
struct BesidePanel: ViewModifier {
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
    /// A page’s content on an opened iPhone Duo is at most 720 points wide between its margins, in the middle.
    func besideWidth(_ beside: Bool) -> some View {
        frame(maxWidth: beside ? 720 + 2 * AgentPageLayout.gutter : nil).frame(maxWidth: beside ? .infinity : nil)
    }
}

/// Where the reader is on a page: its first visible part, and how far into it the screen starts.
/// A new width moves every part, and the page then scrolls to the same words.
@MainActor final class PagePlace {
    static let space = "page-place"
    fileprivate var parts: [UUID: ClosedRange<CGFloat>] = [:]
    fileprivate var width: CGFloat = 0
    private var held: (part: UUID, share: CGFloat, above: CGFloat)?

    fileprivate func read(_ top: CGFloat) {
        guard top > 1, let first = parts.filter({ $0.value.upperBound > top }).min(by: { $0.value.lowerBound < $1.value.lowerBound }) else { held = nil; return }
        let height = first.value.upperBound - first.value.lowerBound
        held = (first.key, max(0, top - first.value.lowerBound) / max(height, 1), max(0, first.value.lowerBound - top))
    }

    fileprivate var top: CGFloat? {
        guard let held, let part = parts[held.part] else { return nil }
        return part.lowerBound + held.share * (part.upperBound - part.lowerBound) - held.above
    }
}

extension EnvironmentValues {
    @Entry var pagePlace: PagePlace? = nil
}

/// A scrolling page that keeps its place while an iPhone Duo opens, closes or changes its Sidebar.
struct KeepsPagePlace: ViewModifier {
    @Environment(PageFrame.self) private var frame: PageFrame?
    @State private var place = PagePlace()
    @State private var position = ScrollPosition()
    @State private var reading = false

    private struct Seen: Equatable { let top: CGFloat, width: CGFloat }

    func body(content: Content) -> some View {
        content
            .environment(\.pagePlace, place)
            .scrollPosition($position)
            .onScrollPhaseChange { _, phase, context in
                reading = phase != .idle
                place.read(context.geometry.contentOffset.y + context.geometry.contentInsets.top)
            }
            .onScrollGeometryChange(for: Seen.self) { Seen(top: $0.contentOffset.y + $0.contentInsets.top, width: $0.containerSize.width) } action: { _, seen in
                if seen.width == place.width {
                    if reading { place.read(seen.top) }
                    return
                }
                let first = place.width == 0
                place.width = seen.width
                guard !first, let frame, frame.beside || frame.turning else { return }
                // The parts report their new places in this same update.
                Task { if let top = place.top { position.scrollTo(y: top) } }
            }
    }
}

/// A paragraph, a step or a block that can hold the reader's place.
private struct HoldsPagePlace: ViewModifier {
    @Environment(\.pagePlace) private var place
    @State private var id = UUID()

    @ViewBuilder func body(content: Content) -> some View {
        if let place {
            content
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(PagePlace.space)) } action: { place.parts[id] = $0.minY...max($0.minY, $0.maxY) }
                .onDisappear { place.parts[id] = nil }
        } else { content }
    }
}

extension View {
    func holdsPagePlace() -> some View { modifier(HoldsPagePlace()) }
    func pagePlaceContent() -> some View { coordinateSpace(.named(PagePlace.space)) }
}
