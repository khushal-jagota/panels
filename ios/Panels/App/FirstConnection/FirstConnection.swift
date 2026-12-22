import Foundation
import Observation

/// First launch: scan the code, check that the home answers, and wait with the reason if it does not.
///
/// The address is saved only once the home answers, so the app never opens on a home it
/// cannot reach. A phone cannot tell "Tailscale is off" from "Tailscale is missing", so one
/// reason covers both. The home being tried stays on disk, apart from the saved home,
/// so the step carries on after iOS ends the app.
@MainActor @Observable final class FirstConnection {
    enum Phase: Equatable {
        case scanning
        case connecting(URL)
        case waiting(URL, HomeCheck.Problem)
    }

    private(set) var phase: Phase = .scanning
    /// The home that answered. The app saves it and opens on it.
    private(set) var connectedHome: URL?
    private var attempt: Task<Void, Never>?
    private let check: @Sendable (URL) async -> HomeCheck.Answer
    private let retryInterval: Duration
    private let defaults: UserDefaults
    static let pendingKey = "panels.pendingHome"

    /// `resume` is false when a home is already saved, so a left-over attempt never runs.
    init(resume: Bool,
         check: @escaping @Sendable (URL) async -> HomeCheck.Answer = { await HomeCheck.ask($0) },
         retryInterval: Duration = .seconds(3),
         defaults: UserDefaults = .standard) {
        self.check = check
        self.retryInterval = retryInterval
        self.defaults = defaults
        if !resume { defaults.removeObject(forKey: Self.pendingKey) }
        else if let text = defaults.string(forKey: Self.pendingKey), let home = SettingsServerAddress.validated(text) { connect(to: home) }
    }

    /// The home being tried, if any.
    var pendingHome: URL? {
        switch phase {
        // A home that needs a newer app is not tried again by itself, so its link asks again.
        case .scanning, .waiting(_, .updateNeeded): nil
        case .connecting(let home), .waiting(let home, _): home
        }
    }

    func connect(to home: URL) {
        attempt?.cancel()
        defaults.set(home.absoluteString, forKey: Self.pendingKey)
        phase = .connecting(home)
        attempt = Task { [weak self] in
            guard let self else { return }
            while !Task.isCancelled {
                let answer = await check(home)
                guard !Task.isCancelled else { return }
                switch answer {
                case .ready(let newDeviceID, let proof):
                    // The home removed this iPhone before. It comes back as a new one, also after
                    // the app was deleted, because the keychain keeps the earlier id.
                    do { try SettingsServerAddress.select(SavedHome(address: home, location: proof), newDeviceID: newDeviceID, in: defaults) }
                    catch { phase = .waiting(home, .unreachable); break }
                    defaults.removeObject(forKey: Self.pendingKey)
                    connectedHome = home
                    return
                case .failed(let problem):
                    if phase != .waiting(home, problem) { phase = .waiting(home, problem) }
                    // Only another app version changes this answer. The home being tried stays on
                    // disk, so the updated app tries it again at its first launch.
                    if problem == .updateNeeded { return }
                }
                try? await Task.sleep(for: retryInterval)
            }
        }
    }

    func scanAgain() {
        attempt?.cancel(); attempt = nil
        defaults.removeObject(forKey: Self.pendingKey)
        phase = .scanning
    }
}
