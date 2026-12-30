import UIKit
import Charts
import SwiftUI
import Foundation
extension RegularStaffTheme.TypeScale {static let readingSize:CGFloat=15}
extension RegularStaffTheme.Item {static let codeSize:CGFloat=13,tableSize:CGFloat=14,radius:CGFloat=12,well=RegularStaffTheme.well}
extension RegularStaffTheme.Radius {static let md:CGFloat=10}
extension RegularStaffTheme.Web {static let code=RegularStaffTheme.recessed}
extension RegularStaffTheme {
    enum Focus {static let paragraphGap:CGFloat=12,lineSpacing:CGFloat=5,ownCodeSurface=well,codeSurface=well,bubbleOwnInk=text}
    enum PageKit {static let plotHeight:CGFloat=160,grid=border;static func seriesColor(_ name:String?,index:Int,composed:Bool)->Color {accent}}
}
extension ArtifactTarget {
    enum Kind {case picture,video,other;var isPicture:Bool{ self == .picture }}
    var kind:Kind { .other }
}
extension View { func holdsPagePlace()->Self {self} }
extension EnvironmentValues {
    @Entry var focusDocuments: [String:RegularStaffMarkdownMemo.Styled] = [:]
}
struct PreparedSelectableText {let size:CGSize}
func FocusTextSlice(layout:PreparedSelectableText)->some View { Unsupported("Measured focus text") }
func ConversationCopyButton(text:String)->some View {Button("Copy"){UIPasteboard.general.string=text}.systemCopyText(text)}
func LiveHTMLPart(address:String,label:String?,title:String,inText:Bool,home:URL,files:[String])->some View { Unsupported("Live HTML") }
struct MessagePageLink:Hashable {
    let file:ConversationFileLink
    var address:String {file.id}
    static func isIn(_ text:String)->Bool {text.contains(".htm")}
    init?(_ file:ConversationFileLink){guard file.label.contains(".htm") else{return nil}; self.file=file}
}
extension LiveMessagePages {func holds(_ link:MessagePageLink)->Bool {true}}
extension ChatPages {
    enum Location {case bundled}
    func page(_ link:MessagePageLink,home:URL,in location:Location)->MessagePageLink {link}
}
func ChatPageView(page:MessagePageLink,owner:ConversationOwner?)->some View { Unsupported("Live chat page") }
extension TextLink {static func styled(_ text:AttributedString)->AttributedString{text}}
extension UIFont {static func monospacedSystemFont(ofSize size:CGFloat,weight:Weight)->UIFont {.monospacedDigitSystemFont(ofSize:size,weight:weight)}}
extension String {func character(at index:Int)->UInt16 {utf16[utf16.index(utf16.startIndex,offsetBy:index)]}}
struct NSAttributedString {
    let string:String,font:UIFont
    func size()->CGSize {CGSize(width:Double(string.count)*font.pointSize*0.57,height:font.lineHeight)}
    func attributedSubstring(from range:NSRange)->Self {.init(string:String(decoding:string.utf16.dropFirst(range.location).prefix(range.length),as:UTF16.self),font:font)}
}
extension RegularStaffSelectableText {
    static func nativeText(_ value:AttributedString,font:UIFont,color:UIColor)->NSAttributedString { .init(string:String(value.characters),font:font) }
}
extension URLComponents {
    var percentEncodedPath:String {get { path } set { path=newValue }}
    var query:String? {get {url?.query} set {queryItems=newValue.flatMap{URLComponents(string:"https://demo.example.org/?"+$0)?.queryItems}}}
}
extension AttributedString.Runs.Run {var imageURL:URL? {nil}}
extension AttributedSubstring {
    struct UIProperties {var font:UIFont?}
    var uiKit:UIProperties {
        get {.init()}
        set {if let f=newValue.font {font = .system(size:f.pointSize,weight:f.weight,design:.monospaced)}}
    }
}
extension String {
    struct Pattern:OptionSet {
        let rawValue:Int
        static let regularExpression=Pattern(rawValue:1),caseInsensitive=Pattern(rawValue:2)
    }
    func range(of pattern:String,options:Pattern)->Range<String.Index>? {
        guard let regex=try? Regex((options.contains(.caseInsensitive) ? "(?i)" : "") + pattern) else{return nil}
        return firstMatch(of:regex)?.range
    }
    func replacingOccurrences(of pattern:String,with value:String,options:Pattern)->String {
        guard let regex=try? Regex(pattern) else{return self}
        return replacing(regex,with:value)
    }
}
extension NumberFormatter {
    var locale:Locale { get {.init(identifier:"en_US")} set{} }
    var usesSignificantDigits:Bool {get {false} set{}}
    var maximumSignificantDigits:Int {get {12} set{}}
    var usesGroupingSeparator:Bool {get {false} set{}}
}
enum PagePresentation {
    static func date(_ day:String?)->String {day ?? ""}
    static func calendarDate(_ value:String)->Date? {
        let parts=value.split(separator:"-").compactMap{Int($0)}
        guard parts.count==3 else {return nil}
        return Calendar.current.date(from:DateComponents(year:parts[0],month:parts[1],day:parts[2]))
    }
}
extension AreaMark {
    enum Stacking {case unstacked}
    init(x:ChartValue,y:ChartValue,series:ChartValue,stacking:Stacking){self.init(x:x,y:y,series:series)}
}
extension LineMark {func lineStyle(_ style:StrokeStyle)->Self {lineStyle(lineWidth:style.lineWidth)}}
extension BarMark {func position(by:ChartValue)->Self {self}}
extension AxisGridLine {func foregroundStyle(_ color:Color)->Self {self}}
extension ChartProxy {
    var plotFrame:Anchor<CGRect>? {nil}
    func position(forX:String)->CGFloat? {nil}
    func position(forY:Double)->CGFloat? {nil}
}
// The open port cannot position the custom overlay. Do not present an empty plot.
struct Chart: View {
    private var plot:AnyView?
    init<D:RandomAccessCollection,ID:Hashable,C:ChartContent>(_ data:D,id:KeyPath<D.Element,ID>,@ChartContentBuilder content:@escaping (D.Element)->C){plot = AnyView(Charts.Chart(data,id:id,content:content).chartXAxis(.hidden).chartYAxis {AxisMarks(position:.leading)})}
    func chartXAxis(_ visibility:Visibility)->Self {self}
    init<C:View>(@ViewBuilder content:()->C) {}
    func chartXScale(domain:[String])->Self {self}
    func chartYScale(domain:AutomaticScaleDomain)->Self {self}
    func chartXAxis<C:AxisContent>(@AxisContentBuilder content:()->C)->Self {self}
    func chartYAxis<C:AxisContent>(@AxisContentBuilder content:()->C)->Self {self}
    func chartLegend(_ visibility:Visibility)->Self {self}
    var body:some View {if let plot {plot} else {Unsupported("Custom chart plot")}}
}
extension BarMark {
    func cornerRadius(_ value:CGFloat)->Self {cornerRadius(Double(value),style:.circular)}
    func accessibilityLabel(_ label:String)->Self {self}
    func accessibilityValue(_ value:String)->Self {self}
}
