import Foundation

/// `GET /api/conversation/usage/recorded`: every machine's recorded usage for one window, merged
/// by the server. See `server/conversation/usage/contracts.ts`.
struct RecordedUsage: Decodable, Sendable {
    /// False: the server holds nothing for this window, as after a restart.
    let held: Bool
    /// Nil until the first machine answers.
    var summary: RecordedUsageSummary?
    let machines: [Machine]
    struct Machine: Decodable, Sendable {
        let machineId: String
        let name: String
        let isHome: Bool
        /// `included`, `reading`, `missing` or `saved`.
        let state: String
        /// The server waits for this machine's answer now.
        let checking: Bool
        /// Why its newest read failed.
        let reason: String?
        /// Why the totals leave this machine out, or hold its earlier totals.
        let notice: String?
    }
    var home: Machine? { machines.first(where: \.isHome) }
    var holdsHome: Bool { home.map { ["included", "saved"].contains($0.state) } ?? false }
}
struct RecordedUsageSummary: Decodable, Sendable {
    // The server omits empty hours and does not echo the request bounds.
    var hourlyStart: Date? = nil
    let contractVersion: Int
    let readAt: String
    let timeZone: String
    let sinceDay: String
    let untilDay: String
    let buckets: [Bucket]
    let sources: [Source]
    let pricing: Pricing
    struct Tokens: Decodable, Sendable {
        let uncachedInputTokens: Double
        let cachedInputTokens: Double
        let cacheCreationTokens: Double
        let outputTokens: Double
        let reasoningTokens: Double
    }
    struct Bucket: Decodable, Sendable {
        let day: String
        let hourStart: String?
        let provider: String
        let totals: Tokens
        let costUsd: Double
        let costSource: String
        let records: Int
        let unpricedRecords: Int
    }
    struct Source: Decodable, Sendable {
        struct Fingerprint: Decodable, Sendable { let hostId: String; let provider: String; let resolvedHomePath: String; let volumeId: String }
        let machineId: String
        let machineName: String
        let fingerprint: Fingerprint
        let status: String
        let message: String?
    }
    struct Pricing: Decodable, Sendable { let status: String; let source: String; let fetchedAt: String? }
}
struct UsageSummary: Sendable {
    let days: Int
    let timezone: String
    let observedAt: String?
    let totals: UsageMetrics
    let providers: [UsageMetrics]
    let periods: [UsagePeriod]
    let sources: [UsageSource]
    /// More than one machine contributes, so each source names its machine.
    let namesMachines: Bool
    let pricingNote: String?
    init(_ wire: RecordedUsageSummary, days: Int) {
        self.days = days; timezone = wire.timeZone; observedAt = wire.readAt
        totals = UsageMetrics(wire.buckets)
        providers = Set(wire.buckets.map(\.provider)).sorted().map { provider in
            UsageMetrics(wire.buckets.filter { $0.provider == provider }, provider: provider)
        }
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.calendar = Calendar(identifier: .gregorian)
        let slots: [(start: String, label: String)]
        if let start = wire.hourlyStart {
            let iso = ISO8601DateFormatter()
            iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            format.timeZone = TimeZone(identifier: wire.timeZone)
            format.dateFormat = "MMM d, HH:mm"
            let hours = (0..<24).map { start.addingTimeInterval(Double($0) * 3600) }
            let labels = hours.map { format.string(from: $0) }
            let counts = Dictionary(grouping: labels, by: { $0 })
            format.dateFormat = "z"
            slots = zip(hours, labels).map { date, label in
                let repeated = (counts[label]?.count ?? 0) > 1
                return (iso.string(from: date), repeated ? label + " " + format.string(from: date) : label)
            }
        } else {
            format.timeZone = TimeZone(secondsFromGMT: 0)
            format.dateFormat = "yyyy-MM-dd"
            let first = format.date(from: wire.sinceDay)
            slots = (0..<days).compactMap { offset in
                guard let date = first?.addingTimeInterval(Double(offset) * 86_400) else { return nil }
                let day = format.string(from: date)
                return (day, day)
            }
        }
        let grouped = Dictionary(grouping: wire.buckets) { $0.hourStart ?? $0.day }
        periods = slots.map { slot in
            let buckets = grouped[slot.start] ?? []
            let value = UsageMetrics(buckets)
            return UsagePeriod(start: slot.start, label: slot.label, totalTokens: value.totalTokens, costUsd: value.costUsd,
                providers: Set(buckets.map(\.provider)).sorted().map { provider in
                    UsageMetrics(buckets.filter { $0.provider == provider }, provider: provider)
                })
        }
        sources = wire.sources.map { source in
            UsageSource(id: [source.machineId, source.fingerprint.hostId, source.fingerprint.provider, source.fingerprint.resolvedHomePath, source.fingerprint.volumeId].joined(separator: "|"),
                        provider: source.fingerprint.provider, machine: source.machineName, host: source.fingerprint.hostId,
                        state: source.status, issues: source.message.map { [$0] } ?? [])
        }
        namesMachines = Set(wire.sources.map(\.machineId)).count > 1
        pricingNote = wire.pricing.status == "fresh" ? nil
            : "Pricing \(wire.pricing.status). Unpriced records are excluded from recorded cost."
    }
}
struct UsageMetrics: Sendable {
    let provider: String?
    let totalTokens: Double?
    let inputTokens: Double?
    let cachedInputTokens: Double?
    let cacheCreationTokens: Double?
    let outputTokens: Double?
    let costUsd: Double?
    let estimatedCostUsd: Double?
    let providerReportedCostUsd: Double?
    let unknownCostRecords: Int
    let recordCount: Int
    init(_ buckets: [RecordedUsageSummary.Bucket], provider: String? = nil) {
        self.provider = provider
        let input = buckets.reduce(0) { $0 + $1.totals.uncachedInputTokens }
        let cached = buckets.reduce(0) { $0 + $1.totals.cachedInputTokens }
        let creation = buckets.reduce(0) { $0 + $1.totals.cacheCreationTokens }
        let output = buckets.reduce(0) { $0 + $1.totals.outputTokens }
        inputTokens = input; cachedInputTokens = cached; cacheCreationTokens = creation; outputTokens = output
        // Reasoning tokens are already included in output tokens, so they must not be counted
        // again.
        totalTokens = input + cached + creation + output
        costUsd = buckets.reduce(0) { $0 + $1.costUsd }
        estimatedCostUsd = buckets.filter { $0.costSource == "modelPriced" }.reduce(0) { $0 + $1.costUsd }
        providerReportedCostUsd = buckets.filter { $0.costSource == "providerReported" }.reduce(0) { $0 + $1.costUsd }
        unknownCostRecords = buckets.reduce(0) { $0 + $1.unpricedRecords }
        recordCount = buckets.reduce(0) { $0 + $1.records }
    }
}
struct UsagePeriod: Sendable {
    let start: String
    let label: String
    let totalTokens: Double?
    let costUsd: Double?
    let providers: [UsageMetrics]
}
struct UsageSource: Sendable {
    let id: String
    let provider: String
    let machine: String
    let host: String
    let state: String
    let issues: [String]
}
struct UsageAccounts: Decodable, Sendable {
    let refresh: Refresh
    let observedAt: String?
    let accounts: [Account]
    struct Refresh: Decodable, Sendable { let running: Bool; let accountsChecking: Int; let accountsInRun: Int }
    struct Account: Decodable, Sendable, Identifiable {
        var id: String { accountKey }
        let accountKey: String
        let backendKey: String
        let accountLabel: String?
        /// The accounts of this login. Older homes omit it.
        var accountNames: [String]? = nil
        let plan: String?
        let observedAt: String?
        let windows: [Window]
        let checking: Bool
        let failure: Failure?

