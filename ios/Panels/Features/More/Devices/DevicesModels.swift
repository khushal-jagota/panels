import Foundation

/// The apps that reach this Regular Staff, and the home they reach. Times are Unix seconds.
struct DevicesList: Decodable, Sendable {
    struct Home: Decodable, Sendable { let name: String; var icon: String? = nil }
    let home: Home
    let devices: [DeviceEntry]

    /// The list right after Remove, before the home answers again.
    func without(_ removed: DeviceEntry) -> DevicesList {
        DevicesList(home: home, devices: devices.filter { $0.id != removed.id })
    }
}

struct DeviceEntry: Decodable, Sendable, Hashable, Identifiable {
    let kind: String
    let deviceId: String
    let name: String?
    let addedAt: Double
    let lastUsedAt: Double
    let thisDevice: Bool
    var id: String { kind + "/" + deviceId }

    var kindLabel: String {
        switch kind {
        case "ios": "iPhone"
        case "desktop": "Mac app"
        default: "Browser"
        }
    }
    var title: String { name ?? kindLabel }
    /// The phone in hand shows as This iPhone. Only another device can remove it.
    var canRemove: Bool { !thisDevice }
    var symbol: String {
        switch kind {
        case "ios": "iphone"
        case "desktop": "laptopcomputer"
        default: "globe"
        }
    }
    /// The line under the device's name in the list.
    func line(now: Date = .now) -> String {
        (thisDevice ? "This device" : "Last used \(AgeText.ago(lastUsed, now: now))") + " · " + kindLabel
    }
    var lastUsedLabel: String {
        if thisDevice { return "Now, on this device" }
        let age = AgeText.ago(lastUsed)
        return age.prefix(1).uppercased() + age.dropFirst()
    }
    var added: Date { Date(timeIntervalSince1970: addedAt) }
    var lastUsed: Date { Date(timeIntervalSince1970: lastUsedAt) }
}

extension APIClient {
    func devices() async throws -> DevicesList { try await get("/api/devices") }

    /// The device erases itself when it next reaches the home.
    func removeDevice(_ device: DeviceEntry) async throws {
        let kind = device.kind.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? device.kind
        let id = device.deviceId.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(.init(charactersIn: "-_."))) ?? device.deviceId
        var request = try request(url("/api/devices/\(kind)/\(id)"))
        request.httpMethod = "DELETE"
        let (data, response) = try await data(for: request)
        try Self.validate(response, data: data)
    }
}
