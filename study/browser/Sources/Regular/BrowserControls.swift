import Foundation
import UIKit
import SwiftUI

extension UIWindowScene {
    struct Space {let bounds=CGRect(x:0,y:0,width:402,height:874)}
    var coordinateSpace:Space {Space()}
}

// The browser has no Taptic Engine. The preview lists this under limitations.
struct UISelectionFeedbackGenerator {
    let view:UIWindow
    func prepare(){}
    func selectionChanged(){}
}
struct UIImpactFeedbackGenerator {
    enum Style {case light,medium,rigid}
    let style:Style,view:UIWindow
    func prepare(){}
    func impactOccurred(){}
}
struct UINotificationFeedbackGenerator {
    enum Kind {case success,warning,error}
    let view:UIWindow
    func prepare(){}
    func notificationOccurred(_ kind:Kind){}
}
enum PopoverPlacement { case rect(Source); enum Source {case rect(CGRect)} }
extension View {
    func popover<C:View>(isPresented:Binding<Bool>,attachmentAnchor:PopoverPlacement?=nil,arrowEdge:Edge,@ViewBuilder content:@escaping ()->C)->some View {
        sheet(isPresented:isPresented){content()}
    }
}
extension RunLoop {var currentMode:Mode? {.default}}
extension UserDefaults {
    private static var arrays:[String:[[Any]]]=[:]
    func array(forKey key:String)->[Any]? {Self.arrays[key]}
    func set(_ value:[[Any]],forKey key:String){Self.arrays[key]=value}
}
