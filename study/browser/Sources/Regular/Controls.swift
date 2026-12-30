import SwiftUI
import Foundation
import UIKit

// The app's Appearance.swift supplies Paper, the Web palette and the active theme.
struct UIColor {
    var value: Color
    struct Traits { var userInterfaceStyle: ColorScheme = .light }
    init(_ color: Color) { self.value = color }
    init(_ dynamic: (Traits) -> UIColor) { self = dynamic(Traits()) }
    func resolvedColor(with traits: Traits) -> UIColor { self }
}
extension Color {
    init(uiColor: UIColor) { self = uiColor.value }

}
struct UIContentUnavailableConfiguration {
    struct Properties { let color: UIColor, font: UIFont }
    static func empty() -> Self { .init() }
    let textProperties = Properties(color: UIColor(.primary), font: .systemFont(ofSize: 20, weight: .semibold))
    let secondaryTextProperties = Properties(color: UIColor(.secondary), font: .systemFont(ofSize: 15, weight: .regular))
}
struct RegularStaffSelectableText: View {
    let lineSpacing:CGFloat
    init(_ text: AttributedString, font:UIFont,color:UIColor,lineSpacing:CGFloat=0,lineLimit:Int?=nil){self.text=text;self.font=font;self.color=color;self.lineLimit=lineLimit;self.lineSpacing=lineSpacing}
    let text: AttributedString, font: UIFont, color: UIColor, lineLimit: Int?
    init(_ text: String, font: UIFont, color: UIColor, lineSpacing: CGFloat = 0, lineLimit: Int? = nil, tracking: CGFloat = 0) {
        self.text = AttributedString(text); self.font = font; self.color = color; self.lineLimit = lineLimit; self.lineSpacing=lineSpacing
    }
    var body: some View {
        Text(text).font(.system(size: font.pointSize, weight: font.weight)).foregroundStyle(color.value)
            .lineLimit(lineLimit).lineSpacing(lineSpacing).textSelection(.enabled)
    }
}
extension View {
    func systemCopyText(_ text: String) -> some View {
        textSelection(.enabled).accessibilityHint("Copy • " + text)
    }
    func regularStaffRefreshable(_ action: @escaping () async -> Void) -> some View { refreshable { await action() } }
}
struct ServerConnectionBannerInset: ViewModifier {
    func body(content: Content) -> some View { content }
}

extension UIColor {
    static let placeholderText = UIColor(.secondary)
}
enum CompactAdaptation {case popover}
extension View {
    func presentationCompactAdaptation(_ kind:CompactAdaptation)->some View {
        accessibilityIdentifier("preview-popover")
    }
}
