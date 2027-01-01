import SwiftUI

/// The Sidebar, over the page or beside it: Chief and the active Managers, then the bottom row as on the
/// desktop: the Review card, and a card with Settled, Usage and Settings. Settled and Usage
/// each open their own card above the row; Settings opens the Settings page. Cards carry no
/// ticket rows.
struct SidebarView: View {
    let width: CGFloat
    let current: AppDestination
    let reviewBadge: Int
    var opening: Bool = false
    /// It stays beside the page of an opened iPhone Duo.
    var beside = false
    /// The Manager or The Boss of the page on screen, and the Ticket.
    var holder: AppDestination? = nil
    var ticket: String? = nil
    var openTicket: (String, AppDestination) -> Void = { _, _ in }
    let select: (AppDestination) -> Void
    /// Opens the Settings page itself.
    let openSettings: () -> Void
    let openConnections: (ConnectionAccount?) -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    private var avatars: ResourceHandle<AvatarsResponse> { store.resources.handle(AvatarResources.all) }
    @State private var crewClock = SidebarCrewClock()
    @State private var scrolling = false
    @State private var visibleCards = Set<String>()
    /// The card open above the bottom row, one at a time.
    @State private var drawer: SidebarDrawer?
    /// What the box holds: the open card, or the one closing, so it closes with its content.
    @State private var shown: SidebarDrawer?
    /// The shown card's own height, and the box's, which moves to it as the desktop's does.
    @State private var cardHeight: CGFloat = 0
    @State private var boxHeight: CGFloat = 0
    /// Counts closes, so only the latest close empties the box when it ends.
    @State private var closes = 0
    @Environment(RowActions.self) private var actions
    /// How far the list runs past its bottom edge, which sets the depth of its fade.
    @State private var listBelow: CGFloat = 0
    @State private var panelHeight: CGFloat = 0
    @State private var slotHeight: CGFloat = 0
    private var faces: Bool { beside && width <= SidebarWidth.faces }
    private var outer: Edge.Set { beside ? .leading : .horizontal }
    private var foot: CGFloat { beside ? 48 : SidebarBottomMetrics.row }

