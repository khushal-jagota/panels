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
    // Standard Large text, Apple HIG Typography. A line box and a glyph
    // rectangle differ. Keep paragraph spacing separate from leading.
    public var lineHeight: CGFloat {
        switch pointSize {
        case 11:return 13
        case 12:return 16
        case 13:return 18
        case 15:return 20
        case 16:return 21
        case 17:return 22
        case 20:return 25
        case 22:return 28
        case 28:return 34
        case 34:return 41
        default:return (pointSize * 1.2).rounded(.up)
        }
    }
    public static func preferredFont(forTextStyle style: TextStyle) -> UIFont {
        let size: CGFloat
        switch style {
        case .caption: size = 12
        case .callout: size = 16
        case .title2: size = 22
        case .title: size = 28
        case .caption2: size = 11
        case .footnote: size = 13
        case .subheadline: size = 15
        case .title3: size = 20
        case .largeTitle: size = 34
        default: size = 17
        }
        return .systemFont(ofSize: size, weight: style == .headline ? .semibold : .regular)
    }
}
