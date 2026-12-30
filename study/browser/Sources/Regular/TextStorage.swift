import Foundation
import UIKit

func NSMaxRange(_ r:NSRange)->Int {r.location+r.length}
func NSLocationInRange(_ n:Int,_ r:NSRange)->Bool {n>=r.location && n<NSMaxRange(r)}
func NSIntersectionRange(_ a:NSRange,_ b:NSRange)->NSRange {
    let n=max(a.location,b.location)
    return .init(location:n,length:max(0,min(NSMaxRange(a),NSMaxRange(b))-n))
}
extension String {
    func substring(with range:NSRange)->String {
        String(decoding:utf16.dropFirst(range.location).prefix(range.length),as:UTF16.self)
    }
    func paragraphRange(for r:NSRange)->NSRange {
        let units=Array(utf16)
        var a=min(r.location,units.count),b=min(NSMaxRange(r),units.count)
        while a>0,units[a-1] != 10 { a-=1 }
        while b<units.count { b+=1; if units[b-1]==10 {break} }
        return .init(location:a,length:b-a)
    }
    func getParagraphStart(_ start:UnsafeMutablePointer<Int>?,end:UnsafeMutablePointer<Int>?,contentsEnd:UnsafeMutablePointer<Int>?,for r:NSRange){
        let paragraph=paragraphRange(for:r)
        let n=NSMaxRange(paragraph)
        start?.pointee=paragraph.location
        end?.pointee=n
        contentsEnd?.pointee=n-(paragraph.length>0 && character(at:n-1)==10 ? 1:0)
    }
}
// TextKit indexes UTF-16 units. Preserve the app's block identity across edits
// and use value snapshots for undo. This store serves short, local drafts only.
class NSAttributedString {
    struct Key:Hashable {
        let name:String
        init(_ name:String){self.name=name}
        static let font=Key("font"),paragraphStyle=Key("paragraph"),foregroundColor=Key("color")
        static let strikethroughStyle=Key("strike"),underlineStyle=Key("underline"),underlineColor=Key("line")
    }
    var string:String
    var styles:[[Key:Any]]
    var length:Int {styles.count}
    let font:UIFont
    init(string:String="",font:UIFont = .systemFont(ofSize:16)){
        self.string=string; self.font=font;styles=Array(repeating:[:],count:string.utf16.count)
    }
    init(attributedString other:NSAttributedString){string=other.string; styles=other.styles; font=other.font}
    init(string:String,attributes:[Key:Any]){
        self.string=string; font=attributes[.font] as? UIFont ?? .systemFont(ofSize:16)
        styles=Array(repeating:attributes,count:string.utf16.count)
    }
    func size()->CGSize {CGSize(width:Double(string.count)*font.pointSize*0.57,height:font.lineHeight)}
    func attributedSubstring(from range:NSRange)->NSAttributedString {.init(string:string.substring(with:range),font:font)}
    func attribute(_ key:Key,at n:Int,effectiveRange:UnsafeMutablePointer<NSRange>?)->Any? {
        styles.indices.contains(n) ? styles[n][key] : nil
    }
    func enumerateAttribute(_ key:Key,in r:NSRange,_ body:(Any?,NSRange,UnsafeMutablePointer<Bool>)->Void){
        var start=r.location,stop=false
        let end=min(NSMaxRange(r),length)
        while start<end && !stop {
            let item=styles[start][key]
            var n=start+1
            while n<end {
                let v=styles[n][key]
                if let a=item as? FormattedMarks {if v as? FormattedMarks != a {break}}
                else if let a=item as? FormattedBlock {if v as? FormattedBlock !== a {break}}
                else if item != nil || v != nil {break}
                n+=1
            }
            body(item,.init(location:start,length:n-start),&stop)
            start=n
        }
    }
}
typealias NSTextStorage=NSMutableAttributedString
final class NSMutableAttributedString:NSAttributedString {
    func setAttributedString(_ value:NSAttributedString){string=value.string;styles=value.styles}
    func append(_ value:NSAttributedString){string+=value.string;styles+=value.styles}
    func replace(_ range:NSRange,with value:String) {
        var units=Array(string.utf16)
        let indices=range.location..<NSMaxRange(range)
        units.replaceSubrange(indices,with:value.utf16)
        string=String(decoding:units,as:UTF16.self)
        styles.replaceSubrange(indices,with:Array(repeating:[:],count:value.utf16.count))
    }
    func beginEditing(){}
    func endEditing(){}
    func setAttributes(_ a:[Key:Any],range:NSRange){for i in range.location..<NSMaxRange(range){styles[i]=a}}
    func addAttributes(_ a:[Key:Any],range:NSRange){for i in range.location..<NSMaxRange(range){styles[i].merge(a){_,new in new}}}
    func addAttribute(_ k:Key,value:Any,range:NSRange){addAttributes([k:value],range:range)}
    func removeAttribute(_ k:Key,range:NSRange){for i in range.location..<NSMaxRange(range){styles[i][k]=nil}}
}
