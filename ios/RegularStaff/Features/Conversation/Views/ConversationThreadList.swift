import SwiftUI
import UIKit
import WebKit

@MainActor @Observable final class ConversationThreadScroll {
    @ObservationIgnored private(set) var policy = ConversationScrollPolicy()
    private(set) var showLatest = false
    private(set) var hasNewOutput = false
    /// A field on screen inside the thread has the keyboard. Latest would lie over the buttons of its card.
    fileprivate(set) var editsField = false
    var visibleRowIDs: Set<String> = []
    @ObservationIgnored private(set) var moving = false
    @ObservationIgnored weak var list: (any ConversationThreadListControl)?

    func update(_ change: (inout ConversationScrollPolicy) -> Void) {
        change(&policy)
        if showLatest != policy.showLatest { showLatest = policy.showLatest }
        if hasNewOutput != policy.hasNewOutput { hasNewOutput = policy.hasNewOutput }
    }

    func tap() { update { $0.tap() } }
    func setMoving(_ moving: Bool) { self.moving = moving }
    func receiveOutput() { update { $0.receiveOutput() } }
    func returnToLatest(animated: Bool) { update { $0.returnToLatest() }; list?.scrollToLatest(animated: animated) }
    func reset() { update { $0 = ConversationScrollPolicy() }; visibleRowIDs = []; list?.scrollToLatest(animated: false) }
}

/// The part of the screen a hosted row can see, in the row's own coordinates. A hosted row has
/// no SwiftUI scroll view around it, so the list tells it, and a long reply builds its text and
/// pictures only near the screen. `nil` until the list has placed the row.
@MainActor @Observable final class ConversationRowViewport {
    static let space = "conversation-row"
    var visible: CGRect? { didSet { if let visible { watchers.values.forEach { $0(visible) } } } }
    /// The live pages of the row. A cell off screen gets no update from SwiftUI, and its pages must stop.
    @ObservationIgnored var watchers: [String: (CGRect) -> Void] = [:]
    /// A page of the row is on the full screen, which closes if the row leaves the list.
    @ObservationIgnored var hasFullScreen = false
    @ObservationIgnored private(set) var resizingPage = false
    @ObservationIgnored private var sizes: [ObjectIdentifier: (edge: CGFloat, placed: CGFloat, next: CGFloat)] = [:]

    /// Pictures and HTML report their height before the list measures the row.
    func size(_ item: AnyObject, takes height: CGFloat) { sizes[ObjectIdentifier(item), default: (.infinity, height, height)].next = height }
    func size(_ item: AnyObject, anchorAt edge: CGFloat) { sizes[ObjectIdentifier(item)]?.edge = edge }

    func page(_ frame: SealedFrame, takes height: CGFloat) {
        if let old = sizes[ObjectIdentifier(frame)], old.next != height {
            resizingPage = true
        }
        size(frame, takes: height)
    }

    func takeGrowth(above place: CGFloat) -> CGFloat {
        resizingPage = false
        var growth: CGFloat = 0
        for (id, size) in sizes where size.next != size.placed {
            if size.edge < place { growth += size.next - size.placed }
            sizes[id]?.placed = size.next
        }
        return growth
    }
}

extension EnvironmentValues {
    @Entry var conversationRowViewport: ConversationRowViewport? = nil
}

@MainActor protocol ConversationThreadListControl: AnyObject {
    func scrollToLatest(animated: Bool)
}

