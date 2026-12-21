import Foundation

/// The Felt 2 catalog: 18 characters and 12 eyes, in the order of
/// server/managers/logic/avatar.ts. The server, the web app and the phone name a choice by
/// these keys. The order is the editor's order; never reorder or rename a key.
enum AvatarCatalog {
    static let characters = ["wizard", "toadstool", "racer", "diver", "ghost", "officer", "painter", "headphones", "press",
                             "jester", "director", "terminal", "daisy", "orbit", "flare", "kettle", "centurion", "wings"]
    static let eyes = ["deadpan", "round", "stern", "worried", "pips", "skeptic", "lizard", "joy", "spark", "spiral", "crosses", "hearts"]
    /// The editor's name for a key: "headphones" is "Headphones".
    static func label(_ key: String) -> String { key.prefix(1).uppercased() + key.dropFirst() }

    /// Keep the retired Violet slot so the painter's indices still match AVATAR_COLOURS.
    private static let numberedColours = (1...13).map { "colour-\($0)" }
    static let colours = numberedColours + ["colour-gold", "colour-steel"]
    static let managerColours = numberedColours.filter { $0 != "colour-7" }
    static let colourNames = ["Pink", "Crimson", "Orange", "Viridian", "Blue", "Cobalt", "Violet", "Leaf", "Magenta", "Rose",
                              "Azure", "Chocolate", "Purple", "Gold", "Steel"]
    /// The Chief also has steel and gold before the Manager swatches.
    static func colours(for owner: AvatarOwner) -> [String] {
        owner == .chief ? ["colour-steel", "colour-gold"] + managerColours : managerColours
    }
    static func colourLabel(_ colour: String) -> String { colourNames[colours.firstIndex(of: colour) ?? 0] }
}

struct Avatar: Codable, Hashable, Sendable {
    let character: String
    let eyes: String
}

/// Cached avatar responses and share portraits can still name Violet.
@propertyWrapper
struct AvatarColour: Codable, Hashable, Sendable {
    let wrappedValue: String

    init(wrappedValue: String) {
        self.wrappedValue = wrappedValue == "colour-7" ? "colour-13" : wrappedValue
    }

    init(from decoder: Decoder) throws {
        self.init(wrappedValue: try String(from: decoder))
    }

    func encode(to encoder: Encoder) throws {
        try wrappedValue.encode(to: encoder)
    }
}

/// What an avatar shows: a character with eyes, in one colour.
struct AvatarLook: Codable, Hashable, Sendable {
    var avatar: Avatar
    /// `colour-<n>`, `colour-gold` or `colour-steel`.
    @AvatarColour var colour: String
}

/// One avatar as `GET /api/avatars` reports it: each choice, or its default without one.
struct AvatarEntry: Decodable, Sendable, Equatable {
    var id: String?
    let avatar: Avatar
    let avatarDefault: Avatar
    @AvatarColour var colour: String
    @AvatarColour var colourDefault: String
    var look: AvatarLook { AvatarLook(avatar: avatar, colour: colour) }
}

/// `GET /api/avatars`: the Chief and every Manager, settled ones too.
struct AvatarsResponse: Decodable, Sendable, Equatable {
    let chief: AvatarEntry
    let managers: [AvatarEntry]
    func entry(_ owner: AvatarOwner) -> AvatarEntry? {
        switch owner {
        case .chief: chief
        case .manager(let id): managers.first { $0.id == id }
        }
    }
}

/// The Chief, or one Manager.
enum AvatarOwner: Hashable, Sendable {
    case chief, manager(String)
}