    var body: some View {
        let workingCrews = store.resolvedWorkingCrews
        VStack(spacing: 0) {
            ScrollView {
                VStack(spacing: RegularStaffTheme.Web.Rail.gap) {
                    card("sidebar-chief", owner: .chief, title: store.chief?.label ?? RoleName.boss,
                         signal: store.chiefSignal, destination: .chief, workingCrews: workingCrews)
                    ForEach(store.managers.filter { !store.archives.leaving.contains($0.id) }) { manager in
                        card("sidebar-manager-\(manager.id)", owner: .manager(manager.id), title: manager.title,
                             signal: manager.conversationSignal, destination: .manager(manager.id),
                             workingCrews: workingCrews)
                        archiveFailure(manager.id)
                    }
                }.padding(outer, RegularStaffTheme.Web.Rail.inset).padding(.vertical, RegularStaffTheme.Web.Rail.gap)
            }
            .scrollIndicators(.hidden)
            .onScrollPhaseChange { _, phase in
                scrolling = phase != .idle
            }
            .onScrollGeometryChange(for: CGFloat.self) { geometry in
                geometry.contentSize.height + geometry.contentInsets.bottom - geometry.visibleRect.maxY
            } action: { _, below in listBelow = max(0, below) }
            // No line: the list dissolves into the row while more of it is below, over the
            // last stretch of travel, as on the desktop. A list that fits shows no fade.
            .mask {
                let depth = min(listBelow, SidebarBottomMetrics.fade)
                VStack(spacing: 0) {
                    Color.black
                    LinearGradient(colors: [.black, .black.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: depth)
                }
            }
            VStack(spacing: 0) {
                // As on the desktop, the card opens upward from the row: the full-width box grows
                // to the card's height, the card rises out from behind the row's top edge with
                // it, and the list above gives it room. Nothing fades or grows sideways.
                VStack(spacing: 0) {
                    if let shown, !faces {
                        drawerCard(shown).padding(.bottom, RegularStaffTheme.Web.Rail.gap)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { cardHeight = $0 }
                .frame(maxWidth: .infinity, minHeight: boxHeight, maxHeight: boxHeight, alignment: .top)
                .clipped()
                .allowsHitTesting(drawer != nil)
                .accessibilityHidden(drawer == nil)
                // Beside the page there is no card above Review. Settings keeps the update.
                if !beside {
                    SidebarCardSlot(openConnections: openConnections)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { slotHeight = $0 }
                }
                bottomRow
            }
            .padding(outer, RegularStaffTheme.Web.Rail.inset).padding(.top, RegularStaffTheme.Web.Rail.gap)
        }
        .background(beside ? .clear : RegularStaffTheme.Web.ground)
        .foregroundStyle(RegularStaffTheme.Web.text)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { panelHeight = $0 }
        .resourceDemand(avatars)
        // A card's content can change its height while it is open, as rows arrive or one card
        // replaces another; the box follows with the same motion.
        .onChange(of: cardHeight) { _, height in
            guard drawer != nil else { return }
            withAnimation(reduceMotion ? nil : RegularStaffTiming.move.animation) { boxHeight = height }
        }
        .onChange(of: drawer == .settled, initial: true) { _, open in
            store.setNavigationDemand("sidebar.settled", open ? [ViewWindowRequest(section: "settled", limit: NavigationScope.maximumWindowRows)] : nil)
        }
        .onChange(of: scenePhase == .active && !reduceMotion, initial: true) { _, active in
            crewClock.setActive(active)
        }
        .onChange(of: workingCrews, initial: true) { _, next in
            store.rememberWorkingCrews(next)
        }
        .onDisappear {
            store.setNavigationDemand("sidebar.settled", nil)
            crewClock.stop()
            CrewPainter.shared.cancelPending()
        }
        .onChange(of: store.baseURL) { _, _ in drawer = nil; shown = nil; boxHeight = 0 }
        // From the faces, the card opens next to the Sidebar.
        .overlay(alignment: .bottomLeading) {
            if faces, let drawer {
                drawerCard(drawer).frame(width: 300, height: 300, alignment: .top)
                    .background(RegularStaffTheme.Web.rail, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Web.cardRadius))
                    .shadow(color: .black.opacity(0.4), radius: 20, y: 8)
                    .offset(x: width).padding(.bottom, RegularStaffTheme.Web.Rail.gap)
            }
        }
        .onChange(of: [current, holder]) { _, _ in if beside, let drawer { toggle(drawer) } }
        .onChange(of: ticket) { _, _ in if beside, let drawer { toggle(drawer) } }
    }

    private func card(_ identifier: String, owner: AvatarOwner, title: String, signal: ConversationSignal?,
                      destination: AppDestination, workingCrews: [String: [String]?]?) -> some View {
        let title = InlineMarkdown.label(title)
        let selected = beside ? holder == destination : current == destination
        let look = AvatarDrafts.shared.shown(owner, in: avatars.value)
        let target = switch owner {
        case .chief: Principal(kind: "chief", id: "chief")
        case .manager(let id): Principal(kind: "manager", id: id)
        }
        let busy = actions.isBusy(target.id)
        let crewTickets = WorkingCrewsResolver.crew(for: target.id, in: workingCrews)
        let isVisible = visibleCards.contains(target.id)
        return Button { select(destination) } label: { Text(title) }
            .modifier(SidebarManagerStyle(over: SidebarPortraitStyle(width: width, cardId: target.id, title: title, look: look,
                                                                        signal: signal, crewTickets: crewTickets, crewClock: crewClock,
                                                                        crewVisible: isVisible, suppressCrewMotion: scrolling || opening),
                                             beside: beside ? SidebarBesideStyle(width: width - RegularStaffTheme.Web.Rail.inset, cardId: target.id, title: title,
                                                                                 look: look, signal: signal, selected: selected, faces: faces) : nil))
            .accessibilityLabel(title)
            .accessibilityValue(CrewWords.cardAccessibilityValue(spokenSignal: signal?.spokenState,
                                                                 workingCount: crewTickets?.count))
            .accessibilityIdentifier(identifier)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .onScrollVisibilityChange(threshold: 0.01) { visible in
                if visible { visibleCards.insert(target.id) } else { visibleCards.remove(target.id) }
                crewClock.setCardVisible(target.id, visible: visible)
            }
            .pageActionMenu(PageAction.agentMenu(settled: owner == .chief ? nil : false), radius: RegularStaffTheme.Web.cardRadius,
                            can: { actions.can($0, target.id) }) {
                run($0, on: target, title: title)
            }
            .opacity(busy ? 0.45 : 1).disabled(busy)
            .modifier(SidebarOpenManager(shows: beside, first: owner == .chief) {
                if selected, !faces, current != .review || ticket != nil {
                    SidebarWorkers(holder: owner == .chief ? .chief : .manager(target.id), selected: ticket) {
                        openTicket($0, destination)
                    }
                }
            })
    }

    private func run(_ action: PageAction, on target: Principal, title: String) {
        if action == .archive { return store.archiveAtPress(target.id) }
        actions.run(action, on: target, title: title, machineID: store.chief?.machineId, client: store.client) { await store.refresh() }
    }

    /// A card's content stops at about half the Sidebar and scrolls past it.
    /// A status card that larger text made taller than its usual 204 points takes the rest from here.
    /// On a short panel, as in landscape, it also leaves room for the bottom row.
    private var cardContentLimit: CGFloat {
        if faces { return 250 }
        let half = max(160, panelHeight / 2 - 30 - max(0, slotHeight - 204))
        return max(44, min(half, panelHeight - slotHeight - 120))
    }

    /// The same icon closes its card; another icon puts its card in the box at once, and the
    /// box moves to its height. The card measures itself before the box opens to it.
    private func toggle(_ next: SidebarDrawer) {
        if drawer == next {
            drawer = nil
            closes += 1
            let close = closes
            withAnimation(reduceMotion ? nil : RegularStaffTiming.move.animation, completionCriteria: .logicallyComplete) {
                boxHeight = 0
            } completion: { if drawer == nil, closes == close { shown = nil } }
        } else {
            drawer = next
            // A card still in the box, open or closing, keeps its height until the new card
            // measures itself, so the box heads back to it; a new height then moves it on.
            if shown != nil {
                withAnimation(reduceMotion ? nil : RegularStaffTiming.move.animation) { boxHeight = cardHeight }
            }
            shown = next
        }
    }

    // MARK: The bottom row

    private var bottomRow: some View {
        let layout = faces ? AnyLayout(VStackLayout(spacing: RegularStaffTheme.Web.Rail.gap)) : AnyLayout(HStackLayout(spacing: RegularStaffTheme.Web.Rail.gap))
        return layout {
            if faces { places; reviewCard } else { reviewCard; places }
        }
        .padding(.bottom, RegularStaffTheme.Web.Rail.gap)
    }

    private var places: some View {
        let layout = faces ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
        return layout {
            placeButton(.settled, label: "Settled", identifier: "sidebar-settled") { Image(systemName: "archivebox") }
            // No system symbol has the desktop's thin bars, so Usage draws them.
            placeButton(.usage, label: "Usage", identifier: "sidebar-usage") { UsageBarsGlyph().frame(width: 22, height: 22) }
            // Settings is a place, not a card: it opens the Settings page, as Review does.
            Button { openSettings() } label: { Image(systemName: "slider.horizontal.3").font(.system(size: 17)) }
                .buttonStyle(SidebarPlaceStyle(open: current == .settings, size: placeSize))
                .accessibilityLabel("Settings")
                .accessibilityIdentifier("sidebar-settings")
                .accessibilityAddTraits(current == .settings ? .isSelected : [])
        }
        .padding(.horizontal, beside && !faces ? 2 : 0)
        .frame(maxWidth: faces ? .infinity : nil)
        .background(RegularStaffTheme.Web.rail, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Web.cardRadius))
    }

    private var placeSize: CGSize {
        faces ? CGSize(width: width - RegularStaffTheme.Web.Rail.inset, height: 36) : CGSize(width: beside ? 36 : 44, height: foot)
    }

    private var claims: Int { store.review?.claims ?? 0 }
    /// Review: the whole card is the button. It reads as the Review page does, "341 to
    /// review", or "All clear". When the words no longer fit, the count and the icon stay.
    private var reviewCard: some View {
        let onReview = current == .review
        let reviewColor = reviewBadge > 0 ? RegularStaffTheme.Web.accent
            : (onReview ? RegularStaffTheme.Web.secondary : RegularStaffTheme.Web.tertiary)
        let icon = Image(systemName: "tray").font(.system(size: 17))
            .foregroundStyle(reviewColor)
        let count = Text(String(reviewBadge)).regularStaffScaledFont(size: 17, weight: .semibold).monospacedDigit()
            .foregroundStyle(reviewColor)
        let words = Text(reviewBadge > 0 ? "to review" : claims > 0 ? "Claims wait" : "All clear")
            .foregroundStyle(onReview ? RegularStaffTheme.Web.strong : RegularStaffTheme.Web.secondary)
        return Button { select(.review) } label: {
            ViewThatFits(in: .horizontal) {
                if !beside || width >= SidebarWidth.words {
                    HStack(spacing: 0) {
                        if reviewBadge > 0 { count.padding(.trailing, beside ? 5 : 6) }
                        words
                        Spacer(minLength: beside ? 6 : 20)
                        icon
                    }
                }
                HStack(spacing: 8) {
                    Spacer(minLength: 0)
                    if reviewBadge > 0 { count }
                    icon
                    Spacer(minLength: 0)
                }
            }
            .regularStaffScaledFont(size: RegularStaffTheme.Web.rowSize, weight: .medium).lineLimit(1)
            .padding(.leading, faces ? 8 : beside ? 16 : 14).padding(.trailing, faces ? 0 : beside ? 8 : 13)
            .frame(maxWidth: .infinity, minHeight: faces ? 46 : foot)
            .contentShape(Rectangle())
        }
        .buttonStyle(SidebarCardStyle(open: beside && onReview, corner: beside ? 40 : RegularStaffTheme.Web.cardRadius))
        .accessibilityLabel(reviewBadge > 0 ? "Review, \(reviewBadge) to review" : claims > 0 ? "Review. " + ReviewSummary.claimsWait(claims) : "Review, all clear")
        .accessibilityIdentifier("sidebar-review")
        .accessibilityAddTraits(onReview ? .isSelected : [])
    }

    private func placeButton<Glyph: View>(_ kind: SidebarDrawer, label: String, identifier: String,
                                          @ViewBuilder glyph: () -> Glyph) -> some View {
        Button { toggle(kind) } label: { glyph().font(.system(size: 17)) }
            .buttonStyle(SidebarPlaceStyle(open: drawer == kind, size: placeSize))
            .accessibilityLabel(label)
            .accessibilityValue(drawer == kind ? "Expanded" : "Collapsed")
            .accessibilityIdentifier(identifier)
    }

    // MARK: The card above the row

    private func drawerCard(_ kind: SidebarDrawer) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            switch kind {
            case .settled:
                drawerHeading("Settled") {
                    if let count = store.counts?.settled { Text(String(count)).monospacedDigit() }
                }
                ScrollView { settledRows }
                    .frame(maxHeight: cardContentLimit).fixedSize(horizontal: false, vertical: true)
                    .scrollBounceBehavior(.basedOnSize)
            case .usage:
                SidebarUsageCard(contentLimit: cardContentLimit)
            }
        }
        .padding(6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RegularStaffTheme.Web.rail, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Web.cardRadius))
    }

    private var settledRows: some View {
        VStack(spacing: 0) {
            ForEach(store.workspaceSettled.filter { !store.archives.leaving.contains($0.id) }) {
                settledRow($0)
                archiveFailure($0.id)
            }
            if store.workspaceSettled.isEmpty, store.counts?.settled == 0 {
                Text("Nothing is settled.").regularStaffScaledFont(size: RegularStaffTheme.Web.smallSize).foregroundStyle(RegularStaffTheme.Web.tertiary)
                    .padding(.horizontal, RegularStaffTheme.Web.Rail.textInset).frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
            }
        }
    }

    @ViewBuilder private func archiveFailure(_ id: String) -> some View {
        if let failure = store.archives.failures[id] {
            Text(failure).regularStaffScaledFont(size: RegularStaffTheme.Web.smallSize).foregroundStyle(RegularStaffTheme.error)
                .padding(.horizontal, RegularStaffTheme.Web.Rail.textInset).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("sidebar-archive-error")
        }
    }

    private func settledRow(_ manager: ManagerSummary) -> some View {
        let title = InlineMarkdown.label(manager.title)
        let target = Principal(kind: "manager", id: manager.id)
        return HStack(spacing: 8) {
            Button { select(.manager(manager.id)) } label: {
                HStack {
                    FeltAvatarView(owner: .manager(manager.id), size: 32, role: .settled)
                    Text(title).lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    ConversationSignalMark(signal: manager.conversationSignal)
                }.contentShape(Rectangle())
            }.buttonStyle(SidebarButtonStyle(resting: manager.conversationSignal?.messageForOwner == true ? RegularStaffTheme.Web.strong : RegularStaffTheme.Web.railRow))
                .conversationAccessibility(label: title, signal: manager.conversationSignal)
                .pageActionMenu(PageAction.agentMenu(settled: true), can: { actions.can($0, target.id) }) {
                    run($0, on: target, title: title)
                }
            // A phone has no hover, so Reopen stays in sight on every row.
            Button("Reopen") { run(.reopen, on: target, title: title) }
                .regularStaffScaledFont(size: RegularStaffTheme.Web.smallSize).foregroundStyle(RegularStaffTheme.Web.tertiary)
                .disabled(!actions.can(.reopen, target.id)).accessibilityLabel("Reopen \(title)")
        }.regularStaffScaledFont(size: RegularStaffTheme.Web.rowSize)
            .padding(.horizontal, RegularStaffTheme.Web.Rail.textInset)
            .frame(minHeight: 44)
    }

    private func drawerHeading<Trailing: View>(_ title: String, @ViewBuilder trailing: () -> Trailing) -> some View {
        HStack {
            Text(title)
            Spacer()
            trailing()
        }
        .regularStaffScaledFont(size: RegularStaffTheme.Web.smallSize, weight: .medium).foregroundStyle(RegularStaffTheme.Web.tertiary)
        .padding(.horizontal, RegularStaffTheme.Web.Rail.textInset).frame(minHeight: 30)
    }
}

