import SwiftUI
import UIKit

/// Mirrors assets/tokens.css. Typography uses Dynamic Type. Only the sidebar frame bounces.
extension PanelsTheme {
    static let surface = Color(dark: 0x151515, light: Paper.page)
    /// Focus mirrors the conversation tokens without changing Full's surfaces.
    enum Focus {
        static let bubbleOwn = Color(dark: 0x2a55c9, light: 0x254fc3) // --cv-bubble-own
        static let bubbleOwnInk = Color(hex: 0xffffff) // --cv-bubble-own-ink
        static let queuedInk = Color(dark: 0xc6d3f6, light: 0x254fc3) // --cv-queued-ink
        static let bubble = Color(dark: 0x242424, light: Paper.card) // --cv-bubble
        static let codeSurface = Color(dark: 0x1a1a1a, light: Paper.well) // --cv-code-surface
        static let radius: CGFloat = 18
        static let spinnerTrack = Item.ringTrack
        static let pictureWidth: CGFloat = 220
        static let threadInset: CGFloat = 16
        static let bubbleInset: CGFloat = 13
        /// Measured before a reply is drawn, so both read these.
        static let lineSpacing: CGFloat = 2
        static let paragraphGap: CGFloat = 10
        // Aim for about one screen of prose per selectable view at the default size.
        static let proseLength = 360
        static let width: CGFloat = 0.76
        static let itemWidth: CGFloat = 0.88
    }
    static let composer = Color(dark: 0x151515, light: Paper.card)
    static let bubble = Color(dark: 0x1c1c1c, light: Paper.card)
    static let progressTrack = Color(dark: 0x1c1c1c, light: Paper.edge)
    static let chartShadow = Color(dark: Color(hex: 0x0a0908).opacity(0.45), light: lift.opacity(0.10))

