import SwiftUI
import UIKit

/// The text view owns the note. A letter lays out only the changed paragraph, and SwiftUI hears
/// of the note only through `heightChanged` and `ShareModel.hasNote`.
final class ShareNoteTextView: UITextView {
    static let noteFont = UIFont.systemFont(ofSize: 15)
    static let oneLine = ceil(noteFont.lineHeight)
    static let mostHeight = ceil(noteFont.lineHeight * 5)

    var heightChanged: ((CGFloat) -> Void)?
    private(set) var noteHeight = ShareNoteTextView.oneLine
    private var measuredWidth: CGFloat = 0
    private var fits = true
    private let placeholder = UILabel()

    convenience init(placeholder text: String, color: UIColor) {
        self.init(frame: .zero, textContainer: nil)
        font = Self.noteFont
        backgroundColor = .clear
        textContainerInset = .zero
        textContainer.lineFragmentPadding = 0
        accessibilityLabel = text
        placeholder.text = text
        placeholder.font = Self.noteFont
        placeholder.textColor = color
        placeholder.isAccessibilityElement = false
        addSubview(placeholder)
    }

    /// Reads lines only until the box is full, so a long note costs the same as a short one.
    func measure() {
        placeholder.isHidden = hasText
        measuredWidth = textContainer.size.width
        guard measuredWidth > 0, let layout = textLayoutManager else { return }
        var bottom: CGFloat = 0
        layout.enumerateTextLayoutFragments(from: layout.documentRange.location, options: [.ensuresLayout, .ensuresExtraLineFragment]) {
            bottom = $0.layoutFragmentFrame.maxY
            return bottom <= Self.mostHeight
        }
        let filled = fits && bottom > Self.mostHeight
        fits = bottom <= Self.mostHeight
        // The scroll of UIKit to this line came while the text still fitted, and was undone.
        if filled { scrollRangeToVisible(selectedRange) }
        let height = min(Self.mostHeight, max(Self.oneLine, ceil(bottom)))
        guard height != noteHeight else { return }
        noteHeight = height
        heightChanged?(height)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        placeholder.frame = CGRect(x: 0, y: 0, width: bounds.width, height: Self.oneLine)
        if textContainer.size.width != measuredWidth { measure() }
        // UIKit scrolls to a new line before the box grows for it.
        if fits, contentOffset.y != 0 { contentOffset.y = 0 }
    }
}

/// Send ends the edit through this, so that UIKit gives the last correction to the note first.
@MainActor final class ShareNoteFocus {
    fileprivate weak var view: UIView?
    func end() { view?.resignFirstResponder() }
}

struct ShareNoteEditor: UIViewRepresentable {
    let model: ShareModel
    let focus: ShareNoteFocus
    let busy: Bool
    @Binding var height: CGFloat
    @Binding var focused: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> ShareNoteTextView {
        let view = ShareNoteTextView(placeholder: "Add a note…", color: UIColor(PanelsTheme.Web.tertiary))
        view.textColor = UIColor(PanelsTheme.Web.strong)
        view.tintColor = UIColor(PanelsTheme.Web.accent)
        view.text = model.message
        view.delegate = context.coordinator
        view.heightChanged = { [coordinator = context.coordinator] in coordinator.editor.height = $0 }
        focus.view = view
        return view
    }

    func updateUIView(_ view: ShareNoteTextView, context: Context) {
        context.coordinator.editor = self
        if view.isEditable == busy { view.isEditable = !busy; view.isSelectable = !busy }
    }

    /// The frame outside sets the size, so SwiftUI never measures the note.
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: ShareNoteTextView, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 0, height: uiView.noteHeight)
    }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        var editor: ShareNoteEditor
        init(_ editor: ShareNoteEditor) { self.editor = editor }

        func textViewDidChange(_ view: UITextView) {
            editor.model.message = view.text
            (view as? ShareNoteTextView)?.measure()
        }
        func textViewDidBeginEditing(_ view: UITextView) { editor.focused = true }
        func textViewDidEndEditing(_ view: UITextView) { editor.focused = false }
    }
}
