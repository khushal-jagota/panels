import Foundation

struct ArtifactOwner: Hashable, Sendable {
    enum Kind: String, Sendable { case ticket, manager, chief }
    static let chief = ArtifactOwner(kind: .chief, id: "")
    let kind: Kind
    let id: String
}
struct ManagedArtifact: Codable, Sendable { let name: String; let opens: String?; let modifiedAt: Double; let children: [ManagedArtifact] }
struct ArtifactPage: Codable, Sendable { let revision: String; let directory: String; let offset: Int; let total: Int; let entries: [ArtifactEntry] }
/// The server gives a file list no version, so a mounted list is read again on each connection.
enum ArtifactResources {
    static func page(_ owner: ArtifactOwner, directory: String = "", offset: Int = 0) -> ResourceRegistration<ArtifactPage> {
        var parts = URLComponents()
        parts.path = "/api/artifact-catalog/\(owner.kind.rawValue)/\(owner.id)"
        parts.queryItems = [.init(name: "directory", value: directory), .init(name: "offset", value: String(offset))]
        return ResourceRegistration(key: parts.string!, versioned: false)
    }
}
struct ArtifactEntry: Codable, Identifiable, Sendable {
    let key: String
    let path: String
    let label: String
    let kind: String
    let href: String?
    let directory: String?
    let childCount: Int
    var id: String { key }
}

extension ArtifactOwner {
    var conversationOwner: ConversationOwner {
        switch kind { case .ticket: .ticket(id); case .manager: .manager(id); case .chief: .chief }
    }
    var fileRoot: String {
        switch kind {
        case .chief: "/files/chief/"
        case .ticket: "/files/tickets/\(id)/"
        case .manager: "/files/managers/\(id)/"
        }
    }
}
