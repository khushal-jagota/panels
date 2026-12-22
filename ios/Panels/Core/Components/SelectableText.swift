import SwiftUI
import UIKit
import ObjectiveC

extension EnvironmentValues {
    @Entry var wholeMessageCopy: (() -> Void)? = nil
    @Entry var markdownLinkInk: Color = PanelsTheme.accent
}

/// The builder hands the main thread an immutable copy. TextKit's layout
/// manager, storage and mutable attributes never leave the measurement task.
struct PreparedSelectableText: @unchecked Sendable {
    let text: NSAttributedString
    let size: CGSize

    /// Code and table cells scroll horizontally without wrapping.
    init(line: AttributedString, font: UIFont, color: UIColor) {
        let value = PanelsSelectableText.nativeText(line, font: font, color: color)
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

/// Read-only native text, with the system's selection handles, Copy menu, and link actions.
/// Callers supply their existing font so selection does not change the type scale.
struct PanelsSelectableText: UIViewRepresentable {
    let text: AttributedString
    private var prepared: PreparedSelectableText?
    var font: UIFont
    var color: UIColor
    var lineSpacing: CGFloat
    var lineLimit: Int?
    var tracking: CGFloat
    var onSelectionChanged: (Bool) -> Void
    @Environment(\.wholeMessageCopy) private var wholeMessageCopy
    @Environment(\.markdownLinkInk) private var linkInk
    @Environment(\.openURL) private var openURL
    @Environment(\.multilineTextAlignment) private var multilineTextAlignment
    @Environment(\.layoutDirection) private var layoutDirection
    @Environment(\.panelsTextSelectionChanged) private var selectionChanged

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
        context.coordinator.openURL = { [openURL] url in openURL(url) }
        // UIKit adds its own attributes during selection. Reapplying the
        // same prepared text would clear the native range and menu.
        if let prepared, context.coordinator.applied === prepared.text { return }
        context.coordinator.applied = prepared?.text
        let value = prepared?.text ?? attributedText()
        if !view.attributedText.isEqual(to: value) {
            context.coordinator.updating = true
            view.attributedText = value
            context.coordinator.updating = false
            // Replacement can reset UIKit's range without a delegate notification.
            // Read the actual range after this SwiftUI update, not a captured value.
            Task { @MainActor [weak view, weak coordinator = context.coordinator] in
                guard let view, let coordinator else { return }
                coordinator.setSelection(view.isFirstResponder && view.selectedRange.length > 0)
            }
        }
        view.textContainer.maximumNumberOfLines = lineLimit ?? 0
        view.textContainer.lineBreakMode = lineLimit == nil ? .byWordWrapping : .byTruncatingTail
        view.linkTextAttributes = [.foregroundColor: UIColor(linkInk)]
        view.invalidateIntrinsicContentSize()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        if let prepared { return prepared.size }
        // Unproposed (code that scrolls sideways): the whole line, rounded up, so it never breaks at a hyphen.
        let width = proposal.width ?? ceil(uiView.attributedText.size().width) + 1
        guard width.isFinite, width > 0 else { return .zero }
        let size = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let occupied = uiView.attributedText.boundingRect(
            with: CGSize(width: width, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
        return CGSize(width: min(width, ceil(occupied.width)), height: ceil(size.height))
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

    /// UIKit can move its large-title label from the bar into the page's scroll view.
    /// Refresh the known label even when a new traversal below the bar cannot find it.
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

    private func attributedText() -> NSAttributedString {
        let alignment: NSTextAlignment
        switch multilineTextAlignment {
        case .center: alignment = .center
        case .trailing: alignment = layoutDirection == .rightToLeft ? .left : .right
        case .leading: alignment = layoutDirection == .rightToLeft ? .right : .left
        }
        return Self.nativeText(text, font: font, color: color, lineSpacing: lineSpacing, tracking: tracking, alignment: alignment)
    }

    /// The text exactly as the view draws it, so a caller can measure it before it is drawn.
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
            // The UIKit bridge above omits SwiftUI text decorations.
            if run.swiftUI.underlineStyle == .single {
                value.addAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, range: range)
            }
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
        var applied: NSAttributedString?
        var updating = false
        private var selected = false

        func setSelection(_ value: Bool) {
            guard value != selected else { return }
            selected = value
            onSelectionChanged(value)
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

/// A read-only text view can retain its range after the native menu resigns. Clear
/// that range with its responder so an ancestor's swipe guard cannot stay latched.
@MainActor private class SelectionTextView: UITextView {
    // The message owns long presses. Keep UIKit's native link actions on linked text.
    var linksOnly = false
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        guard super.point(inside: point, with: event) else { return false }
        return !linksOnly || isOnLink(point)
    }

    /// A finger seldom lands exactly on the letters. UIKit opens the nearest link to a touch, so
    /// this view takes a touch a little beside a link too. A press on the link's edge counts.
    private static let linkReach: CGFloat = 8

    private func isOnLink(_ point: CGPoint) -> Bool {
        var found = false
        textStorage.enumerateAttribute(.link, in: NSRange(location: 0, length: textStorage.length)) { link, range, stop in
            guard link != nil, let start = position(from: beginningOfDocument, offset: range.location),
                  let end = position(from: start, offset: range.length), let letters = textRange(from: start, to: end) else { return }
            found = selectionRects(for: letters).contains {
                !$0.rect.isEmpty && $0.rect.insetBy(dx: -Self.linkReach, dy: -Self.linkReach).contains(point)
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
            // UIKit changes the large title during its scroll update. Read its final
            // geometry on the main actor after that update, without drawing a title.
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

private struct PanelsTextSelectionKey: EnvironmentKey {
    static let defaultValue: @MainActor @Sendable (Bool) -> Void = { _ in }
}

extension EnvironmentValues {
    var panelsTextSelectionChanged: @MainActor @Sendable (Bool) -> Void {
        get { self[PanelsTextSelectionKey.self] }
        set { self[PanelsTextSelectionKey.self] = newValue }
    }
}

/// Standard edit menu for a useful value that belongs to a control. Copy does not
/// invoke the control, and a normal tap does not enter this menu.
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

/// SwiftUI's simultaneous long press can take a drag away from the list and open the card.
/// UIKit cancels the hold on movement, so the list or sidebar pan takes the drag.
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
            // A links-only text view passes every non-link touch to the message.
            var view = touch.view
            while let current = view {
                if let text = current as? SelectionTextView, text.linksOnly { return false }
                view = current.superview
            }
            return true
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
}

private struct SystemCopyText: ViewModifier {
    let text: String
    var tookPress: Binding<Bool>? = nil
    var usesNativeHold = false
    @State private var anchor = CopyMenuAnchorView()
    @ViewBuilder func body(content: Content) -> some View {
        let anchored = content.background(CopyMenuAnchor(text: text, view: anchor).allowsHitTesting(false))
        if usesNativeHold, let tookPress {
            anchored.gesture(CardHold {
                tookPress.wrappedValue = true
                anchor.present()
            })
        } else if let tookPress {
            anchored.simultaneousGesture(LongPressGesture()
                // Keep the touch-down report: a walk without it showed the control's pressed
                // look about 140 ms into the press, not at its start.
                .onChanged { _ in tookPress.wrappedValue = false }
                .onEnded { _ in
                    // A long press never opens the control's page, even if the menu cannot show.
                    tookPress.wrappedValue = true
                    anchor.present()
                })
        } else {
            anchored.highPriorityGesture(LongPressGesture().onEnded { _ in anchor.present() })
        }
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
    /// The long press runs beside the control's own press, so the control shows its pressed look at once.
    /// A recognized hold marks the press even if the menu cannot show. The control skips its action
    /// for that press and clears the mark when the press ends or a drag cancels it.
    func systemCopyText(_ text: String, tookPress: Binding<Bool>, usesNativeHold: Bool = false) -> some View {
        modifier(SystemCopyText(text: text, tookPress: tookPress, usesNativeHold: usesNativeHold))
    }
}
