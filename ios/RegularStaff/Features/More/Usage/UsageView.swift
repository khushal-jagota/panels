import SwiftUI
import Charts

struct UsageView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(AppStore.self) private var store
    @State private var metric = "Limits"
    @State private var window = UsageWindow()
    @State private var provider = "All"
    private var accountsResource: ResourceHandle<UsageAccounts> { store.resources.handle(UsageResources.accounts) }
    private var recordedResource: ResourceHandle<RecordedUsage> { store.resources.handle(window.request) }
    private var summary: UsageSummary? { window.summary }
    private var accounts: UsageAccounts? { accountsResource.value }
    /// Providers with recorded use. Limits shows every account, with no filter.
    private var providers: [String] {
        var seen = Set<String>()
        return (summary?.providers.compactMap(\.provider) ?? []).filter { seen.insert($0).inserted }
    }
    @State private var refreshError: String?
    private var error: String? { refreshError ?? (metric == "Limits" ? accountsResource.error : recordedError) }
    private var recordedError: String? {
        if let openFailure { return openFailure.note }
        if asking { return nil }
        return recordedResource.error ?? (window.isLost ? "The server has no totals for this period." : nil)
    }
    private var loading: Bool { metric == "Limits" ? accounts == nil : summary == nil && (asking || !window.hasOnlyFailures) }
    @State private var refreshing = false
    /// The server is asked to open the window. Only the newest ask counts.
    @State private var asking = false
    @State private var asks = 0
    @State private var openFailure: ServerReadFailure?
    /// The home still reads. A failed read can leave an old answer that says so.
    private var homeReads: Bool { window.home?.checking == true && recordedResource.failure == nil }
    /// The Refresh button plays its outcome when the home has answered.
    @State private var announcesHome = false
    /// The refresh runs here, or one started anywhere else is still running.
    private var busy: Bool { refreshing || (metric == "Limits" ? accounts?.refresh.running == true : asking || homeReads) }
    private struct AnswerStamp: Equatable { let server: String; let key: String; let publication: Int }
    /// Accounts that just answered say "Updated" for a moment. This follows the server's answers.
    @State private var updatedAccounts: Set<String> = []
    @State private var checkingAccounts: [String: Bool] = [:]
    private var checkingNow: [String: Bool] {
        Dictionary((accounts?.accounts ?? []).map { ($0.accountKey, $0.checking) }, uniquingKeysWith: { first, _ in first })
    }
    private let metrics = ["Tokens", "Cost", "Limits"]
    private var selectedMetrics: UsageMetrics? {
        provider == "All" ? summary?.totals : summary?.providers.first { $0.provider == provider }
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { clock in
            usageList(now: clock.date)
        }
    }

    private func usageList(now: Date) -> some View {
        List {
            Section {
                Picker("Usage", selection: $metric) { ForEach(metrics, id: \.self) { Text($0) } }.accessibleSegmentedPicker().disabled(refreshing)
                if metric != "Limits" {
                    Picker("Provider", selection: $provider) {
                        Text("All").tag("All")
                        ForEach(providers, id: \.self) { Text(store.backendLabel($0)).tag($0) }
                    }
                }
            }.listRowBackground(RegularStaffTheme.raised)
            // A first read that fails says why in the spinner's place. A failed refresh of rows
            // already shown says so below them, so no row moves.
            if loading { ReadPlaceholder(label: "Reading usage…", error: error) { await retry() } }
            if metric == "Limits" { limits(now: now) } else { recorded }
            if let error, !loading { Section { LoadErrorView(message: error) { await retry() } } }
        }
        .regularStaffNavigationTitle("Usage", role: .usage).regularStaffScreen()
        .resourceDemand(accountsResource, active: metric == "Limits")
        .resourceDemand(recordedResource, active: metric != "Limits")
        .regularStaffRefreshable { await refresh() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { Haptics.play(.press); Task { await refresh(announcesResult: true) } } label: {
                    Label("Refresh", systemImage: "arrow.clockwise")
                        .labelStyle(.titleAndIcon)
                        .symbolEffect(.rotate, isActive: busy)
                }
                .accessibilityLabel("Refresh")
                .accessibilityIdentifier("usage.refresh")
                .disabled(busy)
            }
        }
        .onChange(of: metric) { old, new in
            Haptics.play(.selection)
            refreshError = nil
            if new == "Limits" { announcesHome = false } else if old == "Limits" { Task { await openWindow() } }
        }
        .onAppear {
            window.select(window.days)
            if metric != "Limits" { Task { await openWindow() } }
        }
        // A return to the app, or a connection that came back.
        .onChange(of: store.connectionSession) { _, _ in
            if metric != "Limits" { Task { await openWindow() } }
        }
        .onChange(of: AnswerStamp(server: store.resources.server, key: recordedResource.key, publication: recordedResource.entry.publication), initial: true) { _, _ in
            takeAnswer()
        }
        .onChange(of: provider) { _, _ in Haptics.play(.selection) }
        .onChange(of: checkingNow) { _, now in noteAnswers(now) }
    }

    private func limits(now: Date) -> some View {
        Group {
            if let accounts {
                Section {
                    ForEach(accounts.accounts) { account in
                        UsageLedgerAccount(account: account, backend: store.backendLabel(account.backendKey), label: account.shownLabel(store.agentAccounts),
                                           color: UsagePresentation.hexColor(store.drivers?.driver(account.backendKey)?.accentColor).map(RegularStaffTheme.providerColor) ?? RegularStaffTheme.accent,
                                           updated: updatedAccounts.contains(account.accountKey), now: now)
                    }
                    if accounts.accounts.isEmpty {
                        MoreSelectableText("No account reports limits yet. Refresh to read them.", color: RegularStaffTheme.muted)
                    }
                } header: {
                    MoreSelectableText(UsagePresentation.observedLine(accounts, now: now), style: .footnote, color: RegularStaffTheme.muted, monospacedDigits: true)
                }
                .listRowBackground(RegularStaffTheme.raised)
            }
        }
    }
    /// An account whose check ended without a failure says "Updated" for a moment.
    private func noteAnswers(_ now: [String: Bool]) {
        let answered = Set(now.filter { checkingAccounts[$0.key] == true && !$0.value }.keys)
        let fine = answered.filter { key in accounts?.accounts.first { $0.accountKey == key }?.failure == nil }
        checkingAccounts = now
        guard !fine.isEmpty else { return }
        withAnimation(reduceMotion ? nil : RegularStaffTiming.state.animation) { updatedAccounts.formUnion(fine) }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(1800))
            withAnimation(reduceMotion ? nil : RegularStaffTiming.state.animation) { updatedAccounts.subtract(fine) }
        }
    }

    private var recorded: some View {
        Group {
            Section {
                Picker("Period", selection: Binding(get: { window.days }, set: { days in
                    Haptics.play(.selection)
                    refreshError = nil; openFailure = nil; announcesHome = false
                    window.select(days)
                    Task { await openWindow() }
                })) {
                    Text("24 hours").tag(1); Text("7 days").tag(7); Text("30 days").tag(30); Text("90 days").tag(90)
                }.accessibleSegmentedPicker().disabled(refreshing)
                VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
                    let value = metric == "Cost" ? UsagePresentation.cost(selectedMetrics?.costUsd) : UsagePresentation.number(selectedMetrics?.totalTokens)
                    Text(value)
                        .font(RegularStaffTheme.TypeScale.title).monospacedDigit().contentTransition(.numericText())
                        .accessibilityHidden(true)
                        .overlay(alignment: .leading) {
                            MoreSelectableText(value, style: .largeTitle, weight: .semibold, color: .clear, monospacedDigits: true)
                        }
                    MoreSelectableText(metric == "Cost" ? "Recorded cost in USD" : "Recorded tokens", style: .footnote, color: RegularStaffTheme.muted)
                }.padding(.vertical, RegularStaffTheme.Space.sm)
                if let summary, !summary.periods.isEmpty {
                    Chart(Array(summary.periods.enumerated()), id: \.offset) { index, period in
                        if let value = periodValue(period) {
                            BarMark(x: .value("Period", index), y: .value(metric, value))
                                .foregroundStyle(RegularStaffTheme.accent).cornerRadius(RegularStaffTheme.Radius.sm)
                                .accessibilityLabel(period.label)
                                .accessibilityValue(metric == "Cost" ? UsagePresentation.cost(value) : UsagePresentation.number(value))
                        }
                    }.chartXAxis(.hidden).chartYAxis { AxisMarks(position: .leading) }
                        .frame(height: 140).accessibilityLabel("Recorded \(metric.lowercased()) by period")
                    MoreSelectableText("\(summary.periods.first?.label ?? "") – \(summary.periods.last?.label ?? ""), \(summary.timezone)", style: .caption2, color: RegularStaffTheme.faint)
                }
            } footer: {
                // Below the totals, so a machine that answers does not move them.
                if !window.notices.isEmpty {
                    VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
                        ForEach(window.notices, id: \.id) { notice in
                            MoreSelectableText(notice.text, style: .footnote, color: notice.isFailure ? RegularStaffTheme.error : RegularStaffTheme.muted)
                        }
                    }.accessibilityIdentifier("usage.notices")
                }
            }.listRowBackground(RegularStaffTheme.raised)
            if let totals = selectedMetrics {
                Section {
                    if metric == "Cost" {
                        MoreSelectableValue("Estimated", value: UsagePresentation.cost(totals.estimatedCostUsd))
                        MoreSelectableValue("Provider reported", value: UsagePresentation.cost(totals.providerReportedCostUsd))
                        if totals.unknownCostRecords > 0 { MoreSelectableText("\(totals.unknownCostRecords) records have unknown cost", color: RegularStaffTheme.muted) }
                        if let note = summary?.pricingNote { MoreSelectableText(note, style: .footnote, color: RegularStaffTheme.faint) }
                        MoreSelectableText("Recorded CLI use. Estimates are not a bill.", style: .footnote, color: RegularStaffTheme.faint)
                    } else {
                        MoreSelectableValue("Input", value: UsagePresentation.number(totals.inputTokens))
                        MoreSelectableValue("Cache read", value: UsagePresentation.number(totals.cachedInputTokens))
                        MoreSelectableValue("Cache write", value: UsagePresentation.number(totals.cacheCreationTokens))
                        MoreSelectableValue("Output", value: UsagePresentation.number(totals.outputTokens))
                    }
                } header: { MoreSelectableText(metric == "Cost" ? "Cost Detail" : "Token Detail", style: .footnote, weight: .medium, color: RegularStaffTheme.quietLabel) }.listRowBackground(RegularStaffTheme.raised)
            }
            if let summary {
                Section {
                    ForEach(summary.sources.filter { provider == "All" || $0.provider == provider }, id: \.id) { source in
                        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
                            MoreSelectableValue(summary.namesMachines ? "\(source.machine), \(store.backendLabel(source.provider))" : "\(store.backendLabel(source.provider)), \(source.host)", value: source.state.capitalized)
                            ForEach(source.issues, id: \.self) { MoreSelectableText($0, style: .footnote, color: RegularStaffTheme.muted) }
                        }
                    }
                    if let observed = summary.observedAt, let date = UsagePresentation.date(observed) {
                        MoreSelectableText("Last read \(date.formatted(date: .abbreviated, time: .shortened))", style: .caption2, color: RegularStaffTheme.faint)
                    }
                } header: { MoreSelectableText("Sources", style: .footnote, weight: .medium, color: RegularStaffTheme.quietLabel) }.listRowBackground(RegularStaffTheme.raised)
            }
        }
    }
    private func periodValue(_ period: UsagePeriod) -> Double? {
        if provider == "All" { return metric == "Cost" ? period.costUsd : period.totalTokens }
        let value = period.providers.first { $0.provider == provider }
        return metric == "Cost" ? value?.costUsd : value?.totalTokens
    }
    private func takeAnswer() {
        window.take(recordedResource.value, server: store.resources.server)
        guard announcesHome, let home = window.home, !home.checking else { return }
        announcesHome = false
        Haptics.play(home.reason == nil ? .success : .error)
    }
    /// Asks the server for the window on screen. A running refresh already does.
    @MainActor private func openWindow() async {
        guard !refreshing else { return }
        asks += 1
        let turn = asks, client = store.client, request = window.request
        asking = true
        defer { if turn == asks { asking = false } }
        do {
            try await client.askForRecordedUsage(.open, key: request.key)
            guard turn == asks, store.baseURL == client.baseURL else { return }
            openFailure = nil; refreshError = nil
            await store.resources.handle(request).refreshNow()
        } catch {
            if turn == asks { openFailure = ServerReadFailure(error) }
        }
    }
    /// A failed open is asked again. Anything else is refreshed.
    @MainActor private func retry() async {
        if metric != "Limits", refreshError == nil { await openWindow() } else { await refresh() }
    }

    /// Pull to refresh keeps the system's own feedback; the toolbar button plays its outcome.
    @MainActor private func refresh(announcesResult: Bool = false) async {
        guard !busy else { return }
        refreshing = true; announcesHome = false
        if announcesResult { Haptics.prepare(.success) }
        defer { refreshing = false }
        guard let failures = metric == "Limits"
            ? await UsageResources.refreshAccounts(using: store.client, in: store.resources) : await refreshRecorded() else { return }
        refreshError = failures.isEmpty ? nil : failures.joined(separator: " ")
        guard announcesResult else { return }
        if metric == "Limits" || !failures.isEmpty { Haptics.play(failures.isEmpty ? .success : .error) }
        else { announcesHome = true; takeAnswer() }
    }
    /// As `UsageResources.refreshAccounts`, for recorded use. The server accepts it before the
    /// machines answer, so the totals on screen stay until the home has read the new window.
    @MainActor private func refreshRecorded() async -> [String]? {
        let client = store.client, next = UsageResources.summary(days: window.days)
        do { try await client.askForRecordedUsage(.refresh, key: next.key) } catch {
            return store.baseURL == client.baseURL ? [ServerActionFailure.message(error)] : nil
        }
        guard store.baseURL == client.baseURL else { return nil }
        openFailure = nil
        window.follow(next)
        let read = store.resources.handle(next)
        await read.refreshNow()
        guard store.baseURL == client.baseURL, !Task.isCancelled else { return nil }
        takeAnswer()
        return read.error.map { [$0] } ?? []
    }
}

