import Foundation
import Observation

enum DeviceRemovalState { case erasing, erased, failed }

/// Which screen the app shows: the first connection, a home, or the removed screen, and how
/// it moves between them after Remove. The app holds the open home's store; this decides.
///
/// After an erase, Start again begins a new first connection, so the same home can be scanned
/// and opened again, and that home is no longer treated as one that removed this iPhone.
@MainActor @Observable final class AppEntry {
    struct Effects {
        /// The home saved on this phone, which alone can erase it.
        var saved: () -> URL?
        var save: (URL) -> Void
        /// True when everything was erased.
        var erase: () async -> Bool
        /// Refuse or accept new saves on this phone.
        var keepsWrites: (Bool) -> Void
        var firstConnection: (_ resume: Bool) -> FirstConnection
    }

    /// The open home, or nil on the first connection and the removed screen.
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

    /// Connect links and scanned codes wait until the person chooses Start again.
    var acceptsLinks: Bool { removal == nil }

    /// The first connection reached a home.
    func connected(_ url: URL) {
        effects.save(url)
        DeviceRemoval.startAgain()
        home = url
    }

    /// The open home changed to another one.
    func switched(to url: URL) { home = url }

    /// A home refused this iPhone as removed. Only the saved home's refusal erases, once.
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

    /// Runs the erase, or runs it again after a failure or an interrupted launch.
    func erase() async {
        effects.keepsWrites(false)
        removal = .erasing
        removal = await effects.erase() ? .erased : .failed
    }

    /// After the erase: a new first connection, with nothing left from the one before.
    func startAgain() {
        guard removal == .erased else { return }
        firstConnection = effects.firstConnection(false)
        effects.keepsWrites(true)
        removal = nil
    }
}
