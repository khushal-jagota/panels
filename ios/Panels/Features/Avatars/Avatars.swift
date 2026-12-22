import Foundation
import Observation

enum AvatarResources {
    static let all = ResourceRegistration<AvatarsResponse>(key: "/api/avatars")
}

@MainActor @Observable final class AvatarDrafts {
    static let shared = AvatarDrafts()
    private(set) var drafts: [AvatarOwner: AvatarLook] = [:]
    func set(_ owner: AvatarOwner, _ look: AvatarLook) { drafts[owner] = look }
    func clear(_ owner: AvatarOwner) { drafts[owner] = nil }
    func shown(_ owner: AvatarOwner, in response: AvatarsResponse?) -> AvatarLook? {
        guard let entry = response?.entry(owner) else { return nil }
        return drafts[owner] ?? entry.look
    }
}

extension APIClient {
    func saveAvatar(_ owner: AvatarOwner, _ look: AvatarLook, entry: AvatarEntry) async throws {
        struct Body: Encodable {
            let avatar: Avatar?, colour: String?
            func encode(to encoder: Encoder) throws {
                var container = encoder.container(keyedBy: CodingKeys.self)
                try container.encode(avatar, forKey: .avatar)
                try container.encode(colour, forKey: .colour)
            }
            enum CodingKeys: String, CodingKey { case avatar, colour }
        }
        let path: String, method: String
        switch owner {
        case .chief: (path, method) = ("/api/workers/chief-of-staff/avatar", "PUT")
        case .manager(let id): (path, method) = ("/api/managers/\(id)", "PATCH")
        }
        var request = try self.request(try url(path))
        request.httpMethod = method; request.timeoutInterval = RequestLimits.standard
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(Body(avatar: look.avatar == entry.avatarDefault ? nil : look.avatar,
                                                         colour: look.colour == entry.colourDefault ? nil : look.colour))
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
    }
}

extension AvatarCatalog {
    static func shuffled(for owner: AvatarOwner, from draft: Avatar, colour: String, in response: AvatarsResponse,
                         pick: ([Avatar]) -> Avatar? = { $0.randomElement() }) -> Avatar? {
        guard let entry = response.entry(owner) else { return nil }
        let others = ([response.chief] + response.managers.filter { owner != .manager($0.id ?? "") })
            .filter { $0 != entry && $0.colour == colour }.map(\.avatar.character)
        var pool: [Avatar] = []
        for character in AvatarCatalog.characters where !others.contains(character) && character != draft.character {
            for eyes in AvatarCatalog.eyes where eyes != draft.eyes { pool.append(Avatar(character: character, eyes: eyes)) }
        }
        return pick(pool)
    }
}
