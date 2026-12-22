import Foundation

struct VPSMeasurement: Decodable, Sendable { let value: Double?; let unit: String; let reason: String? }
struct VPSLatest: Decodable, Sendable {
    let sequence: Int?
    let sample: VPSSample?
    let collection: VPSCollection
}
struct VPSCollection: Decodable, Sendable { let availability: String; let reason: String?; let cadenceSeconds: Double; var lastSampleAt: Double? = nil }
struct VPSSample: Decodable, Sendable {
    let timestamp: Double
    let coreCount: Int
    let metrics: [String: VPSMeasurement]
    let services: [VPSService]
    func value(_ key: String) -> Double? { metrics[key]?.value }
}
struct VPSService: Decodable, Sendable, Identifiable {
    var id: String { identity }
    let identity: String
    let name: String
    let state: String?
    let processCount: Int
    let metrics: [String: VPSMeasurement]
}
struct VPSProcess: Decodable, Sendable, Identifiable {
    struct Identity: Decodable, Sendable { let bootId: String; let pid: Int; let startTicks: Int }
    let identity: Identity
    let name: String
    let metrics: [String: VPSMeasurement]
    var id: String { "\(identity.bootId):\(identity.pid):\(identity.startTicks)" }
}
struct VPSProcesses: Decodable, Sendable {
    let processes: [VPSProcess]
    var sequence: Int? = nil
    let total: Int
    let nextOffset: Int?
    let availability: String
    let reason: String?
}
struct VPSHistory: Decodable, Sendable {
    struct Point: Decodable, Sendable { let timestamp: Double; let value: Double?; let bootId: String }
    let points: [Point]
}
enum VPSWindow: String, CaseIterable {
    case minutes = "5 minutes", day = "24 hours", month = "30 days"
    var seconds: Double { switch self { case .minutes: 300; case .day: 86400; case .month: 2592000 } }
    var resolution: String { switch self { case .minutes: "raw"; case .day: "minute"; case .month: "coarse" } }
    var refreshSeconds: Double { switch self { case .minutes: 0; case .day: 60; case .month: 900 } }
    /// A longer space between two points is a missing sample, so no line crosses it.
    var gapSeconds: Double { self == .minutes ? 30 : refreshSeconds * 1.5 }
    /// The home answers at most this much time in one read.
    var chunkSeconds: Double { self == .month ? 1_296_000 : seconds }
}
extension APIClient {
    func vpsLatest() async throws -> VPSLatest { try await get("/api/vps-metrics/latest") }
    /// Every process of one sample. The first page finds the sample and the next pages stay on it.
    func vpsProcesses() async throws -> VPSProcesses {
        var rows: [VPSProcess] = [], offset = 0, sequence: Int?
        while true {
            var query: [URLQueryItem] = [.init(name: "limit", value: "250"), .init(name: "offset", value: String(offset))]
            if let sequence { query.append(.init(name: "sequence", value: String(sequence))) }
            let page: VPSProcesses = try await get("/api/vps-metrics/processes", query: query)
            rows += page.processes; sequence = page.sequence
            guard let next = page.nextOffset, next > offset else {
                return .init(processes: rows, sequence: page.sequence, total: page.total, nextOffset: nil, availability: page.availability, reason: page.reason)
            }
            offset = next
        }
    }
    private func vpsHistory(_ signal: String, window: VPSWindow, start: Double, end: Double) async throws -> [VPSHistory.Point] {
        var points: [VPSHistory.Point] = [], from = start
        while from < end {
            let to = min(from + window.chunkSeconds, end)
            let chunk: VPSHistory = try await get("/api/vps-metrics/history", query: [.init(name: "signal", value: signal), .init(name: "start", value: String(from)), .init(name: "end", value: String(to)), .init(name: "resolution", value: window.resolution)])
            points += chunk.points.filter { $0.timestamp >= from && $0.timestamp < to }
            from = to
        }
        return points
    }
    func vpsTrends(window: VPSWindow) async throws -> VPSTrends {
        let end = Date().timeIntervalSince1970, start = end - window.seconds
        var series: [String: [VPSHistory.Point]] = [:]
        try await withThrowingTaskGroup(of: (String, [VPSHistory.Point]).self) { group in
            var waiting = VPSTrends.signals[...]
            func next() {
                guard let signal = waiting.popFirst() else { return }
                group.addTask {
                    // The home has two readers and refuses a read that waits half a second for one.
                    do { return (signal, try await vpsHistory(signal, window: window, start: start, end: end)) }
                    catch {
                        try await Task.sleep(for: .seconds(1))
                        return (signal, try await vpsHistory(signal, window: window, start: start, end: end))
                    }
                }
            }
            next(); next()
            while let (signal, points) = try await group.next() { series[signal] = points; next() }
        }
        return VPSTrends(series, window: window, start: start, end: end)
    }
}

