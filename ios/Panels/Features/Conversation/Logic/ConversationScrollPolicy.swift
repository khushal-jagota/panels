import Foundation

/// Distances are points below the visible thread. A touch suspends following,
/// but only real distance shows Latest. Different show/hide distances prevent
/// flicker while a drag or a changing row hovers around the threshold.
enum ConversationScrollConfiguration {
    static let idleCheckInterval: Duration = .milliseconds(50)
    static let showLatestDistance: Double = 120
    static let nearLatestDistance: Double = 32
    /// After a tap, the newest line counts as still in sight only this close to the bottom.
    static let stillAtLatestDistance: Double = 1
}

struct ConversationScrollPolicy: Equatable {
    private(set) var followsLatest = true
    private(set) var returningToLatest = false
    private(set) var showLatest = false
    private(set) var hasNewOutput = false
    private(set) var userScrolling = false
    /// A tap stopped following, so that what it opened grows below the tapped row.
    /// It lasts until output finds the newest line in sight, or the reader scrolls.
    private(set) var heldForTap = false
    private var newestLineVisible = true

    var shouldFollowContent: Bool { followsLatest && !userScrolling && !returningToLatest }
    /// After a tap, a keyboard or composer change holds the bottom edge, so it never covers what
    /// was there: the newest line, or the end of what the tap opened (F8). While following, the
    /// newest line stays at the bottom anyway. A reader in history keeps their row.
    var holdsBottomEdgeOnResize: Bool { heldForTap && !userScrolling }

    mutating func beginGesture() {
        userScrolling = true
        followsLatest = false
        returningToLatest = false
        heldForTap = false
    }

    /// A tap opens or closes something in place. Following would pin the bottom edge and
    /// push the tapped row up, so the view holds still.
    mutating func tap() {
        guard shouldFollowContent else { return }
        followsLatest = false
        heldForTap = true
    }

    mutating func measure(distance: Double) {
        newestLineVisible = distance <= ConversationScrollConfiguration.stillAtLatestDistance
        // A following scroll may briefly measure the old offset against new
        // content. That is a layout update, not the reader leaving the bottom.
        guard !shouldFollowContent else { return }
        if distance <= ConversationScrollConfiguration.nearLatestDistance {
            showLatest = false
            hasNewOutput = false
        } else if distance > ConversationScrollConfiguration.showLatestDistance {
            showLatest = true
        }
    }

    mutating func endGesture(distance: Double) {
        userScrolling = false
        followsLatest = distance <= ConversationScrollConfiguration.nearLatestDistance
        measure(distance: distance)
        if followsLatest { showLatest = false; hasNewOutput = false }
    }

    /// Output after a tap follows again once the newest line is back in sight, for example
    /// after the row closes. While something opened past the bottom, the reader is reading that.
    mutating func receiveOutput() {
        if heldForTap && newestLineVisible {
            heldForTap = false
            followsLatest = true
            return
        }
        if !followsLatest && !returningToLatest { hasNewOutput = true }
    }

    mutating func returnToLatest() {
        heldForTap = false
        userScrolling = false
        followsLatest = true
        returningToLatest = true
    }

    /// Called after native scrolling settles. Growth during the animation still
    /// belongs to this return; the view aligns once to the current bottom edge.
    mutating func finishReturn() {
        guard returningToLatest else { return }
        returningToLatest = false
        showLatest = false
        hasNewOutput = false
    }
}
