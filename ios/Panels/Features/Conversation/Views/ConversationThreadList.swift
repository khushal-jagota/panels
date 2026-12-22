import SwiftUI
import UIKit

/// The thread's scroll state that SwiftUI draws: Latest, its dot and the rows on screen.
/// The list owns the scroll place itself; SwiftUI asks it to move through this object.
@MainActor @Observable final class ConversationThreadScroll {
    @ObservationIgnored private(set) var policy = ConversationScrollPolicy()
    private(set) var showLatest = false
    private(set) var hasNewOutput = false
    /// A field on screen inside the thread has the keyboard. Latest would lie over the buttons of its card.
    fileprivate(set) var editsField = false
    /// Rows at least partly on screen, published when the set changes.
    var visibleRowIDs: Set<String> = []
    /// A finger, a glide or a return to Latest is moving the thread.
    @ObservationIgnored private(set) var moving = false
    @ObservationIgnored weak var list: (any ConversationThreadListControl)?

    func update(_ change: (inout ConversationScrollPolicy) -> Void) {
        change(&policy)
        if showLatest != policy.showLatest { showLatest = policy.showLatest }
        if hasNewOutput != policy.hasNewOutput { hasNewOutput = policy.hasNewOutput }
    }

    /// A tap opens or closes something in place: what it opens grows below the tapped row.
    func tap() { update { $0.tap() } }
    func setMoving(_ moving: Bool) { self.moving = moving }
    func receiveOutput() { update { $0.receiveOutput() } }
    func returnToLatest(animated: Bool) { update { $0.returnToLatest() }; list?.scrollToLatest(animated: animated) }
    /// Another conversation opens at its newest line, with nothing of the last one's reading kept.
    func reset() { update { $0 = ConversationScrollPolicy() }; visibleRowIDs = []; list?.scrollToLatest(animated: false) }
}

/// The part of the screen a hosted row can see, in the row's own coordinates. A hosted row has
/// no SwiftUI scroll view around it, so the list tells it, and a long reply builds its text and
/// pictures only near the screen. `nil` until the list has placed the row.
@MainActor @Observable final class ConversationRowViewport {
    static let space = "conversation-row"
    var visible: CGRect?
}

extension EnvironmentValues {
    @Entry var conversationRowViewport: ConversationRowViewport? = nil
}

/// What SwiftUI asks of the list.
@MainActor protocol ConversationThreadListControl: AnyObject {
    func scrollToLatest(animated: Bool)
}