/// The card that the bottom row's icons open above it.
enum SidebarDrawer: Equatable { case settled, usage }

/// The desktop's Usage icon: three thin bars over a base line, on its 24-unit grid.
private struct UsageBarsGlyph: View {
    var body: some View {
        Canvas { context, size in
            let unit = size.width / 24
            var path = Path()
            let lines: [(CGPoint, CGPoint)] = [
                (CGPoint(x: 4.5, y: 19.25), CGPoint(x: 19.5, y: 19.25)),
                (CGPoint(x: 7.5, y: 15.5), CGPoint(x: 7.5, y: 12)),
                (CGPoint(x: 12, y: 15.5), CGPoint(x: 12, y: 6.5)),
                (CGPoint(x: 16.5, y: 15.5), CGPoint(x: 16.5, y: 9.75))
            ]
            for (start, end) in lines {
                path.move(to: CGPoint(x: start.x * unit, y: start.y * unit))
                path.addLine(to: CGPoint(x: end.x * unit, y: end.y * unit))
            }
            context.stroke(path, with: .foreground, style: StrokeStyle(lineWidth: 1.6 * unit, lineCap: .round))
        }
        .accessibilityHidden(true)
    }
}

private enum SidebarBottomMetrics {
    /// The row's height, as on the desktop.
    static let row: CGFloat = 44
    /// How deep the list's fade grows over its last stretch of travel.
    static let fade: CGFloat = 24
}

