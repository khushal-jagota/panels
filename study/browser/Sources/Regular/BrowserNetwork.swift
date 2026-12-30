import Foundation
import SwiftUI

// WASM is single threaded. The critical section has no suspension points.
final class OSAllocatedUnfairLock<State>: @unchecked Sendable {
    private var state:State
    init(initialState:State){state=initialState}
    func withLock<R>(_ work:(inout State)throws->R) rethrows -> R {try work(&state)}
}
extension ProcessInfo {
    private static let start = Date()
    var systemUptime:TimeInterval { Date().timeIntervalSince1970-Self.start.timeIntervalSince1970 }
}
// The sample network never enumerates the host's interfaces.
struct ifaddrs {
    var ifa_next:UnsafeMutablePointer<ifaddrs>?
    var ifa_addr:UnsafeMutablePointer<sockaddr>?
    var ifa_name:UnsafePointer<CChar>
}
let AF_INET:Int32=2, AF_INET6:Int32=30
struct sockaddr {let sa_family:UInt8}
struct sockaddr_in {let sin_addr:UInt32}
struct sockaddr_in6 {let sin6_addr:(UInt64,UInt64)}
func getifaddrs(_ list:inout UnsafeMutablePointer<ifaddrs>?)->Int32 { list=nil;return -1 }
func freeifaddrs(_ list:UnsafeMutablePointer<ifaddrs>?) {}
final class NWPathMonitor {
    struct Path {enum Status {case satisfied,unsatisfied};let status:Status}
    var pathUpdateHandler:((Path)->Void)?
    func start(queue:DispatchQueue){pathUpdateHandler?(Path(status:.satisfied))}
    func cancel(){pathUpdateHandler=nil}
}
enum CFNotificationSuspensionBehavior {case deliverImmediately}
func CFNotificationCenterGetDarwinNotifyCenter()->NotificationCenter { .default }
func CFNotificationCenterAddObserver(_ center:NotificationCenter,_ observer:UnsafeRawPointer?,
    _ action:@escaping @Sendable (NotificationCenter,UnsafeRawPointer?,Notification.Name?,Any?,Any?)->Void,
    _ name:CFString,_ object:Any?,_ behavior:CFNotificationSuspensionBehavior){
    _=center.addObserver(forName:Notification.Name(name),object:nil,queue:.main){ note in
        action(center,nil,note.name,nil,nil)
    }
}
extension URL {
    mutating func append(component:String){self=appendingPathComponent(component)}
}
extension URLComponents {
    var user:String? { host?.contains("@")==true ? host?.split(separator:"@").first.map(String.init) : nil }
    var password:String? { user?.split(separator:":").dropFirst().first.map(String.init) }
}
extension CharacterSet {
    func union(_ characters:[String])->Self {union(.init(charactersIn:characters.joined()))}
}
let NSNotFound=Int.max, NSLocalizedDescriptionKey="NSLocalizedDescription"
enum POSIXErrorCode:Int32 {
    case ENOTCONN=57, ECONNRESET=54, ECONNABORTED=53, ECONNREFUSED=61, EPIPE=32, ENETDOWN=50
    case ENETUNREACH=51, ENETRESET=52, EHOSTDOWN=64, EHOSTUNREACH=65, ETIMEDOUT=60
}
// The offline transport never creates a URLSessionTask or contacts a host.
struct NSKeyValueObservation {}
extension URLSessionTask {
    struct Change {let oldValue:Int64?}
    enum Option {case old}
    func observe(_ path:KeyPath<URLSessionTask,Int64>,options:[Option],
                 changeHandler:(URLSessionTask,Change)->Void)->NSKeyValueObservation {
        preconditionFailure("⚠ Download observation is unavailable in the offline preview.")
    }
}
final class OfflineWebSocket {
    enum Message {case string(String),data(Data)}
    enum CloseCode:Int {case normalClosure=1000}
    var maximumMessageSize=0
    var closeCode = CloseCode.normalClosure
    let response:URLResponse?=nil
    let originalRequest:URLRequest?
    init(_ request:URLRequest){originalRequest=request}
    func resume(){print("⚠ Socket unavailable offline")}
    func cancel(with:CloseCode,reason:Data?){}
    func send(_ value:Message)async throws {throw URLError(.notConnectedToInternet)}
    func receive()async throws->Message {throw URLError(.notConnectedToInternet)}
}
extension URLSession {
    typealias AsyncBytes=AsyncThrowingStream<UInt8,Error>
    func offlineWebSocket(with request:URLRequest)->OfflineWebSocket {OfflineWebSocket(request)}
    func offlineData(for request:URLRequest,delegate:URLSessionTaskDelegate? = nil)async throws->(Data,URLResponse){
        try await APIClient().offlineResponse(for:request)
    }
    func offlineBytes(for request:URLRequest,delegate:URLSessionTaskDelegate?)async throws->(AsyncBytes,URLResponse){
        let (data,response)=try await offlineData(for:request,delegate:delegate)
        return (AsyncBytes { c in for byte in data {c.yield(byte)}; c.finish() },response)
    }
    func offlineDownload(for request:URLRequest,delegate:URLSessionTaskDelegate?)async throws->(URL,URLResponse){
        throw APIError(status:501,message:"⚠ Download unavailable offline.")
    }
    func offlineUpload(for request:URLRequest,fromFile file:URL,delegate:URLSessionTaskDelegate?)async throws->(Data,URLResponse){
        throw APIError(status:501,message:"⚠ Upload unavailable offline.")
    }
}
extension Array where Element==String {
    enum Style {case list(type:Join)}
    enum Join {case and}
    func formatted(_ style:Style)->String {
        guard count>1,let last else{return first ?? ""}
        return dropLast().joined(separator:", ")+(count>2 ? ", and " : " and ")+last
    }
}