/// The thread as a UIKit collection view whose layout owns every row's height and the scroll
/// place. When a height changes or rows arrive or leave, the layout keeps the newest line in
/// place while the reader follows it, and otherwise the row the reader is on, in the same
/// layout pass, also under a finger or a fling. The rows stay SwiftUI views.
struct ConversationThreadList<Entry: Identifiable & Equatable, Cell: View>: UIViewRepresentable where Entry.ID == String {
    let entries: [Entry]
    let scroll: ConversationThreadScroll
    /// Focus rests short content against the composer; Team and Full start at the top.
    let bottomAligned: Bool
    /// New rows fade in, and the thread slides to them, only in Focus while it follows.
    let animatesInserts: Bool
    let topInset: CGFloat
    let bottomInset: CGFloat
    /// A sent message enters 8 points low.
    let rises: (Entry) -> Bool
    /// A reply that takes over the timer's bubble is there from its first frame.
    var appearsAtOnce: (Entry) -> Bool = { _ in false }
    /// The space above each row.
    let gap: (Entry) -> CGFloat
    /// Rows that can hold the reader's place. Controls such as Earlier messages cannot: a page
    /// that arrives below one must not push the reader's message away.
    let holdsPlace: (Entry) -> Bool
    let moving: (Bool) -> Void
    /// A finger started to move the thread.
    let dragStarted: () -> Void
    let scrolledFromTop: (CGFloat) -> Void
    let endEditing: () -> Void
    /// What the rows draw with besides their entries, such as the lens and the measured text.
    /// A change draws every row again.
    let drawing: AnyHashable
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
        view.addGestureRecognizer(tap)
        coordinator.attach(view, layout: layout)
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
    }

    /// The list's single owner of the scroll place and the bridge to SwiftUI.
    @MainActor final class Coordinator: NSObject, UICollectionViewDelegate, ConversationThreadListControl {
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
        private var isMoving = false
        private var lastScrolledFromTop: CGFloat = -1
        /// SwiftUI updates the list now, and can drop a state that changes in the middle of it.
        fileprivate var updatesView = false

        func attach(_ view: ConversationThreadCollectionView, layout: ConversationThreadListLayout) {
            self.view = view
            self.layout = layout
            layout.ids = { [weak self] in self?.order ?? [] }
            layout.followsBottom = { [weak self] in
                guard let self, placeBeforeField == nil else { return false }
                return scroll?.policy.shouldFollowContent ?? true
            }
            view.boundsChanged = { [weak self] in self?.visibleHeightChanged() }
            view.laidOut = { [weak self] in self?.laidOut() }
            let registration = UICollectionView.CellRegistration<ConversationThreadCell, String> { [weak self] cell, _, id in
                self?.configure(cell, id)
            }
            dataSource = UICollectionViewDiffableDataSource(collectionView: view) { view, indexPath, id in
                view.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: id)
            }
        }

        /// Each row's content revision, new when the row arrives, its entry changes or the rows
        /// draw differently. One counter for all rows, so a cell never shows a row that left.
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
            // Typing can add a line to the card and push its buttons down.
            if placeBeforeField != nil, laidOutSize != view.contentSize, !isMoving { showField() }
            laidOutDistance = distanceFromLatest
            laidOutSize = view.contentSize
            layout.settle()
            measure()
            if !isMoving, scroll?.visibleRowIDs.isEmpty == true, view.window != nil { publishVisibleRows() }
        }

        /// How far the newest line was at the end of the last layout pass. A resize reads it before
        /// its own pass: a scroll callback during the resize already sees the new height.
        private var laidOutDistance: Double = 0
        private var laidOutSize = CGSize.zero

        /// How far the newest line is, for Latest and for following again after a tap.
        private func measure() {
            guard let scroll else { return }
            var next = scroll.policy
            next.measure(distance: distanceFromLatest)
            if next != scroll.policy { scroll.update { $0 = next } }
        }

        /// Rows that arrive, leave or change. The layout keeps its anchor across the update.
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
                arrivalEnds = CACurrentMediaTime() + PanelsTiming.move.duration
                var covers: [(UICollectionViewCell, UIView)] = []
                UIView.animate(withDuration: PanelsTiming.move.duration, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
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

        /// When the current row arrival's motion ends.
        private var arrivalEnds: CFTimeInterval = 0

        /// When the visible height last changed.
        private var heightChanged: CFTimeInterval = 0

        /// The visible height changed. While the reader follows, the newest line stays at the
        /// bottom. One step during a row's arrival, such as the composer emptying after Send, joins
        /// that motion: one move from where the thread is on screen to the new bottom. A message box
        /// that opens or closes by itself changes the height at each frame, and the thread takes each
        /// of those steps at once.
        func visibleHeightChanged() {
            let cells = UIView.inheritedAnimationDuration > 0 ? view.visibleCells : []
            defer { keepOnScreen(cells, for: UIView.inheritedAnimationDuration) }
            let now = CACurrentMediaTime()
            let runs = now - heightChanged < 0.05
            heightChanged = now
            // Short content rests on the composer, so its frames depend on the visible height.
            if layout.restsOnComposer { layout.invalidateLayout() }
            if showField() { return }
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

        /// The place to go back to when the keyboard of a field inside the thread closes.
        private var placeBeforeField: ConversationThreadListLayout.Anchor?

        private var editedField: (id: String, cell: ConversationThreadCell, field: UITextField)? {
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
                let edits = editedField.map { $0.cell.frame.intersects(view.bounds) } ?? false
                if scroll.editsField != edits { scroll.editsField = edits }
            }
        }

        /// A field inside the thread, such as a key card's, has the keyboard: the thread moves only as
        /// far as the field and the end of its row, where the card's buttons are, need to stand above it.
        /// If both do not fit, the field stays. False if no field here has the keyboard.
        @discardableResult private func showField() -> Bool {
            publishEditsField()
            guard let (id, cell, field) = editedField else { return false }
            if placeBeforeField == nil { placeBeforeField = layout.currentAnchor() }
            let label = field.convert(field.bounds, to: cell).minY - 32
            owning { layout.show(id, from: label) }
            return true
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

        // The animated return to Latest. Each frame closes part of the distance that is left now,
        // so a composer that shrinks, or a row that arrives or is measured on the way, only changes
        // the distance: the thread never moves back, and the return always ends at the newest line.
        private var returnLink: CADisplayLink?
        private var returnStarted: CFTimeInterval = 0
        private var returnProgress: Double = 0

        @objc private func stepReturn(_ link: CADisplayLink) {
            let progress = PanelsTiming.move.progress(at: link.targetTimestamp - returnStarted)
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

        // Who moves the thread. The list marks its own moves, and a finger reports itself. Any other
        // scroll at an unchanged size is the reader's: VoiceOver, Page Up or a focus change.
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

        @objc func tapped() { endEditing() }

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

        /// The reader moves the thread. It stops following and cancels a move to Latest that has
        /// not landed.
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
            if scroll?.policy.userScrolling == true { scroll?.update { $0.endGesture(distance: distanceFromLatest) } }
            setMoving(false)
        }
    }
}