/// The lines of one instrument over the chosen period, ready to draw. Across, 0 is the start of the
/// period and 1 its end. Up is the reading itself, because its ceiling can change with a sample.
struct VPSTrend: Sendable, Equatable {
    struct Point: Sendable, Equatable { let x: Double; let value: Double }
    let primary: [[Point]]
    var secondary: [[Point]] = []
    var highest: Double { (primary + secondary).joined().map(\.value).max() ?? 0 }
}

struct VPSTrends: Sendable {
    static let signals = ["cpu_percent", "memory_total_bytes", "memory_available_bytes", "load_1", "filesystem.total_bytes", "filesystem.available_bytes",
                          "disk.write_bytes_per_second", "disk.read_bytes_per_second", "network.receive_bytes_per_second", "network.transmit_bytes_per_second"]
    let window: VPSWindow
    let start: Double
    let end: Double
    private let trends: [VPSInstrument.Kind: VPSTrend]
    subscript(kind: VPSInstrument.Kind) -> VPSTrend? { trends[kind] }

    init(_ series: [String: [VPSHistory.Point]], window: VPSWindow, start: Double, end: Double) {
        self.window = window; self.start = start; self.end = end
        func pieces(_ points: [VPSHistory.Point]) -> [[VPSTrend.Point]] {
            var all: [[VPSTrend.Point]] = [], last: VPSHistory.Point?
            for point in points.sorted(by: { $0.timestamp < $1.timestamp }) {
                guard let value = point.value else { last = nil; continue }
                if last.map({ $0.bootId != point.bootId || point.timestamp - $0.timestamp > window.gapSeconds }) ?? true { all.append([]) }
                all[all.count - 1].append(.init(x: min(1, max(0, (point.timestamp - start) / (end - start))), value: value))
                last = point
            }
            return all
        }
        func points(_ key: String) -> [VPSHistory.Point] { series[key] ?? [] }
        func used(_ total: String, _ available: String, _ value: (Double, Double) -> Double?) -> [VPSHistory.Point] {
            let free = Dictionary(points(available).map { ($0.timestamp, $0) }, uniquingKeysWith: { $1 })
            return points(total).map { point in
                let other = free[point.timestamp].flatMap { $0.bootId == point.bootId ? $0.value : nil }
                return .init(timestamp: point.timestamp, value: point.value.flatMap { all in other.flatMap { value(all, $0) } }, bootId: point.bootId)
            }
        }
        trends = [
            .cpu: .init(primary: pieces(points("cpu_percent"))),
            .memory: .init(primary: pieces(used("memory_total_bytes", "memory_available_bytes") { $0 - $1 })),
            .load: .init(primary: pieces(points("load_1"))),
            .io: .init(primary: pieces(points("disk.write_bytes_per_second")), secondary: pieces(points("disk.read_bytes_per_second"))),
            .network: .init(primary: pieces(points("network.receive_bytes_per_second")), secondary: pieces(points("network.transmit_bytes_per_second"))),
            .disk: .init(primary: pieces(used("filesystem.total_bytes", "filesystem.available_bytes") { VPSPresentation.fullness(total: $0, available: $1) })),
        ]
    }
}

/// One of the six readings of the machine, with the words and the limits of the web page.
struct VPSInstrument: Identifiable, Sendable {
    enum Kind: String, CaseIterable, Sendable { case cpu = "CPU", memory = "Memory", load = "Load", io = "Disk I/O", network = "Network", disk = "Disk" }
    enum Severity: Sendable { case normal, raised, wrong }
    var id: Kind { kind }
    let kind: Kind
    let value: Double?
    let text: String
    let unit: String
    let detail: String
    var waiting: Double?
    var severity = Severity.normal
    var warning: String?
    var ceiling: Double?

