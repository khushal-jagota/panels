import SwiftUI
import UIKit

/// Review: the summary screen, or one card with one purpose. The shell's ReviewSession
/// owns the queue; this screen shows it, reads the next cards ahead and acts on them.
struct ReviewView: View {
    let savedWork: ReviewSavedWork
    let session: ReviewSession
    let isActive: Bool
    // A linked Review starts at the summary without resetting the shared pass.
    @State private var showsSummary: Bool
    private var shown: ReviewItem? { showsSummary ? nil : session.shown }
    @State private var actionItem: ReviewItem?
    @State private var appeared = false
    private var active: Bool { isActive && appeared && scenePhase == .active && !store.contentCovered }
    /// How many cards are read before they reach the screen, the shown one included.
    private static let readAhead = 3
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openRoute) private var openRoute
    @Environment(PageFrame.self) private var frame: PageFrame?
    @Environment(\.barAtSide) private var barAtSide
    @State private var cardHeight: CGFloat = 180
    @State private var cardErrors: [String] = []
    private var server: String { LocalStore.server(store.baseURL) }
    private var snapshotCurrent: Bool { savedWork.key == ReviewSavedWork.Key(server: server, revision: LocalStore.shared.outgoingRevision(server)) }

    init(savedWork: ReviewSavedWork, session: ReviewSession, isActive: Bool = true, startsOnSummary: Bool = false) {
        self.savedWork = savedWork
        self.session = session
        self.isActive = isActive
        _showsSummary = State(initialValue: startsOnSummary)
    }

    var body: some View {
        ScreenTextEntryScope { textEntry in
            VStack(spacing: 0) {
                if shown == nil { topBar(textEntry) }
                content(textEntry)
            }
            .onPreferenceChange(CardErrors.self) { cardErrors = $0 }
            .toolbar { if barAtSide { ToolbarItem(placement: .topBarTrailing) { actionsButton(textEntry) } } }
        }
        .sheet(item: $actionItem) { item in
            switch item.owningTicketID.map(ConversationOwner.ticket) ?? item.owner {
            case .ticket(let id):
                ticketActions(id)
            case .manager(let id):
                AgentActionsSheet(target: Principal(kind: "manager", id: id),
                                  settled: store.presentation?.managersById[id]?.settled ?? false) { await store.refresh() }
            case .chief:
                AgentActionsSheet(target: Principal(kind: "chief", id: "chief"), settled: nil) { await store.refresh() }
            case nil:
                EmptyView()
            }
        }
        .onAppear { appeared = true }
        .onDisappear { appeared = false }
        .onChange(of: savedWork.key) { _, _ in restoreSavedWork() }
        .onChange(of: active) { _, active in if active { restoreSavedWork() } }
        .screenLoadState("review", hasContent: session.loaded || session.unavailable, error: store.reviewQueueResource.error ?? store.errors["Navigation"]?.note) { await store.refresh() }
        .navigationTitle("").navigationBarTitleDisplayMode(.inline)
        .background(PanelsTheme.Web.surface).panelsScreen()
        .task(id: "\(store.baseURL):\(active):\(store.connectionSession):\(savedWork.key?.revision ?? -1):\(session.upcoming(Self.readAhead).map(\.id).joined(separator: ","))") {
            guard active, snapshotCurrent else { return }
            await readAhead()
        }
        // The shared Tickets of these cards stay in memory and current while Review is open.
        .resourceDemand(isActive ? session.upcoming(Self.readAhead).filter(\.isProposal).map { store.resources.handle(TicketResources.detail($0.ticketId)) } : [])
    }

    @ViewBuilder private func content(_ textEntry: ScreenTextEntryContext) -> some View {
        if savedWork.key?.server != server { Color.clear }
        else if let item = shown {
            ReviewCardScreen(item: item, presentation: session.exits, session: session, savedWork: savedWork, isActive: active, cardHeight: $cardHeight) { skip, locked in topBar(textEntry, skip: skip, locked: locked) }
                .id("\(item.id)#\(session.exits)").transition(.identity)
        } else if session.unavailable || session.loaded {
            ReviewSummaryView(summary: session.summary, workingCount: store.runningWorkerCount ?? 0, isActive: active,
                              waitingLine: ConnectionWait(store.serverConnection.banner).flatMap(savedWork.waiting.goes),
                              unavailable: session.unavailable) { pass in
                Haptics.play(.selection)
                session.startPass(pass)
                showsSummary = false
            }
            .besideWidth(frame?.beside == true)
        } else {
            ScrollView { Color.clear.frame(height: 1) }.panelsRefreshable { await store.pull() }
        }
    }

    // A message or ask need not have read the Ticket. Get its current record for Backlog.
    private func ticketActions(_ id: String) -> some View {
        let resource = store.resources.handle(TicketResources.detail(id))
        let detail = resource.value?.detail
        return TicketActionsSheet(ticketID: id, ticket: detail, manifest: nil, client: store.client,
            loadError: resource.error, onBacklogged: { session.putAway(id) }, onDeleted: {
                actionItem = nil
                session.putAway(id)
                Task { await store.reviewQueueResource.refreshNow() }
            }, refresh: {
                if detail == nil { await resource.refresh() }
                else { await store.reviewQueueResource.refreshNow() }
            })
        .resourceDemand(resource)
        .presentationDetents([.medium, .large])
    }

    /// The bar's actions: on a card, the other pass and the card's Ticket or conversation;
    /// on the summary, Chief.
    @ViewBuilder private func topBar(_ textEntry: ScreenTextEntryContext, skip: (() -> Void)? = nil, locked: Bool = false) -> some View {
        // Shorten both labels on narrow phones. VoiceOver keeps the full titles.
        ViewThatFits(in: .horizontal) {
            topBarRow(textEntry, short: false, skip: skip, locked: locked)
            topBarRow(textEntry, short: true, skip: skip, locked: locked)
            if let skip {
                compactBar(textEntry, skip: skip, locked: locked, foldOpen: false)
                compactBar(textEntry, skip: skip, locked: locked, foldOpen: true)
            }
        }
        // Room for the Sidebar button, which an iPhone Duo does not show here.
        .padding(.leading, frame?.beside == true || barAtSide ? ReviewStyle.gutter : 72).padding(.trailing, 14)
        .frame(minHeight: 52).besideWidth(frame?.beside == true)
        SaveErrorLine(shownOnCards: cardErrors)
    }
    @ViewBuilder private func topBarRow(_ textEntry: ScreenTextEntryContext, short: Bool, skip: (() -> Void)?, locked: Bool) -> some View {
        HStack(spacing: 8) {
            if skip != nil, !short, let item = shown, let row = store.presentation?.ticketsById[item.ticketId] {
                Text(InlineMarkdown.label(row.managerTitle ?? RoleName.boss)).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.Web.secondary)
            }
            Spacer(minLength: 0)
            if let other = passAction {
                barButton(short ? other.shortTitle : other.title) { textEntry.endEditing(); Haptics.play(.selection); session.startPass(other.pass) }
                    .accessibilityLabel(other.title)
                    .accessibilityIdentifier("review.otherPass")
            }
            if let route = barRoute {
                barButton(short && shown != nil ? "Open" : route.title) {
                    textEntry.endEditingBeforeNavigation { openRoute(route.route) }
                }
                .accessibilityLabel(route.title)
                .accessibilityIdentifier(route.identifier)
            }
            if let skip { skipButton(textEntry, skip: skip, locked: locked) }
            if !barAtSide { actionsButton(textEntry) }
        }
    }
    @ViewBuilder private func actionsButton(_ textEntry: ScreenTextEntryContext) -> some View {
        if savedWork.key?.server == server, let item = shown {
            let title = item.owningTicketID == nil ? "Page actions" : "Task actions"
            Button {
                textEntry.endEditing()
                actionItem = item
            } label: {
                if barAtSide { Label(title, systemImage: "ellipsis") }
                else { Image(systemName: "ellipsis").frame(width: 44, height: 44) }
            }
            .foregroundStyle(PanelsTheme.Web.text).tint(PanelsTheme.Web.text)
            .accessibilityLabel(title)
            .accessibilityIdentifier("review.actions")
        }
    }
    private func skipButton(_ entry: ScreenTextEntryContext, skip: @escaping () -> Void, locked: Bool) -> some View {
        barButton("Skip") { entry.endEditing(); Haptics.play(.tap); skip() }
            .accessibilityIdentifier("review.skip").disabled(locked)
    }

    private func compactBar(_ entry: ScreenTextEntryContext, skip: @escaping () -> Void, locked: Bool, foldOpen: Bool) -> some View {
        HStack(spacing: 8) {
            Spacer(minLength: 0)
            if !foldOpen, let route = barRoute {
                barButton("Open") { entry.endEditingBeforeNavigation { openRoute(route.route) } }
                    .accessibilityIdentifier(route.identifier).accessibilityLabel(route.title)
            }
            skipButton(entry, skip: skip, locked: locked)
            Menu {
                if let other = passAction {
                    Button(other.title) { entry.endEditing(); session.startPass(other.pass) }
                        .accessibilityIdentifier("review.otherPass")
                }
                if foldOpen, let route = barRoute {
                    Button(route.title) { entry.endEditingBeforeNavigation { openRoute(route.route) } }
                        .accessibilityIdentifier(route.identifier)
                }
                Button("Task actions") { entry.endEditing(); actionItem = shown }
            } label: { Image(systemName: "ellipsis").frame(width: 44, height: 44) }
            .accessibilityLabel("Task actions").accessibilityIdentifier("review.actions")
        }
    }

    /// "Review skipped (n)" in the new pass, "Review new" in the skipped pass.
    private var passAction: (pass: ReviewPass, title: String, shortTitle: String)? {
        guard savedWork.key?.server == server, shown != nil else { return nil }
        return session.summary.otherPass(from: session.pass)
    }
    private var barRoute: (title: String, route: AppRoute, identifier: String)? {
        guard savedWork.key?.server == server else { return nil }
        guard let item = shown else {
            return (session.loaded || session.unavailable) ? ("Open the Boss", .chief, "review.openChief") : nil
        }
        if let ticket = item.owningTicketID { return ("Open task", .ticket(ticket), "review.openTicket") }
        guard let owner = item.owner, let id = item.conversationId else { return nil }
        return ("Open conversation", .conversation(owner: owner, id: id), "review.openConversation")
    }
    @ViewBuilder private func barButton(_ title: String, action: @escaping () -> Void) -> some View {
        let button = Button(action: action) { Text(title).panelsScaledFont(size: 13.5, weight: .medium).lineLimit(1) }
            .foregroundStyle(PanelsTheme.Web.text)
        if #available(iOS 26.0, *) { button.buttonStyle(.glass).buttonBorderShape(.capsule) }
        else { button.buttonStyle(.bordered).buttonBorderShape(.capsule) }
    }

    private func restoreSavedWork() {
        guard active, snapshotCurrent else { return }
        for decision in session.decisions.all { decision.refreshVoiceDraft() }
        session.messageDecisions.refreshAttempts()
    }

    /// Keep the next cards ready before the current one leaves: a proposal with its
    /// manifest, a message with its unread run, an ask with its wording. Each read is
    /// also saved on the phone, so a card read ahead still works offline.
    private func readAhead() async {
        let api = store.client, resources = store.resources
        var loads: [@MainActor @Sendable () async -> Void] = []
        for item in session.upcoming(Self.readAhead) {
            switch item.reviewItemType {
            case "message":
                let decision = session.messageDecisions.decision(for: item, savedWork: savedWork)
                if !decision.isCurrent(for: item) { loads.append { await decision.load(item: item, api: api) } }
            case "ask":
                let decision = session.askDecisions.decision(for: item)
                let viewFreshAt = store.viewFreshAt
                if !decision.loaded { loads.append { await decision.load(item: item, api: api, viewFreshAt: viewFreshAt) } }
            case ReviewItem.returnedType, ReviewItem.lateAnswerType: break
            default:
                let decision = session.decisions.decision(for: item)
                // The shown card reads itself again on each connection.
                if decision.proposal == nil || (!decision.isReadAhead && item.id != session.shown?.id) {
                    loads.append { await decision.load(item: item, api: api, resources: resources) }
                }
            }
        }
        await withTaskGroup(of: Void.self) { group in
            for (index, load) in loads.enumerated() {
                if index >= 3 { await group.next() }
                group.addTask { await load() }
            }
        }
        session.retainLoaded()
        for item in session.upcoming(Self.readAhead) where item.isProposal {
            if let proposal = session.decisions.decision(for: item).proposal { await api.saveFiles(of: proposal) }
        }
    }
}