/// Usage in the card above the row, as the desktop's card shows it: each account by its mark,
/// provider and email, a failure on its own line, then its limits, the model's own under the
/// model's heading. Each limit is one line: its name, a bar of what is left, and the time
/// until it resets. The one refresh sits in the heading. It reads the same server reading as
/// the Usage page, only while it is open.
private struct SidebarUsageCard: View {
    let contentLimit: CGFloat
    @Environment(AppStore.self) private var store
    @State private var refreshing = false
    @State private var refreshError: String?
    /// Each press asks for one refresh. The refresh runs in the card's task, so it ends with the card.
    @State private var refreshRequest = 0
    @Environment(\.displayScale) private var displayScale
    private var resource: ResourceHandle<UsageAccounts> { store.resources.handle(UsageResources.accounts) }
    private var busy: Bool { refreshing || resource.value?.refresh.running == true }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Usage")
                Spacer()
                Button { Haptics.play(.press); refreshRequest += 1 } label: {
                    Image(systemName: "arrow.clockwise").font(.system(size: 15))
                        .symbolEffect(.rotate, isActive: busy)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(SidebarButtonStyle(resting: RegularStaffTheme.Web.secondary))
                .disabled(busy)
                .accessibilityLabel("Refresh usage")
                .accessibilityIdentifier("sidebar-usage-refresh")
            }
            .regularStaffScaledFont(size: RegularStaffTheme.Web.smallSize, weight: .medium).foregroundStyle(RegularStaffTheme.Web.tertiary)
            .padding(.leading, RegularStaffTheme.Web.Rail.textInset).frame(height: 36)
            ScrollView {
                TimelineView(.periodic(from: .now, by: 30)) { clock in
                    VStack(alignment: .leading, spacing: 0) {
                        if let refreshError { note(refreshError) }
                        if let accounts = resource.value {
                            ForEach(Array(accounts.accounts.enumerated()), id: \.element.id) { index, account in
                                // The desktop's hairline between accounts runs the card's inner width.
                                if index > 0 {
                                    Rectangle().fill(RegularStaffTheme.Web.border).frame(height: 1 / displayScale)
                                        .padding(.horizontal, -RegularStaffTheme.Web.Rail.textInset).padding(.vertical, RegularStaffTheme.Space.sm)
                                }
                                // The driver's colour, as the desktop's card takes it; a source no driver
                                // names takes the desktop's neutral grey.
                                SidebarUsageAccount(account: account, backend: store.backendLabel(account.backendKey), label: account.shownLabel(store.agentAccounts),
                                                    color: RegularStaffTheme.providerColor(UsagePresentation.hexColor(store.drivers?.driver(account.backendKey)?.accentColor) ?? 0xa1a1aa),
                                                    now: clock.date)
                            }
                            if accounts.accounts.isEmpty { note("No account reports limits yet.") }
                        } else if resource.error != nil {
                            note("Could not read limits.")
                        } else {
                            note("Reading limits…")
                        }
                    }
                    .padding(.horizontal, RegularStaffTheme.Web.Rail.textInset).padding(.bottom, RegularStaffTheme.Space.sm)
                }
            }
            .frame(maxHeight: contentLimit).fixedSize(horizontal: false, vertical: true)
            .scrollBounceBehavior(.basedOnSize)
        }
        .resourceDemand(resource)
        .task(id: refreshRequest) { if refreshRequest > 0 { await refresh() } }
    }

    private func note(_ text: String) -> some View {
        Text(text).regularStaffScaledFont(size: RegularStaffTheme.Web.smallSize).foregroundStyle(RegularStaffTheme.Web.tertiary)
            .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
    }

    @MainActor private func refresh() async {
        guard !busy else { return }
        refreshing = true
        defer { refreshing = false }
        guard let failures = await UsageResources.refreshAccounts(using: store.client, in: store.resources) else { return }
        refreshError = failures.first
    }
}

