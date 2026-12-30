import UIKit
import Foundation

class UndoManager {
    var canUndo:Bool{false}
    var canRedo:Bool{false}
    func undo(){}
    func undoNestedGroup(){}
    func redo(){}
}
struct UIFontMetrics {
    let forTextStyle:UIFont.TextStyle
    func scaledValue(for value:CGFloat)->CGFloat {value}
}
struct FontDescriptor {
    struct Traits:OptionSet {
        let rawValue:Int
        static let traitBold=Traits(rawValue:2)
        static let traitItalic=Traits(rawValue:1)
    }
    let weight:UIFont.Weight
    var symbolicTraits=Traits()
    func withSymbolicTraits(_ traits:Traits)->Self? {.init(weight:traits.contains(.traitBold) ? .bold:weight,symbolicTraits:traits)}
}
extension UIFont {
    var fontDescriptor:FontDescriptor { .init(weight:weight) }
    init(descriptor:FontDescriptor,size:CGFloat) {self = .systemFont(ofSize:size,weight:descriptor.weight)}
}
final class NSMutableParagraphStyle {
    var alignment=NSTextAlignment.natural
    var lineSpacing=0.0,paragraphSpacing=0.0,headIndent=0.0,firstLineHeadIndent=0.0
}
enum NSUnderlineStyle:Int {case single=1}
extension TextLink {static var attributes:[NSAttributedString.Key:Any]{[.underlineStyle:1]}}
typealias UITraitPreferredContentSizeCategory=UITraitUserInterfaceStyle
extension EdgeInsets {
    var left:CGFloat {leading}
    var right:CGFloat {trailing}
    init(top:CGFloat,left:CGFloat,bottom:CGFloat,right:CGFloat){self.init(top:top,leading:left,bottom:bottom,trailing:right)}
}
final class UIAction:UIMenuElement {
    var accessibilityIdentifier:String?
    init(title:String="",image:Icon?=nil,action:@escaping(UIAction)->Void){
        self.title=title;self.image=image;self.action=action
    }
    struct Icon {let systemName:String}
    var title:String="",image:Icon?=nil
    let action:(UIAction)->Void
    func perform(){action(self)}
}
final class UIBarButtonItem {
    enum Item {case done}
    var primaryAction:UIAction?
    var isSelected=false
    init(systemItem:Item?=nil,primaryAction:UIAction?=nil){self.primaryAction=primaryAction}
    static func flexibleSpace()->UIBarButtonItem {.init()}
}
@MainActor final class UIToolbar:UIView {
    var items:[UIBarButtonItem]=[]
    func sizeToFit(){}
}
@MainActor final class UILabel:UIView {
    var attributedText:NSAttributedString?
    var lineBreakMode=NSLineBreakMode.byWordWrapping
    func textRect(forBounds r:CGRect,limitedToNumberOfLines count:Int)->CGRect{r}
    var text:String?,textColor:UIColor?,font:UIFont?,textAlignment=NSTextAlignment.natural
    var numberOfLines=1
    func sizeThatFits(_ size:CGSize)->CGSize {.init(width:size.width,height:font?.lineHeight ?? 18)}
}
@MainActor struct InputDelegate {
    func textWillChange(_ view:UITextView){}
    func textDidChange(_ view:UITextView){}
}
final class TextDrag {var isEnabled=false}

extension FormattedTextView {
    // All offsets are UTF-16. The DOM draws only the runs the editor gives it.
    var browserText:String {
        let storage=textStorage
        var pieces:[String]=[]
        storage.enumerateAttribute(.formattedMarks,in:.init(location:0,length:storage.length)) {value,range,_ in
            let marks=value as? FormattedMarks ?? .init()
            var flags=marks.bold ? 1:0
            if marks.italic {flags+=2}
            if marks.strike {flags+=4}
            if marks.link != nil {flags+=8}
            if marks.code {flags+=16}
            pieces.append("\(range.location),\(range.length),\(flags)")
        }
        let lists=rows.map{"\($0.location),\($0.sign)"}
        let state=[bold.isSelected,list.isSelected,steps.canUndo,steps.canRedo].map{$0 ? "1":"0"}.joined()
        return [accessibilityLabel,placeholder.text ?? "",state,pieces.joined(separator:";"),lists.joined(separator:";"),storage.string].joined(separator:"\n")
    }
    func accept(_ message:String){
        if message=="focus" {becomeFirstResponder();delegate?.textViewDidBeginEditing(self);return}
        if message=="blur" {resignFirstResponder();delegate?.textViewDidEndEditing(self);return}
        let a=message.split(separator:"\n",maxSplits:3,omittingEmptySubsequences:false)
        guard a.count>=3,let start=Int(a[1]),let n=Int(a[2]),start>=0,n>=0,start<=textStorage.length,n<=textStorage.length-start else{return}
        selectedRange = .init(location:start,length:n)
        delegate?.textViewDidChangeSelection(self)
        switch a[0] {
        case "bold":bold.primaryAction?.perform()
        case "list":list.primaryAction?.perform()
        case "undo":steps.undo()
        case "redo":steps.redo()
        case "replace":
            let value=a.count>3 ? String(a[3]) : ""
            if delegate?.textView(self,shouldChangeTextIn:selectedRange,replacementText:value)==true {insertText(value)}
        default:break
        }
        text=textStorage.string
    }
}