        /// Two accounts with one login share one entry and one email.
        func email(below label: String?) -> String? {
            guard label != accountLabel else { return nil }
            return AgentAccounts.email(accountLabel, under: accountNames ?? [])
        }

        func shownLabel(_ accounts: AgentAccounts?) -> String? {
            guard accounts?.several(backendKey) == true, let accountNames, !accountNames.isEmpty else { return accountLabel }
            return SavedSchedule.list(accountNames)
        }
    }
    struct Window: Decodable, Sendable {
        let id: String
        let label: String
        let usedPercent: Double
        let remainingPercent: Int?
        let resetsAt: String?
        let modelScope: String?

        /// The server's label keeps a dot before the model, and `windowGroups` reads it there.
        var name: String { label.replacingOccurrences(of: " \u{B7} ", with: " ") }

        /// Older homes and saved responses carry only the percentage used, so the fallback must
        /// stay.
        var displayedPercentLeft: Int {
            remainingPercent ?? Int((100 - min(100, max(0, usedPercent))).rounded())
        }
    }
    struct Failure: Decodable, Sendable {
        let outcome: String
        let reason: String
    }
}

extension TicketBackend.Account.Usage {
    /// The lowest of all limits. A limit that has reset has no new reading, so it does not count.
    func percentLeft(now: Date = .now) -> Int? {
        windows.compactMap { window in
            UsagePresentation.limit(.init(id: "", label: "", usedPercent: window.usedPercent, remainingPercent: window.remainingPercent,
                                          resetsAt: window.resetsAt, modelScope: nil), now: now).percentLeft
        }.min()
    }
    func leftText(now: Date = .now) -> String? { percentLeft(now: now).map { "\($0)% left" } }
}
extension TicketBackend {
    /// Below the name of an account: why it cannot be chosen, or how much it has left.
    func accountDetail(machine: String) -> String? {
        if let reason = accountRefusal(machine: machine) { return reason }
        let details = [signInEmail, account?.cachedUsage?.leftText()].compactMap { $0 }
        return details.isEmpty ? nil : details.joined(separator: ", ")
    }
}

