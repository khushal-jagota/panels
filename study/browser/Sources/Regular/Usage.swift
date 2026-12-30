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
enum SavedSchedule {static func list(_ accounts:[String])->String {accounts.joined(separator:", ")}}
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
        let sample=UsageAccounts.Window(id:"day",label:"Today",usedPercent:35,remainingPercent:65,resetsAt:nil,modelScope:nil)
        let account=UsageAccounts.Account(accountKey:"offline",backendKey:"Birch",accountLabel:"Lake studio",plan:nil,observedAt:"2026-12-30T00:00:00Z",windows:[sample],checking:false,failure:nil)
        return .init(value:.init(refresh:.init(running:false,accountsChecking:0,accountsInRun:0),observedAt:"2026-12-30T00:00:00Z",accounts:[account]))
    }
    func handle(_ entry:ResourceRegistration<RecordedUsage>)->ResourceHandle<RecordedUsage> {
        let day="2026-12-30"
        let totals=RecordedUsageSummary.Tokens(uncachedInputTokens:480,cachedInputTokens:200,cacheCreationTokens:0,outputTokens:320,reasoningTokens:0)
        let bucket=RecordedUsageSummary.Bucket(day:day,hourStart:nil,provider:"Birch",totals:totals,costUsd:0.14,costSource:"estimated",records:1,unpricedRecords:0)
        let wire=RecordedUsageSummary(contractVersion:1,readAt:day+"T09:00:00Z",timeZone:"UTC",sinceDay:day,untilDay:day,buckets:[bucket],sources:[],pricing:.init(status:"fresh",source:"Demo",fetchedAt:nil))
        return .init(value:.init(held:true,summary:wire,machines:[]),resourceKey:entry.key)
    }
}