/// When a height changes or rows arrive or leave, the layout keeps the newest line or the
/// reader's row in place in the same layout pass, also under a finger or a fling.
struct ConversationThreadList<Entry: Identifiable & Equatable, Cell: View>: UIViewRepresentable where Entry.ID == String {
    let entries: [Entry]
    let scroll: ConversationThreadScroll
    let bottomAligned: Bool
    let animatesInserts: Bool
    let topInset: CGFloat
    let bottomInset: CGFloat
    let rises: (Entry) -> Bool
    var appearsAtOnce: (Entry) -> Bool = { _ in false }
    let gap: (Entry) -> CGFloat
    /// Rows that can hold the reader's place. Controls such as Earlier messages cannot: a page
    /// that arrives below one must not push the reader's message away.
    let holdsPlace: (Entry) -> Bool
    let moving: (Bool) -> Void
    let dragStarted: () -> Void
    let scrolledFromTop: (CGFloat) -> Void
    let endEditing: () -> Void
    let drawing: AnyHashable
    var place: ConversationThreadPlace? = nil
    /// This thread takes the place of another one of the same chat.
    var takesOver = false
    @ViewBuilder let cell: (Entry) -> Cell
    // A copy of the page's whole environment hides from VoiceOver that a button in a hosted row is disabled.
    @Environment(AppStore.self) private var store: AppStore?
    @Environment(\.openURL) private var openURL
    @Environment(\.openRoute) private var openRoute
    @Environment(\.screenTextEntry) private var textEntry
    @Environment(\.focusDocuments) private var focusDocuments
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> ConversationThreadCollectionView {
        let coordinator = context.coordinator
        let layout = ConversationThreadListLayout()
        let view = ConversationThreadCollectionView(frame: .zero, collectionViewLayout: layout)
        view.backgroundColor = .clear
        view.alwaysBounceVertical = true
        view.keyboardDismissMode = .interactive
        view.contentInsetAdjustmentBehavior = .always
        view.accessibilityIdentifier = "conversation-thread"
        view.delegate = coordinator
        // A selected row redraws under the tap, and VoiceOver calls it selected.
        view.allowsSelection = false
        let tap = UITapGestureRecognizer(target: coordinator, action: #selector(Coordinator.tapped))
        tap.cancelsTouchesInView = false
        tap.delegate = coordinator
        view.addGestureRecognizer(tap)
        coordinator.attach(view, layout: layout)
        if let place {
            if takesOver, let row = place.now?() ?? place.left { coordinator.opensAt = .row(row.id, row.top) }
            place.left = nil
            place.reader = layout
            place.now = { [weak layout] in layout?.readerRow }
            coordinator.place = place
        }
        return view
    }

    func updateUIView(_ view: ConversationThreadCollectionView, context: Context) {
        let coordinator = context.coordinator
        coordinator.updatesView = true
        defer { coordinator.updatesView = false }
        coordinator.moving = moving
        coordinator.dragStarted = dragStarted
        coordinator.scrolledFromTop = scrolledFromTop
        coordinator.endEditing = endEditing
        coordinator.layout.bottomAligned = bottomAligned
        coordinator.layout.rises = { [weak coordinator] id in coordinator?.entries[id].map(rises) ?? false }
        coordinator.layout.appearsAtOnce = { [weak coordinator] id in coordinator?.entries[id].map(appearsAtOnce) ?? false }
        coordinator.layout.gap = { [weak coordinator] id in coordinator?.entries[id].map(gap) ?? 0 }
        coordinator.layout.holdsPlace = { [weak coordinator] id in coordinator?.entries[id].map(holdsPlace) ?? false }
        if view.contentInset.top != topInset || view.contentInset.bottom != bottomInset {
            view.contentInset = UIEdgeInsets(top: topInset, left: 0, bottom: bottomInset, right: 0)
        }
        coordinator.content = { [store, openURL, openRoute, textEntry, focusDocuments] entry in
            AnyView(cell(entry).id(entry.id)
                .environment(store)
                .environment(\.openURL, openURL)
                .environment(\.openRoute, openRoute)
                .environment(\.screenTextEntry, textEntry)
                .environment(\.focusDocuments, focusDocuments))
        }
        if coordinator.scroll !== scroll { coordinator.scroll = scroll; scroll.list = coordinator }
        coordinator.apply(entries, animated: animatesInserts,
                          drawing: [drawing, AnyHashable(colorScheme), AnyHashable(dynamicTypeSize)])
    }

    static func dismantleUIView(_ view: ConversationThreadCollectionView, coordinator: Coordinator) {
        coordinator.stopReturn()
        coordinator.setMoving(false)
        if let place = coordinator.place, place.reader === coordinator.layout { place.left = coordinator.layout.readerRow }
    }

    @MainActor final class Coordinator: NSObject, UICollectionViewDelegate, UIGestureRecognizerDelegate, ConversationThreadListControl {
        private(set) var view: ConversationThreadCollectionView!
        private(set) var layout: ConversationThreadListLayout!
        var scroll: ConversationThreadScroll?
        private var dataSource: UICollectionViewDiffableDataSource<Int, String>!
        fileprivate(set) var entries: [String: Entry] = [:]
        private var order: [String] = []
        var content: (Entry) -> AnyView = { _ in AnyView(EmptyView()) }
        var moving: (Bool) -> Void = { _ in }
        var dragStarted: () -> Void = {}
        var scrolledFromTop: (CGFloat) -> Void = { _ in }
        var endEditing: () -> Void = {}
        fileprivate var place: ConversationThreadPlace?
        fileprivate var opensAt: ConversationThreadListLayout.Anchor?
        private var isMoving = false
        private var lastScrolledFromTop: CGFloat = -1
        /// SwiftUI updates the list now, and can drop a state that changes in the middle of it.
        fileprivate var updatesView = false

        func attach(_ view: ConversationThreadCollectionView, layout: ConversationThreadListLayout) {
            self.view = view
            self.layout = layout
            // A layout pass that waits runs before the data source takes the new rows, and must
            // not place rows that the list does not have yet.
            layout.ids = { [weak self] in self?.dataSource.snapshot().itemIdentifiers ?? [] }
            view.resizingPage = { [weak self] in self?.viewports.values.contains { $0.resizingPage } == true }
            layout.inlineGrowth = { [weak self] id, place in self?.viewports[id]?.takeGrowth(above: place) ?? 0 }
            layout.followsBottom = { [weak self] in
                guard let self, placeBeforeField == nil else { return false }
                return scroll?.policy.shouldFollowContent ?? true
            }
            for name in [UITextView.textDidBeginEditingNotification, UITextField.textDidBeginEditingNotification] {
                NotificationCenter.default.addObserver(self, selector: #selector(fieldTookKeyboard), name: name, object: nil)
            }
            view.boundsChanged = { [weak self] in self?.visibleHeightChanged() }
            view.laidOut = { [weak self] in self?.laidOut() }
            view.pageFieldMoved = { [weak self] in self?.pageFieldMoved() }
            let registration = UICollectionView.CellRegistration<ConversationThreadCell, String> { [weak self] cell, _, id in
                self?.configure(cell, id)
            }
            dataSource = UICollectionViewDiffableDataSource(collectionView: view) { view, indexPath, id in
                view.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: id)
            }
        }

        /// One counter for all rows, so a cell never shows a row that left.
        private var revisions: [String: Int] = [:]
        private var nextRevision = 0
        private var drawing: AnyHashable?

        private func revise(_ id: String) {
            nextRevision += 1
            revisions[id] = nextRevision
        }

        private func configure(_ cell: ConversationThreadCell, _ id: String) {
            guard let entry = entries[id] else { return }
            let shows = ConversationThreadCell.Shows(id: id, revision: revisions[id] ?? 0)
            guard cell.shows != shows else { return }
            cell.shows = shows
            let viewport = viewport(for: id)
            let content = self.content(entry)
                .environment(\.conversationRowViewport, viewport)
                .coordinateSpace(.named(ConversationRowViewport.space))
            cell.contentConfiguration = UIHostingConfiguration { content }.margins(.all, 0).minSize(height: 0)
            cell.backgroundConfiguration = .clear()
        }

        private var viewports: [String: ConversationRowViewport] = [:]

        private func viewport(for id: String) -> ConversationRowViewport {
            let viewport = viewports[id] ?? ConversationRowViewport()
            viewports[id] = viewport
            place(viewport, id: id)
            return viewport
        }

        /// Moves each row's view of the screen in steps of 40 points, so a long reply updates a
        /// few times per screen and not on every frame.
        private func place(_ viewport: ConversationRowViewport, id: String) {
            guard let frame = layout.frame(of: id), view.bounds.height > 0 else { return }
            let visible = CGRect(x: 0, y: view.contentOffset.y + view.adjustedContentInset.top - frame.minY,
                                 width: frame.width, height: view.bounds.height - view.adjustedContentInset.top - view.adjustedContentInset.bottom)
            if let old = viewport.visible, abs(old.minY - visible.minY) < 40, abs(old.height - visible.height) < 1 { return }
            viewport.visible = visible
        }

        /// After each layout pass rows may have moved or grown without a scroll.
        private func laidOut() {
            for (id, viewport) in viewports { place(viewport, id: id) }
            if placeBeforeField != nil, laidOutSize != view.contentSize, !isMoving { showField() }
            laidOutDistance = distanceFromLatest
            laidOutSize = view.contentSize
            layout.settle()
            measure()
            if !isMoving, scroll?.visibleRowIDs.isEmpty == true, view.window != nil { publishVisibleRows() }
        }

        /// A resize reads this before its own layout pass: a scroll callback during the resize
        /// already sees the new height.
        private var laidOutDistance: Double = 0
        private var laidOutSize = CGSize.zero

        private func measure() {
            guard let scroll else { return }
            var next = scroll.policy
            next.measure(distance: distanceFromLatest)
            if next != scroll.policy { scroll.update { $0 = next } }
        }

        func apply(_ given: [Entry], animated: Bool, drawing: AnyHashable) {
            var seen = Set<String>()
            let next = given.filter { seen.insert($0.id).inserted }
            let ids = next.map(\.id)
            let redraw = self.drawing != nil && self.drawing != drawing
            self.drawing = drawing
            var changed: [String] = []
            var nextEntries: [String: Entry] = [:]
            nextEntries.reserveCapacity(next.count)
            for entry in next {
                if let old = entries[entry.id] {
                    if redraw || old != entry { changed.append(entry.id); revise(entry.id) }
                } else {
                    revise(entry.id)
                }
                nextEntries[entry.id] = entry
            }
            let structural = ids != order
            guard structural || !changed.isEmpty else { return }
            // Rows that find no message in the list open the thread, and rows that leave none
            // close it. Neither is an arrival: nothing fades or slides.
            let opens = !order.contains(where: layout.holdsPlace)
            entries = nextEntries
            let closes = !ids.contains(where: layout.holdsPlace)
            // History that loads above the first message is not an arrival either, such as above the
            // User's own message that still waits to go out.
            let history = ids.first(where: layout.holdsPlace).map { !order.contains($0) } ?? false
            var snapshot: NSDiffableDataSourceSnapshot<Int, String>
            if structural {
                snapshot = NSDiffableDataSourceSnapshot()
                snapshot.appendSections([0])
                snapshot.appendItems(ids)
                snapshot.reconfigureItems(changed.filter { order.contains($0) })
            } else {
                snapshot = dataSource.snapshot()
                snapshot.reconfigureItems(changed)
            }
            let inserted = Set(ids).subtracting(order)
            let anchor = layout.beginUpdate(inserting: inserted, keeping: Set(ids), changing: Set(changed))
            order = ids
            layout.retain(Set(ids))
            viewports = viewports.filter { nextEntries[$0.key] != nil }
            revisions = revisions.filter { nextEntries[$0.key] != nil }
            if opens || closes {
                stopReturn()
                setMoving(false)
                scroll?.update { $0 = ConversationScrollPolicy() }
                owning {
                    dataSource.applySnapshotUsingReloadData(snapshot)
                    view.layoutIfNeeded()
                }
                layout.endUpdate()
                if !closes, let start = opensAt {
                    opensAt = nil
                    if case .row(let id, _) = start, ids.contains(id) {
                        scroll?.update { $0.beginGesture() }
                        owning {
                            layout.go(to: start)
                            view.layoutIfNeeded()
                            layout.go(to: start)
                        }
                        scroll?.update { $0.endGesture(distance: distanceFromLatest) }
                        publishVisibleRows()
                        return
                    }
                }
                scrollToLatest(animated: false)
                publishVisibleRows()
                return
            }
            let place = {
                // A row's gap can change without a new row, so the frames are built again.
                self.layout.invalidateLayout()
                self.view.layoutIfNeeded()
                let target = self.layout.offset(for: anchor)
                if abs(self.view.contentOffset.y - target) > 0.25 { self.view.contentOffset.y = target }
            }
            owns += 1
            defer { owns -= 1 }
            if animated && structural && !history && view.window != nil && layout.followsBottom() {
                arrivalEnds = CACurrentMediaTime() + RegularStaffTiming.move.duration
                var covers: [(UICollectionViewCell, UIView)] = []
                UIView.animate(withDuration: RegularStaffTiming.move.duration, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
                    self.dataSource.apply(snapshot, animatingDifferences: true)
                    place()
                    covers = self.uncover(inserted)
                } completion: { _ in
                    for (cell, cover) in covers where cell.mask === cover { cell.mask = nil }
                }
            } else {
                UIView.performWithoutAnimation {
                    dataSource.apply(snapshot, animatingDifferences: false)
                    place()
                }
            }
            layout.endUpdate()
            if !isMoving { publishVisibleRows() }
        }

        /// New rows above a row that stays, such as an answer above the Working line, come from behind
        /// that row. Each shows only its part above the row, so no words are drawn over others. The
        /// cover has the row's own motion, so its edge and the row are together in every frame.
        private func uncover(_ inserted: Set<String>) -> [(UICollectionViewCell, UIView)] {
            var covers: [(UICollectionViewCell, UIView)] = []
            var first = 0
            while first < order.count {
                guard inserted.contains(order[first]) else { first += 1; continue }
                let next = order[first...].firstIndex { !inserted.contains($0) } ?? order.count
                if next < order.count, let top = layout.frame(of: order[first])?.minY, let end = layout.frame(of: order[next])?.minY,
                   let below = view.cellForItem(at: IndexPath(item: next, section: 0))?.layer {
                    let motion = (below.animationKeys() ?? []).compactMap { below.animation(forKey: $0) as? CABasicAnimation }
                        .filter { $0.keyPath == "position" && $0.isAdditive }
                    for item in first..<next where !motion.isEmpty {
                        guard let row = layout.frame(of: order[item]),
                              let cell = view.cellForItem(at: IndexPath(item: item, section: 0)) else { continue }
                        let shown = UIView()
                        shown.backgroundColor = .black
                        UIView.performWithoutAnimation {
                            // Taller than the motion, so only the lower edge covers.
                            shown.frame = CGRect(x: 0, y: top - row.minY - (end - top), width: row.width, height: 2 * (end - top))
                            cell.mask = shown
                        }
                        for (number, move) in motion.enumerated() { shown.layer.add(move, forKey: "cover\(number)") }
                        covers.append((cell, shown))
                    }
                }
                first = next
            }
            return covers
        }

        private var arrivalEnds: CFTimeInterval = 0

        private var heightChanged: CFTimeInterval = 0

        /// One height step during a row's arrival joins that motion. A message box that opens or
        /// closes by itself changes the height at each frame, and the thread takes each of those
        /// steps at once.
        func visibleHeightChanged() {
            let cells = UIView.inheritedAnimationDuration > 0 ? view.visibleCells : []
            defer { keepOnScreen(cells, for: UIView.inheritedAnimationDuration) }
            let now = CACurrentMediaTime()
            let runs = now - heightChanged < 0.05
            heightChanged = now
            // Short content rests on the composer, so its frames depend on the visible height.
            if layout.restsOnComposer { layout.invalidateLayout() }
            if showField() || keepRowOfFullScreen() { return }
            if UIView.inheritedAnimationDuration > 0 { keyboardRests = now + UIView.inheritedAnimationDuration }
            // The keyboard sets its height in steps, and only the first has an animation.
            let left = UIView.inheritedAnimationDuration > 0 ? 0 : now < keyboardRests ? keyboardRests - now : runs ? 0 : RegularStaffTiming.move.duration
            if showPageField(in: left) { return }
            if movedForPageField {
                movedForPageField = false
                owning { layout.go(to: layout.currentAnchor()) }
                return
            }
            if let place = placeBeforeField {
                placeBeforeField = nil
                owning { layout.go(to: place) }
                return
            }
            let remaining = arrivalEnds - now
            guard remaining > 0, !runs, UIView.inheritedAnimationDuration == 0, layout.followsBottom() else {
                if scroll?.policy.holdsBottomEdgeOnResize == true { layout.keepBottomEdge(distance: laidOutDistance) } else { layout.keepPlace() }
                return
            }
            let shown = view.layer.presentation()?.bounds.origin.y ?? view.contentOffset.y
            view.layer.removeAllAnimations()
            view.contentOffset.y = shown
            UIView.animate(withDuration: remaining, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
                self.layout.keepPlace()
            }
        }

        /// The keyboard moves the thread in one animated step, and the list takes away the rows above
        /// the new place before the motion starts. A picture of each such row leaves with the motion.
        private func keepOnScreen(_ cells: [UICollectionViewCell], for duration: TimeInterval) {
            let top = view.contentOffset.y
            var pictures: [UIView] = []
            for case let cell as ConversationThreadCell in cells {
                guard let id = cell.shows?.id, let end = layout.frame(of: id), end.maxY <= top,
                      let picture = cell.snapshotView(afterScreenUpdates: false) else { continue }
                picture.isUserInteractionEnabled = false
                UIView.performWithoutAnimation {
                    picture.frame = cell.frame
                    view.insertSubview(picture, at: 0)
                }
                picture.frame = end
                pictures.append(picture)
            }
            guard !pictures.isEmpty else { return }
            Task {
                try? await Task.sleep(for: .seconds(duration))
                pictures.forEach { $0.removeFromSuperview() }
            }
        }

        private var placeBeforeField: ConversationThreadListLayout.Anchor?

        private var editedField: (id: String, cell: ConversationThreadCell, field: UIView)? {
            for case let cell as ConversationThreadCell in view.visibleCells {
                if let id = cell.shows?.id, let field = cell.contentView.editedField { return (id, cell, field) }
            }
            return nil
        }

        /// Waits for the next turn: a height changes inside SwiftUI's own update of the list too, and
        /// SwiftUI can drop a state that changes in the middle of it.
        private func publishEditsField() {
            Task { [weak self] in
                guard let self, let scroll else { return }
                // The list keeps the cell of a field with the keyboard after a long drag, off screen.
                let edits = editedField.map { $0.cell.frame.intersects(view.bounds) } ?? pageField?.intersects(view.bounds) ?? false
                if scroll.editsField != edits { scroll.editsField = edits }
            }
        }

        @discardableResult private func showField() -> Bool {
            publishEditsField()
            guard let (id, cell, field) = editedField else { return false }
            if placeBeforeField == nil { placeBeforeField = layout.currentAnchor() }
            let label = field.convert(field.bounds, to: cell).minY - 32
            owning { layout.show(id, from: label) }
            return true
        }

        /// The keyboard of the full screen makes the covered list shorter too.
        private func keepRowOfFullScreen() -> Bool {
            guard let id = viewports.first(where: { $0.value.hasFullScreen })?.key else { return false }
            let place = placeBeforeField ?? layout.currentAnchor()
            owning { layout.go(to: place) }
            placeBeforeField = layout.visibleIDs().contains(id) ? nil : place
            if placeBeforeField != nil { owning { layout.show(id, from: 0) } }
            return true
        }

        /// The keyboard opened for a field of a page, so its closing keeps the place too.
        private var movedForPageField = false

        /// The field of a page that has the keyboard. Its row can have a new place that its cell does not have yet.
        private var pageField: CGRect? {
            let inset = view.adjustedContentInset, room = view.bounds.height - inset.top - inset.bottom
            for case let cell as ConversationThreadCell in view.subviews {
                guard let id = cell.shows?.id, let row = layout.frame(of: id), let page = cell.contentView.sealedPage(typedIn: room) else { continue }
                return page.web.convert(page.place, to: cell).offsetBy(dx: row.minX, dy: row.minY)
            }
            return nil
        }

        private var keyboardRests: CFTimeInterval = 0

        /// The smallest move that shows the field.
        private func showPageField(in duration: TimeInterval) -> Bool {
            guard scroll?.policy.userScrolling != true else { return false }
            layout.prepare()
            guard let field = pageField else { return false }
            movedForPageField = true
            let inset = view.adjustedContentInset, room = view.bounds.height - inset.top - inset.bottom
            let margin = SealedWebView.margin(field, in: room), now = view.contentOffset.y
            let end = max(now, field.maxY + margin + inset.bottom - view.bounds.height)
            let y = min(max(min(end, field.minY - margin - inset.top), -inset.top), layout.offset(for: .bottom))
            guard abs(now - y) > 0.5 else { return true }
            guard duration > 0, !UIAccessibility.isReduceMotionEnabled else { owning { view.contentOffset.y = y }; return true }
            let cells = view.visibleCells
            UIView.animate(withDuration: duration, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
                self.owning { self.view.contentOffset.y = y }
                self.keepOnScreen(cells, for: duration)
            }
            return true
        }

        private func pageFieldMoved() {
            publishEditsField()
            // Before that, the change of the height shows the field, in one move with the keyboard.
            if ConversationKeyboard.shared.up { _ = showPageField(in: RegularStaffTiming.move.duration) }
        }

        func scrollToLatest(animated: Bool) {
            guard let view else { return }
            placeBeforeField = nil
            stopReturn()
            othersMove?.cancel()
            othersMove = nil
            view.layoutIfNeeded()
            if animated && abs(view.contentOffset.y - layout.offset(for: .bottom)) > 0.5 {
                // Stop a glide, or a scroll of UIKit's own, where it is.
                owning { view.setContentOffset(view.contentOffset, animated: false) }
                setMoving(true)
                returnStarted = CACurrentMediaTime()
                returnProgress = 0
                let link = CADisplayLink(target: self, selector: #selector(stepReturn))
                link.add(to: .main, forMode: .common)
                returnLink = link
            } else {
                owning { view.setContentOffset(CGPoint(x: 0, y: layout.offset(for: .bottom)), animated: false) }
                finishReturn()
                setMoving(false)
            }
        }

        // Each frame closes part of the distance that is left now, so a composer that shrinks or
        // a row that arrives or is measured on the way never moves the thread back.
        private var returnLink: CADisplayLink?
        private var returnStarted: CFTimeInterval = 0
        private var returnProgress: Double = 0

        @objc private func stepReturn(_ link: CADisplayLink) {
            let progress = RegularStaffTiming.move.progress(at: link.targetTimestamp - returnStarted)
            let left = layout.offset(for: .bottom) - view.contentOffset.y
            guard progress < 1, scroll?.policy.returningToLatest == true else {
                stopReturn()
                finishReturn()
                setMoving(false)
                return
            }
            let y = view.contentOffset.y + left * (progress - returnProgress) / (1 - returnProgress)
            returnProgress = progress
            owning { view.contentOffset.y = y }
        }

        fileprivate func stopReturn() {
            returnLink?.invalidate()
            returnLink = nil
        }

        // The list marks its own moves, and a finger reports itself. Any other scroll at an
        // unchanged size is the reader's: VoiceOver, Page Up or a focus change.
        private var owns = 0
        private func owning(_ move: () -> Void) {
            owns += 1
            move()
            owns -= 1
        }
        private var othersMove: Task<Void, Never>?

        private func noticeOthersMove() {
            guard owns == 0, !view.isLayingOut, view.hasLaidOutSize, laidOutSize == view.contentSize else { return }
            if othersMove == nil {
                guard scroll?.policy.userScrolling == false, abs(distanceFromLatest - laidOutDistance) > 0.5 else { return }
                beginMove()
            }
            // Such a scroll may report no end, so it ends when the thread rests.
            othersMove?.cancel()
            othersMove = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(150))
                guard !Task.isCancelled, let self else { return }
                self.endGesture()
            }
        }

        private func finishReturn() {
            guard scroll?.policy.returningToLatest == true else { return }
            scroll?.update { $0.finishReturn() }
            owning { view.setContentOffset(CGPoint(x: 0, y: layout.offset(for: .bottom)), animated: false) }
            publishVisibleRows()
        }

        @objc func tapped(_ tap: UITapGestureRecognizer) {
            // A tap in a live page can open the keyboard for a field of the page.
            if view.hitTest(tap.location(in: view), with: nil)?.isInPage == true {
                scroll?.update { $0.enterPage() }
            } else {
                endEditing()
                leavePage()
            }
        }

        /// A page takes a tap for itself, and the thread would not hear of it.
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            other.view?.isInPage == true
        }

