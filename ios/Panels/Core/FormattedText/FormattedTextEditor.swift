import SwiftUI
import UIKit

/// Edits Markdown as formatted text, for the guidance of a stage and the text of a skill.
/// The page owns the field around it. `source` changes only when the shown text changes.
struct FormattedTextEditor: UIViewRepresentable {
    @Binding var source: String
    let label: String
    var placeholder = ""
    /// True when the keyboard arrives and false when it leaves, which is when a page saves.
    var onEditing: (Bool) -> Void = { _ in }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> FormattedTextView {
        let view = FormattedTextView()
        view.delegate = context.coordinator
        context.coordinator.attach(view)
        return view
    }

    func updateUIView(_ view: FormattedTextView, context: Context) {
        context.coordinator.editor = self
        view.accessibilityLabel = label
        view.placeholder.text = placeholder
        if context.coordinator.source != source { context.coordinator.load(source) }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: FormattedTextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, width.isFinite else { return nil }
        return .init(width: width, height: ceil(uiView.sizeThatFits(.init(width: width, height: .greatestFiniteMagnitude)).height))
    }

    static func dismantleUIView(_ view: FormattedTextView, coordinator: Coordinator) {
        view.resignFirstResponder()
        view.delegate = nil
    }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        var editor: FormattedTextEditor
        private(set) var source: String?
        private var document = FormattedTextDocument("")
        private weak var view: FormattedTextView?

        init(_ editor: FormattedTextEditor) { self.editor = editor }

        func attach(_ view: FormattedTextView) {
            self.view = view
            view.bold.primaryAction = UIAction(title: "Bold", image: .init(systemName: "bold")) { [weak self] _ in self?.toggleBold() }
            view.list.primaryAction = UIAction(title: "List", image: .init(systemName: "list.bullet")) { [weak self] _ in self?.toggleList() }
            view.registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { [weak self] (_: FormattedTextView, _: UITraitCollection) in self?.styleAll() }
        }

        func load(_ source: String) {
            guard let view else { return }
            self.source = source
            document = .init(source)
            view.unmarkText()
            view.textStorage.setAttributedString(document.shown())
            view.undoManager?.removeAllActions()
            replaced = []
            view.selectedRange = .init(location: 0, length: 0)
            styleAll()
        }

