import Foundation

/// The Felt 2 catalog: 18 characters and 12 eyes, in the order of
/// server/managers/logic/avatar.ts. The server, the web app and the phone name a choice by
/// these keys. The painter reads a choice by its place in these lists; never reorder or rename a key.
enum AvatarCatalog {
    static let characters = ["wizard", "toadstool", "racer", "diver", "ghost", "officer", "painter", "headphones", "press",
                             "jester", "director", "terminal", "daisy", "orbit", "flare", "kettle", "centurion", "wings"]
    static let eyes = ["deadpan", "round", "stern", "worried", "pips", "skeptic", "lizard", "joy", "spark", "spiral", "crosses", "hearts"]
    /// The order in the editor, six to a row.
    static let charactersShown = ["toadstool", "daisy", "ghost", "headphones", "kettle", "racer",
                                  "orbit", "terminal", "diver", "director", "press", "officer",
                                  "wizard", "painter", "jester", "centurion", "wings", "flare"]
    static let eyesShown = ["deadpan", "worried", "skeptic", "joy", "hearts", "pips",
                            "lizard", "stern", "round", "spark", "spiral", "crosses"]
    /// The editor's name for a key: "headphones" is "Headphones".
    static func label(_ key: String) -> String { key.prefix(1).uppercased() + key.dropFirst() }

    /// Retired colours keep their places, so the painter's indices still match AVATAR_COLOURS.
    static let colours = (1...13).map { "colour-\($0)" } + ["colour-gold", "colour-steel", "colour-14", "colour-15", "colour-16"]
    /// The fourteen The Boss and every Manager choose from, in the editor's order.
    static let managerColours = ["colour-1", "colour-14", "colour-2", "colour-3", "colour-gold", "colour-15", "colour-8",
                                 "colour-4", "colour-5", "colour-steel", "colour-6", "colour-16", "colour-13", "colour-12"]
    /// Pale enough to need a dark check mark.
    static let brightColours: Set = ["colour-14", "colour-15", "colour-16"]
    /// Retired keys that saved answers still hold, and the colour each one is now.
    static let retiredColours = ["colour-7": "colour-13", "colour-9": "colour-13", "colour-10": "colour-1", "colour-11": "colour-5"]
    static let colourNames = ["Pink", "Crimson", "Orange", "Viridian", "Blue", "Cobalt", "Violet", "Leaf", "Magenta", "Rose",
                              "Azure", "Chocolate", "Purple", "Gold", "Steel", "Bubblegum", "Lime", "Lavender"]
    static func colourLabel(_ colour: String) -> String { colourNames[colours.firstIndex(of: colour) ?? 0] }
}

struct Avatar: Codable, Hashable, Sendable {
    let character: String
    let eyes: String
}

/// Cached avatar responses and share portraits can still name a retired colour.
@propertyWrapper
struct AvatarColour: Codable, Hashable, Sendable {
    let wrappedValue: String

    init(wrappedValue: String) {
        self.wrappedValue = AvatarCatalog.retiredColours[wrappedValue] ?? wrappedValue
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
