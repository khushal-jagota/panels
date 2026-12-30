import SwiftUI
import Foundation
import UIKit

// The app's Appearance.swift supplies Paper, the Web palette and the active theme.
enum SharedServerAddress {
    static func data(for key:String) -> Data? { nil }
    static func write(_ value:Data, for key:String) {}
}
extension RegularStaffTheme {
    static let raised = Color(hex: Paper.card), surface = Web.surface
    static let text = Web.text, muted = Web.secondary, faint = Web.tertiary
    static let quietLabel = faint, error = Web.error
    enum TypeScale { static let small = Font.footnote }
    enum Space { static let xs: CGFloat = 4, sm: CGFloat = 8, md: CGFloat = 12, lg: CGFloat = 16, xl: CGFloat = 24 }
    enum Radius { static let lg: CGFloat = 12 }
}
extension RegularStaffTheme.Web {
    static let button = Color(hex: Paper.control), inputHover = Color(hex: Paper.controlHover)
    static let cardFill = RegularStaffTheme.raised
    static let cardRadius: CGFloat = 12
}
extension View {
    func regularStaffNavigationTitle(_ title: String) -> some View { navigationTitle(title) }
    func regularStaffScreen() -> some View { scrollContentBackground(.hidden).background(RegularStaffTheme.surface) }
}
extension RegularStaffTheme {
    enum Item { static let action = text, failure = Color(hex: 0xb13126) }
}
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
    func resourceDemand<T>(_ resource: ResourceHandle<T>, active: Bool = true) -> some View { self }
    func regularStaffRefreshable(_ action: @escaping () async -> Void) -> some View { refreshable { await action() } }
}
struct ServerConnectionBannerInset: ViewModifier {
    func body(content: Content) -> some View { content }
}
