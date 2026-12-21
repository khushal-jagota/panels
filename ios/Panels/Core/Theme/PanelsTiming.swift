import SwiftUI
import UIKit

/// The same ease-out curve and durations as web/src/lib/motion/timings.ts.
struct PanelsTiming {
    static let state = PanelsTiming(duration: 0.15)
    static let move = PanelsTiming(duration: 0.25)
    static let colour = PanelsTiming(duration: 0.35)

    let duration: TimeInterval

    var animation: Animation { .easeOut(duration: duration) }

    @MainActor func animator() -> UIViewPropertyAnimator {
        UIViewPropertyAnimator(duration: duration, curve: .easeOut)
    }

    /// Frames drawn by the sidebar and charts follow the same curve as native animations.
    func progress(at elapsed: TimeInterval) -> Double {
        if elapsed <= 0 { return 0 }
        if elapsed >= duration { return 1 }
        return UnitCurve.easeOut.value(at: elapsed / duration)
    }
}
