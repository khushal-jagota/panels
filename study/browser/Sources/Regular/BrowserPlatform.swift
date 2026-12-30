import Foundation
import SwiftUI

// No phone or keychain in the WebAssembly process. All keychain calls fail closed.
typealias CFString = String
typealias CFDictionary = [String:Any]
typealias CFTypeRef = Any
typealias OSStatus = Int32
let kSecClass="class", kSecClassGenericPassword="genp", kSecAttrService="svce"
let kSecAttrAccount="acct", kSecAttrAccessGroup="agrp", kSecReturnData="r_Data"
let kSecValueData="v_Data", kSecAttrAccessible="pdmn", kSecAttrAccessibleAfterFirstUnlock="ck"
let errSecSuccess:OSStatus=0, errSecItemNotFound:OSStatus = -25300
private func unavailableKeychain() -> OSStatus {
    print("⚠ Keychain unavailable in browser preview")
    return -25291
}
func SecItemCopyMatching(_ query:CFDictionary,_ result:inout CFTypeRef?) -> OSStatus {
    result=nil
    return unavailableKeychain()
}
func SecItemDelete(_ query:CFDictionary) -> OSStatus {unavailableKeychain()}
func SecItemUpdate(_ query:CFDictionary,_ attributes:CFDictionary) -> OSStatus {unavailableKeychain()}
@discardableResult func SecItemAdd(_ data:CFDictionary,_ result:UnsafeMutablePointer<CFTypeRef?>?) -> OSStatus {unavailableKeychain()}

extension Bundle {
    var bundlePath:String {"/Regular.app"}
    func object(forInfoDictionaryKey key:String) -> Any? {infoDictionary?[key]}
}
let NSURLErrorDomain="NSURLErrorDomain"
struct utsname {var machine:(UInt8,UInt8,UInt8,UInt8,UInt8)=(119,97,115,109,0)}
@discardableResult func uname(_ name:inout utsname) -> Int32 {name=utsname();return 0}

// SwiftUIWeb lowers values to EmbeddedCodable. Keep standard keyed encoding
// overloads usable for these values, including custom encodeIfPresent calls.
private struct EncodedJSON {
    let value:EmbeddedJSONValue
    func encode(to encoder:Swift.Encoder) throws {
        var box=encoder.singleValueContainer()
        switch value {
        case .null:try box.encodeNil()
        case .bool(let v):try box.encode(v)
        case .number(let v):try box.encode(v)
        case .string(let v):try box.encode(v)
        case .array(let v):try box.encode(v.map(EncodedJSON.init))
        case .object(let v):try box.encode(v.mapValues(EncodedJSON.init))
        }
    }
}
extension KeyedEncodingContainer {
    mutating func encodeIfPresent<T:EmbeddedEncodable>(_ value:T?, forKey key:Key) throws {
        if let value {try encode(EncodedJSON(value:try value._embeddedJSONValue()), forKey:key)}
    }
}
extension EncodedJSON: Swift.Encodable {}
extension UUID: EmbeddedCodable {
    public init(from decoder:EmbeddedDecoder) throws {self=try Self._embeddedDecodeJSONValue(decoder._value)}
    public func _embeddedJSONValue() throws -> EmbeddedJSONValue {.string(uuidString)}
    public static func _embeddedDecodeJSONValue(_ value:EmbeddedJSONValue) throws -> UUID {
        guard case .string(let text)=value, let id=UUID(uuidString:text) else {throw EmbeddedCodableError.typeMismatch}
        return id
    }
}

import CPreviewDigest
struct SHA256 {
    private var bytes=[UInt8]()
    mutating func update(data:Data) {bytes.append(contentsOf:data)}
    func finalize() -> [UInt8] {
        var result=[UInt8](repeating:0,count:32)
        bytes.withUnsafeBytes { input in
            calc_sha_256(&result,input.baseAddress,input.count)
        }
        return result
    }
    static func hash(data:Data) -> [UInt8] {
        var digest=Self()
        digest.update(data:data)
        return digest.finalize()
    }
}