        /// A field of the app, such as the message box, takes the keyboard. A field of a page is not one of these.
        @objc func fieldTookKeyboard(_ note: Notification) {
            if (note.object as? UIView)?.window === view.window { leavePage() }
        }

        private func leavePage() {
            guard scroll?.policy.worksInPage == true else { return }
            scroll?.update { $0.leavePage(distance: distanceFromLatest) }
        }

        func setMoving(_ moving: Bool) {
            guard moving != isMoving else { return }
            isMoving = moving
            scroll?.setMoving(moving)
            self.moving(moving)
            if !moving { publishVisibleRows() }
        }

        private var distanceFromLatest: Double {
            max(0, view.contentSize.height + view.adjustedContentInset.bottom - (view.contentOffset.y + view.bounds.height))
        }

        func publishVisibleRows() {
            guard let scroll, view.bounds.height > 0 else { return }
            let visible = Set(layout.visibleIDs())
            if visible != scroll.visibleRowIDs { scroll.visibleRowIDs = visible }
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            let fromTop = min(max(scrollView.contentOffset.y + scrollView.adjustedContentInset.top, 0), 48)
            if fromTop != lastScrolledFromTop {
                lastScrolledFromTop = fromTop
                if updatesView {
                    Task { [weak self] in if let self { scrolledFromTop(lastScrolledFromTop) } }
                } else {
                    scrolledFromTop(fromTop)
                }
            }
            noticeOthersMove()
            measure()
            if !isMoving { publishVisibleRows() }
        }

