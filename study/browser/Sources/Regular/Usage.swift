import SwiftUI
import Foundation

typealias AgentAccounts=Accounts
extension Accounts {func several(_ key:String)->Bool {false}}
extension TicketBackend {
    typealias Account=DemoAccount
    func accountRefusal(machine:String)->String? {nil}
}
extension DemoAccount {
    struct Usage {let windows:[UsageAccounts.Window]}
    var cachedUsage:Usage? {nil}
}
extension Undelivered {static func note(_ title:String,_ reason:String)->String {title+" • "+reason}}
extension URLComponents { var string:String? {url?.absoluteString ?? path} }
extension RegularStaffTheme.TypeScale {static let title=Font.title}
extension RegularStaffTheme {
    static func providerColor(_ hex:UInt32)->Color {Color(red:Double(hex>>16)/255,green:Double((hex>>8)&255)/255,blue:Double(hex&255)/255)}
}
struct DemoDriver {let accentColor:String?}
extension Array where Element==String {func driver(_ key:String)->DemoDriver? { .init(accentColor:"#4761a0") }}
extension View {
    func regularStaffNavigationTitle(_ title:String,role:DemoTitleRole)->some View {navigationTitle(title)}
}
enum DemoTitleRole {case usage}
extension Resources {
    func handle(_ entry:ResourceRegistration<UsageAccounts>)->ResourceHandle<UsageAccounts> {
        let observed=ISO8601DateFormatter().string(from:Date().addingTimeInterval(-5*3600))
        let sample=UsageAccounts.Window(id:"day",label:"Today",usedPercent:35,remainingPercent:65,resetsAt:nil,modelScope:nil)
        let account=UsageAccounts.Account(accountKey:"offline",backendKey:"Birch",accountLabel:"Lake studio",plan:nil,observedAt:observed,windows:[sample],checking:false,failure:nil)
        return .init(value:.init(refresh:.init(running:false,accountsChecking:0,accountsInRun:0),observedAt:observed,accounts:[account]))
    }
    @MainActor func handle(_ entry:ResourceRegistration<RecordedUsage>)->ResourceHandle<RecordedUsage> {
        let formatter=DateFormatter()
        formatter.timeZone=TimeZone(secondsFromGMT:0)
        let items=URLComponents(string:entry.key)?.queryItems ?? []
        func field(_ key:String)->String {items.first{$0.name==key}?.value ?? ""}
        let hourly=field("resolution")=="hour"
        let end=formatter.date(from:field("untilDay")) ?? Date(timeIntervalSince1970:1798588800)
        let since=formatter.date(from:field("sinceDay")) ?? end
        let days=hourly ? 1 : min(90,max(1,1+Int((end.timeIntervalSince1970-since.timeIntervalSince1970)/86400)))
        let start=end.addingTimeInterval(-Double(days-1)*86400)
        var buckets:[RecordedUsageSummary.Bucket]=[]
        for n in 0..<(hourly ? 24 : days) {
            let time=start.addingTimeInterval(Double(n)*(hourly ? 3600 : 86400))
            let units=Double(1+(n*7)%11)*(hourly ? 1 : 24)
            let totals=RecordedUsageSummary.Tokens(uncachedInputTokens:48*units,cachedInputTokens:20*units,cacheCreationTokens:0,outputTokens:32*units,reasoningTokens:0)
            buckets.append(.init(day:formatter.string(from:time),hourStart:hourly ? ISO8601DateFormatter().string(from:time) : nil,provider:"Birch",totals:totals,costUsd:0.014*units,costSource:"modelPriced",records:1,unpricedRecords:0))
        }
        let wire=RecordedUsageSummary(hourlyStart:hourly ? start : nil,contractVersion:5,readAt:formatter.string(from:end)+"T23:59:00Z",timeZone:"UTC",sinceDay:formatter.string(from:start),untilDay:formatter.string(from:end),buckets:buckets,sources:[],pricing:.init(status:"fresh",source:"Demo",fetchedAt:nil))
        return .init(value:.init(held:true,summary:wire,machines:[]),resourceKey:entry.key)
    }
}

// The web formatter parses timestamps only. The app groups recorded use by
// calendar day, so identifiers must round-trip without a time or offset.
final class DateFormatter {
    var dateFormat=""
    var locale=Locale(identifier:"en_US")
    var calendar=Calendar(identifier:.gregorian)
    var timeZone:TimeZone? = .current
    private var local:Calendar {
        var c=calendar
        if let zone=timeZone {c.timeZone=zone}
        return c
    }
    func date(from value:String)->Date? {
        if dateFormat=="HH:mm" {
            let time=value.split(separator:":").compactMap{Int($0)}
            guard time.count==2 else{return nil}
            return local.date(from:DateComponents(year:2000,month:1,day:1,hour:time[0],minute:time[1]))
        }
        let n=value.split(separator:"-").compactMap{Int($0)}
        guard n.count==3 else{return nil}
        return local.date(from:DateComponents(year:n[0],month:n[1],day:n[2]))
    }
    func string(from date:Date)->String {
        let c=local.dateComponents([.year,.month,.day,.hour,.minute],from:date)
        let month=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][(c.month ?? 1)-1]
        switch dateFormat {
        case "HH:mm":return String(format:"%02d:%02d",c.hour ?? 0,c.minute ?? 0)
        case "EEE, MMM d' at 'HH:mm","MMM d' at 'HH:mm":
            let weekday=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][local.component(.weekday,from:date)-1]
            let prefix=dateFormat.hasPrefix("EEE") ? weekday+", " : ""
            return prefix+month+String(format:" %d at %02d:%02d",c.day ?? 1,c.hour ?? 0,c.minute ?? 0)
        case "MMM": return month
        case "MMM d, HH:mm":return month+String(format:" %d, %02d:%02d",c.day ?? 1,c.hour ?? 0,c.minute ?? 0)
        case "z":return timeZone?.identifier ?? "UTC"
        default:return String(format:"%04d-%02d-%02d",c.year ?? 0,c.month ?? 0,c.day ?? 0)
        }
    }
}

enum PreviewNumber {
    static func compact(_ value:Double)->String {
        let units=["","k","M","B","T"]
        var n=abs(value),index=0
        while n>=999.95 && index<units.count-1 {n/=1000;index+=1}
        guard n.isFinite,n<1e15 else{return String(value)}
        let tenths=Int((n*10).rounded(.toNearestOrEven))
        return (value<0 ? "−" : "")+String(tenths/10)+(tenths%10==0 ? "" : "."+String(tenths%10))+units[index]
    }
}