/// One card: its title and recap, its kind's content and controls, the swipe that skips
/// it, its entrance and its exit.
private struct ReviewCardScreen<Bar: View>: View {
    let item: ReviewItem
    let presentation: Int
    let session: ReviewSession
    let savedWork: ReviewSavedWork
    let isActive: Bool
    @Binding var cardHeight: CGFloat
    let topBar: ((() -> Void)?, Bool) -> Bar
    @State private var busyAction: String?
    @Environment(AppStore.self) private var store
    @State private var motion = ReviewCardMotion()

    var body: some View {
        card.environment(\.reviewEnded, session.ended(item) { opensNewVersion in
            guard opensNewVersion else { skip(nil); return }
            motion.leave(swipeWidth: nil) {
                guard session.presents(item, at: presentation) else { return }
                var transaction = Transaction(animation: nil)
                transaction.disablesAnimations = true
                withTransaction(transaction) { session.openNewVersion(item) }
            }
        })
    }

    @ViewBuilder private var card: some View {
        let proposal = item.reviewItemType == "proposal"
        topBar(proposal ? { skip(nil) } : nil, busyAction != nil || motion.leaving || (proposal && session.decisions.decision(for: item).busy))
        switch item.reviewItemType {
        case "message":
            ReviewMessageCard(item: item, isActive: isActive, decision: session.messageDecisions.decision(for: item, savedWork: savedWork),
                              refusal: session.refusalNotes[item.id], motion: motion, onSkip: skip,
                              onResolve: { coverage, afterExit in resolve(afterExit, coverage: coverage) })
        case "ask":
            ReviewAskCard(item: item, isActive: isActive, decision: session.askDecisions.decision(for: item),
                          motion: motion, onSkip: skip, onResolve: { resolve($0) })
        case ReviewItem.lateAnswerType:
            ReviewLateAnswerCard(item: item, note: session.refusalNotes[item.id] ?? "", motion: motion, onSkip: skip, onResolve: { resolve($0) })
        case ReviewItem.returnedType:
            ReviewReturnedCard(item: item, isActive: isActive, returned: session.returnedDecision(item.id), motion: motion, onSkip: skip,
                               onResolve: { resolve($0) })
        default:
            ReviewProposalCard(item: item, isActive: isActive, savedWork: savedWork, decision: session.decisions.decision(for: item),
                               refusal: session.returnedDecision(item.id), notice: session.notice?.item.id == item.id ? session.notice : nil,
                               cardHeight: $cardHeight, motion: motion, onSkip: skip, onHold: { if session.presents(item, at: presentation) { session.resolve(item) } },
                               onReviewerClosed: { session.reviewerSheetClosed() },
                               onResolve: { resolve($0) }, busyAction: $busyAction)
        }
    }

