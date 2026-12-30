import Foundation

// A volatile store, scoped to this WebAssembly instance. Never opens a device store.
struct Schema { let types:[Any.Type]; init(_ types:[Any.Type]) { self.types=types } }
struct ModelConfiguration { let url:URL }
final class ModelContainer {
    fileprivate var rows:[ObjectIdentifier:[AnyObject]] = [:]
    init(for schema:Schema,configurations:[ModelConfiguration])throws {
        for t in schema.types { rows[ObjectIdentifier(t)]=[] }
    }
}
struct Predicate<T> {
    let matches:(T)->Bool
    init(_ matches:@escaping (T)->Bool){self.matches=matches}
}
struct SortDescriptor<T> {
    enum Order {case forward,reverse}
    let before:(T,T)->Bool
    init<U:Comparable>(_ key:KeyPath<T,U>,order:Order = .forward) {
        before = { l,r in order == .forward ? l[keyPath:key] < r[keyPath:key] : r[keyPath:key] < l[keyPath:key] }
    }
    init<U:Comparable>(_ key:KeyPath<T,U?>,order:Order = .forward) {
        before = { l,r in
            let a=(order == .forward ? l:r)[keyPath:key], b=(order == .forward ? r:l)[keyPath:key]
            if let a,let b {return a<b}
            return a==nil && b != nil
        }
    }
}
struct FetchDescriptor<T> {
    var predicate:Predicate<T>?=nil
    var sortBy:[SortDescriptor<T>]=[]
    var fetchLimit:Int?=nil
}
final class ModelContext {
    let container:ModelContainer
    var autosaveEnabled=false
    private var added:[AnyObject]=[]
    private var removed=Set<ObjectIdentifier>()
    var hasChanges:Bool { !added.isEmpty || !removed.isEmpty }
    init(_ container:ModelContainer){self.container=container}
    func insert(_ item:AnyObject){added.append(item)}
    func delete(_ item:AnyObject){removed.insert(ObjectIdentifier(item))}
    func fetch<T:AnyObject>(_ descriptor:FetchDescriptor<T>) throws -> [T] {
        let objects=(container.rows[ObjectIdentifier(T.self)] ?? [])+added
        var rows=objects.compactMap { removed.contains(ObjectIdentifier($0)) ? nil : $0 as? T }
        if let predicate=descriptor.predicate {rows=rows.filter(predicate.matches)}
        for rule in descriptor.sortBy.reversed(){rows.sort(by:rule.before)}
        return Array(rows.prefix(descriptor.fetchLimit ?? rows.count))
    }
    func save()throws {
        for row in added {container.rows[ObjectIdentifier(type(of:row)),default:[]].append(row)}
        for k in Array(container.rows.keys) {
            container.rows[k]?.removeAll {removed.contains(ObjectIdentifier($0))}
        }
        added.removeAll()
        removed.removeAll()
    }
    func rollback(){added.removeAll();removed.removeAll()}
}
protocol PersistentModel:AnyObject {}
extension ModelContext {
    func delete<T:AnyObject>(model:T.Type)throws {
        for item in try fetch(FetchDescriptor<T>()) { delete(item) }
    }
}
final class NSHashTable<T:AnyObject>{
    private struct Entry { weak var value:T? }
    private var entries=[ObjectIdentifier:Entry]()
    static func weakObjects()->NSHashTable {NSHashTable()}
    func add(_ value:T){entries[ObjectIdentifier(value)]=Entry(value:value)}
    var allObjects:[T] {entries.values.compactMap(\.value)}
}
extension DispatchQueue {
    convenience init(label:String,qos:QoS){self.init(label:label)}
}
extension Data {
    func range(of needle: Data) -> Range<Int>? {
        let bytes = Array(self), search = Array(needle)
        guard !search.isEmpty, search.count<=bytes.count else{return nil}
        for start in 0...(bytes.count-search.count) where bytes[start]==search[0] {
            if bytes[start...].starts(with:search){return start..<(start+search.count)}
        }
        return nil
    }
}
extension URLResourceKey {static var volumeAvailableCapacityForImportantUsageKey:Self{.volume}}
extension URLResourceValues {var volumeAvailableCapacityForImportantUsage:Int64?{nil}}
extension CocoaError {static var fileNoSuchFile:Code{.fileReadNoSuchFile}}
func ~= (code:CocoaError.Code,error:Error)->Bool{ (error as? CocoaError)?.code==code }
struct FileAttributeKey:Hashable { let rawValue:String }
extension FileManager {
    func createDirectory(at url:URL,withIntermediateDirectories flag:Bool,attributes:[FileAttributeKey:Any]?)throws {
        if let attributes,!attributes.isEmpty {throw CocoaError(.fileWriteUnknown)}
        try createDirectory(at:url,withIntermediateDirectories:flag)
    }
    func setAttributes(_ attributes:[FileAttributeKey:Any],ofItemAtPath path:String)throws {
        if !attributes.isEmpty {throw CocoaError(.fileWriteUnknown)}
    }
}
extension FileManager {
    func contentsEqual(atPath a:String,andPath b:String)->Bool {
        guard let lhs=try? Data(contentsOf:URL(fileURLWithPath:a)),let rhs=try? Data(contentsOf:URL(fileURLWithPath:b)) else{return false}
        return lhs==rhs
    }
    func replaceItemAt(_ target:URL,withItemAt source:URL)throws->URL {
        let bytes=try Data(contentsOf:source)
        try bytes.write(to:target,options:.atomic)
        try removeItem(at:source)
        return target
    }
}
extension String {
    init(contentsOf url:URL,encoding:String.Encoding)throws {
        guard let text=String(data:try Data(contentsOf:url),encoding:encoding) else{throw CocoaError(.fileReadUnknown)}
        self=text
    }
}
extension AsyncThrowingStream.Continuation where Failure == Error {
    func cancel(){finish(throwing:CancellationError())}
}
