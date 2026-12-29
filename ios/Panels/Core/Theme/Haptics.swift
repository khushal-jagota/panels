import UIKit

/// The app's haptic scale. Each case names a moment, and the scale owns how that moment
/// feels, the way `RegularStaffTheme.TypeScale` owns text. Quiet to strong:
///
/// - `selection`: a value changes within a set (segmented control, option row, check row,
///   tab, the inspected point of a chart).
/// - `tap`: a small acknowledgement that is not a commit (push or back navigation by the
///   owner's 2026-10-22 rule, Skip, remove an attachment, cancel a recording).
/// - `press`: a deliberate commit that starts work with a wait (sheet Save, Stop, install
///   an update, start or stop a recording, a long press that opens a menu).
/// - `snap`: a gesture crosses a threshold or settles at a rest point (swipe to skip, the
///   Sidebar settling after a drag, a chart hold beginning).
/// - `success`, `warning`, `error`: the outcome of something the owner started. `error`
///   plays only beside a visible reason.
///
/// One moment gets one haptic. Background updates, automatic loads and reconnects never
/// play. System controls (pull to refresh, switches, wheel pickers, alerts) keep their own
/// feedback and get nothing added.
enum Haptic {
    case selection, tap, press, snap, success, warning, error
}

/// This is the one place that plays haptics; no other file makes a feedback generator. UIKit
/// generators play nothing when System Haptics is off, and Core Haptics ignores that setting.
@MainActor enum Haptics {
    static func play(_ haptic: Haptic) { player.play(haptic) }

    static func prepare(_ haptic: Haptic) { player.prepare(haptic) }

    static func playError(shown: String?, now: String?) {
        if let now, now != shown { play(.error) }
    }

    private static let player = HapticPlayer()
}

@MainActor private final class HapticPlayer {
    private weak var window: UIWindow?
    private var selection: UISelectionFeedbackGenerator?
    private var light: UIImpactFeedbackGenerator?
    private var medium: UIImpactFeedbackGenerator?
    private var rigid: UIImpactFeedbackGenerator?
    private var notification: UINotificationFeedbackGenerator?

    func play(_ haptic: Haptic) {
        guard anchor() else { return }
        switch haptic {
        case .selection: selection?.selectionChanged()
        case .tap: light?.impactOccurred()
        case .press: medium?.impactOccurred()
        case .snap: rigid?.impactOccurred()
        case .success: notification?.notificationOccurred(.success)
        case .warning: notification?.notificationOccurred(.warning)
        case .error: notification?.notificationOccurred(.error)
        }
    }

    func prepare(_ haptic: Haptic) {
        guard anchor() else { return }
        switch haptic {
        case .selection: selection?.prepare()
        case .tap: light?.prepare()
        case .press: medium?.prepare()
        case .snap: rigid?.prepare()
        case .success, .warning, .error: notification?.prepare()
        }
    }

    private func anchor() -> Bool {
        guard let current = Self.keyWindow() else { return false }
        if current !== window {
            window = current
            selection = UISelectionFeedbackGenerator(view: current)
            light = UIImpactFeedbackGenerator(style: .light, view: current)
            medium = UIImpactFeedbackGenerator(style: .medium, view: current)
            rigid = UIImpactFeedbackGenerator(style: .rigid, view: current)
            notification = UINotificationFeedbackGenerator(view: current)
        }
        return true
    }

    private static func keyWindow() -> UIWindow? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let active = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        return active?.keyWindow ?? active?.windows.first
    }
}