        func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
            placeBeforeField = nil
            beginMove()
        }

        private func beginMove() {
            stopReturn()
            othersMove?.cancel()
            othersMove = nil
            scroll?.update { $0.beginGesture() }
            dragStarted()
            setMoving(true)
        }

        func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
            // Already at the top, the thread does not move and must not stop following.
            if scrollView.contentOffset.y > -scrollView.adjustedContentInset.top { beginMove() }
            return true
        }

        func scrollViewDidScrollToTop(_ scrollView: UIScrollView) { endGesture() }

        func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
            if !decelerate { endGesture() }
        }

        func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { endGesture() }

        func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
            if returnLink == nil { endGesture() }
        }

        private func endGesture() {
            publishEditsField()
            othersMove?.cancel()
            othersMove = nil
            if scroll?.policy.userScrolling == true { scroll?.update { $0.endGesture(distance: distanceFromLatest, typesInPage: view.typesInPage) } }
            setMoving(false)
        }
    }
}

private extension UIView {
    var isInPage: Bool { self is WKWebView || superview?.isInPage == true }
    var typesInPage: Bool { self is WKWebView ? holdsKeyboard : subviews.contains(where: \.typesInPage) }
    func sealedPage(typedIn room: CGFloat) -> (web: SealedWebView, place: CGRect)? {
        if let web = self as? SealedWebView { return web.typedPlace(in: room).map { (web, $0) } }
        return subviews.lazy.compactMap { $0.sealedPage(typedIn: room) }.first
    }
    private var holdsKeyboard: Bool { isFirstResponder || subviews.contains(where: \.holdsKeyboard) }
    /// A field of several lines is a `UITextView`. So is text that only a selection can hold.
    var editedField: UIView? {
        if self is UITextField || (self as? UITextView)?.isEditable == true { return isFirstResponder ? self : nil }
        return subviews.lazy.compactMap(\.editedField).first
    }
}