enum URLResourceKey { case fileSizeKey,volume }
struct URLResourceValues { let fileSize:Int? }
extension URL {
    func resourceValues(forKeys keys:Set<URLResourceKey>) throws -> URLResourceValues {
        guard isFileURL else {throw CocoaError(.fileReadUnknown)}
        return .init(fileSize:try Data(contentsOf:self).count)
    }
}
struct CocoaError:Error {
    enum Code {case fileReadNoSuchFile,fileWriteUnknown,fileReadUnknown,fileReadCorruptFile}
    let code:Code
    init(_ code:Code){self.code=code}
}
let NSFileWriteOutOfSpaceError=640, ENOSPC=28, EDQUOT=69
let NSUnderlyingErrorKey="NSUnderlyingError"
extension URLSessionConfiguration {
    // The preview has no credential store or native URL cache.
    var urlCredentialStorage:Never? {get {nil} set {}}
    var urlCache:Never? {get {nil} set {}}
}
extension String {
    var deletingPathExtension:String {
        let suffix=pathExtension
        return suffix.isEmpty ? self : String(dropLast(suffix.count+1))
    }
}

// The system video encoder is not available on the WebAssembly target.
// Report failure to the original attachment code and never claim an export.
private let unavailableVideo="⚠ Video export needs an Apple build"
enum VideoFormat {case mp4}
enum VideoMedia {case video}
struct VideoTrack {
    enum Property {case naturalSize,preferredTransform}
    func load(_ size:Property,_ transform:Property) async throws -> (CGSize,VideoTransform) {
        throw APIError(status:501,message:unavailableVideo)
    }
}
struct VideoTransform {let a,b,c,d:CGFloat}
extension CGSize {
    func applying(_ t:VideoTransform)->Self {.init(width:width*t.a+height*t.c,height:width*t.b+height*t.d)}
}
extension AVURLAsset {
    func loadTracks(withMediaType type:VideoMedia) async throws -> [VideoTrack] {
        throw APIError(status:501,message:unavailableVideo)
    }
}
let AVAssetExportPresetHEVC1920x1080="HEVC1920x1080", AVAssetExportPreset1920x1080="1920x1080"
struct AVAssetExportSession {
    struct Progress {let fractionCompleted:Double}
    enum State {case exporting(Progress)}
    static func exportPresets(compatibleWith asset:AVURLAsset)->[String] {[]}
    init?(asset:AVURLAsset,presetName:String){print(unavailableVideo);return nil}
    func states(updateInterval:Double) -> AsyncStream<State> {AsyncStream{$0.finish()}}
    func export(to url:URL,as format:VideoFormat) async throws {throw APIError(status:501,message:unavailableVideo)}
}

func browserNSError(_ error:Error)->NSError {
    if let raw=error as? NSError {return raw}
    if let url=error as? URLError {return NSError(domain:NSURLErrorDomain,code:url.code.rawValue)}
    return NSError(domain:String(reflecting:type(of:error)),code:error._code,
                   userInfo:["NSLocalizedDescription":String(describing:error)])
}

// Browser files are local samples. Never grant a native security scope.
extension URL {
    func startAccessingSecurityScopedResource() -> Bool { false }
    func stopAccessingSecurityScopedResource() {}
}
extension CharacterSet {
    func subtracting(_ other:Self) -> Self {
        let ascii=(0...127).compactMap { UnicodeScalar($0) }
        return .init(charactersIn:String(String.UnicodeScalarView(ascii.filter { contains($0) && !other.contains($0) })))
    }
}

extension URLComponents {
    var percentEncodedQuery: String? {
        get { query }
        set { query = newValue }
    }
}

// Decode a nested object in an unkeyed JSON container without consuming
// the following element. Use the same embedded decoder for all fields.
private struct NestedObject:EmbeddedDecodable {
    let value:EmbeddedJSONValue
    static func _embeddedDecodeJSONValue(_ value:EmbeddedJSONValue) throws -> Self { .init(value:value) }
}
extension EmbeddedUnkeyedDecodingContainer {
    mutating func nestedContainer<Key:EmbeddedCodingKey>(keyedBy type:Key.Type)throws -> EmbeddedKeyedDecodingContainer<Key> {
        try EmbeddedDecoder(decode(NestedObject.self).value).container(keyedBy:type)
    }
}
typealias NSDictionary = [String:Any]
final class NSMutableString {
    var string:String
    init(string:String){self.string=string}
    func replaceCharacters(in range:NSRange,with text:String) {
        if let r=Range(range,in:string) {string.replaceSubrange(r,with:text)}
    }
}
extension Data {mutating func append(_ bytes:Data){append(contentsOf:bytes)}}
extension CharacterSet {
    static var controlCharacters:Self {
        .init(charactersIn:String(String.UnicodeScalarView(((0...31).map{$0}+(127...159).map{$0}).compactMap{UnicodeScalar($0)})))
    }
}
