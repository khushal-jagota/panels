import SwiftUI
import Foundation
import UIKit

// The app's Appearance.swift supplies Paper, the Web palette and the active theme.
struct UIColor:Equatable {
    static let label=UIColor(.primary)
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
extension View {
    func regularStaffRefreshable(_ action: @escaping () async -> Void) -> some View { refreshable { await action() } }
}

extension UIColor {
    static let placeholderText = UIColor(.secondary)
}
enum CompactAdaptation {case popover,sheet}
extension View {
    func presentationCompactAdaptation(_ kind:CompactAdaptation)->some View {
        accessibilityIdentifier("preview-popover")
    }
}
