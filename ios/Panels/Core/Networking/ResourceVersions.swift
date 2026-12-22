import Foundation

// Wire contract: planner/resource_versions/contracts.py. Body and revision must
// come from one read; a probe must never be attached to a separately fetched body.
struct ResourceVersions: Decodable, Sendable {
    let epoch: String
    let resources: [Resource]
    struct Resource: Decodable, Sendable { let key: String; let revision: String? }
}

extension APIClient {
    func resourceVersions(_ keys: [String]) async throws -> ResourceVersions {
        let encoded = String(decoding: try JSONEncoder().encode(keys), as: UTF8.self)
        return try await get("/api/resource-versions", query: [.init(name: "keys", value: encoded)])
    }
}
