import SwiftUI
import UIKit

/// The one owner of how a text link looks. Every text link takes its colors from here, and nothing
/// else sets them. Buttons, rows, tabs and titles are not text links.
enum TextLink {
    /// --link-ink and --link-underline.
    static let ink = Color(dark: 0xde90ab, light: 0xaa3463)
    static let underline = Color(dark: Color(hex: 0xde90ab).opacity(0.6), light: Color(hex: 0xaa3463).opacity(0.45))
    /// --link-hover-block and --link-hover-ink, which HTML in a sealed page shows under a pointer.
    static let hoverBlock = Color(hex: 0x1c48ff)
    static let hoverInk = Color(hex: 0xffffff)

    /// For a UIKit text view.
    static var attributes: [NSAttributedString.Key: Any] {
        [.foregroundColor: UIColor(ink), .underlineStyle: NSUnderlineStyle.single.rawValue, .underlineColor: UIColor(underline)]
    }

    /// For words that SwiftUI `Text` draws.
    static func styled(_ text: AttributedString) -> AttributedString {
        var text = text
        for run in text.runs where run.link != nil {
            text[run.range].swiftUI.foregroundColor = ink
            text[run.range].swiftUI.underlineStyle = Text.LineStyle(color: underline)
        }
        return text
    }
}

extension View {
    /// For a SwiftUI `Link` that reads as words in a text.
    func textLink() -> some View {
        foregroundStyle(TextLink.ink).tint(TextLink.ink).underline(color: TextLink.underline)
    }
}
