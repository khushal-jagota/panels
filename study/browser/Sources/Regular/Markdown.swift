import UIKit
import Charts
import SwiftUI
import Foundation
extension EnvironmentValues {
}
func LiveHTMLPart(address:String,label:String?,title:String,inText:Bool,home:URL,files:CardFiles)->some View { Unsupported("Live HTML") }
extension TextLink {static func styled(_ text:AttributedString)->AttributedString{text}}
extension UIFont {static func monospacedSystemFont(ofSize size:CGFloat,weight:Weight)->UIFont {.monospacedDigitSystemFont(ofSize:size,weight:weight)}}
extension String {func character(at index:Int)->UInt16 {utf16[utf16.index(utf16.startIndex,offsetBy:index)]}}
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
        static let regularExpression=Pattern(rawValue:1),caseInsensitive=Pattern(rawValue:2),anchored=Pattern(rawValue:4)
    }
    func range(of pattern:String,options:Pattern)->Range<String.Index>? {
        guard let regex=try? Regex((options.contains(.caseInsensitive) ? "(?i)" : "") + pattern) else{return nil}
        return firstMatch(of:regex)?.range
    }
    func replacingOccurrences(of pattern:String,with value:String,options:Pattern)->String {
        if options.contains(.anchored) { return hasPrefix(pattern) ? value + String(dropFirst(pattern.count)) : self }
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
extension String.Pattern {
    static let numeric=Self(rawValue:8),diacriticInsensitive=Self(rawValue:16)
}
extension String {
    func compare(_ other:String,options:Pattern,locale:Locale)->ComparisonResult {
        func tokens(_ text:String)->[String] {
            var value=options.contains(.caseInsensitive) ? text.lowercased():text
            if options.contains(.diacriticInsensitive) {
                value=String(value.unicodeScalars.filter{$0.properties.canonicalCombiningClass.rawValue==0})
            }
            guard options.contains(.numeric) else{return [value]}
            return value.matches(of:/[0-9]+|[^0-9]+/).map{String($0.output)}
        }
        let lhs=tokens(self),rhs=tokens(other)
        for (x,y) in zip(lhs,rhs) where x != y {
            if let a=Int(x),let b=Int(y) {
                if a==b {continue}
                return a<b ? .orderedAscending:.orderedDescending
            }
            return x<y ? .orderedAscending:.orderedDescending
        }
        return lhs.count==rhs.count ? .orderedSame:lhs.count<rhs.count ? .orderedAscending:.orderedDescending
    }
}