/// One account in the Sidebar's Usage card, laid out as the desktop's.
private struct SidebarUsageAccount: View {
    let account: UsageAccounts.Account
    let backend: String
    let label: String?
    let color: Color
    let now: Date
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: RegularStaffTheme.Space.sm) {
                // The desktop shows the driver's own icon, drawn in the driver's colour (Claude
                // orange, Codex monochrome); the bundled marks are single-colour, so they take it.
                ConversationBackendMark(backend: account.backendKey).foregroundStyle(color)
                Text(backend).regularStaffScaledFont(size: RegularStaffTheme.Web.rowSize, weight: .semibold)
                    .foregroundStyle(RegularStaffTheme.Web.strong).lineLimit(1).layoutPriority(1)
                if let label {
                    // The name keeps its place, and the end of the email is cut. The largest sizes have no space for both.
                    let line = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
                        : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: RegularStaffTheme.Space.sm))
                    line {
                        Text(label).layoutPriority(1)
                        if let email = account.email(below: label) { Text(email).help(email) }
                    }
                    .regularStaffScaledFont(size: RegularStaffTheme.Web.smallSize).foregroundStyle(RegularStaffTheme.Web.tertiary)
                    .lineLimit(1).truncationMode(.tail)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
            if !account.checking, let failure = UsagePresentation.failureNote(account, now: now) {
                Text(failure).regularStaffScaledFont(size: RegularStaffTheme.Web.smallSize).foregroundStyle(RegularStaffTheme.Web.error)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if account.observedAt == nil || account.windows.isEmpty {
                Text(account.checking ? "Reading…" : "No figures yet.")
                    .regularStaffScaledFont(size: RegularStaffTheme.Web.smallSize).foregroundStyle(RegularStaffTheme.Web.tertiary)
                    .frame(minHeight: 24)
            } else {
                ForEach(UsagePresentation.windowGroups(account.windows), id: \.modelScope) { group in
                    if let scope = group.modelScope {
                        Text(scope.uppercased())
                            .regularStaffScaledFont(size: 11, weight: .medium).tracking(0.66)
                            .foregroundStyle(RegularStaffTheme.Web.tertiary)
                            .padding(.top, RegularStaffTheme.Space.sm).padding(.bottom, 2)
                            .accessibilityAddTraits(.isHeader)
                    }
                    ForEach(group.rows, id: \.window.id) { row in limit(row.window, label: row.label) }
                }
            }
        }
    }

    private func limit(_ window: UsageAccounts.Window, label: String) -> some View {
        let reading = UsagePresentation.limit(window, now: now)
        let reset = reading.time
        let spent = !account.checking && reading.nearlySpent
        let name = Text(label).foregroundStyle(RegularStaffTheme.Web.secondary).lineLimit(1).fixedSize()
            .frame(minWidth: 58, alignment: .leading)
        let bar = Capsule().fill(RegularStaffTheme.Web.recessed).frame(height: 4)
            .overlay(alignment: .leading) {
                GeometryReader { track in
                    Capsule().fill(spent ? RegularStaffTheme.Web.error : color)
                        .frame(width: track.size.width * Double(reading.percentLeft ?? 0) / 100)
                        .opacity(account.checking ? 0 : 1)
                }
            }
            .overlay { if account.checking && reading.percentLeft != nil { UsageBarSweep() } }
            .clipShape(Capsule())
            .frame(minWidth: 24)
        let time = Text(reset ?? "—")
            .fontWeight(reset == nil ? .regular : .medium).monospacedDigit()
            .foregroundStyle(account.checking ? RegularStaffTheme.Web.tertiary : spent ? RegularStaffTheme.Web.error
                             : reset == nil ? RegularStaffTheme.Web.tertiary : RegularStaffTheme.Web.strong)
            .lineLimit(1).fixedSize()
        return Group {
            if typeSize.isAccessibilitySize {
                // At the largest sizes the bar takes its own line under the name and the time.
                VStack(spacing: RegularStaffTheme.Space.xs) {
                    HStack { name; Spacer(minLength: RegularStaffTheme.Space.sm); time }
                    bar
                }.padding(.vertical, 2)
            } else {
                HStack(spacing: 10) { name; bar; time.frame(minWidth: 62, alignment: .trailing) }
            }
        }
        .regularStaffScaledFont(size: RegularStaffTheme.Web.smallSize)
        .frame(minHeight: 24)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(window.name)
        .accessibilityValue(reading.voiceOver)
    }
}

