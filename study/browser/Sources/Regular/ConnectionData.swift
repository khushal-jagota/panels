import Foundation
import SwiftUI
struct ConnectionCard:Equatable,Codable {
    let service:String
    let accountId:String
    let serviceName:String
}
struct ASWebAuthenticationSessionError:Error {
    enum Code {case canceledLogin}
    var code=Code.canceledLogin
}
struct OfflineSession {
    enum Callback {case customScheme(String)}
    func authenticate(using:URL,callback:Callback,additionalHeaderFields:[String:String])async throws->URL {
        throw APIError(status:501,message:"⚠ Sign-in is unavailable in this preview.")
    }
}
extension EnvironmentValues {var webAuthenticationSession:OfflineSession {.init()}}
extension Resources {
    @MainActor func handle(_ key:ResourceRegistration<SettingsDangerousMode>)->ResourceHandle<SettingsDangerousMode>{.init(value:.init(enabled:StaffData.shared.connections))}
    func handle(_ key:ResourceRegistration<ConnectionKeys>)->ResourceHandle<ConnectionKeys>{.init(value:.init(credentials:[]))}
}
extension APIClient {
    func get(_ path:String)async throws->ConnectionServiceList {
        let names=["Album","Calendar","Canvas","Gallery"]
        return .init(categories:["Studio"],services:names.map{.init(service:$0.lowercased(),name:$0,aliases:[],categories:[0],icon:nil,ways:[])},suggested:names.map{$0.lowercased()},groups:[])
    }
    func get(_ path:String)async throws->ConnectionSetup {throw APIError(status:501,message:"⚠ Sign-in is offline.")}
    func get(_ path:String)async throws->ConnectionSignInResult {throw APIError(status:501,message:"⚠ Sign-in is offline.")}
}
extension String {
    enum Order {case orderedAscending,orderedSame,orderedDescending}
    func localizedStandardCompare(_ other:String)->Order {lowercased()==other.lowercased() ? .orderedSame : (lowercased()<other.lowercased() ? .orderedAscending : .orderedDescending)}
}
extension APIClient {
    func responseData(_ path:String,query:[URLQueryItem])async throws->(Data,URLResponse){throw APIError(status:501,message:"⚠ No account access in the preview.")}
}
extension UserDefaults {
    func data(forKey:String)->Data? {nil}
    func set(_ value:Data?,forKey:String){}
}
extension View {func speechSpellsOutCharacters(_ active:Bool=true)->Self {self}}
extension PageFrame {enum Place {case settings};var place:Place {.settings}}
enum AccessibilityNotification {
    struct Announcement {init(_ message:String){};func post(){}}
}
extension RegularStaffTheme.TypeScale {static let sectionLabel=Font.footnote}
extension ServerActionFailure {static func readMessage(_ error:Error)->String {message(error)}}
extension EmbeddedDecoder {
    struct Items {
        let list:[EmbeddedJSONValue]
        var offset=0
        var isAtEnd:Bool {offset>=list.count}
        mutating func decode<T:EmbeddedDecodable>(_ type:T.Type)throws->T {
            guard !isAtEnd else{throw EmbeddedCodableError.typeMismatch}
            let row=try T._embeddedDecodeJSONValue(list[offset])
            offset+=1
            return row
        }
    }
    func unkeyedContainer()throws->Items {
        guard case let .array(list)=_value else{throw EmbeddedCodableError.typeMismatch}
        return .init(list:list)
    }
}
struct Meta {let selfImprovingStaffIsShown:Bool}
extension Resources {
    func handle<T>(_ entry:ResourceRegistration<T>)->ResourceHandle<T>{.init(value:nil)}
}
extension String {func localizedCaseInsensitiveContains(_ text:String)->Bool {lowercased().contains(text.lowercased())}}
extension Color {init(hex:UInt32){self=RegularStaffTheme.providerColor(hex)}}
extension ModelName {static func format(_ name:String,label:String?=nil)->String {label ?? name}}
extension RegularStaffTheme.TypeScale {static let heading=Font.title2}
extension ResourceHandle where T==MemorySources {func accept(_ data:T){}}
extension ResourceHandle where T==MemoryView {func accept(_ data:T){}}
enum MemorySetup {static let couldNotStart="⚠ First setup is unavailable in this preview."}
extension MemoryPatch.Key:Encodable {func _embeddedJSONValue()throws->EmbeddedJSONValue {throw APIError(status:501,message:"⚠ No account access in this preview.")}}
extension String {func localizedCaseInsensitiveContains(_ text:Substring)->Bool {localizedCaseInsensitiveContains(String(text))}}
@Observable final class Studio {
    static let shared=Studio()
    var permissions=["lake":"changes","park":"none"]
    var choices=[String:String]()
    var accounts:[ConnectionAccount] {
        ["lake","park"].compactMap{key in
            guard let value=permissions[key] else{return nil}
            return ConnectionAccount(accountId:key,service:"album",serviceName:"Album",name:key=="lake" ? "Lake studio":"Park studio",authType:"oauth",permission:value,state:"active",stoppedAt:nil,scripts:[])
        }
    }
    var page=MemoryView(available:true,choices:.init(enabled:true,onlyMyTaste:false,notesModel:nil,memoryModel:nil,daysBetweenNights:1,bringsAtStart:true,bringsWithMessages:false,suggestsClaims:false,setupStep:nil),searchService:nil,searchKeyRefused:false,activity:"idle",problem:nil,agents:[.init(backendKey:"Birch",label:"Birch",signedOut:false,models:[.init(modelId:"Birch",displayName:"Birch")],newestSmallModel:"Birch",newestMiddleModel:"Birch")],macs:[],macSources:nil,learning:.init(setAside:0,firstRemoval:nil))
    var sources=MemorySources(accounts:[.init(accountId:"lake",service:"album",serviceName:"Album",name:"Lake studio",state:"active",learns:true,needsSignIn:false,unreadable:false,failedItems:nil,channels:1)],links:[])
}
extension Resources {
    @MainActor func handle(_ key:ResourceRegistration<ConnectionAccounts>)->ResourceHandle<ConnectionAccounts>{.init(value:.init(accounts:Studio.shared.accounts))}
    @MainActor func handle(_ key:ResourceRegistration<ConnectionTools>)->ResourceHandle<ConnectionTools>{
        let data=Studio.shared
        guard let account=data.accounts.first(where:{key.key.contains($0.id)}) else{return .init(value:nil)}
        let tool=ConnectionTool(tool:"read",description:"Read poster descriptions",effect:"read",choice:data.choices[account.id] ?? "allow",label:"Read posters")
        return .init(value:.init(account:account,tools:[tool]))
    }
    @MainActor func handle(_ key:ResourceRegistration<MemoryView>)->ResourceHandle<MemoryView>{.init(value:Studio.shared.page)}
    @MainActor func handle(_ key:ResourceRegistration<MemorySources>)->ResourceHandle<MemorySources>{.init(value:Studio.shared.sources)}
    func handle(_ key:ResourceRegistration<MemoryTokens>)->ResourceHandle<MemoryTokens>{.init(value:.init(tokens:.init(day:1200,week:8400,month:35000,quarter:98000)))}
}
struct StudioAccess:Decodable {
    let permission:String?
    let choices:[String:String]?
}
extension APIClient {
    @MainActor func accessResponse(_ id:String,method:String?,body:Data?)throws->Data {
        let studio=Studio.shared
        if method=="DELETE" {studio.permissions[id]=nil;return Data(#"{"ended":true}"#.utf8)}
        guard let body else{throw APIError(status:400)}
        let value=try Self.decoder().decode(StudioAccess.self,from:body)
        if let permission=value.permission{studio.permissions[id]=permission}
        if let choice=value.choices?["read"] {studio.choices[id]=choice}
        return Data("{}".utf8)
    }
}
