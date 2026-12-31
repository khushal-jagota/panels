import SwiftUI

struct VPSView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var latest: VPSLatest?
    @State private var processes: VPSProcesses?
    @State private var groups: [VPSProcessGroup] = []
    @State private var shownGroups = VPSView.page
    @State private var trends: VPSTrends?
    @State private var window: VPSWindow = .minutes
    @State private var error: String?
    @State private var processError: String?
    @State private var trendError: String?
    @State private var failed = false
    private static let page = 20

    var body: some View {
        List {
            if let latest {
                Section { heading(latest) }.listRowBackground(Color.clear).listRowInsets(.init(top: 0, leading: 0, bottom: 0, trailing: 0)).listRowSeparator(.hidden)
                if let sample = latest.sample {
                    ForEach(VPSInstrument.all(sample)) { instrument in
                        Section { VPSInstrumentCard(instrument: instrument, trends: trends, error: trendError) { await loadTrends() } }
                            .listRowBackground(RegularStaffTheme.raised)
                    }
                    services(sample)
                    processRows
                } else {
                    ContentUnavailableView {
                        Label { MoreUnavailableText(text: "No machine readings") } icon: { Image(systemName: "server.rack") }
                    } description: {
                        MoreUnavailableText(text: latest.collection.reason ?? "The server has not collected a sample.", secondary: true)
                    }
                }
            } else { ReadPlaceholder(label: "Reading the machine…", error: error) { await load() } }
        }
        .listSectionSpacing(RegularStaffTheme.Space.md)
        .regularStaffNavigationTitle("Diagnostics").regularStaffScreen()
        .task(id: "\(store.baseURL):\(scenePhase == .active)") {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await load()
                do { try await Task.sleep(for: .seconds(VPSPresentation.readSeconds)) } catch { return }
            }
        }
        .task(id: "\(window)|\(store.connectionSession)|\(scenePhase == .active)") {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                if trendsAreOld { await loadTrends() }
                do { try await Task.sleep(for: .seconds(VPSPresentation.readSeconds)) } catch { return }
            }
        }
        .onChange(of: window) { _, _ in trends = nil; trendError = nil; Haptics.play(.selection) }
        .regularStaffRefreshable { await load(); await loadTrends() }
    }

    private func heading(_ latest: VPSLatest) -> some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
            Picker("Period", selection: $window) { ForEach(VPSWindow.allCases, id: \.self) { Text($0.rawValue) } }.accessibleSegmentedPicker()
            VStack(alignment: .leading, spacing: RegularStaffTheme.Space.xs) {
                TimelineView(.periodic(from: .now, by: 5)) { context in
                    let feed = VPSPresentation.freshness(latest, now: context.date, failed: failed)
                    HStack(spacing: RegularStaffTheme.Space.sm) {
                        Image(systemName: feed.stale ? "clock" : "circle.fill").font(feed.stale ? .footnote : .system(size: 6))
                            .foregroundStyle(feed.stale ? RegularStaffTheme.PageKit.attention : RegularStaffTheme.success).accessibilityHidden(true)
                        MoreSelectableText(feed.text, style: .footnote, color: feed.stale ? RegularStaffTheme.PageKit.attention : RegularStaffTheme.muted, monospacedDigits: true)
                    }
                }
                if let sample = latest.sample { MoreSelectableText(VPSPresentation.machine(sample), style: .footnote, color: RegularStaffTheme.muted) }
            }
            .padding(.horizontal, RegularStaffTheme.Space.lg)
        }.padding(.bottom, RegularStaffTheme.Space.sm)
    }

    private func services(_ sample: VPSSample) -> some View {
        let total = sample.value("memory_total_bytes") ?? 0
        return Section {
            ForEach(sample.services) { service in
                let memory = service.metrics["memory_bytes"]?.value
                let cpu = VPSPresentation.percent(VPSPresentation.cpuShare(service.metrics["cpu_percent"]?.value, cores: sample.coreCount))
                let waiting = service.metrics["pressure.cpu.some.avg10"]?.value.map { VPSPresentation.percent($0) } ?? "unavailable"
                workload(service.name, detail: "\(service.state ?? "Unknown"), \(service.processCount) \(service.processCount == 1 ? "process" : "processes"), \(cpu) CPU, waiting \(waiting)",
                         values: [VPSPresentation.bytes(memory)], share: total > 0 ? (memory ?? 0) / total : 0)
            }
            if sample.services.isEmpty { MoreSelectableText("No service readings", color: RegularStaffTheme.muted).listRowBackground(RegularStaffTheme.raised) }
        } header: { SettingsHeading("Services by share of the machine’s memory") }
    }

    private var processRows: some View {
        let busiest = groups.compactMap(\.cpu).max() ?? 0
        return Section {
            if groups.isEmpty, let processError { RowLoadError(message: processError) { await loadProcesses() }.listRowBackground(RegularStaffTheme.raised) }
            ForEach(groups.prefix(shownGroups)) { group in
                workload(group.name + (group.count > 1 ? "  ×\(group.count)" : ""), detail: group.partial ? "Some readings are missing" : nil,
                         values: [group.cpu.map { VPSPresentation.percent($0.rounded()) + " CPU" } ?? "—", VPSPresentation.bytes(group.memory)],
                         share: busiest > 0 ? (group.cpu ?? 0) / busiest : 0)
            }
            if groups.count > shownGroups {
                Button("Load more processes") { shownGroups += Self.page }.listRowBackground(RegularStaffTheme.raised)
            }
        } header: { SettingsHeading("\(processes.map { "\($0.total) \($0.total == 1 ? "process" : "processes")" } ?? "Processes") by share of the machine") }
    }

    private func workload(_ name: String, detail: String?, values: [String], share: Double) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: RegularStaffTheme.Space.md) {
            VStack(alignment: .leading, spacing: 2) {
                Text(name).foregroundStyle(RegularStaffTheme.text).lineLimit(2)
                if let detail { Text(detail).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted) }
            }.frame(maxWidth: .infinity, alignment: .leading)
            ForEach(Array(values.enumerated()), id: \.offset) { Text($1).font(.subheadline).monospacedDigit().foregroundStyle(RegularStaffTheme.muted).fixedSize() }
        }
        .accessibilityElement(children: .combine)
        .systemCopyText(([name] + values + [detail].compactMap { $0 }).joined(separator: ", "))
        .listRowBackground(RegularStaffTheme.raised.overlay(alignment: .leading) {
            GeometryReader { row in RegularStaffTheme.text.opacity(0.06).frame(width: row.size.width * min(1, max(0, share))) }
        })
    }

    @MainActor private func load() async {
        do {
            let result = try await store.client.vpsLatest()
            try Task.checkCancellation()
            latest = result; error = nil; failed = false
            await loadProcesses()
        } catch { if !Task.isCancelled { failed = true; self.error = Self.note(error) } }
    }
    /// A home that runs with no readings says so in its own terms, with a 503.
    private static func note(_ error: any Error) -> String? {
        guard let note = ServerReadFailure.note(error) else { return nil }
        return (error as? APIError)?.status == 503 ? "The readings did not load." : note
    }
    @MainActor private func loadProcesses() async {
        do {
            let result = try await store.client.vpsProcesses()
            try Task.checkCancellation()
            processes = result
            groups = VPSProcessGroup.all(result.processes, cores: latest?.sample?.coreCount ?? 0, shown: groups.prefix(shownGroups).map(\.name), top: shownGroups)
            processError = result.availability == "unavailable" ? result.reason ?? "Processes unavailable" : nil
        } catch { if !Task.isCancelled { processError = Self.note(error) } }
    }
    private var trendsAreOld: Bool {
        trends.map { $0.window != window || Date().timeIntervalSince1970 - $0.end >= window.refreshSeconds } ?? true
    }
    @MainActor private func loadTrends() async {
        let asked = window
        do {
            let result = try await store.client.vpsTrends(window: asked)
            guard !Task.isCancelled, asked == window else { return }
            trends = result; trendError = nil
        } catch { if !Task.isCancelled, asked == window { trendError = Self.note(error) } }
    }
}

