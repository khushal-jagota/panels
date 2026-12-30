import Foundation
import UIKit
import SwiftUI
import SwiftUIWebWeb

enum BrowserAlignment {case leading,center,trailing}
extension UIFont: @retroactive Equatable {
    public static func ==(a:UIFont,b:UIFont)->Bool{a.pointSize==b.pointSize && a.weight==b.weight}
}
typealias ObjCBool=Bool
enum Selector {case copy}
enum UIEvent {}
enum NSTextAlignment {case natural,left,right,center}
enum NSLineBreakMode {case byTruncatingTail,byWordWrapping}
struct UIContentSizeCategory {
    let size:DynamicTypeSize
    init(_ size:DynamicTypeSize){self.size=size}
}
extension UIFontMetrics {
    func scaledValue(for value:CGFloat,compatibleWith collection:UITraitCollection)->CGFloat{
        let nominal=UIFont.preferredFont(forTextStyle:forTextStyle).pointSize
        let actual=UIFont.preferredFont(forTextStyle:forTextStyle,compatibleWith:collection).pointSize
        return value * actual / nominal
    }
}
extension String {
    func size(withAttributes attrs:[NSAttributedString.Key:Any])->CGSize {
        NSAttributedString(string:self,attributes:attrs).size()
    }
}
enum Association {case OBJC_ASSOCIATION_RETAIN_NONATOMIC}
@MainActor func objc_getAssociatedObject(_ view:UIView,_ key:UnsafeRawPointer)->Any?{view.associations[UInt(bitPattern:key)]}
@MainActor func objc_setAssociatedObject(_ view:UIView,_ key:UnsafeRawPointer,_ value:Any?,_ policy:Association){view.associations[UInt(bitPattern:key)]=value}
struct UIAccessibilityCustomAction {
    let name:String, action:(UIAccessibilityCustomAction)->Bool
}
enum UITouchKind {case direct}
struct UITouch {
    var view:UIView?
    var point=CGPoint.zero
    func location(in view:UIView?)->CGPoint {point}
}
typealias UILongPressGestureRecognizer=UIPanGestureRecognizer
extension UIGestureRecognizerDelegate {func gestureRecognizerShouldBegin(_ gesture:UIGestureRecognizer)->Bool{true}}
extension View {
    func gesture(_ hold:CardHold)->some View {
        simultaneousGesture(LongPressGesture().onEnded{ _ in
            let converter=CoordinateSpaceConverter()
            let context=CardHold.Context(coordinator:hold.makeCoordinator(converter:converter),converter:converter)
            let gesture=hold.makeUIGestureRecognizer(context:context)
            gesture.state = .began
            hold.handleUIGestureRecognizerAction(gesture,context:context)
        })
    }
}
struct UIEditMenuConfiguration {
    let identifier:String?,sourcePoint:CGPoint
}
@MainActor final class UIEditMenuInteraction {
    weak var host:UIView?
    init(delegate:AnyObject?){}
    func presentEditMenu(with configuration:UIEditMenuConfiguration){
        guard let host,host.canPerformAction(.copy,withSender:nil) else{return}
        host.copy(nil)
    }
}
protocol UIMenuElement {}
struct UIMenu:UIMenuElement {
    var children:[any UIMenuElement]
    func replacingChildren(_ children:[any UIMenuElement])->Self{.init(children:children)}
}
struct UITextItem {
    enum Content {case link(URL),other}
    var content:Content
    struct MenuConfiguration {
        enum Preview {case `default`}
        let preview:Preview,menu:UIMenu
    }
}
extension UITextViewDelegate {
    func textViewDidBeginEditing(_ view:UITextView){}
    func textViewDidChange(_ view:UITextView){}
    func textView(_ view:UITextView,shouldChangeTextIn range:NSRange,replacementText text:String)->Bool {view.isEditable}
}
extension EnvironmentValues {
    @Entry var multilineTextAlignment:BrowserAlignment = .leading
}
extension UserDefaults {
    func stringArray(forKey key:String)->[String]? {string(forKey:key).map{$0.split(separator:"\u{1f}").map(String.init)}}
    func set(_ value:[String],forKey key:String){set(value.joined(separator:"\u{1f}"),forKey:key)}
}
enum ScrollRole {case initialOffset}
extension View {
    func defaultScrollAnchor(_ anchor:UnitPoint,for role:ScrollRole)->some View {defaultScrollAnchor(anchor)}
}
extension NSKeyValueObservation {func invalidate(){}}
extension UIScrollView {
    enum Observing {case new}
    func observe(_ key:KeyPath<UIScrollView,CGPoint>,options:Set<Observing>,handler:@escaping(UIScrollView,CGPoint)->Void)->NSKeyValueObservation {
        onOffset={ [weak self] in if let self {handler(self,self.contentOffset)} }
        return .init()
    }
}
final class NSTextContainer {
    var size:CGSize
    var lineFragmentPadding:CGFloat=0,maximumNumberOfLines=0
    var lineBreakMode=NSLineBreakMode.byWordWrapping
    init(size:CGSize = .zero){self.size=size}
}
final class NSLayoutManager {
    weak var storage:NSTextStorage?
    var container:NSTextContainer?
    func addTextContainer(_ box:NSTextContainer){container=box}
    func ensureLayout(for box:NSTextContainer){container=box}
    func usedRect(for box:NSTextContainer)->CGRect{storage?.boundingRect(with:box.size,options:[],context:nil) ?? .zero}
}
extension NSTextStorage {func addLayoutManager(_ manager:NSLayoutManager){manager.storage=self}}
extension NSAttributedString.Key {
    static let link=Self("link"),kern=Self("kern"),backgroundColor=Self("background")
}
struct AttributeScopes {var uiKit:Bool{true}}
extension NSAttributedString {
    enum Drawing {case usesLineFragmentOrigin,usesFontLeading}
    convenience init(_ part:AttributedString,including scope:KeyPath<AttributeScopes,Bool>) throws{
        self.init(string:String(part.characters),attributes:[:])
        var offset=0
        for run in part.runs {
            let count=String(part[run.range].characters).utf16.count
            if let url=run.link {
                for i in offset..<(offset+count) {styles[i][.link]=url}
            }
            offset+=count
        }
    }
    func isEqual(to other:NSAttributedString)->Bool {self === other}
    func boundingRect(with limit:CGSize,options:Set<Drawing>,context:Any?)->CGRect {
        let font=styles.first?[.font] as? UIFont ?? self.font
        let spacing=(styles.first?[.paragraphStyle] as? NSMutableParagraphStyle)?.lineSpacing ?? 0
        var height=0.0,width=0.0
        for line in string.split(separator:"\n",omittingEmptySubsequences:false){
            let span=Double(line.count)*font.pointSize*0.52
            width=max(width,min(span,limit.width))
            height+=max(1,ceil(span/max(1,limit.width)))*(font.lineHeight+spacing)
        }
        return CGRect(x:0,y:0,width:width,height:min(limit.height,height))
    }
}
extension AttributedString.Runs.Run {
    struct Kit {var font:UIFont?,foregroundColor:UIColor?}
    struct Style {var foregroundColor:Color?,backgroundColor:Color?}
    var uiKit:Kit{.init()}
    var swiftUI:Style{.init(foregroundColor:foregroundColor,backgroundColor:backgroundColor)}
}
extension UITextView {
    struct SelectionRect {var rect:CGRect}
    func textRange(from start:Int,to end:Int)->NSRange?{.init(location:start,length:end-start)}
    func selectionRects(for range:NSRange)->[SelectionRect]{
        let face=font ?? attributedText.font
        return [.init(rect:.init(x:CGFloat(range.location)*face.pointSize*0.52,y:0,width:CGFloat(range.length)*face.pointSize*0.52,height:face.lineHeight))]
    }
    var browserSelection:some View {
        let value=attributedText, attrs=value.styles.first
        let face=attrs?[.font] as? UIFont ?? value.font
        let color=attrs?[.foregroundColor] as? UIColor ?? .label
        let paragraph=attrs?[.paragraphStyle] as? NSMutableParagraphStyle
        let lines=textContainer.maximumNumberOfLines
        var result=AttributedString()
        var at=0
        for ch in value.string {
            var part=AttributedString(String(ch))
            let style=value.styles[at]
            let url=style[.link] as? URL
            if let url {part.link=url}
            let attributes=url == nil ? [:] : linkTextAttributes
            let tint=(attributes[.foregroundColor] ?? style[.foregroundColor]) as? UIColor
            if let tint,tint != color || url != nil {part.foregroundColor=tint.value}
            if let raw=(attributes[.underlineStyle] ?? style[.underlineStyle]) as? Int,raw != 0 {
                let ink=(attributes[.underlineColor] ?? style[.underlineColor]) as? UIColor
                part.underlineStyle=Text.LineStyle(color:(ink ?? tint ?? color).value)
            }
            if let spacing=style[.kern] as? CGFloat {part.kern=spacing}
            if let run=style[.font] as? UIFont,run.weight != face.weight || run.pointSize != face.pointSize {
                part.font = .system(size:run.pointSize,weight:run.weight)
            }
            result.append(part)
            at+=String(ch).utf16.count
        }
        return Text(result).font(.system(size:face.pointSize,weight:face.weight)).foregroundStyle(color.value)
            .lineLimit(lines==0 ? nil:lines).lineSpacing(paragraph?.lineSpacing ?? 0).textSelection(.enabled)
    }
}
