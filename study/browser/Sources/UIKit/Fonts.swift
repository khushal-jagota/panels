@_exported import SwiftUI

public struct UIFont {
    public typealias Weight = Font.Weight
    public typealias TextStyle = Font.TextStyle
    public let pointSize: CGFloat
    public let weight: Weight
    public let digits: Bool
    public var ascender: CGFloat { pointSize * 0.8 }
    public static func systemFont(ofSize size: CGFloat, weight: Weight = .regular) -> UIFont {
        UIFont(pointSize: size, weight: weight, digits: false)
    }
    public static func monospacedDigitSystemFont(ofSize size: CGFloat, weight: Weight = .regular) -> UIFont {
        UIFont(pointSize: size, weight: weight, digits: true)
    }
}
extension UIFont {
    public var lineHeight: CGFloat { pointSize * 1.2 }
    public static func preferredFont(forTextStyle style: TextStyle) -> UIFont {
        let size: CGFloat
        switch style {
        case .caption2: size = 11
        case .footnote: size = 13
        case .subheadline: size = 15
        case .title3: size = 20
        case .largeTitle: size = 34
        default: size = 17
        }
        return .systemFont(ofSize: size)
    }
}