/// The desktop's reading sweep: a soft light that crosses an empty bar while its account is checked.
private struct UsageBarSweep: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var travelled = false
    var body: some View {
        GeometryReader { track in
            LinearGradient(colors: [.clear, RegularStaffTheme.lift.opacity(0.16), .clear], startPoint: .leading, endPoint: .trailing)
                .frame(width: track.size.width * 0.36)
                .offset(x: travelled ? track.size.width * 1.0 : -track.size.width * 0.36)
        }
        .opacity(reduceMotion ? 0 : 1)
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.linear(duration: 1.2).repeatForever(autoreverses: false)) { travelled = true }
        }
    }
}

/// An icon of the row's second card: a 44 pt target with the desktop's 32 pt wash, which
/// shows while it is pressed or its card is open.
private struct SidebarPlaceStyle: ButtonStyle {
    let open: Bool
    let size: CGSize
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(open || configuration.isPressed ? RegularStaffTheme.Web.strong : RegularStaffTheme.Web.secondary)
            .frame(width: 32, height: 32)
            .background(open ? RegularStaffTheme.Web.selected : configuration.isPressed ? RegularStaffTheme.Web.hover : .clear,
                        in: RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.md))
            .frame(width: size.width, height: size.height)
            .contentShape(Rectangle())
    }
}

struct SidebarTitleSize: PreferenceKey {
    static var defaultValue: CGSize? { nil }
    static func reduce(value: inout CGSize?, nextValue: () -> CGSize?) {
        value = nextValue() ?? value
    }
}

/// The card of the Sidebar that slides over, or of the one that stays.
private struct SidebarManagerStyle: ViewModifier {
    let over: SidebarPortraitStyle
    let beside: SidebarBesideStyle?
    @ViewBuilder func body(content: Content) -> some View {
        if let beside { content.buttonStyle(beside) } else { content.buttonStyle(over) }
    }
}

/// The card owns the crop. Its name sets the height and never competes with the signal for space.
private struct SidebarPortraitStyle: ButtonStyle {
    typealias Rail = RegularStaffTheme.Web.Rail
    let width: CGFloat
    let cardId: String
    let title: String
    let look: AvatarLook?
    let signal: ConversationSignal?
    let crewTickets: [String]?
    let crewClock: SidebarCrewClock
    let crewVisible: Bool
    let suppressCrewMotion: Bool
    @ScaledMetric(relativeTo: .title3) private var titleSize = Rail.titleSize
    @Environment(\.accessibilityReduceMotion) private var still
    @ScaledMetric(relativeTo: .title3) private var inlineWidth: CGFloat = 240

    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var scale
    @Environment(\.layoutDirection) private var direction
    private var colours: ColourSteps {
        RegularStaffTheme.PageKit.avatarColours[FeltPainter.Look.colourIndex(look?.colour ?? "colour-steel")]
    }
    private var place: ScenePlace { ScenePlace(card: cardId, light: scheme == .light) }
    private var day: SceneByDay? { scheme == .light ? SceneByDay(fill: colours.css[3]) : nil }

