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
struct NSRange: Equatable {
    var location: Int = 0
    var length: Int = 0
}
@MainActor final class UIWindowScene {
    enum Phase {case foregroundActive}
    var activationState=Phase.foregroundActive
    var windows:[UIWindow]=[]
    var keyWindow:UIWindow?{windows.last(where:{$0.isKeyWindow})}
}
final class UIApplication {
    var isIdleTimerDisabled=false
    func canOpenURL(_ url:URL)->Bool{false}
    static let shared = UIApplication()
    @MainActor var connectedScenes: [Any] { [UIWindow.scene] }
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
    var isHidden=false,alpha:CGFloat=1,isAccessibilityElement=false,accessibilityTraits=Traits.none
    enum Traits {case image,none}
    var associations:[UInt:Any]=[:],gestures:[UIGestureRecognizer]=[]
    var autoresizingMask:Set<Spring>=[]
    enum Spring {case flexibleHeight,flexibleWidth}
    var canBecomeFirstResponder:Bool {false}
    func canPerformAction(_ action:Selector,withSender sender:Any?)->Bool {false}
    func copy(_ sender:Any?){}
    func removeGestureRecognizer(_ gesture:UIGestureRecognizer){gestures.removeAll{$0===gesture};gesture.view=nil}
    func addGestureRecognizer(_ gesture:UIGestureRecognizer){gestures.append(gesture);gesture.view=self}
    func addInteraction(_ menu:UIEditMenuInteraction){menu.host=self}
    func addSubview(_ child:UIView){
        child.removeFromSuperview()
        subviews.append(child);child.superview=self
    }
    func bringSubviewToFront(_ child:UIView){addSubview(child)}
    func point(inside p:CGPoint,with event:UIEvent?)->Bool{bounds.contains(p)}
    var tag=0, isUserInteractionEnabled=true
    var tintColor=UIColor(.black) {didSet {tintColorDidChange()}}
    var bounds:CGRect
    var frame = CGRect.zero
    weak var superview:UIView?
    var subviews:[UIView]=[]
    var mask:UIView?
    var fittingHeight:CGFloat=0
    let traitCollection=UITraitCollection()
    let layer=CAShapeLayer()
    var window:UIWindow? {self as? UIWindow ?? UIWindow.main}
    var accessibilityViewIsModal=false
    init(frame:CGRect){bounds=frame}
    convenience init(){self.init(frame:.zero)}
    func layoutSubviews(){}
    func didMoveToWindow(){}
    func tintColorDidChange(){}
    func registerForTraitChanges<T>(_ traits:[UITraitUserInterfaceStyle.Type],handler:(T,UITraitCollection)->Void){}

    var accessibilityIdentifier = "", accessibilityLabel = ""
    var backgroundColor = Color.clear
    var isFirstResponder = false
    @discardableResult func becomeFirstResponder() -> Bool { isFirstResponder = true; return true }
    @discardableResult func resignFirstResponder() -> Bool { isFirstResponder = false;return true }
    var component: String {layer.parts.isEmpty ? "no-layout":"ring"}
    var payload: String {
        guard let arc=layer.parts.last else{return ""}
        return String(arc.lineWidth)+","+String(layer.animations.values.first?.duration ?? 0)
    }
    func receive(_ data: String) {}
}
@MainActor class UITextView: UIView {
    var isEditable=true,isSelectable=true
    var accessibilityCustomActions:[UIAccessibilityCustomAction]?
    var textAlignment=NSTextAlignment.natural
    var attributedText:NSAttributedString {get{textStorage} set{textStorage.setAttributedString(newValue);text=newValue.string}}
    var linkTextAttributes:[NSAttributedString.Key:Any]=[:]
    var isScrollEnabled=true
    enum Correction {case no}
    enum Priority {case defaultLow}
    enum Axis {case horizontal}
    var inputDelegate:InputDelegate?
    var typingAttributes:[NSAttributedString.Key:Any]=[:]
    var inputAccessoryView:UIToolbar?
    var undoManager:UndoManager? {nil}
    var textDragInteraction:TextDrag?
    var smartDashesType:Correction?,smartQuotesType:Correction?
    let textStorage=NSTextStorage()
    init(frame:CGRect = .zero,textContainer:Container?=nil){super.init(frame:frame)}
    func setContentCompressionResistancePriority(_ value:Priority,for axis:Axis){}

    func setNeedsLayout(){}
    func cut(_ sender:Any?){}
    func insertText(_ value:String){
        textStorage.replace(selectedRange,with:value)
        selectedRange = .init(location:selectedRange.location+value.utf16.count,length:0)
        delegate?.textViewDidChange(self)
    }
    func deleteBackward(){insertText("")}
    let beginningOfDocument=0
    func position(from:Int,offset:Int)->Int? {from+offset}
    func caretRect(for position:Int)->CGRect {.zero}
    typealias Container=NSTextContainer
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
    override var component:String {self is FormattedTextView ? "styled-editor" : "text-editor"}
    override var payload: String { if let styled=self as? FormattedTextView {return styled.browserText};return accessibilityLabel + "\n" + (text ?? "") }
    override func receive(_ data: String) {
        if let styled=self as? FormattedTextView {styled.accept(data);return}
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
    var body: some View {
        if UIViewType.self is UICollectionView.Type {return AnyView(CollectionHost(value:self))}
        else if UIViewType.self is UITextView.Type {
            let context=Context(coordinator:makeCoordinator())
            let view=makeUIView(context:context)
            if let text=view as? UITextView,!text.isEditable {
                updateUIView(view,context:context)
                return AnyView(text.browserSelection)
            }
        }
        return AnyView(NativeHost(value:self))
    }
}
// A redraw can give a focused field a new DOM host. Reuse its native pair
// while editing, including the app's undo stack and uncommitted whitespace.
@MainActor private enum ActiveEditor {
    static var pair:AnyObject?
}
private struct NativeHost<V:UIViewRepresentable>: DOMViewRepresentable {
    let value: V
    @MainActor final class Pair {
        let context: V.Context
        let view: V.UIViewType
        init(_ value: V){
            context = .init(coordinator:value.makeCoordinator())
            view = value.makeUIView(context:context)
            value.updateUIView(view,context:context)
        }
    }
    func makeCoordinator() -> Pair {
        if let pair=ActiveEditor.pair as? Pair, let editor=value as? FormattedTextEditor,
           pair.view.accessibilityLabel == editor.label {
            value.updateUIView(pair.view,context:pair.context)
            return pair
        }
        return Pair(value)
    }
    func makeDOMView(context: Context) -> DOMView {
        let native=context.coordinator.view
        let dom=DOMView(component:native.component,state:native.payload)
        let pair=context.coordinator
        dom.onMessage = { message in
            if native is FormattedTextView {
                if message=="focus" {ActiveEditor.pair=pair}
                if message=="blur" {ActiveEditor.pair=nil}
            }
            native.receive(message)
        }
        return dom
    }
    func updateDOMView(_ view: DOMView,context: Context) {
        let pair=context.coordinator
        value.updateUIView(pair.view,context:pair.context)
        view.state=pair.view.payload
    }
    static func dismantleDOMView(_ view: DOMView,coordinator: Pair) {
        if ActiveEditor.pair === coordinator {return}
        V.dismantleUIView(coordinator.view,coordinator:coordinator.context.coordinator)
    }
}
extension EdgeInsets { static var zero: EdgeInsets { .init() } }
enum ByteCountFormatter {
    enum Style { case file }
    static func string(fromByteCount count: Int64,countStyle: Style) -> String { String(count)+" bytes" }
}
extension NSRange {var upperBound:Int{location+length}}
