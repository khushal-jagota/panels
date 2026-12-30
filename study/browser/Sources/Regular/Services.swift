import Foundation
import SwiftUI

enum ResourceLimits {static let fallbackSeconds=30.0}
struct ResourceRegistration<T> {
    let key:String

    var versioned=true,signalRefreshInterval:Double?=nil,decode:((Data)throws->T)?=nil
    var discardOnFailure:((Error)->Bool)?=nil
    var read:((APIClient,String)async throws->ResourceRead)?=nil
}
typealias ResourceOwner=Resources
extension Resources {
    var server:String {"demo"}
    func invalidate(_ keys:[String]) {}
}
extension ResourceHandle {
    var key:String {resourceKey ?? String(describing:T.self)}
    var failure:ServerReadFailure? {nil}
}
extension View {func listSectionSpacing(_ gap:CGFloat)->some View {accessibilityIdentifier("compact-groups")}}
extension CharacterSet {
    func union(_ rhs:Self)->Self {
        let scalars=(0...127).compactMap {UnicodeScalar($0)}
        return .init(charactersIn:String(String.UnicodeScalarView(scalars.filter {self.contains($0)||rhs.contains($0)})))
    }
}
extension APIClient {
    static func decoder()->JSONDecoder {JSONDecoder()}
    func url(_ path:String,query:[URLQueryItem]=[]) throws ->URL {
        guard var parts=URLComponents(url:baseURL,resolvingAgainstBaseURL:false) else {throw URLError(.badURL)}
        parts.path=path
        if !query.isEmpty {parts.queryItems=query}
        guard let url=parts.url else {throw URLError(.badURL)}
        return url
    }
    func request(_ url:URL)throws->URLRequest {URLRequest(url:url)}
    // No transport. All reads and writes stay inside this WASM instance.
    static var removed=Set<String>()
    func data(for request:URLRequest) async throws->(Data,URLResponse) {
        guard let url=request.url else{throw URLError(.badURL)}
        var payload=Data()
        if url.path.hasPrefix("/api/tickets/"),request.httpMethod=="PATCH",let data=request.httpBody,
           let edit=try JSONSerialization.jsonObject(with:data) as? [String:[String:String]],
           let fields=edit["field_values"] ?? edit["filed_texts"] {
            await MainActor.run { WorkerSample.shared.results.merge(fields) { _, value in value } }
        } else if url.path.hasPrefix("/api/connections/accounts/"),let key=url.path.split(separator:"/").dropFirst(3).first,["park","lake"].contains(String(key)) {
            payload=try await accessResponse(String(key),method:request.httpMethod,body:request.httpBody)
        } else if url.path=="/api/conversation/backends" {
            payload=Data(#"{"backends":[{"backendKey":"Birch","installed":true,"version":"1.0","identity":{"status":"authenticated","accountLabel":"Lake studio"},"availableModels":[{"modelId":"Birch"}],"diagnoses":[],"canSignIn":false},{"backendKey":"Cedar","installed":true,"version":"2.0","availableModels":[{"modelId":"Cedar"}],"diagnoses":[],"canSignIn":false}]}"#.utf8)
        } else if url.path.hasPrefix("/api/machines/"),request.httpMethod=="PATCH",let body=request.httpBody {
            try await editLocalMachine(String(url.path.dropFirst("/api/machines/".count)),body)
        } else if url.path=="/api/memory/sources/lake/channels" {
            payload=Data(#"{"channels":[{"channelId":"drafts","name":"drafts","private":false,"chosen":true},{"channelId":"prints","name":"prints","private":false,"chosen":false}]}"#.utf8)
        } else if url.path=="/api/agent-access",let body=request.httpBody {
            let modes=try Self.decoder().decode(LocalProgramChange.self,from:body)
            let saved=await MainActor.run {AgentPrograms(programs:StaffData.shared.programs.programs.map{$0.with(mode:modes.programs[$0.program])})}
            payload=try JSONEncoder().encode(saved)
        } else if url.path.hasPrefix("/api/managers") {
            let results=[
                "/api/managers":url.query?.contains("id=")==true ? #"{"title":"Lake studio","archivedAt":1798360000,"ticketNeeds":{"done":2}}"# : #"{"managers":[]}"#,
                "/api/managers/lake/deletion":#"{"title":"Lake studio","open":0,"done":2,"blocks":[],"confirmation":"preview"}"#,
                "/api/managers/lake/workspace":#"{"tickets":[{"id":"poster"},{"id":"sky"}]}"#,
                "/api/managers/lake":#"{"deletedTicketIds":["poster","sky"]}"#,
                "/api/managers/lake/restore":"{}"]
            guard let json=results[url.path] else {throw APIError(status:404)}
            payload=Data(json.utf8)
        } else if url.path.hasPrefix("/api/devices/"),request.httpMethod=="DELETE" {
            Self.removed.insert(String(url.path.dropFirst("/api/devices/".count)))
        } else if url.path=="/api/schedules/edit/control",let data=request.httpBody {
            let change=try Self.decoder().decode(LocalScheduleChange.self,from:data)
            await MainActor.run {
                if let on=change.on {LocalSchedules.shared.enabled=on}
                if let times=change.times {LocalSchedules.shared.times=times}
            }
        } else if !url.path.hasPrefix("/api/conversation/usage/") {
            throw APIError(status:501,message:"⚠ This action is offline.")
        }
        return (payload,HTTPURLResponse(url:url,statusCode:200,httpVersion:"HTTP/1.1",headerFields:[:])!)
    }
    static func validate(_ response:URLResponse,data:Data)throws {
        guard (response as? HTTPURLResponse)?.statusCode==200 else{throw APIError(status:500)}
    }
    func get(_ path:String) async throws->DevicesList {
        let now=Date().timeIntervalSince1970
        let people=[DeviceEntry(kind:"ios",deviceId:"phone",name:"Demo phone",addedAt:now-86400,lastUsedAt:now,thisDevice:true),
                    DeviceEntry(kind:"browser",deviceId:"desk",name:"Studio browser",addedAt:now-604800,lastUsedAt:now-10800,thisDevice:false)]
        return DevicesList(home:.init(name:"Lake studio"),devices:people.filter{!Self.removed.contains($0.id)})
    }
    // Current gauges and trends draw on the same invented readings. Paired
    // counters must have identical times for the app to compute used bytes.
    private static let readings:[String:Double] = [
        "cpu_percent":12, "memory_total_bytes":16000000000, "memory_available_bytes":9800000000,
        "swap_total_bytes":0, "load_1":0.83, "load_5":0.71, "load_15":0.69,
        "filesystem.total_bytes":120000000000, "filesystem.available_bytes":70000000000,
        "network.receive_bytes_per_second":56000, "network.transmit_bytes_per_second":28400,
        "disk.write_bytes_per_second":204800, "disk.read_bytes_per_second":105000,
        "uptime_seconds":97000, "pressure.cpu.some.avg10":0.2,"pressure.memory.some.avg10":0.01,
        "pressure.io.some.avg10":0.03, "memory_bytes":400000000
    ]
    func get(_ path:String) async throws->VPSLatest {
        let m=Self.readings.mapValues { VPSMeasurement(value:$0,unit:"",reason:nil) }
        let sample=VPSSample(timestamp:Date().timeIntervalSince1970,coreCount:4,metrics:m,services:[.init(identity:"studio",name:"Lake studio",state:"running",processCount:1,metrics:m)])
        return .init(sequence:1,sample:sample,collection:.init(availability:"available",reason:nil,cadenceSeconds:5))
    }
    func get(_ path:String,query:[URLQueryItem]) async throws->VPSProcesses {
        .init(processes:[],sequence:1,total:0,nextOffset:nil,availability:"available",reason:nil)
    }
    func get(_ path:String,query:[URLQueryItem]) async throws->VPSHistory {
        func arg(_ key:String)->String { query.first { $0.name == key }?.value ?? "" }
        let name=arg("signal")
        guard let start=Double(arg("start")), let end=Double(arg("end")),
              let base=Self.readings[name] else {return .init(points:[])}
        let count = arg("resolution") == "raw" ? 60 : 1440
        let steady=name.contains("total_bytes")
        let amplitude = name.contains("available_bytes") ? 0.012 : 0.18
        var points:[VPSHistory.Point]=[]
        for n in 0..<count {
            let time=start+(end-start)*Double(n)/Double(count)
            let phase=Double(count-1-n)
            let ratio=steady ? 1 : 1+amplitude*(sin(phase*0.49)+sin(phase*1.35)*0.4)
            points.append(.init(timestamp:time,value:base*ratio,bootId:"demo"))
        }
        return .init(points:points)
    }
}
final class ISO8601DateFormatter {
    enum Options {case withInternetDateTime,withFractionalSeconds}
    var formatOptions:[Options]=[]
    func date(from value:String)->Date? {
        let words=value.split(whereSeparator:{!$0.isNumber}).compactMap{Int($0)}
        guard words.count>=6 else{return nil}
        var cal=Calendar(identifier:.gregorian)
        cal.timeZone=TimeZone(secondsFromGMT:0)!
        return cal.date(from:DateComponents(year:words[0],month:words[1],day:words[2],hour:words[3],minute:words[4],second:words[5]))
    }
    func string(from date:Date)->String {date.description.replacingOccurrences(of:" +0000",with:"Z").replacingOccurrences(of:" ",with:"T")}
}
extension AppStore {
    var updateConnected:Bool {true}
    var updateFailure:String? {nil}
    var updateResource:ResourceHandle<RegularStaffUpdateStatus> {ResourceHandle(value:updateStatus) { self.updateStatus = .init(state:"up_to_date",allowedActions:[],available:nil,attempt:nil,appSha:"",deadlineAt:nil,writesAdmitted:true,writePauseReason:nil,interruption:nil,machines:[],card:nil) }}
}
struct ServerReadFailure {
    let note:String
    init(_ error:Error){note=String(describing:error)}
    static func note(_ error:Error)->String? {String(describing:error)}
}
struct ResourceRead: Sendable {
    let data:Data
    var epoch:String?,revision:String?
}
extension APIClient {
    func modelCatalogData(ticketID:String?,query:[URLQueryItem]) async throws -> Data {
        throw APIError(status:501, message:"⚠ Live model catalog is offline")
    }
}

extension APIClient {
    // All reads use the same in-memory response table as writes.
    func get<T:Decodable>(_ path:String,query:[URLQueryItem]=[]) async throws -> T {
        let (bytes,response)=try await data(for:request(url(path,query:query)))
        try Self.validate(response,data:bytes)
        return try Self.decoder().decode(T.self,from:bytes)
    }
    func liveEvents<T:Sendable>(kind:String,conversationID:String?=nil,params:[String:String]=[:],
                               transform:@escaping @Sendable (LiveEvent)throws->T?) -> AsyncThrowingStream<T,Error> {
        AsyncThrowingStream { stream in
            stream.finish(throwing:APIError(status:501,message:"⚠ Live events need the iPhone app."))
        }
    }
}