    static func all(_ sample: VPSSample) -> [VPSInstrument] {
        let value = sample.value, cores = sample.coreCount
        let panels = sample.services.first { $0.identity == "panels-live" || $0.name == "panels-live" }
        func own(_ text: String?) -> String? { panels == nil ? nil : text.map { "Regular Staff " + $0 } }
        func joined(_ parts: String?...) -> String { parts.compactMap { $0 }.joined(separator: " · ") }
        func split(_ text: String, _ after: String = "") -> (String, String) {
            let parts = text.split(separator: " ", maxSplits: 1).map(String.init)
            return (parts[0], ((parts.count > 1 ? parts[1] : "") + after))
        }
        func missing(_ key: String) -> String { sample.metrics[key]?.reason ?? "Unavailable" }

        let cpu = value("cpu_percent"), cpuWaits = value("pressure.cpu.some.avg10") ?? 0
        let total = value("memory_total_bytes"), free = value("memory_available_bytes"), memory = VPSPresentation.used(total: total, available: free)
        let load = value("load_1"), ioWaits = value("pressure.io.some.avg10") ?? 0
        let swap = value("swap_total_bytes"), written = value("disk.write_bytes_per_second"), received = value("network.receive_bytes_per_second")
        let disk = value("filesystem.total_bytes"), diskFree = value("filesystem.available_bytes")
        let full = disk.flatMap { all in diskFree.flatMap { VPSPresentation.fullness(total: all, available: $0) } }
        func two(_ number: Double?) -> String { number.map { String(format: "%.2f", $0) } ?? "—" }

        var cpuCard = VPSInstrument(kind: .cpu, value: cpu, text: cpu.map { String(format: "%.0f", $0) } ?? missing("cpu_percent"), unit: "%",
            detail: joined("of \(cores) cores", own(VPSPresentation.percent(VPSPresentation.cpuShare(panels?.metrics["cpu_percent"]?.value, cores: cores)))),
            waiting: value("pressure.cpu.some.avg10"), ceiling: 100)
        if cpuWaits > 40 { cpuCard.severity = .wrong; cpuCard.warning = "Work is waiting" }
        else if cpu ?? 0 > 80 { cpuCard.severity = .raised; cpuCard.warning = "Busy" }

        let memoryText = split(memory.map { VPSPresentation.bytes($0) } ?? missing("memory_available_bytes"))
        var memoryCard = VPSInstrument(kind: .memory, value: memory, text: memory == nil ? missing("memory_available_bytes") : memoryText.0, unit: memoryText.1,
            detail: joined("of " + VPSPresentation.bytes(total), VPSPresentation.bytes(free) + " free", swap == 0 ? "no swap" : VPSPresentation.bytes(swap) + " swap",
                           own(VPSPresentation.bytes(panels?.metrics["memory_bytes"]?.value))),
            waiting: value("pressure.memory.some.avg10"), ceiling: total)
        if let free, free < 2e9 { memoryCard.severity = .wrong; memoryCard.warning = "Nearly full" }
        else if let free, free < 5e9 { memoryCard.severity = .raised; memoryCard.warning = "Filling" }

        var loadCard = VPSInstrument(kind: .load, value: load, text: load.map { String(format: "%.1f", $0) } ?? missing("load_1"), unit: "",
            detail: "\(two(value("load_5"))) at 5 min · \(two(value("load_15"))) at 15 min · \(cores) cores")
        if let load, cores > 0, load > Double(cores) {
            loadCard.severity = load > Double(cores) * 1.5 ? .wrong : .raised
            loadCard.warning = "Over \(cores) cores"
        }

        let writtenText = split(VPSPresentation.rate(written), " written")
        var ioCard = VPSInstrument(kind: .io, value: written, text: written == nil ? missing("disk.write_bytes_per_second") : writtenText.0, unit: writtenText.1,
            detail: VPSPresentation.rate(value("disk.read_bytes_per_second")) + " read", waiting: value("pressure.io.some.avg10"))
        if ioWaits > 15 { ioCard.severity = .wrong; ioCard.warning = "Reads are waiting" }
        else if ioWaits > 2 { ioCard.severity = .raised; ioCard.warning = "Waiting" }

        let receivedText = split(VPSPresentation.rate(received), " in")
        return [cpuCard, memoryCard, loadCard, ioCard,
                .init(kind: .network, value: received, text: received == nil ? missing("network.receive_bytes_per_second") : receivedText.0, unit: receivedText.1,
                      detail: VPSPresentation.rate(value("network.transmit_bytes_per_second")) + " out"),
                .init(kind: .disk, value: full, text: full.map { String(format: "%.0f", $0) } ?? missing("filesystem.available_bytes"), unit: "% full",
                      detail: "\(VPSPresentation.bytes(diskFree)) free of \(VPSPresentation.bytes(disk))", ceiling: 100)]
    }

    func axis(_ value: Double) -> String {
        switch kind {
        case .cpu, .disk: String(format: "%.0f%%", value)
        case .load: String(format: value == 0 || value >= 10 ? "%.0f" : "%.1f", value)
        case .memory: VPSPresentation.bytes(value)
        case .io, .network: VPSPresentation.rate(value)
        }
    }
    func top(_ trend: VPSTrend) -> Double { ceiling ?? max(1, trend.highest) * 1.15 }
}