        // MARK: Typing

        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            switch document.willChange(range, to: text, in: view.textStorage) {
            case .allow:
                dropUndone()
                let pieces = document.paragraphs(in: range, of: view.textStorage)
                guard pieces.count > 1, range.length > 0 else { return true }
                if text.isEmpty { join(range, pieces); return false }
                let whole = pieces.reduce(pieces[0]) { NSUnionRange($0, $1) }
                replaced = replaced.suffix(20) + [.init(range: whole, old: view.textStorage.attributedSubstring(from: whole), last: document.lastBlock)]
                return true
            case .refuse: return false
            case .leaveList: toggleList(); return false
            case .replace(let other):
                view.selectedRange = range
                view.insertText(other)
                return false
            }
        }

        func textViewDidChange(_ view: UITextView) {
            // Text from an input method, such as Japanese, is not final before it is unmarked.
            guard view.markedTextRange == nil else { return }
            let caret = NSRange(location: view.selectedRange.location, length: 0)
            if restoreForms(view.textStorage) { styleAll() }
            style(document.didChange(view.textStorage) + document.paragraphs(in: caret, of: view.textStorage))
            changed()
        }

        func textViewDidChangeSelection(_ view: UITextView) {
            guard view.markedTextRange == nil else { return }
            document.selectionChanged()
            showState()
        }

        func textViewDidBeginEditing(_ view: UITextView) { showState(); editor.onEditing(true) }
        func textViewDidEndEditing(_ view: UITextView) { editor.onEditing(false) }

        private func changed() {
            guard let view else { return }
            let next = document.source(of: view.textStorage)
            if next != source { source = next; editor.source = next }
            showState()
        }

        // MARK: Undo of paragraphs that became one

        /// The system's undo gives the letters back in the form of the first paragraph. A delete
        /// has its own step, because the system puts a held delete key into one.
        private func join(_ range: NSRange, _ pieces: [NSRange]) {
            guard let view else { return }
            let whole = pieces.reduce(pieces[0]) { NSUnionRange($0, $1) }
            view.inputDelegate?.textWillChange(view)
            let old = view.textStorage.string as NSString
            dropUndone()
            keep(whole, view.selectedRange, left: (old.substring(with: whole) as NSString).replacingCharacters(in: .init(location: range.location - whole.location, length: range.length), with: ""))
            view.textStorage.replaceCharacters(in: range, with: "")
            let touched = document.didChange(view.textStorage)
            view.selectedRange = .init(location: range.location, length: 0)
            view.inputDelegate?.textDidChange(view)
            style(touched + document.paragraphs(in: view.selectedRange, of: view.textStorage))
            changed()
        }

        /// Text over several paragraphs goes through the system, because an input method can start
        /// there. When its undo has put the same letters back, each paragraph gets its form again.
        private var replaced: [Replaced] = []
        private struct Replaced {
            let range: NSRange, old: NSAttributedString, last: FormattedBlock?
            /// Undo put it back, so it works again only after Redo.
            var isUndone = false
            /// The old letters are in the text now.
            var isHere = false
            @MainActor func fits(_ text: NSTextStorage) -> Bool {
                NSMaxRange(range) <= text.length && (text.string as NSString).substring(with: range) == old.string
            }
        }

        /// A new edit ends Redo.
        private func dropUndone() {
            guard let undo = view?.undoManager, !undo.isUndoing, !undo.isRedoing else { return }
            replaced.removeAll(where: \.isUndone)
        }

        private func restoreForms(_ text: NSTextStorage) -> Bool {
            let undo = view?.undoManager
            defer { for at in replaced.indices { replaced[at].isHere = replaced[at].fits(text) } }
            if undo?.isRedoing == true, let at = replaced.firstIndex(where: \.isUndone), replaced[at].isHere, !replaced[at].fits(text) { replaced[at].isUndone = false }
            guard undo?.isUndoing == true, let at = replaced.lastIndex(where: { !$0.isUndone && $0.fits(text) }) else { return false }
            replaced[at].isUndone = true
            let item = replaced[at]
            text.enumerateAttributes(in: item.range) { _, range, _ in text.setAttributes([:], range: range) }
            item.old.enumerateAttributes(in: .init(location: 0, length: item.old.length)) { attributes, range, _ in
                text.setAttributes(attributes, range: .init(location: item.range.location + range.location, length: range.length))
            }
            document.lastBlock = item.last
            return true
        }

        // MARK: Bold and List

        private func toggleBold() {
            guard let view else { return }
            if view.selectedRange.length == 0 {
                document.toggleBold(view.selectedRange, in: view.textStorage)
                showState()
            } else { change { document.toggleBold($0, in: $1) } }
        }

        private func toggleList() { change { document.toggleList($0, in: $1) } }

        /// Changes the form of paragraphs and not their letters, with its own step of undo.
        private func change(_ body: (NSRange, NSTextStorage) -> Void) {
            guard let view else { return }
            let selection = view.selectedRange, pieces = document.paragraphs(in: selection, of: view.textStorage)
            let whole = pieces.reduce(pieces[0]) { NSUnionRange($0, $1) }
            dropUndone()
            keep(whole, selection)
            body(selection, view.textStorage)
            style(pieces)
            changed()
        }

        /// `left` are the letters of the range after the change, if the change is not only one of form.
        private func keep(_ range: NSRange, _ selection: NSRange, left: String? = nil) {
            guard let view else { return }
            let old = view.textStorage.attributedSubstring(from: range), last = document.lastBlock
            view.undoManager?.registerUndo(withTarget: self) { target in
                MainActor.assumeIsolated {
                    guard let view = target.view else { return }
                    let left = left ?? old.string, changed = NSRange(location: range.location, length: (left as NSString).length)
                    // The system can put later letters into its step from before this one.
                    guard NSMaxRange(changed) <= view.textStorage.length,
                          (view.textStorage.string as NSString).substring(with: changed) == left else { return }
                    target.keep(changed, view.selectedRange, left: old.string) // Redo.
                    view.textStorage.replaceCharacters(in: changed, with: old)
                    target.document.lastBlock = last
                    view.selectedRange = selection
                    target.styleAll()
                    target.changed()
                }
            }
        }

        // MARK: Look

        private func styleAll() {
            guard let view else { return }
            style(document.paragraphs(in: .init(location: 0, length: view.textStorage.length), of: view.textStorage))
            showState()
        }

        private func style(_ ranges: [NSRange]) {
            guard let view, !ranges.isEmpty else { return }
            let text = view.textStorage
            text.beginEditing()
            // The space under a row depends on the next paragraph, so the one before joins in.
            let before = ranges.filter { $0.location > 0 }.map { document.paragraphs(in: .init(location: $0.location - 1, length: 0), of: text)[0] }
            for range in before + ranges where NSMaxRange(range) <= text.length {
                let block = document.block(of: range, in: text)
                let next = document.paragraphs(in: .init(location: NSMaxRange(range), length: 0), of: text)[0]
                let isTight = block?.isRow == true && document.block(of: next, in: text)?.isRow == true
                text.enumerateAttribute(.formattedMarks, in: range) { marks, piece, _ in
                    text.addAttributes(FormattedTextLook.attributes(marks as? FormattedMarks ?? .init(), block, isTight: isTight), range: piece)
                    if (marks as? FormattedMarks)?.link == nil { text.removeAttribute(.underlineStyle, range: piece) }
                    if (marks as? FormattedMarks)?.strike != true { text.removeAttribute(.strikethroughStyle, range: piece) }
                }
            }
            text.endEditing()
        }

        /// The bar, the caret, the markers and the placeholder follow the text.
        private func showState() {
            guard let view else { return }
            let text = view.textStorage, at = view.selectedRange
            view.bold.isSelected = document.isBold(at, in: text)
            view.list.isSelected = document.isList(at, in: text)
            var marks = FormattedMarks()
            marks.bold = view.bold.isSelected
            let here = document.paragraphs(in: .init(location: at.location, length: 0), of: text)[0]
            view.typingAttributes = FormattedTextLook.attributes(marks, document.block(of: here, in: text))
            view.placeholder.isHidden = text.length > 0 || document.lastBlock?.isRow == true
            var counts: [Int: Int] = [:]
            view.rows = document.paragraphs(in: .init(location: 0, length: text.length), of: text).compactMap { range in
                guard let block = document.block(of: range, in: text), block.isRow else { counts = [:]; return nil }
                counts = counts.filter { $0.key <= block.depth }
                let number = counts[block.depth].map { $0 + 1 } ?? Int(block.prefix.filter(\.isNumber)) ?? 1
                counts[block.depth] = number
                let sign = block.prefix.contains("[") ? (block.prefix.lowercased().contains("[x]") ? "☑" : "☐") : block.kind == .number ? "\(number)." : "•"
                return .init(location: range.location, sign: sign)
            }
        }
    }
}