    static func providerColor(_ hex: UInt32) -> Color {
        hex == 0xe6e6e6 || hex == 0xffffff ? Color(dark: Color(hex: hex), light: Color(hex: 0x1f1e1c)) : Color(hex: hex)
    }
    static let raised = Color(dark: 0x1c1c1c, light: Paper.card)
    static let chip = Color(dark: 0x1c1c1c, light: Paper.well)
    static let dock = Color(dark: 0x1c1c1c, light: Paper.page)
    /// --stage-ground: a text that a person edits in place.
    static let well = Color(dark: 0x090909, light: Paper.well)
    static let wellRadius: CGFloat = 22
    static let recessed = Color(dark: 0x111111, light: Paper.well)
    static let track = Color(dark: 0x111111, light: Paper.control)
    static let strong = Color(dark: 0xf2f2f2, light: Paper.strong)
    static let text = Color(dark: 0xd8d8d8, light: Paper.text)
    static let muted = Color(dark: 0xbfbfbf, light: Paper.secondary)
    /// 4.47:1 on the ground, so words there take a darker tone.
    static let faint = Color(dark: 0x8e8e8e, light: Paper.tertiary)
    /// Apple's gray is 3.4:1 on paper.
    static let quietLabel = Color(dark: Color(uiColor: .secondaryLabel), light: Color(hex: Paper.tertiary))
    static let placeholder = Color(dark: Color(uiColor: .placeholderText), light: Color(hex: 0x736c5e)) // --cv-placeholder
    static let accentSurface = Color(dark: 0x222a38, light: 0xe3e8f3)
    static let accentText = Color(dark: 0xdce6f8, light: 0x263b71)
    static let chosenAnswer = Color(dark: 0x222a38, light: 0xe9ecf4) // --cv-ask-row-selected
    static let chosenAnswerEdge = Color(dark: accent.opacity(0.48), light: Item.accent.opacity(0.70)) // --cv-ask-selected-edge
    static let success = Color(dark: 0x7fa564, light: 0x49772e)
    static let error = Color(dark: 0xd85d5d, light: 0xac423a)
    static let border = PanelsTheme.lift.opacity(0.10)
    /// The conversation items' values, from assets/tokens.css (the conversation pane's scope).
    /// Used only inside the conversation thread.
    enum Item {
        /// --cv-narration-ink: an item's label.
        static let label = Color(dark: 0xc4c4c4, light: 0x534b40)
        /// --cv-system-ink: an item's preview and ending, and the thread's status lines.
        static let system = Color(dark: 0x8f8f8f, light: Paper.tertiary)
        /// --cv-system-action-ink: a text action on a status line ("Try again").
        static let action = Color(dark: 0xd0d0d0, light: Paper.text)
        /// --cv-t3 in the pane: icons and the words inside an open card.
        static let quiet = Color(dark: 0xb0b0b0, light: Paper.secondary)
        /// --cv-ink: the label of a row being pressed.
        static let ink = Color(dark: 0xececec, light: Paper.strong)
        /// --cv-accent in the pane: what needs the person.
        static let accent = Color(dark: 0xbccbf0, light: 0x385598)
        /// --cv-failure-ink: the one red dot of a failure.
        static let failure = Color(dark: 0xff8f85, light: 0xb13126)
        /// --cv-danger in the pane: a failed turn's words.
        static let danger = Color(dark: 0xf08a7e, light: 0xac423a)
        /// --cv-well: an open card and a code block.
        static let well = Color(dark: 0x191919, light: Paper.well)
        /// --cv-control: a pressed row, a nested open step.
        static let control = Color(dark: 0x2a2a2a, light: Paper.control)
        /// --cv-spinner-track and the ring's turning arc.
        static let ringTrack = Color(dark: 0x4a4a4a, light: Paper.edge)
        static let ringHead = Color(dark: 0xd9d9d9, light: Paper.text)
        static let keyText = Color(dark: 0xd9d9d9, light: Paper.text)
        static let keyWell = Color(dark: 0x121212, light: Paper.card)
        static let primaryInk = Color(dark: 0x141414, light: Paper.page)
        static let primaryFill = Color(dark: 0xededed, light: 0x1a1611)
        /// --cv-type-control, --cv-type-caption, --cv-type-meta, --cv-type-output.
        static let labelSize = TypeScale.smallestSize
        static let captionSize = TypeScale.smallestSize
        static let metaSize = TypeScale.secondarySize
        static let outputSize = TypeScale.smallestSize
        /// A message's headings, code and Focus tables, beside its reading size.
        static let headingSize: CGFloat = 20
        static let codeSize = TypeScale.secondarySize
        static let tableSize = TypeScale.standardSize
        static let rowHeight: CGFloat = 32
        static let nestedRowHeight: CGFloat = 28
        static let slot: CGFloat = 16
        static let ring: CGFloat = 12
        static let radius: CGFloat = 12
        static let innerRadius: CGFloat = 8
    }
    static let inlineArtifactMediaHeight: CGFloat = 320
    enum Space { static let xs: CGFloat = 4; static let sm: CGFloat = 8; static let md: CGFloat = 12; static let lg: CGFloat = 16; static let xl: CGFloat = 24; static let xxl: CGFloat = 32; static let hero: CGFloat = 48 }
    enum Radius { static let sm: CGFloat = 4; static let md: CGFloat = 8; static let lg: CGFloat = 12 }
    enum TypeScale {
        /// 17 to read a chat and for headings, 15 for page text and the app's own words,
        /// 14 for what stands beside chat text, 13 for the smallest labels (`small`).
        static let readingSize: CGFloat = 17
        static let standardSize: CGFloat = 15
        static let secondarySize: CGFloat = 14
        static let smallestSize: CGFloat = 13
        static let caption = Font.caption2
        static let small = Font.footnote
        static let body = Font.body
        static let heading = Font.title3.weight(.semibold)
        static let title = Font.largeTitle.weight(.semibold)

        // Web role weights; keep the native sizes and Dynamic Type curves.
        // TicketRoute / ManagerHeader: 600. Review title and empty state: 500.
        static let detailTitle = Font.title.weight(.semibold)
        static let captureTitle = Font.title3.weight(.medium)
        static let itemTitle = Font.body.weight(.medium)
        static let primaryAction = Font.body.weight(.semibold)
        static let sectionLabel = Font.footnote.weight(.semibold)
        static let reviewEyebrow = Font.caption2.weight(.semibold)
        static let latestAction = Font.footnote.weight(.semibold)
        static let artifactTitle = Font.subheadline
        static let artifactLink = Font.subheadline.weight(.semibold)
        static let configurationHeading = Font.title3.weight(.medium)
        static let allowanceLabel = Font.body.weight(.medium)
        static let allowanceValue = Font.body.weight(.semibold)
        // Markdown headings share one size; the level sets the weight: h2/h3 600, others 700.
        static func markdownHeadingWeight(_ level: Int) -> Font.Weight {
            level == 2 || level == 3 ? .semibold : .bold
        }

        enum SectionRole {
            case navigation, configuration, monitor, usage, notification
            var weight: Font.Weight {
                switch self {
                case .navigation, .monitor: .regular
                case .configuration, .usage, .notification: .medium
                }
            }
        }