final class ConversationThreadCollectionView: UICollectionView {
    var resizingPage: () -> Bool = { false }
    var boundsChanged: () -> Void = {}
    var laidOut: () -> Void = {}
    var pageFieldMoved: () -> Void = {}
    private var visibleHeight: CGFloat = 0
    private(set) var isLayingOut = false
    var hasLaidOutSize: Bool { abs(bounds.height - adjustedContentInset.top - adjustedContentInset.bottom - visibleHeight) <= 0.5 }

    override func layoutSubviews() {
        isLayingOut = true
        defer { isLayingOut = false }
        let height = bounds.height - adjustedContentInset.top - adjustedContentInset.bottom
        if abs(height - visibleHeight) > 0.5 {
            let previous = visibleHeight
            visibleHeight = height
            if previous > 0 { boundsChanged() }
        }
        // UIKit animates a self-sizing row even when SwiftUI skips the animation.
        if UIAccessibility.isReduceMotionEnabled, resizingPage() {
            UIView.performWithoutAnimation { super.layoutSubviews() }
        } else {
            super.layoutSubviews()
        }
        laidOut()
    }
}

/// A row is measured at the list's width before it is placed, so its real height lands in the
/// same layout pass as its arrival.
final class ConversationThreadCell: UICollectionViewCell {
    struct Shows: Equatable { let id: String; let revision: Int }
    var shows: Shows?