extension APIClient {
    func refreshUsageAccounts() async throws {
        let (data, response) = try await usageRefreshRequest("/api/conversation/usage/refresh")
        try Self.validate(response, data: data)
    }
    /// Asks the machines for the window that `key` reads. It answers as their reads start.
    func askForRecordedUsage(_ ask: RecordedUsageAsk, key: String) async throws {
        guard let window = URLComponents(string: key) else { throw URLError(.badURL) }
        let (data, response) = try await usageRefreshRequest(window.path + "/" + ask.rawValue, query: window.queryItems ?? [])
        // A home from before these calls does not know the address.
        if (response as? HTTPURLResponse)?.statusCode == 404 { throw APIError(status: 404, message: "Usage unavailable.") }
        try Self.validate(response, data: data)
    }
    private func usageRefreshRequest(_ path: String, query: [URLQueryItem] = []) async throws -> (Data, URLResponse) {
        var request = try self.request(try url(path, query: query))
        request.httpMethod = "POST"
        request.timeoutInterval = RequestLimits.extended
        return try await self.data(for: request)
    }
}

enum RecordedUsageAsk: String {
    /// A page shows the window. The server asks only machines without recent totals.
    case open
    /// Refresh prices and ask every machine again.
    case refresh
}

enum UsagePresentation {
    static func number(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "—" }
        return value.formatted(.number.notation(.compactName).precision(.fractionLength(0...1)))
    }
    static func cost(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "—" }
        return value.formatted(.currency(code: "USD"))
    }
    static func date(_ text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }
    static func fraction(_ percent: Double) -> Double { min(1, max(0, percent / 100)) }
    /// The web's warning threshold: 10% or less left.
    static func nearlySpent(_ usedPercent: Double) -> Bool { usedPercent >= 90 }
    struct Limit {
        let percentLeft: Int?
        let nearlySpent: Bool
        let time: String?
        var fullTime: String? { percentLeft == nil ? "reset" : time.map { "resets \($0)" } }
        var figure: String { percentLeft.map { "\($0)% left" } ?? "—" }
        var voiceOver: String {
            guard percentLeft != nil else { return "This limit has reset. No new reading yet." }
            return time.map { "\(figure), resets in \($0)" } ?? figure
        }
    }

    static func limit(_ window: UsageAccounts.Window, now: Date) -> Limit {
        let seconds = window.resetsAt.flatMap { date($0) }?.timeIntervalSince(now)
        if let seconds, seconds <= 0 {
            return Limit(percentLeft: nil, nearlySpent: false, time: "reset")
        }
        return Limit(percentLeft: window.displayedPercentLeft, nearlySpent: nearlySpent(window.usedPercent),
                     time: seconds.map(countdown))
    }

    private static func countdown(_ left: TimeInterval) -> String {
        // Round once, then split, so a reset never reads "20h 60m".
        if left >= 86_400 {
            let hours = Int((left / 3_600).rounded())
            return hours % 24 > 0 ? "\(hours / 24)d \(hours % 24)h" : "\(hours / 24)d"
        }
        let minutes = Int((left / 60).rounded())
        if minutes < 60 { return "\(minutes)m" }
        return minutes % 60 > 0 ? "\(minutes / 60)h \(minutes % 60)m" : "\(minutes / 60)h"
    }
    static func ago(_ text: String, now: Date = .now) -> String {
        guard let date = date(text) else { return "" }
        return AgeText.ago(date, now: now)
    }
    static func failureNote(_ account: UsageAccounts.Account, now: Date = .now) -> String? {
        guard let failure = account.failure else { return nil }
        return account.observedAt.map { "Couldn’t refresh. Figures from \(ago($0, now: now))" } ?? Undelivered.note("Couldn’t refresh", failure.reason)
    }
    static func observedLine(_ value: UsageAccounts, now: Date = .now) -> String {
        if value.refresh.running, value.refresh.accountsInRun == 0 { return "Checking…" }
        if value.refresh.running { return "Checking \(value.refresh.accountsChecking) of \(value.refresh.accountsInRun) accounts…" }
        return value.observedAt.map { "Observed \(ago($0, now: now))" } ?? ""
    }
    struct WindowGroup {
        let modelScope: String?
        let rows: [(window: UsageAccounts.Window, label: String)]
    }
    static func windowGroups(_ windows: [UsageAccounts.Window]) -> [WindowGroup] {
        var scopes: [String?] = [nil]
        var rows: [String?: [(window: UsageAccounts.Window, label: String)]] = [:]
        for window in windows {
            if !scopes.contains(window.modelScope) { scopes.append(window.modelScope) }
            let ending = window.modelScope.map { " · \($0)" }
            let label = ending.flatMap { window.label.hasSuffix($0) && window.label.count > $0.count ? String(window.label.dropLast($0.count)) : nil } ?? window.label
            rows[window.modelScope, default: []].append((window, label))
        }
        return scopes.compactMap { scope in rows[scope].map { WindowGroup(modelScope: scope, rows: $0) } }
    }
    static func hexColor(_ hex: String?) -> UInt32? {
        guard let hex, hex.hasPrefix("#"), hex.count == 7 else { return nil }
        return UInt32(hex.dropFirst(), radix: 16)
    }
}

