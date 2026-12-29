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
        context.coordinator.update(source)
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
        private var source: String?
        /// Older texts of this editor. A page can still give one back while the person types on.
        private var echoes: [String] = []
        /// The system reports a change when a new text ends an input method. The page must not get that one.
        private var isLoading = false
        private var document = FormattedTextDocument("")
        private weak var view: FormattedTextView?

        init(_ editor: FormattedTextEditor) { self.editor = editor }

        func attach(_ view: FormattedTextView) {
            self.view = view
            view.steps.go = { [weak self] in self?.go(back: $0) }
            view.bold.primaryAction = UIAction(title: "Bold", image: .init(systemName: "bold")) { [weak self] _ in self?.toggleBold() }
            view.list.primaryAction = UIAction(title: "List", image: .init(systemName: "list.bullet")) { [weak self] _ in self?.toggleList() }
            view.registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { [weak self] (_: FormattedTextView, _: UITraitCollection) in self?.styleAll() }
        }

        func update(_ source: String) {
            if source == self.source { echoes = [] } else if !echoes.contains(source) { load(source) }
        }

        private func load(_ source: String) {
            guard let view else { return }
            isLoading = true
            defer { isLoading = false }
            view.unmarkText()
            self.source = source
            echoes = []
            isComposing = false
            document = .init(source)
            view.steps.past = []; view.steps.future = []; run = nil
            view.textStorage.setAttributedString(document.shown())
            view.selectedRange = .init(location: 0, length: 0)
            styleAll()
            now = step()
        }

        // MARK: Typing

        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            switch document.willChange(range, to: text, in: view.textStorage) {
            case .allow: return true
            case .refuse: return false
            case .leaveList: toggleList(); return false
            case .replace(let other):
                view.selectedRange = range
                _ = document.willChange(range, to: other, in: view.textStorage)
                view.insertText(other)
                return false
            }
        }

        func textViewDidChange(_ view: UITextView) {
            guard !isLoading else { return }
            // Text from an input method, such as Japanese, is not final before it is unmarked.
            guard view.markedTextRange == nil else { isComposing = true; return }
            let caret = NSRange(location: view.selectedRange.location, length: 0)
            let edit = Edit(from: now.text.string, to: view.textStorage.string, caret: caret.location)
            if isComposing {
                isComposing = false
                // Its letters came bare, and the row around them can be gone. The text before it has the form.
                if document.willChange(edit.range, to: edit.new, in: now.text) == .refuse { show(now); return }
            }
            style(document.didChange(view.textStorage) + document.paragraphs(in: caret, of: view.textStorage))
            keep(edit)
            changed()
        }

        func textViewDidChangeSelection(_ view: UITextView) {
            guard view.markedTextRange == nil else { return }
            if view.textStorage.string == now.text.string { now.selection = view.selectedRange }
            document.selectionChanged()
            showState()
        }

        func textViewDidBeginEditing(_ view: UITextView) { showState(); editor.onEditing(true) }
        func textViewDidEndEditing(_ view: UITextView) { editor.onEditing(false) }

        private func changed() {
            guard let view else { return }
            let next = document.source(of: view.textStorage)
            if next != source { echoes += [source].compactMap { $0 }; source = next; editor.source = next }
            showState()
        }

        // MARK: Undo

        private var now = FormattedTextSteps.Step(text: .init(), last: nil, selection: .init())
        private var isComposing = false
        /// Letters that follow each other are one step, and so is a held delete key. This is the place where the next one must be.
        private enum Run: Equatable { case typing(Int), deleting(Int) }
        private var run: Run?

        /// What one change put in place of what. The caret stands after the new letters.
        private struct Edit {
            let range: NSRange, new: String
            init(from old: String, to next: String, caret: Int) {
                let old = old as NSString, next = next as NSString
                var after = 0, before = 0
                while after < min(next.length - caret, old.length), old.character(at: old.length - 1 - after) == next.character(at: next.length - 1 - after) { after += 1 }
                while before < min(caret, old.length - after, next.length - after), old.character(at: before) == next.character(at: before) { before += 1 }
                range = .init(location: before, length: old.length - after - before)
                new = next.substring(with: .init(location: before, length: next.length - after - before))
            }
        }

        private func step() -> FormattedTextSteps.Step {
            .init(text: .init(attributedString: view?.textStorage ?? .init()), last: document.lastBlock, selection: view?.selectedRange ?? .init())
        }

        /// Keeps the text before a change. No `edit` means a change of form.
        private func keep(_ edit: Edit?) {
            guard let steps = view?.steps else { return }
            let old = now
            now = step()
            var next: Run?, follows = false
            if let edit {
                guard edit.range.length > 0 || !edit.new.isEmpty else { return }
                if edit.range.length == 0, edit.new.count == 1, edit.new != "\n" {
                    next = .typing(now.selection.location)
                    follows = run == .typing(edit.range.location)
                } else if edit.new.isEmpty, old.selection.length == 0 {
                    next = .deleting(edit.range.location)
                    follows = run == .deleting(NSMaxRange(edit.range))
                }
            }
            run = next
            if !follows { steps.past = steps.past.suffix(99) + [old] }
            steps.future = []
        }

        private func go(back: Bool) {
            guard let view else { return }
            view.unmarkText()
            if isComposing { textViewDidChange(view) }
            guard let step = back ? view.steps.past.popLast() : view.steps.future.popLast() else { return }
            if back { view.steps.future.append(now) } else { view.steps.past.append(now) }
            show(step)
        }

        private func show(_ step: FormattedTextSteps.Step) {
            guard let view else { return }
            view.inputDelegate?.textWillChange(view)
            view.textStorage.setAttributedString(step.text)
            document.lastBlock = step.last
            view.selectedRange = step.selection
            view.inputDelegate?.textDidChange(view)
            now = step
            run = nil
            styleAll()
            changed()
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

        /// Changes the form of paragraphs and not their letters.
        private func change(_ body: (NSRange, NSTextStorage) -> Void) {
            guard let view else { return }
            let selection = view.selectedRange, pieces = document.paragraphs(in: selection, of: view.textStorage)
            body(selection, view.textStorage)
            style(pieces)
            keep(nil)
            changed()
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
                    if (marks as? FormattedMarks)?.link == nil {
                        text.removeAttribute(.underlineStyle, range: piece)
                        text.removeAttribute(.underlineColor, range: piece)
                    }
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

/// The system's Undo keeps places in the text. After an input method wrote over a selection, or
/// after the app changed the text, a place can be outside the text and the app stops. So these
/// steps hold whole texts, with their forms. A key or a gesture asks the text view for its undo
/// manager, so it gets these and not the steps that the system still keeps.
final class FormattedTextSteps: UndoManager {
    struct Step { let text: NSAttributedString, last: FormattedBlock?; var selection: NSRange }
    var past: [Step] = [], future: [Step] = []
    var go: (_ back: Bool) -> Void = { _ in }
    override var canUndo: Bool { !past.isEmpty }
    override var canRedo: Bool { !future.isEmpty }
    override func undo() { go(true) }
    override func undoNestedGroup() { go(true) }
    override func redo() { go(false) }
}

/// The text view with its own list markers. The system's list style is not used: with it,
/// UIKit adds a space to the text at each Return in a row, and leaves it after a delete.
final class FormattedTextView: UITextView {
    struct Row: Equatable { let location: Int, sign: String }
    var rows: [Row] = [] { didSet { if rows != oldValue { setNeedsLayout() } } }
    let placeholder = UILabel()
    let bold = UIBarButtonItem(), list = UIBarButtonItem()
    private var markers: [UILabel] = []
    let steps = FormattedTextSteps()
    override var undoManager: UndoManager? { steps }

    init() {
        super.init(frame: .zero, textContainer: nil)
        textContainer.lineFragmentPadding = 0
        backgroundColor = .clear
        isScrollEnabled = false
        // A person types "--flag" and quotes for a command. They stay as typed.
        smartDashesType = .no
        smartQuotesType = .no
        textContainerInset = .init(top: 14, left: RegularStaffTheme.Space.lg, bottom: 14, right: RegularStaffTheme.Space.lg)
        tintColor = UIColor(RegularStaffTheme.accent)
        setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        placeholder.numberOfLines = 0
        placeholder.textColor = UIColor(RegularStaffTheme.faint)
        placeholder.isAccessibilityElement = false
        addSubview(placeholder)
        let bar = UIToolbar(frame: .init(x: 0, y: 0, width: 320, height: 46))
        bar.items = [bold, list, .flexibleSpace(), .init(systemItem: .done, primaryAction: .init { [weak self] _ in self?.resignFirstResponder() })]
        bar.tintColor = UIColor(RegularStaffTheme.text)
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
            marker.textColor = UIColor(RegularStaffTheme.faint)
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
            .foregroundColor: UIColor(marks.bold || block?.kind == .heading ? RegularStaffTheme.text : RegularStaffTheme.muted),
        ]
        if marks.link != nil { out.merge(TextLink.attributes) { _, link in link } }
        if marks.strike { out[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
        return out
    }
}
