import UIKit
import SwiftUIWebWeb
import Foundation

// These names only bridge the UIKit methods the composer calls.
typealias NSString = String
extension String {
    var length: Int { utf16.count }
    var pathExtension: String { contains(".") ? String(split(separator: ".").last ?? "") : "" }
    func substring(to offset: Int) -> String { String(decoding: utf16.prefix(max(0,offset)), as: UTF16.self) }
}
struct NSRange {
    var location: Int = 0
    var length: Int = 0
}
struct UIWindowScene {
    struct Window { var safeAreaInsets = EdgeInsets() }
    let keyWindow: Window?
}
struct UIApplication {
    static let shared = Self()
    var connectedScenes: [Any] { [] }
}
final class UIPasteboard {
    static let general = UIPasteboard()
    var string: String?
}
@MainActor protocol UITextViewDelegate: AnyObject {
    func textViewDidBeginEditing(_ view: UITextView)
    func textViewDidEndEditing(_ view: UITextView)
    func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool
    func textViewDidChangeSelection(_ view: UITextView)
    func textViewDidChange(_ view: UITextView)
}
@MainActor class UIView {
    var tag=0, isUserInteractionEnabled=true
    var tintColor=UIColor(.black) {didSet {tintColorDidChange()}}
    var bounds:CGRect
    let traitCollection=UITraitCollection()
    let layer=CAShapeLayer()
    var window:UIView? {self}
    init(frame:CGRect){bounds=frame}
    init(){bounds = .zero}
    func layoutSubviews(){}
    func didMoveToWindow(){}
    func tintColorDidChange(){}
    func registerForTraitChanges<T>(_ traits:[UITraitUserInterfaceStyle.Type],handler:(T,UITraitCollection)->Void){}

    var accessibilityIdentifier = "", accessibilityLabel = ""
    var backgroundColor = Color.clear
    var isFirstResponder = false
    @discardableResult func becomeFirstResponder() -> Bool { isFirstResponder = true; return true }
    func resignFirstResponder() { isFirstResponder = false }
    var component: String {layer.parts.isEmpty ? "no-layout":"ring"}
    var payload: String {
        guard let arc=layer.parts.last else{return ""}
        return String(arc.lineWidth)+","+String(layer.animations.values.first?.duration ?? 0)
    }
    func receive(_ data: String) {}
}
@MainActor class UITextView: UIView {
    final class Container { var lineFragmentPadding: CGFloat = 0 }
    let textContainer = Container()
    var textContainerInset = EdgeInsets()
    var textColor: UIColor?
    var adjustsFontForContentSizeCategory = false
    var font: UIFont?
    var text: String! = ""
    var selectedRange = NSRange()
    var markedTextRange: NSRange? = nil
    weak var delegate: UITextViewDelegate?
    func unmarkText() { markedTextRange = nil }
    func setContentOffset(_ offset: CGPoint, animated: Bool) {}
    func invalidateIntrinsicContentSize() {}
    func sizeThatFits(_ size: CGSize) -> CGSize {
        .init(width:size.width,height:(font?.lineHeight ?? 18)*CGFloat(text.split(separator:"\n",omittingEmptySubsequences:false).count))
    }
    override var component: String { "text-editor" }
    override var payload: String { accessibilityLabel + "\n" + (text ?? "") }
    override func receive(_ data: String) {
        if data=="focus" { becomeFirstResponder(); delegate?.textViewDidBeginEditing(self);return }
        if data=="blur" { resignFirstResponder(); delegate?.textViewDidEndEditing(self);return }
        let parts=data.split(separator:"\n",maxSplits:3,omittingEmptySubsequences:false)
        guard parts.count==4,let location=Int(parts[1]),let length=Int(parts[2]) else{return}
        if !isFirstResponder { becomeFirstResponder();delegate?.textViewDidBeginEditing(self) }
        let value=String(parts[3])
        if parts[0]=="input",delegate?.textView(self,shouldChangeTextIn:selectedRange,replacementText:value)==true {
            text=value
            selectedRange = .init(location:location,length:length)
            delegate?.textViewDidChange(self)
        } else {
            selectedRange = .init(location:location,length:length)
            delegate?.textViewDidChangeSelection(self)
        }
    }
}
struct NativeContext<C> { let coordinator: C }
@MainActor protocol UIViewRepresentable: View {
    associatedtype UIViewType: UIView
    associatedtype Coordinator = Void
    typealias Context = NativeContext<Coordinator>
    func makeCoordinator() -> Coordinator
    func makeUIView(context: Context) -> UIViewType
    func updateUIView(_ view: UIViewType, context: Context)
    static func dismantleUIView(_ view: UIViewType, coordinator: Coordinator)
}
extension UIViewRepresentable where Coordinator == Void { func makeCoordinator() {} }
extension UIViewRepresentable {
    static func dismantleUIView(_ view: UIViewType, coordinator: Coordinator) {}
    var body: some View { NativeHost(value:self) }
}
private struct NativeHost<V:UIViewRepresentable>: DOMViewRepresentable {
    let value: V
    @MainActor final class Pair {
        let context: V.Context
        let view: V.UIViewType
        init(_ value: V){
            context = .init(coordinator:value.makeCoordinator())
            view = value.makeUIView(context:context)
        }
    }
    func makeCoordinator() -> Pair { Pair(value) }
    func makeDOMView(context: Context) -> DOMView {
        let native=context.coordinator.view
        let dom=DOMView(component:native.component,state:native.payload)
        dom.onMessage = { value in native.receive(value) }
        return dom
    }
    func updateDOMView(_ view: DOMView,context: Context) {
        let pair=context.coordinator
        value.updateUIView(pair.view,context:pair.context)
        view.state=pair.view.payload
    }
    static func dismantleDOMView(_ view: DOMView,coordinator: Pair) {
        V.dismantleUIView(coordinator.view,coordinator:coordinator.context.coordinator)
    }
}
extension EdgeInsets { static var zero: EdgeInsets { .init() } }
enum ByteCountFormatter {
    enum Style { case file }
    static func string(fromByteCount count: Int64,countStyle: Style) -> String { String(count)+" bytes" }
}
