import Foundation

/// A saved key. The home never sends a value back.
struct ConnectionKey: Codable, Sendable, Identifiable, Equatable {
    struct Reference: Codable, Sendable, Equatable { let name: String }
    struct Value: Codable, Sendable, Identifiable, Equatable {
        let name: String
        /// The home cannot read this value any more.
        let needsValue: Bool
        var id: String { name }
        /// The kinds with fixed values have these names. A key with named values shows its own.
        func label(in kind: String) -> String {
            guard kind != "fields" else { return name }
            return name == "token" ? "Key" : name.prefix(1).uppercased() + name.dropFirst()
        }
    }
    let id: String
    let reference: Reference
    let authKind: String
    let revision: Int
    let values: [Value]
    var name: String { reference.name }
}
struct ConnectionKeys: Codable, Sendable { @ReadableRows var credentials: [ConnectionKey] }

/// The form of "Add a key". One value needs no name. A script asks for each of two or more by its name.
struct NewConnectionKey: Equatable {
    struct Value: Identifiable, Equatable {
        let id: Int
        var name = ""
        var text = ""
    }
    var name = ""
    var values = [Value(id: 0)]

    /// The home accepts small letters, digits and _, with a letter first.
    static func valueName(_ typed: String) -> String {
        String(typed.lowercased().map { "abcdefghijklmnopqrstuvwxyz0123456789_".contains($0) ? $0 : "_" }.drop { !$0.isLetter }.prefix(64))
    }
    var canAddValue: Bool { values.count < 20 }
    mutating func addValue() { values.append(.init(id: (values.map(\.id).max() ?? 0) + 1)) }
    mutating func removeValue(_ id: Int) { values.removeAll { $0.id == id } }

    private var hasNames: Bool { values.count > 1 }
    var repeatsAName: Bool {
        let names = values.map(\.name).filter { !$0.isEmpty }
        return hasNames && Set(names).count < names.count
    }
    var canSave: Bool {
        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !repeatsAName
            && values.allSatisfy { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (!hasNames || !$0.name.isEmpty) }
    }
    struct Body: Encodable, Equatable {
        let scheme = "local"
        let name: String
        let authKind: String
        let token: String?
        let fields: [String: String]?
        private enum CodingKeys: String, CodingKey { case scheme, name, authKind = "auth_kind", secret }
        private enum SecretKeys: String, CodingKey { case token, fields }
        func encode(to encoder: any Encoder) throws {
            var body = encoder.container(keyedBy: CodingKeys.self)
            try body.encode(scheme, forKey: .scheme)
            try body.encode(name, forKey: .name)
            try body.encode(authKind, forKey: .authKind)
            var secret = body.nestedContainer(keyedBy: SecretKeys.self, forKey: .secret)
            try secret.encodeIfPresent(token, forKey: .token)
            try secret.encodeIfPresent(fields, forKey: .fields)
        }
    }
    var body: Body {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let texts = values.map { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) }
        return hasNames
            ? .init(name: name, authKind: "fields", token: nil, fields: Dictionary(zip(values.map(\.name), texts), uniquingKeysWith: { first, _ in first }))
            : .init(name: name, authKind: "bearer", token: texts.first, fields: nil)
    }
}

extension ConnectionResources {
    static let keys = ResourceRegistration<ConnectionKeys>(key: "/api/credentials", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds,
                                                            read: { client, _ in .init(data: try await client.allConnectionKeys()) })
}

extension APIClient {
    private struct Changed: Decodable, Sendable {}
    /// The home sends at most 100 keys at a time.
    fileprivate func allConnectionKeys() async throws -> Data {
        var keys: [[String: Any]] = [], next: Int? = 0
        while let offset = next {
            let (data, _) = try await responseData("/api/credentials", query: [.init(name: "limit", value: "100"), .init(name: "offset", value: "\(offset)")])
            guard let answer = try JSONSerialization.jsonObject(with: data) as? [String: Any], let list = answer["credentials"] as? [[String: Any]],
                  let page = answer["page"] as? [String: Any] else { throw URLError(.cannotParseResponse) }
            keys += list; next = page["next_offset"] as? Int
        }
        return try JSONSerialization.data(withJSONObject: ["credentials": keys], options: .sortedKeys)
    }
    func addConnectionKey(_ key: NewConnectionKey) async throws {
        let _: Changed = try await connectionWrite("/api/credentials", method: "POST", body: key.body)
    }
    func replaceConnectionKeyValue(_ key: ConnectionKey, value: String, with text: String) async throws {
        struct Body: Encodable {
            let expectedRevision: Int, value: String
            enum CodingKeys: String, CodingKey { case value, expectedRevision = "expected_revision" }
        }
        let _: Changed = try await connectionWrite("/api/credentials/\(key.id)/values/\(value)", method: "PUT",
                                                   body: Body(expectedRevision: key.revision, value: text))
    }
    func removeConnectionKey(_ key: ConnectionKey) async throws {
        let _: Changed = try await connectionWrite("/api/credentials/\(key.id)", method: "DELETE", body: String?.none)
    }
}