        enum NavigationTitleRole {
            case page, usage
            var weight: UIFont.Weight {
                switch self {
                case .page: .medium // VPS and configuration headings: 500.
                case .usage: .semibold // UsageHeader h1: 600.
                }
            }
        }
    }
    enum Spinner {
        static let stroke: CGFloat = 2
        static let trackOpacity = 0.3
        static let compact: CGFloat = 14
        static let small: CGFloat = 16
        static let regular: CGFloat = 20
    }
    enum Motion {
        static let loopSpin = 0.9
    }
}

struct PanelsScreen: ViewModifier {
    func body(content: Content) -> some View {
        content.scrollContentBackground(.hidden)
            .textCase(nil)
            .background(PanelsTheme.surface)
            .foregroundStyle(PanelsTheme.text)
    }
}
extension View { func panelsScreen() -> some View { modifier(PanelsScreen()) } }

/// A sheet of full height. In light, Apple's cold gray there is paper instead. Dark stays Apple's.
struct PaperSheet: ViewModifier {
    var isOn = true
    @Environment(\.colorScheme) private var scheme
    func body(content: Content) -> some View {
        let isPaper = isOn && scheme == .light
        content.scrollContentBackground(isPaper ? .hidden : .automatic)
            .background(isPaper ? PanelsTheme.surface : .clear)
    }
}

/// Dark sets no style, because Apple picks its own gray for each place.
private struct QuietOnPaper: ViewModifier {
    @Environment(\.colorScheme) private var scheme
    func body(content: Content) -> some View {
        if scheme == .light { content.foregroundStyle(PanelsTheme.quietLabel) } else { content }
    }
}
extension View { func quietOnPaper() -> some View { modifier(QuietOnPaper()) } }

struct PanelsSectionTitle: View {
    let title: String
    nonisolated init(_ title: String) { self.title = title }
    var body: some View { Text(title).quietOnPaper() }
}
extension Section where Parent == PanelsSectionTitle, Content: View, Footer == EmptyView {
    init(quiet title: String, @ViewBuilder content: () -> Content) {
        self.init(content: content, header: { PanelsSectionTitle(title) })
    }
}
extension Text {
    static func panelsPrompt(_ words: String) -> Text { Text(words).foregroundStyle(PanelsTheme.placeholder) }
}

/// Preserve the approved default size while following the user's text size.
private struct PanelsScaledFont: ViewModifier {
    @ScaledMetric private var size: CGFloat
    let weight: Font.Weight

    init(size: CGFloat, relativeTo style: Font.TextStyle, weight: Font.Weight) {
        _size = ScaledMetric(wrappedValue: size, relativeTo: style)
        self.weight = weight
    }

    func body(content: Content) -> some View {
        content.font(.system(size: size, weight: weight))
    }
}

extension View {
    func panelsScaledFont(size: CGFloat, relativeTo style: Font.TextStyle = .body, weight: Font.Weight = .regular) -> some View {
        modifier(PanelsScaledFont(size: size, relativeTo: style, weight: weight))
    }

}

/// Set fonts on the owning navigation item, so pushing or popping another page
/// restores that page's own typography. Native title size, position and collapse stay native.
private struct PanelsNavigationTypography: UIViewControllerRepresentable {
    let role: PanelsTheme.TypeScale.NavigationTitleRole
    let title: String

    func makeUIViewController(context: Context) -> Controller { Controller(role: role, title: title) }
    func updateUIViewController(_ controller: Controller, context: Context) {
        controller.role = role
        controller.titleText = title
        controller.applyFonts()
    }