struct VPSProcessGroup: Identifiable, Sendable, Equatable {
    var id: String { name }
    let name: String
    let count: Int
    let cpu: Double?
    let memory: Double?
    let partial: Bool

    /// The busiest `top` names come first. Among them, a name that already shows keeps its place,
    /// so rows do not jump at each sample.
    static func all(_ processes: [VPSProcess], cores: Int, shown: [String] = [], top: Int) -> [VPSProcessGroup] {
        let place = Dictionary(shown.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        func busier(_ a: VPSProcessGroup, _ b: VPSProcessGroup) -> Bool {
            a.cpu ?? -1 != b.cpu ?? -1 ? a.cpu ?? -1 > b.cpu ?? -1 : a.name < b.name
        }
        let all = Dictionary(grouping: processes, by: \.name).map { name, members -> VPSProcessGroup in
            func sum(_ key: String) -> (Double?, Bool) {
                let values = members.compactMap { $0.metrics[key]?.value }
                return (values.isEmpty ? nil : values.reduce(0, +), values.count < members.count)
            }
            let cpu = sum("cpu_percent"), memory = sum("rss_bytes")
            return .init(name: name, count: members.count, cpu: VPSPresentation.cpuShare(cpu.0, cores: cores), memory: memory.0, partial: cpu.1 || memory.1)
        }.sorted(by: busier)
        return all.prefix(top).sorted { a, b in
            let first = place[a.name] ?? .max, second = place[b.name] ?? .max
            return first != second ? first < second : busier(a, b)
        } + all.dropFirst(top)
    }
}

enum VPSPresentation {
    /// The time between two reads of an open page.
    static let readSeconds: Double = 15
    static func bytes(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "—" }
        // The web's rule (`byteSizeText`): units of 1,000, rounded down, no decimal from 100 up.
        let (size, name) = [(1e12, "TB"), (1e9, "GB"), (1e6, "MB"), (1e3, "KB")].first { value >= $0.0 } ?? (1, "B")
        let amount = max(0, value) / size
        return (size == 1 || amount >= 100 ? String(Int(min(amount, 1e15))) : String(format: "%.1f", (amount * 10).rounded(.down) / 10)) + " " + name
    }
    static func rate(_ value: Double?) -> String { value == nil ? "—" : bytes(value) + "/s" }
    static func percent(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "—" }
        return "\(value.formatted(.number.precision(.fractionLength(0...1))))%"
    }
    static func used(total: Double?, available: Double?) -> Double? {
        guard let total, let available, total > 0 else { return nil }
        return max(0, total - available)
    }
    static func fullness(total: Double, available: Double) -> Double? { total > 0 ? (total - available) / total * 100 : nil }
    static func uptime(_ seconds: Double?) -> String? {
        guard let seconds else { return nil }
        let minutes = Int(seconds / 60), hours = minutes / 60, days = hours / 24
        return days > 0 ? "\(days)d \(hours % 24)h" : hours > 0 ? "\(hours)h \(minutes % 60)m" : "\(minutes)m"
    }
    static func machine(_ sample: VPSSample) -> String {
        ["\(sample.coreCount) cores", bytes(sample.value("memory_total_bytes")) + " memory", bytes(sample.value("filesystem.total_bytes")) + " disk",
         uptime(sample.value("uptime_seconds")).map { "up " + $0 }].compactMap { $0 }.joined(separator: " · ")
    }
    static func freshness(_ latest: VPSLatest, now: Date, failed: Bool) -> (stale: Bool, text: String) {
        let seconds = now.timeIntervalSince1970
        guard failed || stale(latest, now: seconds) else { return (false, "Now") }
        guard let at = latest.collection.lastSampleAt ?? latest.sample?.timestamp else { return (true, "No feed") }
        let age = max(0, seconds - at)
        return (true, (age < 60 ? "\(Int(age)) s ago" : AgeText.ago(Date(timeIntervalSince1970: at), now: now)) + " · No feed")
    }
    // Process/service CPU is one core; the machine figure is already total capacity.
    static func cpuShare(_ percent: Double?, cores: Int) -> Double? {
        guard let percent, cores > 0 else { return nil }
        return percent / Double(cores)
    }
    static func stale(_ latest: VPSLatest, now: Double) -> Bool {
        guard let sample = latest.sample else { return true }
        return latest.collection.availability == "unavailable" || now - sample.timestamp > readSeconds + latest.collection.cadenceSeconds * 2
    }
}