/// The text view with its own list markers. The system's list style is not used: with it,
/// UIKit adds a space to the text at each Return in a row, and leaves it after a delete.
final class FormattedTextView: UITextView {
    struct Row: Equatable { let location: Int, sign: String }
    var rows: [Row] = [] { didSet { if rows != oldValue { setNeedsLayout() } } }
    let placeholder = UILabel()
    let bold = UIBarButtonItem(), list = UIBarButtonItem()
    private var markers: [UILabel] = []

    init() {
        super.init(frame: .zero, textContainer: nil)
        textContainer.lineFragmentPadding = 0
        backgroundColor = .clear
        isScrollEnabled = false
        // A person types "--flag" and quotes for a command. They stay as typed.
        smartDashesType = .no
        smartQuotesType = .no
        textContainerInset = .init(top: 14, left: PanelsTheme.Space.lg, bottom: 14, right: PanelsTheme.Space.lg)
        tintColor = UIColor(PanelsTheme.accent)
        setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        placeholder.numberOfLines = 0
        placeholder.textColor = UIColor(PanelsTheme.faint)
        placeholder.isAccessibilityElement = false
        addSubview(placeholder)
        let bar = UIToolbar(frame: .init(x: 0, y: 0, width: 320, height: 46))
        bar.items = [bold, list, .flexibleSpace(), .init(systemItem: .done, primaryAction: .init { [weak self] _ in self?.resignFirstResponder() })]
        bar.tintColor = UIColor(PanelsTheme.text)
        bar.sizeToFit()
        inputAccessoryView = bar
        textDragInteraction?.isEnabled = false
    }
    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    /// Plain words go to the clipboard. The marks of this editor mean nothing outside it.
    override func copy(_ sender: Any?) {
        let words = (text as NSString).substring(with: selectedRange).replacingOccurrences(of: FormattedTextSource.lineBreak, with: "\n")
        if !words.isEmpty { UIPasteboard.general.string = words }
    }

