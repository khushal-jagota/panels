import SwiftUI
import Foundation

struct ConnectionCardWords:Codable,Equatable {let title:String;var settled:String?,line:String?}
enum OutgoingStore {struct Summary:Equatable {let state:String,possiblyArrived:Bool}}
struct LiveEvent {let kind:String,data:Data}
extension RoleName {static func title(_ name:String,fallback:String)->String {name=="chief" ? boss:fallback}}
enum ConversationDelivery {
    static let savedSessionMissing="The saved conversation is missing."
    static func refusalText(_ said:String?)->String{said ?? "Not delivered"}
}
extension RegularStaffTheme.Focus {
    static let width:CGFloat=0.76,radius:CGFloat=18,threadInset:CGFloat=16,bubbleInset:CGFloat=13
    static let shadowNear=RegularStaffTheme.lift.opacity(0.10),shadowFar=RegularStaffTheme.lift.opacity(0.08)
    static let bubbleOwn=Color(hex:0xe6e1d7),bubble=RegularStaffTheme.raised,failureOutline=RegularStaffTheme.Item.failure
}
extension RegularStaffTheme.Item {
    static let ringHead=RegularStaffTheme.text,system=RegularStaffTheme.faint,accent=Color(hex:0x385598),label=Color(hex:0x534b40),ink=RegularStaffTheme.strong
    static let labelSize:CGFloat=12,captionSize:CGFloat=12,metaSize:CGFloat=12,outputSize:CGFloat=12
    static let slot:CGFloat=16,innerRadius:CGFloat=8,rowHeight:CGFloat=32,nestedRowHeight:CGFloat=28
}
extension RegularStaffTheme {static let bubble=raised}
extension NSRange {
    init(_ r:PartialRangeFrom<String.Index>,in s:String){
        location=r.lowerBound.utf16Offset(in:s)
        length=s.utf16.count-location
    }
}
extension Range where Bound==String.Index {
    init?(_ r:NSRange,in s:String){
        guard r.location>=0,r.location+r.length<=s.utf16.count else{return nil}
        self=String.Index(utf16Offset:r.location,in:s)..<String.Index(utf16Offset:r.location+r.length,in:s)
    }
}
struct NSRegularExpression {
    let compiled:Regex<AnyRegexOutput>?
    init(pattern:String)throws{compiled=try? Regex(pattern)}
    struct Result {
        let spans:[NSRange]
        var range:NSRange {spans[0]}
        var numberOfRanges:Int{spans.count}
        func range(at index:Int)->NSRange {spans[index]}
    }
    func matches(in text:String,range:NSRange)->[Result] {
        guard let compiled,let bounds=Range(range,in:text) else{return []}
        let found:[Regex<AnyRegexOutput>.Match] = String(text[bounds]).matches(of:compiled)
        return found.map { match in
            Result(spans:match.output.map{part in
                guard let r=part.substring else{return NSRange(location:-1,length:0)}
                let start=range.location+r.startIndex.utf16Offset(in:String(text[bounds]))
                return NSRange(location:start,length:r.utf16.count)
            })
        }
    }
    func firstMatch(in text:String,range:NSRange)->Result?{matches(in:text,range:range).first}
}
class CGPath {var path=Path()}
final class CGMutablePath:CGPath {
    func move(to p:CGPoint){path.move(to:p)}
    func addLine(to p:CGPoint){path.addLine(to:p)}
    func addCurve(to p:CGPoint,control1:CGPoint,control2:CGPoint){path.addCurve(to:p,control1:control1,control2:control2)}
    func addQuadCurve(to p:CGPoint,control:CGPoint){path.addQuadCurve(to:p,control:control)}
    func closeSubpath(){path.closeSubpath()}
}
extension Path {init(_ shape:CGPath){self=shape.path}}