    private func skip(_ swipeWidth: CGFloat?) {
        motion.leave(swipeWidth: swipeWidth) {
            guard session.presents(item, at: presentation) else { return }
            var transaction = Transaction(animation: nil)
            transaction.disablesAnimations = true
            withTransaction(transaction) { session.skip(item, store: store) }
        }
    }

    /// Handled here: the card leaves at once, and the next one follows its exit.
    private func resolve(_ afterExit: (() -> Void)?, coverage: ReviewQueue.Coverage = .card) {
        // A card already leaving by Skip finishes that exit instead.
        guard session.presents(item, at: presentation), !motion.leaving else { afterExit?(); return }
        session.resolve(item, coverage: coverage)
        motion.leave(swipeWidth: nil) {
            afterExit?()
            guard session.presents(item, at: presentation) else { return }
            var transaction = Transaction(animation: nil)
            transaction.disablesAnimations = true
            withTransaction(transaction) { session.finishExit(item) }
            Task { await store.refresh() }
        }
    }
}

/// A card's entrance, its swipe and its exit.
@MainActor @Observable final class ReviewCardMotion {
    var drag: CGFloat = 0
    var crossedThreshold = false
    private(set) var leaving = false
    var visible = false
    var reduceMotion = false

    func leave(swipeWidth: CGFloat?, then action: @escaping () -> Void) {
        guard !leaving else { return }
        let animation = reduceMotion ? PanelsTiming.state.animation : PanelsTiming.move.animation
        withAnimation(animation, completionCriteria: .logicallyComplete) {
            leaving = true
            if let swipeWidth, !reduceMotion { drag = -swipeWidth }
        } completion: {
            action()
        }
    }
}

