import Foundation
import SwiftUI

extension View {func listSectionSpacing(_ gap:CGFloat)->some View {accessibilityIdentifier("compact-groups")}}
extension CharacterSet {
    func union(_ rhs:Self)->Self {
        let scalars=(0...127).compactMap {UnicodeScalar($0)}
        return .init(charactersIn:String(String.UnicodeScalarView(scalars.filter {self.contains($0)||rhs.contains($0)})))
    }
}
extension APIClient {
    // No transport. All reads and writes stay inside this WASM instance.
    init(){
        self.init(baseURL:URL(string:"https://demo.example.org")!)
        live=LiveSocket(api:self)
    }
    static var removed=Set<String>()
    func offlineResponse(for request:URLRequest) async throws->(Data,URLResponse) {
        guard let url=request.url else{throw URLError(.badURL)}
        var payload=Data()
        if url.path=="/api/navigation/view/snapshot" {
            var query=(url.query ?? "").split(separator:"=",maxSplits:1).last?.removingPercentEncoding ?? "{}"
            // The browser Foundation adapter can escape the encoded query twice.
            if query.hasPrefix("%7B") { query = query.removingPercentEncoding ?? query }
            let data=try JSONSerialization.jsonObject(with:Data(query.utf8)) as? [String:Any]
            let generation=data?["scope_generation"] as? Int ?? 0
            let sample=ViewSnapshot(wireVersion:NavigationViewVersion.wire,projectionVersion:NavigationViewVersion.projection,viewId:"local",scopeGeneration:generation,orderingGeneration:"1",
                coverage:.init(scope:"local",schemaVersion:1,semantics:"sample",epoch:"1",revision:"1"),contentVersion:"1",mode:"current",
                authority:.init(deliverySessionId:"sample",availability:.init(state:"available",generation:"1",reason:nil),permit:.init(scope:"local",runtimeEpoch:"1",installationId:"sample",generation:"1")),
                content:.init(records:[],windows:[],counts:.init(runningConversations:0,outClaims:0,review:1,unread:1,settled:0),
                workingTickets:[]))
            let encoder=JSONEncoder()
            encoder.keyEncodingStrategy = .convertToSnakeCase
            // The browser encoder cannot round-trip a tagged enum. Feed
            // the same wire records that the app reads from the home.
            var response=try JSONSerialization.jsonObject(with:encoder.encode(sample)) as! [String:Any]
            var content=response["content"] as! [String:Any]
            let records:[[String:Any]]=[
                ["kind":"chief","id":"chief","value":["label":"The Boss","conversation_id":"demo"]],
                ["kind":"manager","id":"lake","value":["title":"Lake studio","created_at":1,"updated_at":1,"settled":false,"conversation_id":"lake"] as [String:Any]]
            ]
            content["records"]=records
            response["content"]=content
            response["event"]="snapshot"
            payload=try JSONSerialization.data(withJSONObject:response)
        } else if url.lastPathComponent=="Lake poster.md" {
            payload=Data("# Lake poster\n\nDraw a **white boat** on the lake.\n\n- Add a red stripe.\n- Keep the sky clear.".utf8)
        } else if url.path.hasPrefix("/api/worker-types/") {
            payload=try JSONEncoder().encode(SettingsResources.sampleWorkerType(url.lastPathComponent))
        } else if url.path=="/api/worker-types",request.httpMethod=="POST",let data=request.httpBody {
            guard case .object(var fields)=try JSONDecoder().decode(PageJSON.self,from:data) else{throw APIError(status:400)}
            fields.removeValue(forKey:"edited_from")
            let record=WorkerTypeRecord(raw:.object(fields))
            SettingsResources.saved[record.raw["label"].text]=record
            payload=try JSONEncoder().encode(record)
        } else if url.path.hasPrefix("/api/skills/"), request.httpMethod=="PATCH", let data=request.httpBody {
            try await StaffData.shared.editSkill(path:url.path,data:data)
        } else if url.path=="/api/notifications/preferences/studio/review", request.httpMethod=="PUT", let data=request.httpBody {
            payload=try await StaffData.shared.updatePreference(data:data)
        } else if ["/api/dangerous-mode","/api/connections/dangerous-mode"].contains(url.path), request.httpMethod=="PUT", let data=request.httpBody {
            // The change lives only in this sample's in-memory resource.
            payload=try JSONEncoder().encode(JSONDecoder().decode(SettingsDangerousMode.self,from:data))
        } else if url.path=="/api/agent-access/asks-first" {
            payload=Data(#"{"asks_first":true,"version":"local"}"#.utf8)
        } else if ["/api/conversation/conversations/demo/files/page_1_0","/api/conversation/conversations/demo/files/page_18_0"].contains(url.path) {
            let bytes=Data(SampleDocument.text.utf8)
            payload=try JSONSerialization.data(withJSONObject:["base64":bytes.base64EncodedString(),"size":bytes.count,"closed":true] as [String:Any])
        } else if let image=LocalPicture.bytes(url) {
            return (image,HTTPURLResponse(url:url,statusCode:200,httpVersion:"HTTP/1.1",headerFields:["Content-Type":"image/svg+xml","X-Panels-Chat-Preview":"ready"])!)
        } else if (url.path.hasPrefix("/api/conversation/conversations/") && ["demo","lake"].contains(url.lastPathComponent))
                    || url.lastPathComponent=="start-values" {
            payload=Data(#"{"machine_id":"studio","backend_key":"Birch","model":"Birch","supports_steer":true,"latest_sequence":18,"owner_read_through_sequence":18,"held_prompts":[],"pending_messages":[]}"#.utf8)
        } else if url.path=="/api/managers/chief/conversation" {
            payload=Data(#"{"conversation_id":"demo"}"#.utf8)
        } else if url.path=="/api/updates" {
            payload=Data(#"{"state":"up_to_date","allowed_actions":[],"app_sha":"","writes_admitted":true,"machines":[]}"#.utf8)
        } else if url.path=="/api/meta" {
            payload=Data(#"{"ios_home_compatibility_level":2}"#.utf8)
        } else if url.path=="/api/conversation/conversations/demo/unread-messages" {
            payload=try sampleReviewRun()
        } else if url.path.hasPrefix("/api/tickets/"),request.httpMethod=="PATCH",let data=request.httpBody,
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
typealias Resources = ResourceOwner
extension ResourceHandle {
    convenience init(value: Value?, resourceKey:String? = nil, refreshAction:(()->Void)? = nil){
        let key = resourceKey ?? String(describing:Value.self)
        let entry = ResourceEntry(key:key,server:"demo",versioned:false)
        let owner = ResourceOwner(api:APIClient())
        if let value {entry.decoded[String(reflecting:Value.self)] = value}
        entry.confirmedAt=Date()
        self.init(entry:entry,owner:owner,registration:.init(key:key))
    }
}
