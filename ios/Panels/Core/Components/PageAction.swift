import Foundation

/// Actions that the ••• sheets offer. Each name, symbol and rule is here once, so another menu
/// for the same Ticket, Manager or The Boss shows the same ones.
enum PageAction: String, Identifiable, Sendable {
    case moveMachine, startingBranch, recheckCleanup
    var id: String { rawValue }

    var title: String {
        switch self {
        case .moveMachine: "Move machine…"
        case .startingBranch: "Starting branch"
        case .recheckCleanup: "Recheck Worker cleanup"
        }
    }
    var systemImage: String {
        switch self {
        case .moveMachine: "arrow.left.arrow.right"
        case .startingBranch: "arrow.triangle.branch"
        case .recheckCleanup: "checkmark.shield"
        }
    }

    /// A finished Ticket stays on its machine. Its branch and its cleanup still matter.
    static func ticket(canChange: Bool) -> [PageAction] {
        (canChange ? [.moveMachine] : []) + [.startingBranch, .recheckCleanup]
    }
    /// `settled` is nil for The Boss.
    static func agent(settled: Bool?) -> [PageAction] { settled == true ? [] : [.moveMachine] }
}
