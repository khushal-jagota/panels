import Foundation

/// Different show and hide distances for Latest prevent flicker while a drag or changing row
/// hovers around the threshold.
enum ConversationScrollConfiguration {
    static let idleCheckInterval: Duration = .milliseconds(50)
    static let showLatestDistance: Double = 120
    static let nearLatestDistance: Double = 32
    static let stillAtLatestDistance: Double = 1
}

struct ConversationScrollPolicy: Equatable {
    private(set) var followsLatest = true
    private(set) var returningToLatest = false
    private(set) var showLatest = false
    private(set) var hasNewOutput = false
    private(set) var userScrolling = false
    private(set) var heldForTap = false
    /// The person works in a live page of the thread, so nothing moves it, also at the newest line.
    private(set) var worksInPage = false
    private var newestLineVisible = true

    var shouldFollowContent: Bool { followsLatest && !userScrolling && !returningToLatest && !worksInPage }
    /// After a tap, a keyboard or composer change holds the bottom edge, so it never covers the
    /// newest line or the end of what the tap opened. A reader in history keeps their row.
    var holdsBottomEdgeOnResize: Bool { (heldForTap || worksInPage && followsLatest) && !userScrolling }

    mutating func beginGesture() {
        userScrolling = true
        followsLatest = false
        returningToLatest = false
        heldForTap = false
    }

    /// Following would pin the bottom edge and push the tapped row up, so the view holds still.
    mutating func tap() {
        worksInPage = false
        guard shouldFollowContent else { return }
        followsLatest = false
        heldForTap = true
    }

    mutating func enterPage() { worksInPage = true }

    mutating func leavePage(distance: Double) {
        guard worksInPage else { return }
        worksInPage = false
        if followsLatest { followsLatest = distance <= ConversationScrollConfiguration.nearLatestDistance }
        measure(distance: distance)
    }

    mutating func measure(distance: Double) {
        newestLineVisible = distance <= ConversationScrollConfiguration.stillAtLatestDistance
        // A following scroll may briefly measure the old offset against new content, which is a
        // layout update, not the reader leaving the bottom.
        guard !shouldFollowContent else { return }
        if distance <= ConversationScrollConfiguration.nearLatestDistance {
            showLatest = false
            hasNewOutput = false
        } else if distance > ConversationScrollConfiguration.showLatestDistance {
            showLatest = true
        }
    }

    /// Without the keyboard in a page, a scroll to the newest line leaves the page.
    mutating func endGesture(distance: Double, typesInPage: Bool = false) {
        userScrolling = false
        followsLatest = distance <= ConversationScrollConfiguration.nearLatestDistance
        if followsLatest && !typesInPage { worksInPage = false }
        measure(distance: distance)
        if followsLatest { showLatest = false; hasNewOutput = false }
    }

    mutating func receiveOutput() {
        if heldForTap && newestLineVisible && !worksInPage {
            heldForTap = false
            followsLatest = true
            return
        }
        if (!followsLatest || worksInPage) && !returningToLatest { hasNewOutput = true }
    }

    mutating func returnToLatest() {
        heldForTap = false
        worksInPage = false
        userScrolling = false
        followsLatest = true
        returningToLatest = true
    }

    mutating func finishReturn() {
        guard returningToLatest else { return }
        returningToLatest = false
        showLatest = false
        hasNewOutput = false
    }
}
