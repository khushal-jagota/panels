import SwiftUI
import UIKit
import WebKit
import ObjectiveC

extension EnvironmentValues {
    @Entry var selectionMenuAction: UIAction?
    @Entry var wholeMessageCopy: (() -> Void)? = nil
}

extension DynamicTypeSize {
    /// `UIFont.preferredFont(forTextStyle:)` alone does not make a view draw again when the text size changes.
    func uiFont(_ style: UIFont.TextStyle) -> UIFont {
        .preferredFont(forTextStyle: style, compatibleWith: UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(self)))
    }
}

/// The builder hands the main thread an immutable copy; TextKit's layout manager, storage and
/// mutable attributes never leave the measurement task.
struct PreparedSelectableText: @unchecked Sendable {
    let text: NSAttributedString
    let size: CGSize

    init(line: AttributedString, font: UIFont, color: UIColor) {
        let value = RegularStaffSelectableText.nativeText(line, font: font, color: color)
        self.init(value, width: ceil(value.size().width) + 1)
    }

    init(_ value: NSAttributedString, width: CGFloat) {
        text = NSAttributedString(attributedString: value)
        let storage = NSTextStorage(attributedString: text)
        let manager = NSLayoutManager()
        let container = NSTextContainer(size: .init(width: width, height: .greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        manager.addTextContainer(container)
        storage.addLayoutManager(manager)
        manager.ensureLayout(for: container)
        let bounds = manager.usedRect(for: container)
        size = CGSize(width: min(width, ceil(bounds.width)), height: ceil(bounds.height))
    }
}

struct RegularStaffSelectableText: UIViewRepresentable {
    let text: AttributedString
    private var prepared: PreparedSelectableText?
    var font: UIFont
    var color: UIColor
    var lineSpacing: CGFloat
    var lineLimit: Int?
    var tracking: CGFloat
    var onSelectionChanged: (Bool) -> Void
    @Environment(\.wholeMessageCopy) private var wholeMessageCopy
    @Environment(\.openURL) private var openURL
    @Environment(\.multilineTextAlignment) private var multilineTextAlignment
    @Environment(\.layoutDirection) private var layoutDirection
    @Environment(\.selectionMenuAction) private var menuAction
    @Environment(\.regularStaffTextSelectionChanged) private var selectionChanged

    init(_ text: String, font: UIFont = .preferredFont(forTextStyle: .body), color: UIColor = .label,
         lineSpacing: CGFloat = 0, lineLimit: Int? = nil, tracking: CGFloat = 0,
         onSelectionChanged: @escaping (Bool) -> Void = { _ in }) {
        self.init(AttributedString(text), font: font, color: color, lineSpacing: lineSpacing,
                  lineLimit: lineLimit, tracking: tracking, onSelectionChanged: onSelectionChanged)
    }

    init(_ text: AttributedString, font: UIFont = .preferredFont(forTextStyle: .body), color: UIColor = .label,
         lineSpacing: CGFloat = 0, lineLimit: Int? = nil, tracking: CGFloat = 0,
         onSelectionChanged: @escaping (Bool) -> Void = { _ in }) {
        self.text = text; self.font = font; self.color = color; self.lineSpacing = lineSpacing
        self.lineLimit = lineLimit; self.tracking = tracking; self.onSelectionChanged = onSelectionChanged
    }

    init(prepared: PreparedSelectableText, onSelectionChanged: @escaping (Bool) -> Void) {
        self.init("", onSelectionChanged: onSelectionChanged)
        self.prepared = prepared
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UITextView {
        let view = SelectionTextView()
        view.selectionEnded = { [weak coordinator = context.coordinator] in coordinator?.setSelection(false) }
        view.backgroundColor = .clear
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.delegate = context.coordinator
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        (view as? SelectionTextView)?.linksOnly = wholeMessageCopy != nil
        if let copy = wholeMessageCopy {
            view.isAccessibilityElement = true
            view.accessibilityCustomActions = [UIAccessibilityCustomAction(name: "Copy message") { _ in
                copy()
                return true
            }]
        } else {
            view.accessibilityCustomActions = nil
        }
        context.coordinator.onSelectionChanged = { active in
            onSelectionChanged(active)
            selectionChanged(active)
        }
        context.coordinator.menuAction = menuAction
        context.coordinator.openURL = { [openURL] url in openURL(url) }
        // UIKit adds its own attributes during selection, and reapplying the same prepared text
        // clears the native range and menu.
        if let prepared, context.coordinator.applied === prepared.text { return }
        context.coordinator.applied = prepared?.text
        // A reply that grows updates all its paragraphs, and iOS measures each one again.
        let look = prepared == nil ? Look(text: text, font: font, color: color, lineSpacing: lineSpacing, tracking: tracking,
                                          lineLimit: lineLimit, alignment: alignment) : nil
        if let look, look == context.coordinator.look { return }
        context.coordinator.look = look
        context.coordinator.sizes = [:]
        let value = prepared?.text ?? attributedText()
        if !view.attributedText.isEqual(to: value) {
            context.coordinator.updating = true
            view.attributedText = value
            context.coordinator.updating = false
            // Replacement can reset UIKit's selection range without a delegate notification, so
            // read the live range afterwards.
            Task { @MainActor [weak view, weak coordinator = context.coordinator] in
                guard let view, let coordinator else { return }
                coordinator.setSelection(view.isFirstResponder && view.selectedRange.length > 0)
            }
        }
        view.textContainer.maximumNumberOfLines = lineLimit ?? 0
        view.textContainer.lineBreakMode = lineLimit == nil ? .byWordWrapping : .byTruncatingTail
        view.linkTextAttributes = TextLink.attributes
        view.invalidateIntrinsicContentSize()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        if let prepared { return prepared.size }
        if let size = context.coordinator.sizes[proposal.width] { return size }
        // Unproposed (code that scrolls sideways): the whole line, rounded up, so it never breaks at a hyphen.
        let width = proposal.width ?? ceil(uiView.attributedText.size().width) + 1
        guard width.isFinite, width > 0 else { return .zero }
        let size = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let occupied = uiView.attributedText.boundingRect(
            with: CGSize(width: width, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
        let fitted = CGSize(width: min(width, ceil(occupied.width)), height: ceil(size.height))
        context.coordinator.sizes[proposal.width] = fitted
        return fitted
    }

    static func dismantleUIView(_ uiView: UITextView, coordinator: Coordinator) {
        uiView.delegate = nil
        uiView.resignFirstResponder()
        coordinator.setSelection(false)
    }

    /// Native navigation bars own UILabel geometry. Add only a transparent selection
    /// layer, so the bar keeps its own glyphs, title layout, and collapse behavior.
    @MainActor static func install(on label: UILabel, in navigationBar: UINavigationBar) {
        let overlay: LabelSelectionTextView
        if let existing = objc_getAssociatedObject(label, &labelSelectionAssociation) as? LabelSelectionTextView {
            overlay = existing
        } else {
            overlay = LabelSelectionTextView()
            overlay.label = label
            overlay.backgroundColor = .clear
            overlay.isEditable = false
            overlay.isSelectable = true
            overlay.isScrollEnabled = false
            overlay.textContainer.lineFragmentPadding = 0
            overlay.navigationBar = navigationBar
            navigationBar.addSubview(overlay)
            objc_setAssociatedObject(label, &labelSelectionAssociation, overlay, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        }
        overlay.navigationBar = navigationBar
        if overlay.superview !== navigationBar { navigationBar.addSubview(overlay) }
        navigationBar.bringSubviewToFront(overlay)
        let value = NSMutableAttributedString(attributedString:
            label.attributedText ?? NSAttributedString(string: label.text ?? ""))
        let range = NSRange(location: 0, length: value.length)
        let baseFont = label.font ?? UIFont.preferredFont(forTextStyle: .headline)
        value.enumerateAttribute(.font, in: range) { font, run, _ in
            if font == nil { value.addAttribute(.font, value: baseFont, range: run) }
        }
        value.addAttribute(.foregroundColor, value: UIColor.clear, range: range)
        if !overlay.attributedText.isEqual(to: value) { overlay.attributedText = value }
        overlay.textAlignment = label.textAlignment
        overlay.textContainer.maximumNumberOfLines = label.numberOfLines
        overlay.textContainer.lineBreakMode = label.lineBreakMode
        // UITextView exposes the title through its native value, without duplicate speech.
        overlay.accessibilityTraits = label.accessibilityTraits
        overlay.isAccessibilityElement = true
        label.isAccessibilityElement = false
        overlay.observeTitleScroll()
        overlay.synchronizeGeometry()
        overlay.setNeedsLayout()
    }

    /// UIKit can move its large-title label into the page's scroll view, so refresh the known
    /// label even when a new traversal cannot find it.
    @MainActor static func refreshTitleSelections(in navigationBar: UINavigationBar) {
        for case let overlay as LabelSelectionTextView in navigationBar.subviews {
            guard let label = overlay.label else {
                overlay.stopObservingTitleScroll()
                overlay.resignFirstResponder()
                overlay.removeFromSuperview()
                continue
            }
            install(on: label, in: navigationBar)
        }
    }

    @MainActor static func removeTitleSelections(from navigationBar: UINavigationBar) {
        for case let overlay as LabelSelectionTextView in navigationBar.subviews {
            overlay.stopObservingTitleScroll()
            overlay.resignFirstResponder()
            overlay.removeFromSuperview()
        }
    }

    fileprivate struct Look: Equatable {
        let text: AttributedString
        let font: UIFont
        let color: UIColor
        let lineSpacing: CGFloat
        let tracking: CGFloat
        let lineLimit: Int?
        let alignment: NSTextAlignment
    }

    private var alignment: NSTextAlignment {
        switch multilineTextAlignment {
        case .center: .center
        case .trailing: layoutDirection == .rightToLeft ? .left : .right
        case .leading: layoutDirection == .rightToLeft ? .right : .left
        }
    }

    private func attributedText() -> NSAttributedString {
        Self.nativeText(text, font: font, color: color, lineSpacing: lineSpacing, tracking: tracking, alignment: alignment)
    }

    nonisolated static func nativeText(_ text: AttributedString, font: UIFont, color: UIColor, lineSpacing: CGFloat = 0,
                           tracking: CGFloat = 0, alignment: NSTextAlignment = .natural) -> NSAttributedString {
        let result = NSMutableAttributedString(string: "")
        for run in text.runs {
            let part = AttributedString(text[run.range])
            let native = (try? NSAttributedString(part, including: \.uiKit)) ?? NSAttributedString(string: String(part.characters))
            let value = NSMutableAttributedString(attributedString: native)
            let range = NSRange(location: 0, length: value.length)
            let intent = run.inlinePresentationIntent ?? []
            var runFont = run.uiKit.font ?? font
            if run.uiKit.font == nil, intent.contains(.code) {
                runFont = .monospacedSystemFont(ofSize: font.pointSize, weight: .regular)
            }
            var traits = runFont.fontDescriptor.symbolicTraits
            if intent.contains(.stronglyEmphasized) { traits.insert(.traitBold) }
            if intent.contains(.emphasized) { traits.insert(.traitItalic) }
            if let descriptor = runFont.fontDescriptor.withSymbolicTraits(traits) {
                runFont = UIFont(descriptor: descriptor, size: runFont.pointSize)
            }
            value.addAttribute(.font, value: runFont, range: range)
            value.addAttribute(.foregroundColor, value: run.uiKit.foregroundColor ?? run.swiftUI.foregroundColor.map { UIColor($0) } ?? color, range: range)
            if let background = run.swiftUI.backgroundColor { value.addAttribute(.backgroundColor, value: UIColor(background), range: range) }
            if tracking != 0 { value.addAttribute(.kern, value: tracking, range: range) }
            let paragraph = NSMutableParagraphStyle()
            paragraph.lineSpacing = lineSpacing
            paragraph.alignment = alignment
            value.addAttribute(.paragraphStyle, value: paragraph, range: range)
            result.append(value)
        }
        return result
    }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        var onSelectionChanged: (Bool) -> Void = { _ in }
        var openURL: (URL) -> Void = { _ in }
        var menuAction: UIAction?
        var applied: NSAttributedString?
        fileprivate var look: Look?
        /// The measured size for each width that SwiftUI proposed, until the text changes.
        fileprivate var sizes: [CGFloat?: CGSize] = [:]
        var updating = false
        private var selected = false

        func setSelection(_ value: Bool) {
            guard value != selected else { return }
            selected = value
            onSelectionChanged(value)
        }
        func textView(_ textView: UITextView, editMenuForTextIn range: NSRange,
                      suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard let menuAction else { return nil }
            return UIMenu(children: [menuAction] + suggestedActions)
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard !updating else { return }
            setSelection(textView.selectedRange.length > 0)
        }
        func textViewDidEndEditing(_ textView: UITextView) { setSelection(false) }
        func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem,
                      defaultAction: UIAction) -> UIAction? {
            guard case .link(let url) = textItem.content else { return defaultAction }
            return linkAction(for: url, replacing: defaultAction)
        }

        func textView(_ textView: UITextView, menuConfigurationFor textItem: UITextItem,
                      defaultMenu: UIMenu) -> UITextItem.MenuConfiguration? {
            guard case .link(let url) = textItem.content else {
                return .init(preview: .default, menu: defaultMenu)
            }
            return .init(preview: .default, menu: linkMenu(for: url, replacing: defaultMenu))
        }

        func linkMenu(for url: URL, replacing defaultMenu: UIMenu) -> UIMenu {
            // UIKit supplies a separate Open Link action. Match its accessibility
            // identifier so the localized title, preview and other actions stay native.
            let children = defaultMenu.children.map { item -> UIMenuElement in
                if let group = item as? UIMenu { return linkMenu(for: url, replacing: group) }
                guard let action = item as? UIAction, action.accessibilityIdentifier == "dd-open-url" else { return item }
                return linkAction(for: url, replacing: action)
            }
            return defaultMenu.replacingChildren(children)
        }

        func linkAction(for url: URL, replacing action: UIAction) -> UIAction {
            // A lazy chat row can disappear before UIKit invokes the action.
            let link = UIAction(title: action.title, image: action.image) { [openURL] _ in openURL(url) }
            link.accessibilityIdentifier = action.accessibilityIdentifier
            return link
        }
    }
}

/// A read-only text view can retain its range after the native menu resigns; clear that range
/// with its responder.
@MainActor private class SelectionTextView: UITextView {
    var linksOnly = false
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        guard super.point(inside: point, with: event) else { return false }
        return !linksOnly || isOnLink(point)
    }

    /// Without this margin, a press on the edge of a link does not open it.
    private static let linkReach = CGSize(width: 8, height: 2)

    private func isOnLink(_ point: CGPoint) -> Bool {
        var found = false
        textStorage.enumerateAttribute(.link, in: NSRange(location: 0, length: textStorage.length)) { link, range, stop in
            guard link != nil, let start = position(from: beginningOfDocument, offset: range.location),
                  let end = position(from: start, offset: range.length), let letters = textRange(from: start, to: end) else { return }
            found = selectionRects(for: letters).contains {
                !$0.rect.isEmpty && $0.rect.insetBy(dx: -Self.linkReach.width, dy: -Self.linkReach.height).contains(point)
            }
            stop.pointee = ObjCBool(found)
        }
        return found
    }

    var selectionEnded: (() -> Void)?
    override func resignFirstResponder() -> Bool {
        let resigned = super.resignFirstResponder()
        if resigned {
            selectedRange = NSRange(location: 0, length: 0)
            selectionEnded?()
        }
        return resigned
    }
}

@MainActor private var labelSelectionAssociation: UInt8 = 0

@MainActor private final class LabelSelectionTextView: SelectionTextView {
    weak var label: UILabel?
    weak var navigationBar: UINavigationBar?
    private weak var observedScrollView: UIScrollView?
    private var scrollObservation: NSKeyValueObservation?

    func observeTitleScroll() {
        var ancestor = label?.superview
        while let view = ancestor, !(view is UIScrollView) { ancestor = view.superview }
        let scrollView = ancestor as? UIScrollView
        guard scrollView !== observedScrollView else { return }
        stopObservingTitleScroll()
        observedScrollView = scrollView
        scrollObservation = scrollView?.observe(\.contentOffset, options: [.new]) { [weak self] _, _ in
            // UIKit changes the large title during its scroll update, so read its final geometry
            // on the main actor after that update.
            Task { @MainActor [weak self] in self?.synchronizeGeometry() }
        }
    }

    func stopObservingTitleScroll() {
        scrollObservation?.invalidate()
        scrollObservation = nil
        observedScrollView = nil
    }

    func synchronizeGeometry() {
        observeTitleScroll()
        guard let label, let navigationBar, label.window != nil,
              label.window === navigationBar.window else {
            isHidden = true
            resignFirstResponder()
            return
        }
        var visible = true
        var effectiveAlpha: CGFloat = 1
        var ancestor: UIView? = label
        while let view = ancestor {
            visible = visible && !view.isHidden
            effectiveAlpha *= view.alpha
            ancestor = view.superview
        }
        let converted = label.convert(label.bounds, to: navigationBar)
        let hidden = !visible || effectiveAlpha <= 0.01 || !converted.intersects(navigationBar.bounds)
        if hidden && !isHidden { resignFirstResponder() }
        isHidden = hidden
        alpha = effectiveAlpha
        if frame != converted { frame = converted }
    }

    override func layoutSubviews() {
        synchronizeGeometry()
        if let label {
            let rect = label.textRect(forBounds: label.bounds, limitedToNumberOfLines: label.numberOfLines)
            let inset = UIEdgeInsets(top: max(0, rect.minY), left: 0,
                                    bottom: max(0, bounds.height - rect.maxY), right: 0)
            if textContainerInset != inset { textContainerInset = inset }
        }
        super.layoutSubviews()
    }
}

private struct RegularStaffTextSelectionKey: EnvironmentKey {
    static let defaultValue: @MainActor @Sendable (Bool) -> Void = { _ in }
}

extension EnvironmentValues {
    var regularStaffTextSelectionChanged: @MainActor @Sendable (Bool) -> Void {
        get { self[RegularStaffTextSelectionKey.self] }
        set { self[RegularStaffTextSelectionKey.self] = newValue }
    }
}

@MainActor final class SystemTextCopyInteraction: NSObject {
    private static var association: UInt8 = 0
    private let anchor = CopyMenuAnchorView()
    private var press: UILongPressGestureRecognizer?
    private var onPresent: (() -> Void)?

    static func install(on view: UIView, text: String, onPresent: (() -> Void)? = nil) {
        if let existing = objc_getAssociatedObject(view, &association) as? SystemTextCopyInteraction {
            existing.anchor.text = text
            existing.onPresent = onPresent
            return
        }
        let interaction = SystemTextCopyInteraction()
        interaction.anchor.text = text
        interaction.onPresent = onPresent
        interaction.anchor.frame = view.bounds
        interaction.anchor.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        interaction.anchor.isUserInteractionEnabled = false
        view.addSubview(interaction.anchor)
        view.isUserInteractionEnabled = true
        let press = UILongPressGestureRecognizer(target: interaction, action: #selector(interaction.longPress(_:)))
        view.addGestureRecognizer(press)
        interaction.press = press
        objc_setAssociatedObject(view, &association, interaction, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    }

    @objc private func longPress(_ recognizer: UILongPressGestureRecognizer) {
        guard recognizer.state == .began else { return }
        anchor.present(at: recognizer.location(in: anchor), onPresent: onPresent)
    }
}

@MainActor private final class CopyMenuAnchorView: UIView {
    var text = ""
    private var menuText = ""
    private let editMenu = UIEditMenuInteraction(delegate: nil)
    override var canBecomeFirstResponder: Bool { true }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        addInteraction(editMenu)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    func present(at point: CGPoint? = nil, onPresent: (() -> Void)? = nil) {
        guard !text.isEmpty, window != nil else { return }
        // A live value can change while the native menu remains on screen.
        // Copy the value for which the person opened that menu.
        menuText = text
        guard becomeFirstResponder() else { return }
        onPresent?()
        Haptics.play(.press)
        editMenu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil,
            sourcePoint: point ?? CGPoint(x: bounds.midX, y: bounds.midY)))
    }
    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        action == #selector(copy(_:)) && !menuText.isEmpty
    }
    override func copy(_ sender: Any?) { UIPasteboard.general.string = menuText }
}

/// SwiftUI's simultaneous long press can take a drag away from the list, while UIKit cancels the
/// hold on movement so the list or sidebar pan takes the drag.
struct CardHold: UIGestureRecognizerRepresentable {
    var excludingLinks = false
    let present: () -> Void
    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
        let coordinator = Coordinator()
        coordinator.excludingLinks = excludingLinks
        return coordinator
    }
    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let hold = UILongPressGestureRecognizer()
        hold.delegate = context.coordinator
        return hold
    }
    func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        if recognizer.state == .began { present() }
    }
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var excludingLinks = false
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard excludingLinks else { return true }
            var view = touch.view
            while let current = view {
                if let text = current as? SelectionTextView, text.linksOnly { return false }
                // A long press in a live page is for the page.
                if current is WKWebView { return false }
                view = current.superview
            }
            return true
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
}

private struct SystemCopyText: ViewModifier {
    let text: String
    @State private var anchor = CopyMenuAnchorView()
    func body(content: Content) -> some View {
        content.background(CopyMenuAnchor(text: text, view: anchor).allowsHitTesting(false))
            .highPriorityGesture(LongPressGesture().onEnded { _ in anchor.present() })
    }
}

private struct CopyMenuAnchor: UIViewRepresentable {
    let text: String
    let view: CopyMenuAnchorView
    func makeUIView(context: Context) -> CopyMenuAnchorView { view }
    func updateUIView(_ uiView: CopyMenuAnchorView, context: Context) { uiView.text = text }
}

extension View {
    func systemCopyText(_ text: String) -> some View { modifier(SystemCopyText(text: text)) }
}
