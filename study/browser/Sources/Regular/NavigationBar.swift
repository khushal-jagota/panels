import UIKit
import Foundation
import SwiftUI
import SwiftUIWebWeb

extension UIFont {
    static func preferredFont(forTextStyle style:TextStyle,compatibleWith traits:UITraitCollection)->UIFont {
        let font=preferredFont(forTextStyle:style)
        guard let size=traits.preferredContentSizeCategory?.size,size != .large else {return font}
        // Standard categories change in point steps. Small captions stop
        // shrinking at 11. Larger accessibility styles use the body ratio.
        let points:CGFloat
        switch size {
        case .xSmall: points=14
        case .small: points=15
        case .medium: points=16
        case .xLarge: points=19
        case .xxLarge: points=21
        case .xxxLarge: points=23
        case .accessibility1: points=28
        case .accessibility2: points=33
        case .accessibility3: points=40
        case .accessibility4: points=47
        case .accessibility5: points=53
        default:return font
        }
        let scaled=size.isAccessibilitySize ? font.pointSize*points/17 : max(11,font.pointSize+points-17)
        return .systemFont(ofSize:scaled,weight:font.weight)
    }
}
final class UINavigationBarAppearance {
    enum Attribute {case font}
    var titleTextAttributes:[Attribute:UIFont]=[:]
    var largeTitleTextAttributes:[Attribute:UIFont]=[:]
    func copy()->Any {
        let next=UINavigationBarAppearance()
        next.titleTextAttributes=titleTextAttributes
        next.largeTitleTextAttributes=largeTitleTextAttributes
        return next
    }
}
final class UINavigationItem {
    var standardAppearance,scrollEdgeAppearance,compactAppearance,compactScrollEdgeAppearance: UINavigationBarAppearance?
}
@MainActor final class UINavigationController:UIViewController {
    let navigationBar=UINavigationBar()
}
@MainActor final class UINavigationBar:UIView {
    let standardAppearance=UINavigationBarAppearance()
    var scrollEdgeAppearance,compactAppearance,compactScrollEdgeAppearance: UINavigationBarAppearance?
    var selections=[UILabel]()
}
struct BrowserTitleStyle:DOMViewRepresentable {
    let appearance:UINavigationBarAppearance
    var style:String {
        let weight=appearance.largeTitleTextAttributes[.font]?.weight
        return weight == .medium ? "500" : weight == .semibold ? "600" : "700"
    }
    func makeDOMView(context:Context)->DOMView {DOMView(component:"navigation-font",state:style)}
    func updateDOMView(_ view:DOMView,context:Context){view.state=style}
}
