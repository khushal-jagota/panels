import SwiftUI
import UIKit

/// The keyboard across a conversation's own push and pop. While the dock on its owner's page,
/// or its full page, holds the keyboard, opening the full page, Back and the edge swipe hand the
/// keyboard to the composer that arrives, so the keyboard and both composers stay still.
/// A dock under an artifact takes no part: its Back closes the keyboard, as any other page's.
@MainActor final class ConversationKeyboard {
    static let shared = ConversationKeyboard()
    /// Whether the keyboard is up, so a composer that appears during a transition starts at its height.
    private(set) var up = false
    /// The conversation composer that holds the keyboard.
    private var holder: (owner: ConversationOwner, input: UUID)?
    /// A message box is taking the keyboard now, so the box that ends editing gives it away.
    private(set) var taking = false
    private var observers: [NSObjectProtocol] = []

    private init() {
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.up = true }
            },
            center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.up = false; self?.holder = nil }
            },
        ]
    }

    func focusChanged(_ focused: Bool, owner: ConversationOwner, input: UUID, passes: Bool) {
        if focused { holder = passes ? (owner, input) : nil } else if holder?.input == input { holder = nil }
    }

    func take(_ becomeFirstResponder: () -> Bool) -> Bool {
        let outer = taking
        taking = true
        defer { taking = outer }
        return becomeFirstResponder()
    }

    /// The keyboard is up on one of this conversation's composers, so a transition between them keeps it.
    func keepsKeyboard(for owner: ConversationOwner) -> Bool { up && holder?.owner == owner }
}
