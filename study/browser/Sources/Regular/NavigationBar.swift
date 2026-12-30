import UIKit
import Foundation
import SwiftUI
import SwiftUIWebWeb

extension UIFont {
    static func preferredFont(forTextStyle style:TextStyle,compatibleWith traits:UITraitCollection)->UIFont {
        preferredFont(forTextStyle:style)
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
@MainActor extension RegularStaffSelectableText {
    static func removeTitleSelections(from bar:UINavigationBar){bar.selections=[]}
    static func refreshTitleSelections(in bar:UINavigationBar){bar.selections.removeAll{$0.superview==nil}}
    static func install(on label:UILabel,in bar:UINavigationBar){bar.selections.append(label)}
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