/// One account of the ledger, as on the web: a header, then each window with its bar, the
/// percent left and the reset. While its account is checked, the bars are empty and the old
/// numbers are dimmed. When it answers, each bar appears once at its value.
struct UsageLedgerAccount: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let account: UsageAccounts.Account
    let backend: String
    let label: String?
    let color: Color
    let updated: Bool
    let now: Date
    @Environment(\.dynamicTypeSize) private var typeSize
    private let titleFont: Font = .body.weight(.semibold)
    private let rowFont: Font = .subheadline
    private let noteFont: Font = .footnote

    var body: some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
            if typeSize.isAccessibilitySize {
                // At the largest sizes the name takes its own line, and the email and plan wrap under it.
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: RegularStaffTheme.Space.sm) {
                        ConversationBackendMark(backend: account.backendKey)
                        Text(backend).font(titleFont)
                        Spacer(minLength: RegularStaffTheme.Space.sm)
                        accountStatus
                    }
                    if let label { Text(label).font(rowFont).foregroundStyle(RegularStaffTheme.faint) }
                    if let email = account.email(below: label) { Text(email).font(noteFont).foregroundStyle(RegularStaffTheme.faint) }
                    if let plan = account.plan { Text(plan).font(noteFont).foregroundStyle(RegularStaffTheme.faint) }
                }
            } else {
                HStack(spacing: RegularStaffTheme.Space.sm) {
                    ConversationBackendMark(backend: account.backendKey)
                    Text(backend).font(titleFont).lineLimit(1).layoutPriority(1)
                    if let label {
                        HStack(alignment: .firstTextBaseline, spacing: RegularStaffTheme.Space.sm) {
                            Text(label).font(rowFont).foregroundStyle(RegularStaffTheme.faint).lineLimit(1).truncationMode(.middle).layoutPriority(1)
                            if let email = account.email(below: label) {
                                Text(email).font(noteFont).foregroundStyle(RegularStaffTheme.faint).lineLimit(1).help(email)
                            }
                        }
                    }
                    if let plan = account.plan { Text(plan).font(noteFont).foregroundStyle(RegularStaffTheme.faint).lineLimit(1).layoutPriority(1) }
                    Spacer(minLength: RegularStaffTheme.Space.sm)
                    accountStatus
                }
            }
            if account.observedAt == nil && account.checking {
                HStack(spacing: RegularStaffTheme.Space.md) {
                    RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.sm).fill(RegularStaffTheme.recessed).frame(width: 64, height: 10)
                    Spacer()
                    bar(nil)
                    Text("—").font(rowFont).foregroundStyle(RegularStaffTheme.faint).frame(minWidth: 68, alignment: .trailing)
                }
            } else if account.observedAt == nil || account.windows.isEmpty {
                Text("No figures for this account yet.").font(rowFont).foregroundStyle(RegularStaffTheme.faint)
            } else {
                ForEach(account.windows, id: \.id) { window in row(window) }
            }
        }
        .padding(.vertical, RegularStaffTheme.Space.xs)
        .animation(reduceMotion ? nil : RegularStaffTiming.state.animation, value: account.checking)
        .accessibilityElement(children: .combine)
    }

    /// Checking, a failure note, or Updated, at the header's trailing edge.
    @ViewBuilder private var accountStatus: some View {
        if account.checking {
            RingSpinner(size: .compact, color: RegularStaffTheme.muted).accessibilityLabel("Checking")
        } else if let note = UsagePresentation.failureNote(account, now: now) {
            Text(note).font(noteFont).foregroundStyle(RegularStaffTheme.error).multilineTextAlignment(.trailing)
        } else if updated {
            Text("Updated").font(noteFont).foregroundStyle(RegularStaffTheme.faint).transition(.opacity)
        }
    }

    private func row(_ window: UsageAccounts.Window) -> some View {
        let limit = UsagePresentation.limit(window, now: now)
        let spent = !account.checking && limit.nearlySpent
        let names = VStack(alignment: .leading, spacing: 2) {
            Text(window.name).font(rowFont).foregroundStyle(RegularStaffTheme.muted).lineLimit(1)
            if let reset = limit.fullTime {
                Text(reset).font(noteFont).foregroundStyle(RegularStaffTheme.faint).monospacedDigit()
            }
        }
        // The figure takes the width its text needs, so a large text size never clips it.
        let figure = HStack(spacing: RegularStaffTheme.Space.md) {
            bar(account.checking ? nil : limit.percentLeft.map { (fraction: Double($0) / 100, spent: spent) })
            Text(limit.figure)
                .font(rowFont.weight(.medium)).monospacedDigit()
                .foregroundStyle(spent ? RegularStaffTheme.error : account.checking ? RegularStaffTheme.faint : RegularStaffTheme.text)
                .fixedSize().frame(minWidth: 68, alignment: .trailing)
        }
        return Group {
            if typeSize.isAccessibilitySize {
                // At the largest sizes the figure moves under the window's name.
                VStack(alignment: .leading, spacing: RegularStaffTheme.Space.xs) { names; figure }
            } else {
                HStack(spacing: RegularStaffTheme.Space.md) { names; Spacer(minLength: RegularStaffTheme.Space.sm); figure }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(window.name)
        .accessibilityValue(limit.voiceOver)
    }

    /// The track, and the fill once the account has answered.
    private func bar(_ value: (fraction: Double, spent: Bool)?) -> some View {
        Capsule().fill(RegularStaffTheme.track)
            .frame(width: 56, height: 4)
            .overlay(alignment: .leading) {
                if let value {
                    Capsule().fill(value.spent ? RegularStaffTheme.error : color)
                        .frame(width: 56 * value.fraction, height: 4)
                        .transition(.opacity)
                }
            }
    }
}