    final class Controller: UIViewController {
        var role: PanelsTheme.TypeScale.NavigationTitleRole
        var titleText: String
        private var titleSelectionVisible = false
        init(role: PanelsTheme.TypeScale.NavigationTitleRole, title: String) {
            self.role = role
            self.titleText = title
            super.init(nibName: nil, bundle: nil)
            registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (controller: Controller, _: UITraitCollection) in
                controller.applyFonts()
            }
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
        override func loadView() { view = UIView(); view.isUserInteractionEnabled = false }
        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            titleSelectionVisible = true
            applyFonts()
        }
        override func viewDidAppear(_ animated: Bool) { super.viewDidAppear(animated); applyFonts() }
        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            titleSelectionVisible = false
            if let bar = navigationController?.navigationBar { PanelsSelectableText.removeTitleSelections(from: bar) }
        }
        override func viewDidLayoutSubviews() { super.viewDidLayoutSubviews(); installTitleCopy() }
        override func didMove(toParent parent: UIViewController?) { super.didMove(toParent: parent); applyFonts() }

        private func installTitleCopy() {
            guard titleSelectionVisible, let bar = navigationController?.navigationBar else { return }
            PanelsSelectableText.refreshTitleSelections(in: bar)
            func visit(_ view: UIView) {
                if let label = view as? UILabel, label.text == titleText, !titleText.isEmpty {
                    PanelsSelectableText.install(on: label, in: bar)
                }
                view.subviews.forEach(visit)
            }
            visit(bar)
        }

        func applyFonts() {
            var owner: UIViewController = self
            while let parent = owner.parent, !(parent is UINavigationController) { owner = parent }
            guard let bar = owner.navigationController?.navigationBar else { return }
            func appearance(_ original: UINavigationBarAppearance) -> UINavigationBarAppearance {
                let copy = original.copy() as! UINavigationBarAppearance
                func font(_ style: UIFont.TextStyle) -> UIFont {
                    let base = UIFont.preferredFont(forTextStyle: style, compatibleWith: traitCollection)
                    return UIFont.systemFont(ofSize: base.pointSize, weight: role.weight)
                }
                copy.titleTextAttributes[.font] = font(.headline)
                copy.largeTitleTextAttributes[.font] = font(.largeTitle)
                return copy
            }
            let item = owner.navigationItem
            item.standardAppearance = appearance(bar.standardAppearance)
            item.scrollEdgeAppearance = appearance(bar.scrollEdgeAppearance ?? bar.standardAppearance)
            item.compactAppearance = appearance(bar.compactAppearance ?? bar.standardAppearance)
            item.compactScrollEdgeAppearance = appearance(bar.compactScrollEdgeAppearance ?? bar.standardAppearance)
            installTitleCopy()
        }
    }
}

extension View {
    func panelsProjectLabel() -> some View {
        panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize, weight: .medium)
    }

    func panelsSectionHeading(_ role: PanelsTheme.TypeScale.SectionRole) -> some View {
        fontWeight(role.weight)
    }

    func panelsNavigationTitle(_ title: String, role: PanelsTheme.TypeScale.NavigationTitleRole = .page) -> some View {
        navigationTitle(title).background(PanelsNavigationTypography(role: role, title: title))
    }
}

// Page kit matches assets/tokens.css and charts/lib/{motion-tokens,chart-motion}.
extension PanelsTheme {
    enum PageKit {
        static let attention = Color(dark: 0xd4ab6c, light: 0x945e03)
        static let faint = Color(dark: 0xa6a6a6, light: Paper.tertiary)
        static let recessed = Color(dark: 0x0d0d0d, light: Paper.well)
        static let surface = Web.surface2
        static let raised = Color(dark: 0x252525, light: Paper.well)
        static let mutedSurface = Color(dark: 0x212121, light: Paper.page)
        static let border = Color(dark: PanelsTheme.lift.opacity(0.055), light: PanelsTheme.cardEdge)
        static let grid = Color(dark: PanelsTheme.lift.opacity(0.047), light: PanelsTheme.lift.opacity(0.09)) // --chart-grid
        static let reference = Color(dark: 0x777777, light: 0x8a7e6f)
        static let choiceShadow = Color(dark: .black.opacity(0.2), light: .black.opacity(0.12)) // --popover-choice-shadow
        static let range = Color(dark: 0x232323, light: Paper.control)
        static let selectedRange = Color(dark: 0x191919, light: Paper.card)
        static let meter = Color(dark: 0x2a2a2a, light: Paper.control)
        static let budget = Color(dark: 0x424242, light: Paper.edge)
        static let remaining = Color(dark: 0x676767, light: 0xaea08e)
        static let chartPrimary = Color(hex: 0x0064bb)
        static let chartGood = Color(hex: 0x248346)
        static let chartBad = Color(hex: 0xad2d27)
        static let chartAttention = Color(hex: 0xaf7402)
        static let seriesNames = ["blue", "orange", "teal", "plum", "ochre", "violet", "green", "red", "sky", "magenta"]
        static let palette = [chartPrimary, Color(hex: 0xc66828), Color(hex: 0x1c9987), Color(hex: 0x9e1d50), Color(hex: 0x8a6700), Color(hex: 0x965cc8), Color(hex: 0x5a9831), chartBad, Color(hex: 0x438cbf), Color(hex: 0x872c8a)]
        static let avatarColours = AvatarPalette.avatarColours
        /// A series colour by name, or by its place in the palette when it has none. The palette repeats after ten.
        static func seriesColor(_ name: String?, index: Int, composed: Bool = false, active: Bool = false) -> Color {
            let hue = name == "blue-muted" ? "orange" : name == "blue-dark" ? "teal" : name
            let slot = hue.flatMap { seriesNames.firstIndex(of: $0) } ?? index % palette.count
            return palette[slot]
        }
        static func chartTone(_ name: String) -> Color {
            switch name { case "good": chartGood; case "bad": chartBad; case "attention": chartAttention; case "info": chartPrimary; default: PanelsTheme.muted }
        }
        static let reading: CGFloat = 40
        static let compactReading: CGFloat = 32
        static let completionReading: CGFloat = 36
        static let plotHeight: CGFloat = 176
        static let cardRadius: CGFloat = 24
        static let panelRadius: CGFloat = 28
        static let ringWidth: CGFloat = 12
        static let activeRingWidth: CGFloat = 16
        static let ringSize: CGFloat = 200
        static let checkedHold = 0.72
        static let tickDelay = 0.05
        static func tone(_ name: String) -> Color {
            switch name { case "good": PanelsTheme.success; case "bad": PanelsTheme.error; case "attention": attention; case "info": PanelsTheme.accent; default: PanelsTheme.muted }
        }
    }
}

