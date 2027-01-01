import Foundation

/// Finds what an earlier build saved under the old product name, and gives it its new name.
/// TestFlight can skip any build, so this stays for as long as a phone can come from such a build.
enum EarlierNames {
    static let settingsPrefix = "regularstaff.", earlierSettingsPrefix = "panels."

    /// The app and the share sheet each have their own settings. Call it before the first read.
    static func moveSettings(in defaults: UserDefaults = .standard, domain: String? = Bundle.main.bundleIdentifier) {
        guard let domain, let saved = defaults.persistentDomain(forName: domain) else { return }
        for (key, value) in saved where key.hasPrefix(earlierSettingsPrefix) {
            let name = settingsPrefix + key.dropFirst(earlierSettingsPrefix.count)
            if saved[name] == nil { defaults.set(value, forKey: name) }
            defaults.removeObject(forKey: key)
        }
    }

    /// The place to use. If the rename fails, the saved data stays in use where it is, because a
    /// new empty place would hide it from every later start.
    static func moved(_ name: String, from earlier: String, in folder: URL) -> URL {
        let files = FileManager.default
        let place = folder.appendingPathComponent(name), old = folder.appendingPathComponent(earlier)
        guard !files.fileExists(atPath: place.path), files.fileExists(atPath: old.path) else { return place }
        try? files.moveItem(at: old, to: place)
        return files.fileExists(atPath: place.path) ? place : old
    }
}