/// Only a selection or refresh advances the clock. A redraw reuses the same request.
@MainActor struct UsageWindow {
    struct Notice: Equatable {
        let id: String
        let text: String
        let isFailure: Bool
    }
    private(set) var days: Int
    private(set) var request: ResourceRegistration<RecordedUsage>
    private var server: String?
    private var newest: RecordedUsage?
    /// The totals on screen, with the machines of the answer that gave them.
    private var shown: (summary: UsageSummary, answer: RecordedUsage)?
    /// The totals on screen are from before the newest answer.
    private var kept = false

    init(days: Int = 1, now: Date = .now, timeZone: TimeZone = .current) {
        self.days = days
        request = UsageResources.summary(days: days, now: now, timeZone: timeZone)
    }

    var summary: UsageSummary? { shown?.summary }
    /// The home in the newest answer.
    var home: RecordedUsage.Machine? { newest?.home }
    /// The server lost this window, and the page has no totals to keep.
    var isLost: Bool { shown == nil && newest?.held == false }
    /// Every machine failed, so no totals can come before the next ask.
    var hasOnlyFailures: Bool {
        guard shown == nil, let newest, !newest.machines.isEmpty else { return false }
        return !newest.machines.contains { $0.state == "reading" }
    }

    /// Beside totals, the notices tell what those totals hold. With no totals yet, only the
    /// machines that failed are named.
    var notices: [Notice] {
        var notices: [Notice] = []
        if kept, let home, let reason = home.reason {
            notices.append(Notice(id: "refresh", text: "Usage could not refresh. \(reason)", isFailure: true))
        }
        for machine in (shown?.answer ?? newest)?.machines ?? [] {
            let reading = machine.state == "reading"
            guard let notice = machine.notice, shown != nil || !reading else { continue }
            notices.append(Notice(id: machine.machineId, text: kept && reading ? "\(machine.name) is not in these totals." : notice, isFailure: !reading))
        }
        return notices
    }