    override func cut(_ sender: Any?) {
        copy(sender)
        // Through the delegate, so a table stays as it is.
        if selectedRange.length > 0, delegate?.textView?(self, shouldChangeTextIn: selectedRange, replacementText: "") != false { deleteBackward() }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let inset = textContainerInset, width = bounds.width - inset.left - inset.right
        placeholder.font = FormattedTextLook.font(.init(), nil)
        placeholder.frame = .init(origin: .init(x: inset.left, y: inset.top), size: placeholder.sizeThatFits(.init(width: width, height: .greatestFiniteMagnitude)))
        while markers.count < rows.count {
            let marker = UILabel()
            marker.textColor = UIColor(PanelsTheme.faint)
            marker.textAlignment = .right
            marker.isAccessibilityElement = false
            addSubview(marker); markers.append(marker)
        }
        for (index, marker) in markers.enumerated() {
            guard index < rows.count, let place = position(from: beginningOfDocument, offset: rows[index].location) else { marker.isHidden = true; continue }
            let caret = caretRect(for: place), size = CGFloat(44)
            marker.isHidden = !caret.minY.isFinite
            marker.text = rows[index].sign
            marker.font = FormattedTextLook.font(.init(), nil)
            if !marker.isHidden { marker.frame = .init(x: caret.minX - FormattedTextLook.markerGap - size, y: caret.minY, width: size, height: caret.height) }
        }
    }
}

@MainActor private enum FormattedTextLook {
    static var markerGap: CGFloat { scaled(8) }
    private static func scaled(_ value: CGFloat) -> CGFloat { UIFontMetrics(forTextStyle: .body).scaledValue(for: value) }

    static func font(_ marks: FormattedMarks, _ block: FormattedBlock?) -> UIFont {
        let weight: UIFont.Weight = marks.bold || block?.kind == .heading ? .medium : .regular
        let font = marks.code || block?.kind == .code || block?.kind == .fixed
            ? UIFont.monospacedSystemFont(ofSize: scaled(14.5), weight: weight) : .systemFont(ofSize: scaled(16), weight: weight)
        guard marks.italic, let slanted = font.fontDescriptor.withSymbolicTraits(font.fontDescriptor.symbolicTraits.union(.traitItalic)) else { return font }
        return UIFont(descriptor: slanted, size: font.pointSize)
    }

    static func attributes(_ marks: FormattedMarks, _ block: FormattedBlock?, isTight: Bool = false) -> [NSAttributedString.Key: Any] {
        let font = font(marks, block), space = NSMutableParagraphStyle()
        space.lineSpacing = max(0, scaled(24) - UIFont.systemFont(ofSize: scaled(16)).lineHeight)
        space.paragraphSpacing = scaled(isTight ? 5 : 10)
        let steps = (block?.depth ?? 0) + (block?.isRow == true || block?.kind == .quote ? 1 : 0)
        space.headIndent = scaled(19) * CGFloat(steps)
        space.firstLineHeadIndent = space.headIndent
        var out: [NSAttributedString.Key: Any] = [
            .font: font, .paragraphStyle: space,
            .foregroundColor: UIColor(marks.bold || block?.kind == .heading ? PanelsTheme.text : PanelsTheme.muted),
        ]
        if marks.link != nil { out[.underlineStyle] = NSUnderlineStyle.single.rawValue }
        if marks.strike { out[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
        return out
    }
}