private struct VPSInstrumentCard: View {
    let instrument: VPSInstrument
    let trends: VPSTrends?
    let error: String?
    let retry: () async -> Void

    private var tone: Color {
        switch instrument.severity {
        case .normal: RegularStaffTheme.muted
        case .raised: RegularStaffTheme.PageKit.attention
        case .wrong: RegularStaffTheme.error
        }
    }
    private var words: String {
        instrument.detail + (instrument.waiting.map { ", waiting " + VPSPresentation.percent($0) } ?? "")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.md) {
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text(instrument.kind.rawValue).foregroundStyle(RegularStaffTheme.muted)
                    Spacer()
                    if let warning = instrument.warning { Text(warning).foregroundStyle(tone) }
                }.font(RegularStaffTheme.TypeScale.small)
                if instrument.value == nil { Text(instrument.text).foregroundStyle(RegularStaffTheme.muted) } else {
                    (Text(instrument.text).font(.title.weight(.semibold)).foregroundStyle(RegularStaffTheme.strong)
                        + Text(instrument.unit.isEmpty ? "" : " " + instrument.unit).foregroundStyle(RegularStaffTheme.muted)).monospacedDigit()
                }
                Text(words).font(RegularStaffTheme.TypeScale.small).monospacedDigit().foregroundStyle(RegularStaffTheme.muted)
            }
            .accessibilityElement(children: .combine)
            .systemCopyText([instrument.kind.rawValue, instrument.text + " " + instrument.unit, words].joined(separator: "\n"))
            // The space stays while a trend loads, so the cards below do not move.
            Group {
                if let trends, let trend = trends[instrument.kind] { chart(trend, in: trends) }
                else if trends == nil, let error, instrument.kind == .cpu { RowLoadError(message: error, retry: retry) }
                else { Color.clear }
            }.frame(minHeight: 84)
        }.padding(.vertical, RegularStaffTheme.Space.xs)
    }

    @ViewBuilder private func chart(_ trend: VPSTrend, in trends: VPSTrends) -> some View {
        if trend.primary.isEmpty && trend.secondary.isEmpty {
            Text("No samples in this period").font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.faint).frame(maxWidth: .infinity, minHeight: 84)
        } else {
            let top = instrument.top(trend)
            VStack(alignment: .leading, spacing: RegularStaffTheme.Space.xs) {
                HStack(spacing: RegularStaffTheme.Space.sm) {
                    ZStack {
                        VStack(spacing: 0) { grid; Spacer(); grid; Spacer(); grid }
                        VPSTrendShape(pieces: trend.primary, top: top, filled: true).fill(tone.opacity(0.08))
                        VPSTrendShape(pieces: trend.secondary, top: top).stroke(RegularStaffTheme.faint, style: .init(lineWidth: 1.5, lineCap: .round, lineJoin: .round, dash: [4, 3]))
                        VPSTrendShape(pieces: trend.primary, top: top).stroke(tone, style: .init(lineWidth: 2, lineCap: .round, lineJoin: .round))
                    }.frame(height: 64)
                    VStack(alignment: .trailing) {
                        Text(instrument.axis(top)); Spacer(); Text(instrument.axis(top / 2)); Spacer(); Text(instrument.axis(0))
                    }.frame(height: 72).fixedSize(horizontal: true, vertical: false)
                }
                HStack {
                    Text(time(trends.start, in: trends)); Spacer()
                    if !trend.secondary.isEmpty { Text(instrument.kind == .io ? "Read is the broken line" : "Out is the broken line"); Spacer() }
                    Text(time(trends.end, in: trends))
                }
            }.font(.caption2).monospacedDigit().foregroundStyle(RegularStaffTheme.faint).accessibilityHidden(true)
        }
    }

    private var grid: some View { Rectangle().fill(RegularStaffTheme.text.opacity(0.08)).frame(height: 1) }

    private func time(_ at: Double, in trends: VPSTrends) -> String {
        let date = Date(timeIntervalSince1970: at)
        return trends.window == .month ? date.formatted(.dateTime.month(.abbreviated).day()) : date.formatted(date: .omitted, time: .shortened)
    }
}

private struct VPSTrendShape: Shape {
    let pieces: [[VPSTrend.Point]]
    let top: Double
    var filled = false

    func path(in rect: CGRect) -> Path {
        var path = Path()
        for piece in pieces {
            let points = piece.map { CGPoint(x: rect.minX + $0.x * rect.width, y: rect.maxY - min(1, max(0, $0.value / top)) * rect.height) }
            guard let first = points.first, let last = points.last else { continue }
            if filled {
                path.move(to: .init(x: first.x, y: rect.maxY)); path.addLines([.init(x: first.x, y: rect.maxY)] + points + [.init(x: last.x, y: rect.maxY)]); path.closeSubpath()
            } else if points.count == 1 {
                path.move(to: first); path.addLine(to: .init(x: first.x + 0.1, y: first.y))
            } else { path.addLines(points) }
        }
        return path
    }
}
