import SwiftUI
import UIKit
enum RegularStaffTheme {
    static let raised = Color(red: 1, green: 254/255, blue: 253/255)
    static let surface = Color(red: 251/255, green: 248/255, blue: 243/255)
    static let text = Color(red: 48/255, green: 44/255, blue: 36/255)
    static let muted = Color(red: 95/255, green: 89/255, blue: 77/255)
    static let faint = Color(red: 106/255, green: 100/255, blue: 87/255)
    static let quietLabel = faint
    static let error = Color.red
    enum TypeScale { static let small = Font.footnote }
    enum Space { static let xs: CGFloat = 4, sm: CGFloat = 8, md: CGFloat = 12, lg: CGFloat = 16, xl: CGFloat = 24 }
}
extension RegularStaffTheme {
    static let ink = Color.white
    static let accent = Color(red: 71/255, green: 97/255, blue: 160/255)
    enum Web {
        static let strong = RegularStaffTheme.text
        static let button = Color(red: 236/255, green: 231/255, blue: 222/255)
        static let cardFill = RegularStaffTheme.raised
        static let cardRadius: CGFloat = 12
    }
    enum Radius { static let lg: CGFloat = 12 }
}
extension View {
    func regularStaffCard(_ fill: Color, radius: CGFloat) -> some View {
        background(fill, in: RoundedRectangle(cornerRadius: radius))
    }
}
extension View {
    func regularStaffNavigationTitle(_ title: String) -> some View { navigationTitle(title) }
    func regularStaffScreen() -> some View { scrollContentBackground(.hidden).background(RegularStaffTheme.surface) }
    func accessibleSegmentedPicker() -> some View { pickerStyle(.segmented) }
}
extension RegularStaffTheme {
    enum Item { static let action = accent, failure = error }
}
struct UIColor {
    var value: Color
    init(_ color: Color) { self.value = color }
}
extension Color {
    init(uiColor: UIColor) { self = uiColor.value }
    init(dark: Color, light: Color) { self = light }
}
struct UIContentUnavailableConfiguration {
    struct Properties { let color: UIColor, font: UIFont }
    static func empty() -> Self { .init() }
    let textProperties = Properties(color: UIColor(.primary), font: .systemFont(ofSize: 20, weight: .semibold))
    let secondaryTextProperties = Properties(color: UIColor(.secondary), font: .systemFont(ofSize: 15, weight: .regular))
}
struct RegularStaffSelectableText: View {
    init(_ text: AttributedString, font:UIFont,color:UIColor,lineSpacing:CGFloat=0){self.text=text;self.font=font;self.color=color;self.lineLimit=nil}
    let text: AttributedString, font: UIFont, color: UIColor, lineLimit: Int?
    init(_ text: String, font: UIFont, color: UIColor, lineSpacing: CGFloat = 0, lineLimit: Int? = nil, tracking: CGFloat = 0) {
        self.text = AttributedString(text); self.font = font; self.color = color; self.lineLimit = lineLimit
    }
    var body: some View {
        Text(text).font(.system(size: font.pointSize, weight: font.weight)).foregroundStyle(color.value)
            .lineLimit(lineLimit).textSelection(.enabled)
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
func ReadPlaceholder(label: String, error: String?, retry: @escaping () async -> Void) -> some View { Unsupported(label) }