struct ReviewSwipeRegions: PreferenceKey {
    static let defaultValue: [ReviewSwipe.Region] = []
    static func reduce(value: inout [ReviewSwipe.Region], nextValue: () -> [ReviewSwipe.Region]) {
        value.append(contentsOf: nextValue())
    }
}

extension EnvironmentValues {
    @Entry var inReviewCard = false
    /// A future web strip reports its answer through ReviewSwipeRegions for this ID only.
    @Entry var reviewWebTouch: UUID? = nil
}

/// A player always owns its scrubber. A horizontal scroll view needs room to scroll.
struct ReviewStrip: ViewModifier {
    var always = false
    @Environment(\.inReviewCard) private var inCard
    @State private var overflows = false

    func body(content: Content) -> some View {
        if !inCard { content }
        else if always { content.background { region } }
        else {
            content
                .onScrollGeometryChange(for: Bool.self) { $0.contentSize.width > $0.containerSize.width + 1 }
                    action: { _, wide in overflows = wide }
                .background { if overflows { region } }
        }
    }

    private var region: some View {
        GeometryReader { proxy in
            Color.clear.preference(key: ReviewSwipeRegions.self,
                value: [.strip(proxy.frame(in: .named("review-card")))])
        }
    }
}

/// The frame every card shares: the scrolling title, recap and content; the controls
/// docked below; Skip by a leftward swipe past 30% of the width.
struct ReviewCardFrame<Content: View, Dock: View>: View {
    let title: String
    let recap: String?
    let recapTarget: Principal?
    var inline = false
    let motion: ReviewCardMotion
    /// True while an action is under way, so the swipe waits.
    let locked: Bool
    let onSkip: (CGFloat?) -> Void
    var refresh: (@Sendable () async -> Void)? = nil
    @ViewBuilder let content: Content
    @ViewBuilder let dock: Dock
    @Environment(\.screenTextEntry) private var textEntry
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(AppStore.self) private var store

