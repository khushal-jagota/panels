import UIKit
import SwiftUI
import Foundation

@MainActor final class UIWindow:UIView {
    enum Level {static let normal=0,alert=2000}
    static let scene=UIWindowScene()
    static let main=UIWindow(windowScene:scene)
    let safeAreaInsets=EdgeInsets()
    var isKeyWindow=false,accessibilityElementsHidden=false
    var windowLevel=Level.normal
    weak var windowScene:UIWindowScene?
    var rootViewController:UIViewController?
    init(windowScene scene:UIWindowScene){
        super.init(frame:.zero)
        windowScene=scene
        scene.windows.append(self)
    }
    var outsideTaps:[UITapGestureRecognizer]=[]
    func addGestureRecognizer(_ tap:UITapGestureRecognizer){outsideTaps.append(tap)}
    func removeGestureRecognizer(_ tap:UITapGestureRecognizer){outsideTaps.removeAll{$0===tap}}
    func makeKey(){
        for old in windowScene?.windows ?? [] {old.isKeyWindow=false}
        isKeyWindow=true
    }
    func endEditing(_ force:Bool){resignFirstResponder()}
    func makeKeyAndVisible(){
        makeKey();isHidden=false
        if let rootViewController,windowLevel==Level.alert+1 {WindowPresenter.shared.present(rootViewController)}
    }
    override var isHidden:Bool {
        didSet {
            if isHidden {
                if let rootViewController {WindowPresenter.shared.hide(rootViewController)}
                windowScene?.windows.removeAll{$0===self}
            }
        }
    }
}
@MainActor @Observable final class WindowPresenter {
    static let shared=WindowPresenter()
    var stack:[UIViewController]=[]
    func present(_ next:UIViewController){stack.append(next)}
    func hide(_ target:UIViewController){stack.removeAll{$0===target}}
}
@MainActor struct WindowOverlay:View {
    @State private var windows=WindowPresenter.shared
    var body:some View {
        if let current=windows.stack.last {
            ZStack {
                Color.black.opacity(0.35).ignoresSafeArea()
                current.content
                VStack { Spacer(); Unsupported("Use the iPhone to check native window focus and animation") }
            }
        }
    }
}
@MainActor class UIAlertController:UIViewController {
    var textFields:[UITextField]?
    func addTextField(configurationHandler:(UITextField)->Void){let field=UITextField();configurationHandler(field);textFields=[field]}
    enum Style {case alert}
    let heading:String,detail:String?
    var actions:[UIAlertAction]=[]
    init(title:String?,message:String?,preferredStyle:Style){heading=title ?? "";detail=message;super.init(nibName:nil,bundle:nil)}
    func addAction(_ action:UIAlertAction){actions.append(action)}
    override var content:AnyView {
        AnyView(VStack(spacing:12){
            Text(heading).font(.headline)
            if let detail {Text(detail).font(.subheadline)}
            ForEach(actions.indices,id:\.self) { i in
                Button(self.actions[i].title){
                    let action=self.actions[i]
                    self.dismiss(animated:true)
                    action.handler?(action)
                }.foregroundStyle(self.actions[i].style == .destructive ? Color.red:Color.blue)
            }
        }.padding().frame(width:289).background(.regularMaterial).clipShape(RoundedRectangle(cornerRadius:20)))
    }
}
final class UIAlertAction {
    enum Style {case `default`,destructive,cancel}
    let title:String,style:Style,handler:((UIAlertAction)->Void)?
    init(title:String,style:Style,handler:((UIAlertAction)->Void)?=nil){self.title=title;self.style=style;self.handler=handler}
}
@MainActor final class UIViewPropertyAnimator {
    enum Curve {case easeOut}
    enum Position {case end,current}
    var work:[()->Void]=[],done:[(Position)->Void]=[]
    init(duration:TimeInterval,curve:Curve){}
    func addAnimations(_ update:@escaping()->Void){work.append(update)}
    func addCompletion(_ complete:@escaping(Position)->Void){done.append(complete)}
    func startAnimation(){for step in work {step()};finishAnimation(at:.end)}
    func finishAnimation(at position:Position){for step in done {step(position)};done=[];work=[]}
    func stopAnimation(_ discard:Bool){if discard {work=[];done=[]}}
}
extension UIAccessibility {
    enum Event {case screenChanged}
    static func post(notification:Event,argument:Any?){print("⚠ Native accessibility announcement unavailable in preview")}
}
private struct SizeLimit:ViewModifier {
    @Environment(\.dynamicTypeSize) var current
    let upper:DynamicTypeSize
    func body(content:Content)->some View {content.dynamicTypeSize(min(current,upper))}
}
extension View {
    func dynamicTypeSize(_ range:PartialRangeThrough<DynamicTypeSize>)->some View {
        modifier(SizeLimit(upper:range.upperBound))
    }
}
extension Int {static let normal=UIWindow.Level.normal}
enum UIUserInterfaceIdiom {case phone,pad}
extension GeometryProxy {
    enum Kind {case division}
    struct Region {let isActive:Bool,frame:CGRect}
    func reservedRegions(kind:Kind)->[Region]{[]}
}
extension EnvironmentValues {
    @Entry var toolbarVerticalEdge:VerticalEdge? = nil
}
extension Color {
    enum MixSpace {case device}
    func mix(with other:Color,by amount:Double,in space:MixSpace)->Color {mix(with:other,by:amount)}
}
extension Picker {
    init<Caption:View,Current:View>(selection:Binding<SelectionValue>,@ViewBuilder content:()->Content,@ViewBuilder label:()->Caption,@ViewBuilder currentValueLabel:()->Current){
        self.init(selection:selection,content:content,label:label)
    }
}
extension Alignment {static let leadingFirstTextBaseline=Alignment(horizontal:.leading,vertical:.firstTextBaseline)}