    func makeBody(configuration: Configuration) -> some View {
        let lineHeight = titleSize * Rail.titleLine / Rail.titleSize
        let narrow = width <= 306
        let size: CGFloat = narrow ? 88 : 104
        let inset: CGFloat = 12
        let leading = size + inset
        let cardWidth = width - 2 * Rail.inset
        // Preserve the original title column when the bubble appears or disappears.
        let nameWidth = cardWidth - leading - inset - Rail.gap - 16
        let font = UIFont.systemFont(ofSize: titleSize, weight: .semibold)
        let stacked = cardWidth < inlineWidth || title.split(whereSeparator: \.isWhitespace).contains { word in
            let attributes: [NSAttributedString.Key: Any] = [.font: font, .kern: -0.014 * titleSize]
            return (String(word) as NSString).size(withAttributes: attributes).width > nameWidth
        }
        let message = signal?.messageForOwner == true
        let visible = message || signal?.working == true
        let speech = { (label: CGSize?) in
            SidebarSpeech(stacked: stacked, narrow: narrow, wrapped: (label?.height ?? 0) > lineHeight)
        }
        let name = configuration.label
            .font(.system(size: titleSize, weight: .semibold))
            .tracking(-0.014 * titleSize)
            .lineSpacing(max(0, lineHeight - UIFont.systemFont(ofSize: titleSize).lineHeight))
            .foregroundStyle(RegularStaffTheme.Web.strong)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .background {
                GeometryReader { label in
                    Color.clear.preference(key: SidebarTitleSize.self, value: label.size)
                }
            }
            .frame(maxWidth: .infinity, minHeight: Rail.titleLine, alignment: .leading)

        ZStack {
            if stacked {
                VStack(alignment: .leading, spacing: Rail.gap) {
                    portrait(size: 72)
                    name
                }.padding(inset)
            } else {
                // The shell offers 85% of the window, so a 360 pt phone gives the panel 306 pt.
                name
                    .padding(.trailing, Rail.gap + 16)
                    .padding(inset)
                    .padding(.leading, size)
                    .frame(minHeight: 96)
                    .overlay(alignment: .bottomLeading) {
                        portrait(size: size).offset(x: narrow ? 0 : 4, y: narrow ? 8 : 12)
                    }
            }
        }
        .backgroundPreferenceValue(SidebarTitleSize.self) { label in
            GeometryReader { card in
                let print = StoryPrint(character: look?.avatar.character, colours: colours.css, day: day,
                                       scale: scale, card: card.size, stacked: stacked, label: label,
                                       leading: leading, lineHeight: lineHeight, direction: direction)
                let ground = day.map { Color(css: $0.sky) } ?? colours.lit.opacity(0.64)
                SidebarScene(place: place, ground: look == nil ? .clear : ground, print: print)
                    .overlay(alignment: .topLeading) {
                        speech(label).fade(ground).opacity(visible ? 1 : 0)
                            .animation(still ? nil : RegularStaffTiming.state.animation, value: visible)
                            .allowsHitTesting(false)
                    }
                    .overlay {
                        if crewTickets != nil {
                            let placement = CrewPlacement(
                                width: card.size.width,
                                height: card.size.height,
                                nameHeight: label?.height ?? lineHeight,
                                stacked: stacked,
                                narrow: narrow
                            )
                            ManagerCrewView(cardId: cardId, look: look, tickets: crewTickets,
                                            placement: placement, clock: crewClock,
                                            visible: crewVisible, suppressMotion: suppressCrewMotion)
                        }
                    }
            }
        }
        .overlayPreferenceValue(SidebarTitleSize.self) { label in
            GeometryReader { _ in
                let layout = speech(label)
                if visible {
                    SpeechBubble(layout: layout, colour: scheme == .light ? colours.fill : colours.light, lit: colours.light, message: message)
                        .transition(still ? .identity : .opacity.animation(RegularStaffTiming.state.animation)
                            .combined(with: .scale(scale: 0.84, anchor: UnitPoint(x: 0.12, y: 0.94))
                                .animation(RegularStaffTiming.move.animation)))
                        .offset(x: layout.x, y: layout.y)
                }
            }
            .animation(still ? nil : RegularStaffTiming.state.animation, value: signal)
            .allowsHitTesting(false)
        }
        .clipShape(RoundedRectangle(cornerRadius: RegularStaffTheme.Web.cardRadius))
        .contentShape(Rectangle())
    }

    private func portrait(size: CGFloat) -> some View {
        ZStack {
            if let look { SidebarCharacter(place: place, look: look, size: size) }
        }.frame(width: size, height: size)
    }
}

