import UIKit
import WebKit

/// What scrolls the page also shows its field: the chat, or the scroll view of a card.
final class SealedWebView: WKWebView {
    // The page can place a button. Only a tap on the native button can use the recorder.
    private var microphones: [Int: UIButton] = [:]
    private var dictation: PageDictation?
    private let discard = UIButton(type: .system)
    var returnWords: ((Int, String) -> Void)?

    func showMicrophones(_ boxes: [[String: Double]], api: APIClient) {
        let ids = Set(boxes.compactMap { $0["id"].flatMap { Int(exactly: $0) } })
        for id in microphones.keys where !ids.contains(id) {
            microphones.removeValue(forKey: id)?.removeFromSuperview()
            if dictation?.field == id { cancelDictation() }
        }
        for box in boxes {
            guard let number = box["id"], let id = Int(exactly: number),
                  let x = box["x"], let y = box["y"], let height = box["height"],
                  x.isFinite, y.isFinite, height.isFinite, height > 0 else { continue }
            let button = microphones[id] ?? UIButton(type: .system)
            if microphones[id] == nil {
                microphones[id] = button
                addSubview(button)
                button.addAction(UIAction { [weak self] _ in self?.press(id, api: api) }, for: .touchUpInside)
            }
            button.frame = CGRect(x: x - 22, y: y - height / 2, width: 44, height: min(44, height))
        }
        drawVoice()
    }

    private func press(_ id: Int, api: APIClient) {
        if let dictation {
            if dictation.field == id { dictation.advance() }
            return
        }
        let note = PageDictation(field: id, api: api)
        dictation = note
        note.changed = { [weak self, weak note] words in
            guard let self, let note, self.dictation === note else { return }
            if let words {
                self.dictation = nil
                self.returnWords?(id, words)
            }
            self.drawVoice()
        }
        note.advance()
        drawVoice()
    }

    func cancelDictation() {
        let note = dictation
        dictation = nil
        note?.cancel()
        drawVoice()
    }

    private func drawVoice() {
        discard.removeFromSuperview()
        for (id, button) in microphones {
            let active = dictation?.field == id
            button.isEnabled = dictation == nil || active
            button.tintColor = .secondaryLabel
            button.setImage(UIImage(systemName: "mic"), for: .normal)
            button.accessibilityLabel = "Dictate"
            guard active, let note = dictation else { continue }
            discard.frame = button.frame.offsetBy(dx: -44, dy: 0)
            discard.setImage(UIImage(systemName: "xmark"), for: .normal)
            discard.accessibilityLabel = "Cancel dictation"
            addSubview(discard)
            let recording = note.voice.phase == .recording
            let failed = note.voice.phase == .failed || note.voice.error != nil
            button.tintColor = recording ? .systemRed : .label
            button.setImage(UIImage(systemName: recording ? "stop.fill" : failed ? "arrow.clockwise" : "ellipsis"), for: .normal)
            button.accessibilityLabel = recording ? "Stop and transcribe" : failed ? "Retry dictation" : "Transcribing"
            button.isEnabled = recording || failed
        }
    }

    @objc private func discardVoice() { cancelDictation() }

    private var field: CGRect?
    private var innerScroll: NSKeyValueObservation?

    override init(frame: CGRect, configuration: WKWebViewConfiguration) {
        super.init(frame: frame, configuration: configuration)
        discard.addTarget(self, action: #selector(discardVoice), for: .touchUpInside)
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

/// Give each recording its own composer draft. The outbox can complete it after stop returns.
@MainActor private final class PageDictation: DraftTextPage {
    let field: Int
    let api: APIClient
    let voice = VoiceRecorder()
    let textDraft: LocalStore.FilesDraft
    var changed: ((String?) -> Void)?
    private let visibility = UUID()

    init(field: Int, api: APIClient) {
        self.field = field
        self.api = api
        textDraft = .init(server: LocalStore.server(api.baseURL), id: "page-voice-\(UUID())")
        LocalStore.shared.openDraftPage(self)
        voice.shown(by: visibility)
    }

    func advance() {
        Task {
            guard changed != nil else { return }
            switch voice.phase {
            case .idle: await voice.start(api: api, draftID: textDraft.id)
            case .recording: await voice.stop(api: api)
            case .failed: await voice.transcribe(api: api)
            case .saved: break
            }
            changed?(nil)
        }
    }

    func cancel() {
        changed = nil
        voice.cancel()
        voice.hidden(by: visibility)
    }

    func showDraft(_ text: String) {
        changed?(text)
        try? LocalStore.shared.remove(server: LocalStore.server(api.baseURL), kind: "draft", id: textDraft.id)
    }

    func refreshPendingVoice() {
        guard voice.phase == .saved, let server = textDraft.server else { return }
        let items = Outbox.shared.entries(server, draftID: textDraft.id)
        if items.contains(where: { $0.state == .failed }) {
            voice.restore(api: api, draftID: textDraft.id, savedWork: items)
            changed?(nil)
        }
    }
}
