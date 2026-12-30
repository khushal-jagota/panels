import SwiftUI
import SwiftUIWebWeb
import Foundation

// The supported bridge accepts one pointer. Coordinates are in the host's local points.
protocol UIGestureRecognizerDelegate: AnyObject {
    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool
}
class UIGestureRecognizer {
    enum State { case possible, began, changed, ended, cancelled, failed }
    var state = State.possible
    var local=CGPoint.zero, minimumPressDuration:Double=0.5, allowableMovement:CGFloat=10
    var isEnabled=true, cancelsTouchesInView=true
    func location(in view:UIView?)->CGPoint{local}
    weak var delegate: UIGestureRecognizerDelegate?
    weak var view: UIView?
}
final class UIPanGestureRecognizer: UIGestureRecognizer {
    var pressed:((UIPanGestureRecognizer)->Void)?
    convenience init(target:AnyObject,action:@escaping(UIPanGestureRecognizer)->Void){self.init();pressed=action}
    var maximumNumberOfTouches = 1
    var speed = CGPoint.zero
    func velocity(in view: UIView?) -> CGPoint { speed }
}
final class CoordinateSpaceConverter {
    var point = CGPoint.zero
    func location(in space: CoordinateSpace) -> CGPoint { point }
}
struct GestureContext<C> {
    let coordinator: C
    let converter: CoordinateSpaceConverter
}
protocol UIGestureRecognizerRepresentable {
    associatedtype Coordinator
    typealias Context = GestureContext<Coordinator>
    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator
    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer
    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context)
    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context)
}
extension UIGestureRecognizerRepresentable {
    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {}
}
private final class PanSession<G: UIGestureRecognizerRepresentable> {
    let context: G.Context
    let pan: UIPanGestureRecognizer
    var active = false
    init(_ gesture: G) {
        let converter = CoordinateSpaceConverter()
        context = GestureContext(coordinator: gesture.makeCoordinator(converter: converter), converter: converter)
        pan = gesture.makeUIGestureRecognizer(context: context)
    }
    func receive(_ value: String, _ gesture: G) {
        let parts = value.split(separator: " ")
        let numbers = parts.dropFirst().compactMap { Double($0) }
        guard let kind = parts.first, numbers.count == 4 else { return }
        context.converter.point = CGPoint(x: numbers[0], y: numbers[1])
        pan.speed = CGPoint(x: numbers[2], y: numbers[3])
        switch kind {
        case "begin":
            active = pan.delegate?.gestureRecognizerShouldBegin(pan) ?? true
            pan.state = .began
        case "change": pan.state = .changed
        case "end": pan.state = .ended
        default: pan.state = .cancelled
        }
        if active { gesture.handleUIGestureRecognizerAction(pan, context: context) }
        if kind == "end" || kind == "cancel" { active = false }
    }
}
private struct PanBridge<G: UIGestureRecognizerRepresentable>: DOMViewRepresentable {
    let gesture: G
    func makeCoordinator() -> PanSession<G> { PanSession(gesture) }
    func makeDOMView(context: Context) -> DOMView {
        let node = DOMView(component: "local-pan", state: "")
        updateDOMView(node,context:context)
        return node
    }
    func updateDOMView(_ node: DOMView, context: Context) {
        let session = context.coordinator
        gesture.updateUIGestureRecognizer(session.pan, context: session.context)
        node.onMessage = { session.receive($0, gesture) }
    }
}
private struct ActionBridge: DOMViewRepresentable {
    let kind: String
    let receive: (String) -> Void
    func makeDOMView(context:Context) -> DOMView {
        let node=DOMView(component:"local-action",state:kind)
        node.onMessage=receive
        return node
    }
    func updateDOMView(_ node:DOMView,context:Context){node.onMessage=receive;node.state=kind}
}
enum AccessibilityAdjustmentDirection { case increment, decrement }
extension View {
    func gesture<G: UIGestureRecognizerRepresentable>(_ gesture:G) -> some View {
        background { PanBridge(gesture:gesture) }
    }
    func onTapGesture(perform action:@escaping (CGPoint)->Void) -> some View {
        background { ActionBridge(kind:"tap") { value in
            let numbers=value.split(separator:" ").compactMap{Double($0)}
            if numbers.count==2 {action(.init(x:numbers[0],y:numbers[1]))}
        } }
    }
    func accessibilityAdjustableAction(_ action:@escaping (AccessibilityAdjustmentDirection)->Void) -> some View {
        background { ActionBridge(kind:"adjust") { action($0=="up" ? .increment : .decrement) } }
    }
    func accessibilityAction(named name:String,_ action:@escaping ()->Void) -> some View {
        background { ActionBridge(kind:"action "+name) { _ in action() } }
    }
    func previewClip(_ side:String, width:CGFloat) -> some View {
        background { ActionBridge(kind:"clip "+side+" "+String(Double(width))) { _ in } }
    }
}