    @Environment(\.dynamicTypeSize) private var typeSize
    // A long proposal at accessibility sizes can leave the decision several screens away.
    private var pinned: Bool { inline && typeSize.isAccessibilitySize }
    @State private var selectingText = false
    @State private var regions: [ReviewSwipe.Region] = []
    @State private var swipe: ReviewSwipe?
    @GestureState private var dragging = false
    @Environment(PageFrame.self) private var frame: PageFrame?
    private var webTouch: UUID? {
        if case .web(let id) = swipe { return id }
        return nil
    }
    @ScaledMetric(relativeTo: .title) private var titleSize: CGFloat = 23
    @ScaledMetric private var recapSize: CGFloat = 14
    private struct Heading: Equatable { let title: String; let recap: String? }
    /// A new title or recap can have more lines, so it waits until the reader is at the top.
    @State private var heading: Heading?
    @State private var scrolled = false

    var body: some View {
        let latest = Heading(title: self.title, recap: self.recap)
        let title = (heading ?? latest).title, recap = (heading ?? latest).recap
        GeometryReader { geometry in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    PanelsSelectableText(InlineMarkdown.label(title), font: .systemFont(ofSize: titleSize, weight: .semibold),
                        color: UIColor(PanelsTheme.Web.strong), tracking: -0.37)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityAddTraits(.isHeader)
                        .modifier(DecisionForegroundFade())
                    if inline, let recap, !recap.isEmpty {
                        TicketRecapText(text: recap).modifier(RecapMenu(target: recapTarget)).padding(.top, 8)
                    } else if let recap, !recap.isEmpty {
                        PanelsSelectableText(InlineMarkdown.render(recap, baseURL: store.baseURL),
                            font: .systemFont(ofSize: recapSize), color: UIColor(PanelsTheme.Web.secondary), lineSpacing: 5)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.top, 8)
                            .modifier(RecapMenu(target: recapTarget))
                            .accessibilityLabel("Recap").accessibilityValue(InlineMarkdown.label(recap))
                            .modifier(DecisionForegroundFade())
                    }
                    if inline {
                        VStack(alignment: .leading, spacing: 14) {
                            content.modifier(DecisionForegroundFade())
                            if !pinned { dock.id(DecisionNoteInSight.target) }
                        }
                            .padding(14).frame(maxWidth: .infinity, alignment: .leading)
                            .panelsCard(PanelsTheme.Web.cardFill, radius: PanelsTheme.Web.cardRadius)
                            .padding(.top, 18)
                    } else { content.padding(.top, 18) }
                }
                .environment(\.inReviewCard, true)
                .environment(\.reviewWebTouch, webTouch)
                .onPreferenceChange(ReviewSwipeRegions.self) { regions = $0 }
                .environment(\.panelsTextSelectionChanged, { selected in
                    selectingText = selected
                    if selected { motion.drag = 0; motion.crossedThreshold = false }
                })
                .padding(.horizontal, 18).padding(.top, 10).padding(.bottom, 28)
                .besideWidth(frame?.beside == true).pagePlaceContent()
                .offset(x: motion.drag)
                .opacity(motion.visible && !motion.leaving ? 1 : 0)
                .allowsHitTesting(!motion.leaving)
                .simultaneousGesture(DragGesture(minimumDistance: 24, coordinateSpace: .named("review-card"))
                    .updating($dragging) { _, active, _ in active = true }
                    .onChanged { value in
                        if swipe == nil { swipe = ReviewSwipe(start: value.startLocation, regions: regions) }
                        guard swipe?.movesCard(in: regions) == true else { return }
                        guard !locked, !selectingText, !motion.leaving, abs(value.translation.width) > abs(value.translation.height) * 1.5 else { return }
                        if motion.drag == 0 { Haptics.prepare(.snap) }
                        motion.drag = min(0, value.translation.width)
                        let crossed = -motion.drag > geometry.size.width * ReviewStyle.swipeFraction
                        if crossed && !motion.crossedThreshold { Haptics.play(.snap) }
                        motion.crossedThreshold = crossed
                    }
                    .onEnded { value in
                        defer { swipe = nil }
                        guard swipe?.movesCard(in: regions) == true else { return }
                        guard !locked, !selectingText, !motion.leaving else { return }
                        if -motion.drag > geometry.size.width * ReviewStyle.swipeFraction, abs(value.translation.width) > abs(value.translation.height) * 1.5 {
                            textEntry?.endEditing()
                            onSkip(geometry.size.width)
                        } else { withAnimation(reduceMotion ? nil : PanelsTiming.move.animation) { motion.drag = 0 } }
                        motion.crossedThreshold = false
                    })
                .coordinateSpace(name: "review-card")
            }
            .modifier(KeepsPagePlace())
            .onChange(of: dragging) { _, active in
                // A cancelled gesture never calls onEnded.
                if !active, swipe != nil {
                    swipe = nil
                    if !motion.leaving {
                        withAnimation(reduceMotion ? nil : PanelsTiming.move.animation) { motion.drag = 0 }
                        motion.crossedThreshold = false
                    }
                }
            }
            .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > 1 } action: { _, away in
                scrolled = away
                if !away { heading = latest }
            }
            .onChange(of: latest, initial: true) { _, latest in if !scrolled || heading == nil { heading = latest } }
            .accessibilityIdentifier("review-content")
            .gesture(TapGesture().onEnded { textEntry?.endEditing() })
            .scrollDismissesKeyboard(.interactively)
            .scrollDisabled(motion.leaving)
            .modifier(DecisionNoteInSight(focused: inline && !pinned && textEntry?.focus.wrappedValue != nil))
            .clipped()
            .modifier(DecisionScrollViewport(enabled: !inline || pinned))
            .safeAreaInset(edge: .bottom, spacing: 0) {
                Group {
                    if pinned { ReviewDock { dock } }
                    else if !inline { dock }
                }.opacity(motion.leaving ? 0 : 1).allowsHitTesting(!motion.leaving)
            }
            .panelsRefreshable { [store, refresh] in await store.refresh(); await refresh?() }
        }
        .onAppear {
            motion.reduceMotion = reduceMotion
            withAnimation(reduceMotion ? PanelsTiming.state.animation : PanelsTiming.move.animation) { motion.visible = true }
        }
    }
}