private extension UIView {
    /// The text field in this view that has the keyboard.
    var editedField: UITextField? {
        if let field = self as? UITextField { return field.isFirstResponder ? field : nil }
        return subviews.lazy.compactMap(\.editedField).first
    }
}

/// Tells its layout when the visible height changes, as when navigation settles or the
/// keyboard and composer move.
final class ConversationThreadCollectionView: UICollectionView {
    var boundsChanged: () -> Void = {}
    /// After each layout pass: rows may have moved without a scroll.
    var laidOut: () -> Void = {}
    private var visibleHeight: CGFloat = 0
    private(set) var isLayingOut = false
    /// The visible height is the one the last layout pass had.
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
        super.layoutSubviews()
        laidOut()
    }
}

/// A row of the thread. It is measured at the list's width before it is placed, so its real
/// height lands in the same layout pass as its arrival.
final class ConversationThreadCell: UICollectionViewCell {
    struct Shows: Equatable { let id: String; let revision: Int }
    /// The row and revision this cell's content shows.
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

/// A vertical stack of rows. It keeps every row's measured height, so a row that leaves the
/// screen comes back at the same height. Rows not measured yet use an estimate, and a
/// measurement that differs moves the scroll place by the same amount when the row is above
/// the anchor, in the same pass.
final class ConversationThreadListLayout: UICollectionViewLayout {
    enum Anchor: Equatable {
        /// The newest line stays at the bottom edge.
        case bottom
        /// This row's top stays this far from the visible top.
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
    /// Whether a finger holds the thread. Host tests stand in for the finger here.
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
    /// The rows' own height, without the space that rests short content on the composer.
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

    /// Content shorter than the screen, or that was, sits on the composer.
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
        let anchor = pending ?? currentAnchor(resizing: [id])
        let before = view.contentOffset.y
        heights[id] = preferred.frame.height
        build()
        context.contentOffsetAdjustment = CGPoint(x: 0, y: offset(for: anchor) - before)
        return context
    }

    // MARK: The anchor

    /// While following, the newest line. Otherwise the first row whose top is at or below the
    /// visible top: a row the reader scrolls into view from above grows upward, off screen.
    /// A row already on screen that grows across the visible top, such as a tapped row whose
    /// top is above the screen, keeps its own top: what it opened grows below.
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

    /// The scroll place that puts the anchor where it was. Within the content's limits,
    /// except under a finger, which may hold the content past its edge.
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

    /// The visible height changed at the bottom: what was at the bottom edge stays there. The
    /// newest line stays `distance` points below it, as it was, within the content's limits.
    func keepBottomEdge(distance: Double) {
        guard let view = collectionView else { return }
        build()
        let bottom = offset(for: .bottom)
        view.contentOffset.y = max(bottom - CGFloat(distance), -view.adjustedContentInset.top)
    }

    /// The visible height changed: hold the newest line while following.
    func keepPlace() {
        if followsBottom() { go(to: .bottom) }
    }

    func go(to anchor: Anchor) {
        guard let view = collectionView else { return }
        build()
        view.contentOffset.y = offset(for: anchor)
    }

    /// Moves only as far as this row needs to be on screen from `top`, in the row, to its end.
    /// If that does not fit, `top` stays on screen.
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

    /// Called before rows arrive or leave: the anchor is taken from the old frames, from a row
    /// that stays, and held until the update has placed the new rows.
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

    /// Rows at least partly inside the visible height.
    func visibleIDs() -> [String] {
        let top = visibleTop, bottom = visibleTop + visibleHeight
        return frames.indices.compactMap { frames[$0].maxY > top && frames[$0].minY < bottom ? order[$0] : nil }
    }

    /// Forget heights of rows that left the thread.
    func retain(_ ids: Set<String>) {
        heights = heights.filter { ids.contains($0.key) }
    }
}