extension PanelsTheme.Web {
    static let reviewerPressed = Color(hex: 0x1f46e0)
    static let raised = Color(dark: 0x242424, light: Paper.page)
    static let recessed = Color(dark: 0x0e0e0e, light: Paper.control)
    static let ground = Color(dark: 0x121212, light: Paper.ground)
    static let rail = Color(dark: 0x1b1b1b, light: Paper.page)
    static let answer = Color(dark: 0x1a1a1a, light: Paper.well)
    static let button = Color(dark: 0x2a2a2a, light: Paper.control)
    static let quietButton = Color(dark: 0x272727, light: Paper.control)
    static let selected = Color(dark: 0x353535, light: Paper.selected)
    /// The chosen part of a two-part choice.
    static let choiceFill = Color(dark: 0x353535, light: Paper.page)
    // The input hover surface keeps pressed Review labels above their original 12.40:1 contrast.
    static let inputHover = Color(dark: 0x353535, light: Paper.controlHover)
    static let hover = Color(dark: 0x272727, light: Paper.hover)
    static let faint = Color(dark: 0x626262, light: Paper.faint)
    static let sidebarShade = Color(dark: .black.opacity(0.55), light: Color(hex: 0x221e18).opacity(0.24)) // --scrim
    static let sidebarShadow = Color(dark: .black.opacity(0.65), light: PanelsTheme.lift.opacity(0.10))
    static let railRow = Color(dark: 0x949494, light: 0x655f52) // --rail-tone-rest
    static let code = Color(dark: PanelsTheme.lift.opacity(0.03), light: Color(hex: Paper.well))
    /// The page card wash for proposals and questions.
    static let cardFill = Color(dark: PanelsTheme.lift.opacity(0.045), light: Color(hex: Paper.card))
    /// The summary screen's second line.
    static let heroMuted = Color(dark: 0x8a8a93, light: Paper.tertiary)
    static let success = PanelsTheme.success
    static let attention = PanelsTheme.PageKit.attention
    static let pageTitleSize: CGFloat = 26
    static let cardRadius: CGFloat = 12
    static let cardPadding: CGFloat = 20
    static func statusTone(_ status: String) -> Color {
        switch status { case "bad": error; case "attention": attention; case "good": success; default: tertiary }
    }
    enum Rail {
        static let inset: CGFloat = 8
        static let gap: CGFloat = 8
        static let padding: CGFloat = 4
        static let textInset: CGFloat = 10
        static let titleSize: CGFloat = 18
        static let titleLine: CGFloat = 24
        static let pressWash = PanelsTheme.lift.opacity(0.06)
    }
}

extension PanelsTheme.Web {
    /// The felt room's colours, as `--sidebar-card-*` in `assets/tokens.css`. A scene carries its
    /// own light, so they are the same in both themes.
    enum SidebarCards {
        static let dayWall = Color(hex: 0xd2af93)
        static let dayInk = Color(hex: 0x221d17)
        static let daySoftInk = Color(hex: 0x4a4036)
        static let tick = Color(hex: 0x0b6b3a)
        static let nightWall = Color(hex: 0x14161f)
        static let nightSoftInk = Color(hex: 0xaeb3c4)
        static let lightInk = Color(hex: 0xf4ece2)
        static let problem = Color(hex: 0xd8401c)
        static let problemInk = Color(hex: 0xfbf3e1)
        static let radius: CGFloat = 14
        /// The empty wall that the words keep to.
        static let words: CGFloat = 152
        /// The widest that a scene is drawn. A wider card shows more wall.
        static let sceneWidth: CGFloat = 326
    }
}
