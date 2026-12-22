import SwiftUI

enum PanelsAppearance: String, CaseIterable {
    case system, light, dark

    static let key = "panels.appearance"

    var scheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }

    // The share extension has separate defaults. Use the same channel as its saved portraits.
    static var shared: Self {
        guard let data = SharedServerAddress.data(for: key) else { return .system }
        return Self(rawValue: String(decoding: data, as: UTF8.self)) ?? .system
    }

    func publish() {
        if self != Self.shared { SharedServerAddress.write(Data(rawValue.utf8), for: Self.key) }
    }
}

extension Color {
    /// Keep the pair dynamic in both SwiftUI and UIKit (including attributed text).
    init(dark: Color, light: Color) {
        let darkColor = UIColor(dark), lightColor = UIColor(light)
        self.init(uiColor: UIColor { traits in
            (traits.userInterfaceStyle == .dark ? darkColor : lightColor).resolvedColor(with: traits)
        })
    }

    init(dark: UInt32, light: UInt32) {
        self.init(dark: Color(hex: dark), light: Color(hex: light))
    }
}

/// The light theme's levels and inks, written once, as in assets/tokens.css. Nearer is lighter:
/// the ground is the darkest, the page stands on it, a card stands on the page, and a well goes
/// back down. Every light surface takes one of these.
enum Paper {
    static let card: UInt32 = 0xfffefd // --paper-card
    static let page: UInt32 = 0xfbf8f3 // --paper-page
    static let hover: UInt32 = 0xf2eee6 // --paper-hover
    static let well: UInt32 = 0xf4f0e9 // --paper-well
    static let control: UInt32 = 0xece7de // --paper-control
    static let selected: UInt32 = 0xe6e1d7 // --paper-selected
    static let controlHover: UInt32 = 0xe2ddd2 // --paper-control-hover
    static let ground: UInt32 = 0xe5e0d6 // --paper-ground
    static let edge: UInt32 = 0xd7d1c5 // --paper-edge
    /// Every line, lift and shadow is this ink at an alpha.
    static let lift: UInt32 = 0x2a2318 // --lift-rgb

    static let strong: UInt32 = 0x1b1812 // --tone-strong
    static let text: UInt32 = 0x302c24 // --tone-primary
    static let secondary: UInt32 = 0x5f594d // --tone-secondary
    static let tertiary: UInt32 = 0x6a6457 // --tone-tertiary
    static let faint: UInt32 = 0xa49d8e // --tone-faint, for disabled marks and never for words
}

/// Colors shared by the app and its share sheet, from assets/tokens.css.
enum PanelsTheme {
    static let lift = Color(dark: 0xffffff, light: Paper.lift)
    static let ink = Color(dark: 0x111318, light: Paper.page)
    static let accent = Color(dark: 0x9aadd2, light: 0x4761a0)

    enum Web {
        static let surface = Color(dark: 0x121212, light: Paper.page)
        static let surface2 = Color(dark: 0x1a1a1a, light: Paper.card)
        static let composer = Color(dark: 0x2a2a2a, light: Paper.card)
        static let strong = Color(dark: 0xececec, light: Paper.strong)
        static let text = Color(dark: 0xdadada, light: Paper.text)
        static let secondary = Color(dark: 0xa7a7a7, light: Paper.secondary)
        static let tertiary = Color(dark: 0x8c8c8c, light: Paper.tertiary)
        static let border = Color(dark: lift.opacity(0.08), light: lift.opacity(0.10))
        static let errorSurface = Color(dark: 0x382226, light: 0xf6e2df)
        static let errorText = Color(dark: 0xf0c9c6, light: 0x963c34) // --accent-error-on-wash
        static let error = Color(dark: 0xc97c77, light: 0xac423a)
        static let accent = PanelsTheme.accent
    }

    /// The thin edge that every card wears on paper (--page-card-lift). Dark cards have none.
    static let cardEdge = Color(dark: .clear, light: lift.opacity(0.08))
    static let cardShadow = Color(dark: .clear, light: lift.opacity(0.05))
}

extension View {
    /// A card's fill and its edge. A card inside a card has no edge of its own.
    func panelsCard(_ fill: Color, radius: CGFloat, style: RoundedCornerStyle = .continuous, edge: Color = PanelsTheme.cardEdge) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: style)
        return background { shape.fill(fill).shadow(color: PanelsTheme.cardShadow, radius: 1, y: 1) }
            .overlay { shape.strokeBorder(edge).allowsHitTesting(false) }
    }
}
