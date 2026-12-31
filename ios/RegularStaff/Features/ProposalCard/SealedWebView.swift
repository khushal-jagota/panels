import UIKit
import WebKit

/// What scrolls the page also shows its field: the chat, or the scroll view of a card.
final class SealedWebView: WKWebView {
    private var field: CGRect?
    private var innerScroll: NSKeyValueObservation?

    override init(frame: CGRect, configuration: WKWebViewConfiguration) {
        super.init(frame: frame, configuration: configuration)
        // WebKit scrolls to a field for the keyboard, also with `isScrollEnabled` off.
        innerScroll = scrollView.observe(\.contentOffset) { scroll, _ in
            MainActor.assumeIsolated { if scroll.contentOffset != .zero { scroll.contentOffset = .zero } }
        }
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardOpens), name: UIResponder.keyboardWillShowNotification, object: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func fieldMoved(to place: CGRect?) {
        field = place
        showField()
    }

    /// The field with the keyboard, or its cursor if the field is taller than the room. Nil without the
    /// keyboard, because a page also tells of a field when the app fills in saved answers.
    func typedPlace(in room: CGFloat) -> CGRect? {
        guard let field, let typing = keyboardHolder else { return nil }
        let shown = field.intersection(bounds)
        guard !shown.isEmpty else { return nil }
        if shown.height > room, let input = typing as? any UITextInput, let end = input.selectedTextRange?.end {
            let cursor = typing.convert(input.caretRect(for: end), to: self).intersection(bounds)
            if !cursor.isNull { return cursor }
        }
        return shown
    }

    /// The chat hears of its own height. The scroll view of a card keeps its height and gets an inset.
    @objc private func keyboardOpens(_ note: Notification) {
        guard typedPlace(in: .infinity) != nil else { return }
        let duration = note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? TimeInterval ?? 0
        // SwiftUI sets the inset after this.
        Task { showField(in: duration) }
    }

    private func showField(in duration: TimeInterval = RegularStaffTiming.move.duration) {
        var above = superview
        while let view = above, !(view is UIScrollView) { above = view.superview }
        if let thread = above as? ConversationThreadCollectionView { return thread.pageFieldMoved() }
        guard let scroll = above as? UIScrollView, ConversationKeyboard.shared.up, !scroll.isTracking else { return }
        let inset = scroll.adjustedContentInset, room = scroll.bounds.height - inset.top - inset.bottom
        guard let place = typedPlace(in: room) else { return }
        let target = convert(place, to: scroll).insetBy(dx: 0, dy: -Self.margin(place, in: room))
        UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : duration, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
            scroll.scrollRectToVisible(target, animated: false)
        }
    }

    static func margin(_ place: CGRect, in room: CGFloat) -> CGFloat { max(0, min(16, (room - place.height) / 2)) }
}

private extension UIView {
    var keyboardHolder: UIView? { isFirstResponder ? self : subviews.lazy.compactMap(\.keyboardHolder).first }
}