/// The card's character. It never shows before the card's picture. When both must still be
/// made, they fade in together.
private struct SidebarCharacter: View {
    let place: ScenePlace
    let look: AvatarLook
    let size: CGFloat
    @State private var painted = false
    @Environment(\.displayScale) private var scale
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        let felt = FeltPainter.Look(look, markStep: .lit)
        let ready = ScenePictures.shared.picture(place) != nil
            && (painted || FeltPainter.shared.cached(felt, points: size, scale: scale, role: .mini) != nil)
        ZStack {
            if ready {
                FeltImage(look: felt, size: size, role: .mini)
                    .id(look.avatar.character)
                    .transition(.opacity)
            }
        }
        .animation(still ? nil : RegularStaffTiming.state.animation, value: ready)
        .task {
            let (size, scale) = (size, scale)
            await Task.detached(priority: .userInitiated) {
                _ = try? FeltPainter.shared.image(felt, points: size, scale: scale, role: .mini)
            }.value
            painted = true
        }
    }
}

/// Coordinates in the same 36 by 32 view box as the web portrait.
private struct SidebarSpeech {
    let stacked, narrow, wrapped: Bool

    var width: CGFloat { wrapped && !stacked ? 32 : 36 }
    var x: CGFloat { stacked ? 76 : (narrow ? 76 : 92) - (wrapped ? 12 : 0) }
    var y: CGFloat { stacked ? 12 : 8 }

    // Restore the card dye only under the bubble. Keep the portrait above this layer.
    func fade(_ colour: Color) -> some View {
        RegularStaffTheme.Web.rail.overlay(colour)
            .frame(width: 80, height: 56)
            .mask(RadialGradient(colors: [.black, .clear], center: .center, startRadius: 24, endRadius: 40)
                .frame(width: 80, height: 80).scaleEffect(x: 1, y: 0.7))
            .offset(x: x + width / 2 - 48, y: y - 16)
    }
}

private struct SpeechBubble: View {
    let layout: SidebarSpeech
    let colour: Color
    let lit: Color
    let message: Bool
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var still

    private static let balloon = Path(SVGPath.path("M17.5 2C7.2 2 1 6.6 1 14.3c0 4.4 2.4 8 6.5 10.1-.6 2.4-2 4.5-3.7 6.2 3.9-.3 7.7-1.9 10.7-4.1 1 .1 2.2.2 3.4.2C28.4 26.7 35 22.2 35 14.3S28.1 2 17.5 2Z"))
    private static let lines = Path(SVGPath.path("M10.5 12H25M10.5 17h10"))

    var body: some View {
        ZStack(alignment: .topLeading) {
            if message {
                ZStack(alignment: .topLeading) {
                    Self.balloon.fill(scheme == .light ? colour : RegularStaffTheme.Web.strong.mix(with: colour, by: 0.35))
                    Self.lines.stroke(style: StrokeStyle(lineWidth: 2.4, lineCap: .round))
                        .foregroundStyle(Color(dark: 0x111318, light: Paper.card))
                }
                .compositingGroup()
                .shadow(color: Color(dark: Color(hex: 0x090909).opacity(0.44), light: RegularStaffTheme.lift.opacity(0.24)), radius: 2, y: scheme == .light ? 1 : 2)
            } else {
                ForEach(0..<3) { index in
                    // The desktop's working dots: WorkspaceRailCard.svelte, `.own i`.
                    let dot = Circle().fill(RegularStaffTheme.Web.secondary.mix(with: lit, by: 0.4, in: .device))
                        .frame(width: 4, height: 4)
                    Group {
                        if still {
                            dot.offset(y: index == 1 ? -2 : 0)
                        } else {
                            dot.keyframeAnimator(initialValue: 0.0, repeating: true) { view, lift in
                                view.offset(y: -4 * lift)
                            } keyframes: { _ in
                                let delay = Double(index) * RegularStaffTiming.state.duration
                                LinearKeyframe(0, duration: delay)
                                LinearKeyframe(1, duration: 1.3 * 0.26, timingCurve: .easeOut)
                                LinearKeyframe(0, duration: 1.3 * 0.29, timingCurve: .easeOut)
                                LinearKeyframe(0, duration: 1.3 * 0.45 - delay)
                            }
                        }
                    }
                    .position(x: 11 + CGFloat(index) * 7, y: 14)
                }
            }
        }
        .frame(width: 36, height: 32)
        .scaleEffect(layout.width / 36, anchor: .topLeading)
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}

private struct SidebarCardStyle: ButtonStyle {
    let open: Bool
    /// The lower outer corner, which follows the screen's round corner beside the page.
    let corner: CGFloat
    func makeBody(configuration: Configuration) -> some View {
        let radius = RegularStaffTheme.Web.cardRadius
        configuration.label
            .background(configuration.isPressed ? RegularStaffTheme.Web.hover : open ? RegularStaffTheme.Web.selected : RegularStaffTheme.Web.rail)
            .clipShape(UnevenRoundedRectangle(topLeadingRadius: radius, bottomLeadingRadius: corner, bottomTrailingRadius: radius, topTrailingRadius: radius, style: .continuous))
    }
}

private struct SidebarButtonStyle: ButtonStyle {
    var resting = RegularStaffTheme.Web.railRow
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(configuration.isPressed ? RegularStaffTheme.Web.strong : resting)
            .background(configuration.isPressed ? RegularStaffTheme.Web.hover : .clear, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.md))
    }
}
