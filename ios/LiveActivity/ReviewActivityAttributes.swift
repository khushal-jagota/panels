import ActivityKit
import Foundation

/// The server names this type in a push-to-start (attributes-type).
struct ReviewActivityAttributes: ActivityAttributes {
    typealias ContentState = ReviewActivityContentState

    /// Older pushes omit this attribute.
    var generation: Int64? = nil

    /// The push service writes the pass that the card came through. A direct card has none.
    var pass: String? = nil

    static let reviewURL = URL(string: "regularstaff://review")!
    /// iOS can still show a card that it drew before the update.
    static let earlierReviewURL = URL(string: "panels://review")!
}
