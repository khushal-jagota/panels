import Foundation
import Observation
import os

private let startLog = Logger(subsystem: "com.khushaljagota.panels", category: "Start")

/// Before the first unlock, iOS does not let the app read its settings or its store, and they
/// look empty. So nothing that reads saved data is made until iOS allows the read.
@MainActor @Observable final class AppStart<Content> {
    /// Nil while the app waits for the first unlock.
    private(set) var opened: Content?
    @ObservationIgnored private var waited = false
    @ObservationIgnored private var held: [(Content) -> Void] = []
    @ObservationIgnored private let canRead: () -> Bool
    @ObservationIgnored private let restoreSettings: () -> Void
    @ObservationIgnored private let open: () -> Content

    init(canRead: @escaping () -> Bool, restoreSettings: @escaping () -> Void, open: @escaping () -> Content) {
        self.canRead = canRead
        self.restoreSettings = restoreSettings
        self.open = open
        openIfReadable(unlocked: false)
    }

    /// Apple's flag is also false on every locked phone after the first unlock, when a Live
    /// Activity start must still send its tokens.
    func openIfReadable(unlocked: Bool) {
        guard opened == nil else { return }
        guard canRead() || unlocked else {
            if !waited { startLog.notice("Started before the first unlock. Waiting for the saved data.") }
            waited = true
            return
        }
        if waited { restoreSettings() }
        let content = open()
        opened = content
        for action in held { action(content) }
        held = []
    }

    func whenOpen(_ action: @escaping (Content) -> Void) {
        if let opened { action(opened) } else { held.append(action) }
    }
}

enum SavedDataAccess {
    static let settingsFile = URL.libraryDirectory.appendingPathComponent("Preferences/\(Bundle.main.bundleIdentifier ?? "").plist")

    /// After an update, the settings can exist before the store does. Call this only before the
    /// store opens: closing the file would drop SQLite's own locks.
    static func canRead(_ files: [URL]) -> Bool {
        files.allSatisfy { file in
            let descriptor = Darwin.open(file.path, O_RDONLY)
            guard descriptor < 0 else { close(descriptor); return true }
            return errno != EPERM && errno != EACCES
        }
    }

    /// The settings can stay empty in a process that started before the first unlock. Each key
    /// that is missing there gets the value from the settings file.
    static func restoreSettings(from file: URL = SavedDataAccess.settingsFile, to defaults: UserDefaults = .standard) {
        guard let saved = NSDictionary(contentsOf: file) as? [String: Any] else { return }
        let missing = saved.filter { defaults.object(forKey: $0.key) == nil }
        guard !missing.isEmpty else { return }
        for (key, value) in missing { defaults.set(value, forKey: key) }
        startLog.notice("The settings stayed empty after the first unlock. Restored \(missing.count) from their file.")
    }
}

enum DeviceRemovalState { case erasing, erased, failed }

@MainActor @Observable final class AppEntry {
    struct Effects {
        var saved: () -> URL?
        var save: (URL) -> Void
        var erase: () async -> Bool
        var keepsWrites: (Bool) -> Void
        var firstConnection: (_ resume: Bool) -> FirstConnection
    }

    private(set) var home: URL?
    private(set) var removal: DeviceRemovalState?
    private(set) var firstConnection: FirstConnection
    @ObservationIgnored private let effects: Effects

    /// `erasePending` is an erase that a kill interrupted. It finishes before any home opens,
    /// and the first connection does not resume a home it was trying before.
    init(home: URL?, erasePending: Bool, effects: Effects) {
        self.effects = effects
        self.home = erasePending ? nil : home
        removal = erasePending ? .erasing : nil
        firstConnection = effects.firstConnection(home == nil && !erasePending)
    }

    var acceptsLinks: Bool { removal == nil }

    func connected(_ url: URL) {
        effects.save(url)
        DeviceRemoval.startAgain()
        home = url
    }

    func switched(to url: URL) { home = url }

    /// The home can accept this iPhone again before the app hears the refusal, so that ends it.
    /// New saves stop before the open screens leave, since they can save on their way out.
    @discardableResult func refused(by refusing: URL) -> Bool {
        guard removal == nil, home != nil, DeviceRemoval.isRemoved(from: refusing),
              DeviceRemoval.concernsSavedHome(refusing, saved: effects.saved()) else { return false }
        effects.keepsWrites(false)
        removal = .erasing
        home = nil
        Task { await erase() }
        return true
    }

    func erase() async {
        effects.keepsWrites(false)
        removal = .erasing
        removal = await effects.erase() ? .erased : .failed
    }

    func startAgain() {
        guard removal == .erased else { return }
        firstConnection = effects.firstConnection(false)
        effects.keepsWrites(true)
        removal = nil
    }
}