    override func prepareForReuse() {
        super.prepareForReuse()
        mask = nil
    }

    override func preferredLayoutAttributesFitting(_ attributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
        let fitted = attributes.copy() as! UICollectionViewLayoutAttributes
        let size = contentView.systemLayoutSizeFitting(CGSize(width: attributes.size.width, height: 0),
                                                       withHorizontalFittingPriority: .required,
                                                       verticalFittingPriority: .fittingSizeLevel)
        fitted.size.height = size.height
        return fitted
    }
}

/// A row that leaves the screen comes back at the same measured height. A measurement that
/// differs from the estimate moves the scroll place by the same amount when the row is above the
/// anchor, in the same pass.
final class ConversationThreadListLayout: UICollectionViewLayout {
    enum Anchor: Equatable {
        case bottom
        case row(String, CGFloat)
    }

    static let estimate: CGFloat = 120
    var ids: () -> [String] = { [] }
    var followsBottom: () -> Bool = { true }
    var bottomAligned = false
    var rises: (String) -> Bool = { _ in false }
    var appearsAtOnce: (String) -> Bool = { _ in false }
    var holdsPlace: (String) -> Bool = { _ in true }
    var gap: (String) -> CGFloat = { _ in 0 }
    /// The change in height above the reader within a single row.
    var inlineGrowth: (String, CGFloat) -> CGFloat = { _, _ in 0 }
    var held: (() -> Bool)?
    private var isHeld: Bool { held?() ?? collectionView?.isTracking ?? false }
    private(set) var heights: [String: CGFloat] = [:]
    /// The rows on screen after the last layout pass. Only their heights are certain. A row that
    /// comes back can have another height, after a change of view, text size, width or content.
    private var onScreen: Set<String> = []
    func settle() { onScreen = Set(visibleIDs()) }
    private var order: [String] = []
    private var index: [String: Int] = [:]
    private var frames: [CGRect] = []
    private var contentHeight: CGFloat = 0
    private var rowsHeight: CGFloat = 0
    private var pending: Anchor?
    private var appearing: Set<String> = []