    /// An answer without totals, or one that would lose the home's, leaves the totals on screen.
    mutating func take(_ answer: RecordedUsage?, server: String) {
        if server != self.server { self.server = server; newest = nil; shown = nil; kept = false }
        guard let answer else { return }
        newest = answer
        if let summary = answer.summary, answer.holdsHome || shown?.answer.holdsHome != true {
            shown = (UsageSummary(summary, days: days), answer)
            kept = false
        } else { kept = shown != nil }
    }

    /// Another period waits for its own totals.
    mutating func select(_ days: Int, now: Date = .now, timeZone: TimeZone = .current) {
        if days != self.days { shown = nil; self.days = days }
        follow(UsageResources.summary(days: days, now: now, timeZone: timeZone))
    }

    /// Moves to a newer request of the same period and keeps the totals until it answers.
    mutating func follow(_ next: ResourceRegistration<RecordedUsage>) {
        guard next.key != request.key else { return }
        request = next
        newest = nil
        kept = shown != nil
    }
}

enum UsageResources {
    static let accounts = ResourceRegistration<UsageAccounts>(key: "/api/conversation/usage/accounts")
    /// The refresh answers as the run starts, and each account then settles as its machines
    /// answer.
    @MainActor static func refreshAccounts(using client: APIClient, in resources: ResourceOwner) async -> [String]? {
        let server = resources.server
        var failures: [String] = []
        do { try await client.refreshUsageAccounts() } catch { failures.append(ServerActionFailure.message(error)) }
        guard resources.server == server else { return nil }
        let read = resources.handle(accounts)
        resources.invalidate([read.key])
        await read.refresh()
        guard resources.server == server, !Task.isCancelled else { return nil }
        if let failure = read.error { failures.append(failure) }
        return failures
    }
    // A local day can be 23 or 25 hours.
    final class CachedSummary {
        let days: Int
        let timeZone: TimeZone
        let validity: DateInterval
        let registration: ResourceRegistration<RecordedUsage>
        init(days: Int, timeZone: TimeZone, validity: DateInterval, registration: ResourceRegistration<RecordedUsage>) {
            self.days = days; self.timeZone = timeZone; self.validity = validity; self.registration = registration
        }
    }
    @MainActor private(set) static var cachedSummary: CachedSummary?
    @MainActor static func summary(days: Int, now: Date = .now, timeZone: TimeZone = .current) -> ResourceRegistration<RecordedUsage> {
        if let cached = cachedSummary, cached.days == days, cached.timeZone == timeZone,
           now >= cached.validity.start, now < cached.validity.end { return cached.registration }
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = timeZone
        func day(_ date: Date) -> String {
            let parts = calendar.dateComponents([.year, .month, .day], from: date)
            return String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
        }
        let hourly = days == 1
        let validity = calendar.dateInterval(of: hourly ? .minute : .day, for: now)!
        let end = validity.start
        let start = hourly ? end.addingTimeInterval(-86_400) : calendar.date(byAdding: .day, value: 1 - days, to: end)!
        var parts = URLComponents()
        parts.path = "/api/conversation/usage/recorded"
        parts.queryItems = [.init(name: "sinceDay", value: day(start)),
                            .init(name: "untilDay", value: day(end)),
                            .init(name: "timeZone", value: timeZone.identifier), .init(name: "resolution", value: hourly ? "hour" : "day")]
        if hourly {
            let iso = ISO8601DateFormatter()
            iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            parts.queryItems?.append(URLQueryItem(name: "sinceTime", value: iso.string(from: start)))
            parts.queryItems?.append(URLQueryItem(name: "untilTime", value: iso.string(from: end)))
        }
        let registration = ResourceRegistration<RecordedUsage>(key: parts.string!, decode: { data in
            var answer = try APIClient.decoder().decode(RecordedUsage.self, from: data)
            if let summary = answer.summary, summary.contractVersion != 5 { throw APIError(status: 0, message: "Usage format changed. Update the app to read it.") }
            answer.summary?.hourlyStart = hourly ? start : nil
            return answer
        })
        cachedSummary = CachedSummary(days: days, timeZone: timeZone,
                                      validity: validity, registration: registration)
        return registration
    }
}
