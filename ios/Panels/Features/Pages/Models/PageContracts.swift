import Foundation

/// A typed model would drop authored fields on a single-field edit, so pages keep their original
/// keys.
indirect enum PageJSON: Codable, Equatable, Sendable {
    case object([String: PageJSON]), array([PageJSON]), string(String), number(Double), bool(Bool), null
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let v = try? c.decode(Bool.self) { self = .bool(v) }
        else if let v = try? c.decode(Double.self) { self = .number(v) }
        else if let v = try? c.decode(String.self) { self = .string(v) }
        else if let v = try? c.decode([PageJSON].self) { self = .array(v) }
        else { self = .object(try c.decode([String: PageJSON].self)) }
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .object(let v): try c.encode(v)
        case .array(let v): try c.encode(v)
        case .string(let v): try c.encode(v)
        case .number(let v): try c.encode(v)
        case .bool(let v): try c.encode(v)
        case .null: try c.encodeNil()
        }
    }
    subscript(_ key: String) -> PageJSON {
        get { if case .object(let v) = self { return v[key] ?? .null }; return .null }
        set { if case .object(var v) = self { v[key] = newValue; self = .object(v) } }
    }
    var array: [PageJSON] { if case .array(let v) = self { return v }; return [] }
    var string: String? { if case .string(let v) = self { return v }; return nil }
    var text: String { string ?? "" }
    var number: Double? { if case .number(let v) = self, v.isFinite { return v }; return nil }
    var bool: Bool? { if case .bool(let v) = self { return v }; return nil }
    var isNull: Bool { self == .null }
    var id: String { self["id"].text }
    var type: String { self["type"].text }
    var kind: String { self["kind"].text }
    func setting(_ key: String, _ value: PageJSON) -> PageJSON { var copy = self; copy[key] = value; return copy }
}

struct PageHeadline: Equatable, Sendable {
    let blockId: String
    var deadline: String? = nil
    init?(_ page: PageJSON?) {
        guard let id = page?["headline"]["block_id"].string, !id.isEmpty else { return nil }
        blockId = id; deadline = page?["headline"]["deadline"].string
    }
}
struct HolderHeadline: Decodable, Sendable {
    let holderKind: PageHolder.Kind
    let holderId: String?
    let block: PageJSON
    let deadline: String?
    let status: String
    let completed: Bool
    let pageRevision: Int
    var holder: PageHolder? { PageHolder(kind: holderKind, id: holderId) }
}
struct HeadlinesResponse: Decodable, Sendable {
    let headlines: [HolderHeadline]
    let statusDate: String
    let nextRefreshAt: Double
}
struct PageReadings: Decodable, Sendable {
    let pageId: String
    let revision: Int
    let status: String
    let statusDate: String
    let nextRefreshAt: Double
    let values: [PageJSON]
    let sources: [PageJSON]
    let charts: [String: PageJSON]
    var tables: [String: PageJSON]? = nil
    var datasetResults: [PageJSON]? = nil
    var parts: Int? = nil
    var chartIds: [String]? = nil
}
struct PageManualState: Codable, Equatable, Sendable {
    let measureId: String
    let definitionRevision: Int
    let writeRevision: Int
    let timezone: String
    let currentDate: String
    let date: String
    let observation: PageJSON?
    let latestObservation: PageJSON?
    func value(cumulative: Bool) -> Double? { (cumulative ? latestObservation : observation)?["value"].number }
}
struct PageManualResult: Decodable, Sendable {
    let receipt: PageJSON
    let state: PageManualState
    let replayed: Bool
}

/// An uncertain retry reuses the exact request body, request ID and date.
struct PageManualCommand: Codable, Equatable, Sendable {
    let requestId: String
    var date: String
    let expectedDefinitionRevision: Int
    let basis: String
    let operation: String
    var value: Double? = nil
    var delta: Double? = nil
    var expectedWriteRevision: Int? = nil
}

struct PageHolder: Hashable, Sendable {
    enum Kind: String, Codable, Sendable { case chief, manager }
    let kind: Kind
    let id: String?
    init?(kind: Kind, id: String?) {
        guard kind == .chief ? id == nil : id?.isEmpty == false else { return nil }
        self.kind = kind; self.id = id
    }
    static let chief = PageHolder(kind: .chief, id: nil)!
    static func manager(_ id: String) -> PageHolder { PageHolder(kind: .manager, id: id)! }
    var conversationOwner: ConversationOwner {
        kind == .chief ? .chief : .manager(id!)
    }
    var pagePath: String { kind == .chief ? "/api/chief/page" : "/api/managers/\(id!)/page" }
}
struct HolderPage: Codable, Sendable {
    let page: PageJSON?
    let pageRevision: Int
    var headline: PageHeadline? { PageHeadline(page) }
}