    // MARK: Geometry

    private var visibleTop: CGFloat {
        guard let view = collectionView else { return 0 }
        return view.contentOffset.y + view.adjustedContentInset.top
    }

    private var visibleHeight: CGFloat {
        guard let view = collectionView else { return 0 }
        return view.bounds.height - view.adjustedContentInset.top - view.adjustedContentInset.bottom
    }

    private func build() {
        order = ids()
        index = Dictionary(uniqueKeysWithValues: order.enumerated().map { ($1, $0) })
        let width = collectionView?.bounds.width ?? 0
        var y: CGFloat = 0
        frames = order.map { id in
            y += gap(id)
            let height = heights[id] ?? Self.estimate
            defer { y += height }
            return CGRect(x: 0, y: y, width: width, height: height)
        }
        contentHeight = y
        rowsHeight = y
        if bottomAligned, y < visibleHeight {
            let slack = visibleHeight - y
            frames = frames.map { $0.offsetBy(dx: 0, dy: slack) }
            contentHeight = visibleHeight
        }
    }

    override func prepare() {
        super.prepare()
        build()
    }

    override var collectionViewContentSize: CGSize {
        CGSize(width: collectionView?.bounds.width ?? 0, height: contentHeight)
    }

    override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
        frames.indices.compactMap { frames[$0].intersects(rect) ? attributes(at: $0) : nil }
    }

    override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        frames.indices.contains(indexPath.item) ? attributes(at: indexPath.item) : nil
    }

    private func attributes(at item: Int) -> UICollectionViewLayoutAttributes {
        let attributes = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: item, section: 0))
        attributes.frame = frames[item]
        return attributes
    }

    var restsOnComposer: Bool { bottomAligned && (rowsHeight < contentHeight - 0.5 || rowsHeight < visibleHeight) }

    override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
        newBounds.width != collectionView?.bounds.width
    }

    // MARK: Measured heights

    override func shouldInvalidateLayout(forPreferredLayoutAttributes preferred: UICollectionViewLayoutAttributes,
                                         withOriginalAttributes original: UICollectionViewLayoutAttributes) -> Bool {
        abs(preferred.frame.height - original.frame.height) > 0.5
    }

    override func invalidationContext(forPreferredLayoutAttributes preferred: UICollectionViewLayoutAttributes,
                                      withOriginalAttributes original: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutInvalidationContext {
        let context = super.invalidationContext(forPreferredLayoutAttributes: preferred, withOriginalAttributes: original)
        guard order.indices.contains(preferred.indexPath.item), let view = collectionView else { return context }
        let id = order[preferred.indexPath.item]
        var anchor = pending ?? currentAnchor(resizing: [id])
        let before = view.contentOffset.y
        // Keep the text below an offscreen page or picture in the same row still.
        let growth = inlineGrowth(id, visibleTop - (frame(of: id)?.minY ?? 0))
        if pending == nil, case .row(id, let top) = anchor { anchor = .row(id, top - growth) }
        heights[id] = preferred.frame.height
        build()
        context.contentOffsetAdjustment = CGPoint(x: 0, y: offset(for: anchor) - before)
        return context
    }

    // MARK: The anchor

    /// A row that the reader scrolls into view from above grows upward, off screen. A row already
    /// on screen that grows across the visible top keeps its own top, unless content above the reader changes size.
    func currentAnchor(keeping: Set<String>? = nil, resizing: Set<String> = []) -> Anchor {
        if followsBottom() { return .bottom }
        let top = visibleTop
        if let item = frames.indices.first(where: { frames[$0].minY < top && frames[$0].maxY > top }),
           resizing.contains(order[item]), onScreen.contains(order[item]) {
            return .row(order[item], frames[item].minY - top)
        }
        let places = frames.indices.filter { holdsPlace(order[$0]) && keeping?.contains(order[$0]) != false }
        if let item = places.first(where: { frames[$0].minY >= top - 0.5 }) ?? places.first(where: { frames[$0].maxY > top }) {
            return .row(order[item], frames[item].minY - top)
        }
        return .bottom
    }

    /// The first row that the reader sees, or nothing at the newest line.
    var readerRow: (id: String, top: CGFloat)? {
        if case .row(let id, let top) = currentAnchor() { return (id, top) }
        return nil
    }

    /// The offset stays within the content's limits, except under a finger, which may hold the
    /// content past its edge.
    func offset(for anchor: Anchor) -> CGFloat {
        guard let view = collectionView else { return 0 }
        let inset = view.adjustedContentInset
        let lowest = -inset.top
        let highest = max(lowest, contentHeight + inset.bottom - view.bounds.height)
        switch anchor {
        case .bottom: return highest
        case .row(let id, let screen):
            guard let item = index[id] else { return view.contentOffset.y }
            let target = frames[item].minY - screen - inset.top
            return isHeld ? target : min(max(target, lowest), highest)
        }
    }

    func keepBottomEdge(distance: Double) {
        guard let view = collectionView else { return }
        build()
        let bottom = offset(for: .bottom)
        view.contentOffset.y = max(bottom - CGFloat(distance), -view.adjustedContentInset.top)
    }

    func keepPlace() {
        if followsBottom() { go(to: .bottom) }
    }

    func go(to anchor: Anchor) {
        guard let view = collectionView else { return }
        build()
        view.contentOffset.y = offset(for: anchor)
    }

    func show(_ id: String, from top: CGFloat) {
        guard let view = collectionView else { return }
        build()
        guard let frame = frame(of: id) else { return }
        let inset = view.adjustedContentInset
        let end = frame.maxY + inset.bottom - view.bounds.height
        let y = max(min(max(view.contentOffset.y, end), frame.minY + top - inset.top), -inset.top)
        if abs(view.contentOffset.y - y) > 0.5 { view.contentOffset.y = y }
    }

    // MARK: Updates

    /// Call before rows arrive or leave: the anchor is taken from the old frames, from a row that
    /// stays, and held until the update has placed the new rows.
    func beginUpdate(inserting: Set<String>, keeping: Set<String>, changing: Set<String>) -> Anchor {
        let anchor = currentAnchor(keeping: keeping, resizing: changing)
        pending = anchor
        appearing = inserting
        return anchor
    }

    func endUpdate() {
        pending = nil
        appearing = []
    }

    override func targetContentOffset(forProposedContentOffset proposed: CGPoint) -> CGPoint {
        guard let pending else { return proposed }
        return CGPoint(x: proposed.x, y: offset(for: pending))
    }

    override func initialLayoutAttributesForAppearingItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        guard frames.indices.contains(indexPath.item) else { return nil }
        let attributes = attributes(at: indexPath.item)
        let id = order[indexPath.item]
        guard appearing.contains(id), !appearsAtOnce(id) else { return attributes }
        attributes.alpha = 0
        if indexPath.item == order.count - 1, rises(id) { attributes.frame.origin.y += 8 }
        return attributes
    }

    override func finalLayoutAttributesForDisappearingItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        let attributes = super.finalLayoutAttributesForDisappearingItem(at: indexPath)
        attributes?.alpha = 0
        return attributes
    }

    func frame(of id: String) -> CGRect? {
        index[id].map { frames[$0] }
    }

    func visibleIDs() -> [String] {
        let top = visibleTop, bottom = visibleTop + visibleHeight
        return frames.indices.compactMap { frames[$0].maxY > top && frames[$0].minY < bottom ? order[$0] : nil }
    }

    func retain(_ ids: Set<String>) {
        heights = heights.filter { ids.contains($0.key) }
    }
}
