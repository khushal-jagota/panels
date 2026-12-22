import Foundation

/// Unsent offline Review skips on this phone.
///
/// The server evaluates all accepted skips directly on `GET /api/review/queue` and stamps every
/// card's `skip_mark`. The phone only persists skips that have not reached `POST /api/review-skips`
/// yet so they survive offline work and relaunches and retry automatically.
struct ReviewSkipList: Equatable, Sendable {
    struct Entry: Codable, Equatable, Sendable {
        var marks: ReviewSkipWireMarks
        /// When the entry was last skipped, in seconds since 1970.
        var at: Double
        /// True when every card of the entry is now skipped.
        var whole: Bool

        func merged(_ other: Entry) -> Entry {
            Entry(marks: marks.merged(other.marks), at: max(at, other.at),
                  whole: at == other.at ? whole || other.whole : (at > other.at ? whole : other.whole))
        }
    }

    /// The most skips one write sends.
    static let limit = 500

    private(set) var entries: [RecordKey: Entry] = [:]
    init(_ entries: [RecordKey: Entry] = [:]) { self.entries = entries }
    var isEmpty: Bool { entries.isEmpty }
    var keys: [RecordKey] { entries.keys.sorted { ($0.kind, $0.id) < ($1.kind, $1.id) } }

    /// True while an unsent local skip covers this card's server-stamped mark.
    func isSkipped(_ item: ReviewItem) -> Bool { entries[item.historyKey]?.marks.covers(item) ?? false }

    /// Records the card's server-stamped skip mark to send to `POST /api/review-skips`.
    /// `messagesThrough` stops each message mark at the newest message the card showed.
    func skipping(_ item: ReviewItem, at: Double, whole: Bool, messagesThrough: Int? = nil) -> ReviewSkipList {
        var next = self
        var marks = item.effectiveSkipMark
        if let shown = messagesThrough { marks.messages = marks.messages.mapValues { Optional(min($0 ?? shown, shown)) } }
        next.entries[item.historyKey] = Entry(marks: entries[item.historyKey]?.marks.merged(marks) ?? marks, at: at, whole: whole)
        return next
    }

    func merging(_ other: ReviewSkipList) -> ReviewSkipList {
        var next = self
        for (key, entry) in other.entries { next.entries[key] = entries[key]?.merged(entry) ?? entry }
        return next
    }

    /// Keeps the newest `limit` unsent skips.
    func limited(to limit: Int = Self.limit) -> ReviewSkipList {
        guard entries.count > limit else { return self }
        let ranked = entries.sorted { $0.value.at > $1.value.at }
        return ReviewSkipList(Dictionary(uniqueKeysWithValues: ranked.prefix(limit).map { ($0.key, $0.value) }))
    }
}

/// Wire encoding for `POST /api/review-skips` and local pending storage (`{"entries": [...]}`),
/// with timestamps in milliseconds. Plain `JSONDecoder`/`JSONEncoder` keeps conversation ID keys intact.
extension ReviewSkipList: Codable {
    private struct WireEntry: Codable {
        let kind: String
        let id: String
        let marks: ReviewSkipWireMarks
        let at: Double
        let whole: Bool
    }
    private struct WireRow: Decodable {
        let entry: WireEntry?
        init(from decoder: Decoder) throws { entry = try? WireEntry(from: decoder) }
    }
    private enum CodingKeys: String, CodingKey { case entries }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        var entries: [RecordKey: Entry] = [:]
        for row in try c.decode([WireRow].self, forKey: .entries).compactMap(\.entry)
        where (row.kind == "ticket" || row.kind == "conversation") && row.at.isFinite {
            entries[RecordKey(kind: row.kind, id: row.id)] = Entry(marks: row.marks, at: row.at / 1000, whole: row.whole)
        }
        self.init(entries)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        let rows = keys.map { key in
            let entry = entries[key]!
            return WireEntry(kind: key.kind, id: key.id, marks: entry.marks, at: (entry.at * 1000).rounded(.down), whole: entry.whole)
        }
        try c.encode(rows, forKey: .entries)
    }
}

/// Our server cannot read one skip of a batch. `index` counts in the order that the app sent.
struct ReviewSkipRefusal: Error, Equatable {
    let index: Int
}

/// Persists and flushes unsent Review skips for the server that answers at one address.
/// Accepted skips live on the server and arrive pre-evaluated on `GET /api/review/queue`.
@MainActor final class ReviewSkipStore {
    /// The server that a list of unsent skips belongs to.
    enum Name: Hashable, Sendable {
        /// The server's lasting name.
        case scope(String)
        /// What a home without `scope` sends. It is new at each start of the server.
        case installation(String)

        var kind: String {
            switch self {
            case .scope: ReviewSkipStore.scopeKind
            case .installation: ReviewSkipStore.installationKind
            }
        }
        var id: String {
            switch self { case .scope(let id), .installation(let id): id }
        }
    }

    /// Unsent skips nobody has touched for this long belong to a server that is gone.
    static let abandonedAfter: TimeInterval = 30 * 24 * 60 * 60
    nonisolated static let installationKind = "review_skips_pending"
    /// Its own kind, so a take-over never mistakes another home's lasting name for an old name.
    nonisolated static let scopeKind = "review_skips_pending_scope"
    typealias Send = @MainActor (ReviewSkipList) async throws -> Void

    private let load: (Name) throws -> Data?
    private let save: (Name, Data?) -> Bool
    private let savedInstallations: () throws -> [String]
    private let forgetAbandoned: (Name) -> Void
    private let send: Send
    private var name: Name
    private var pending: [Name: ReviewSkipList] = [:]
    /// Old names whose skips the open list holds, until their own records are gone.
    private var takenOver: Set<Name> = []
    private var sending = false
    /// `open` ran while the last batch was out.
    private var reopened = false

    init(_ name: Name, load: @escaping (Name) throws -> Data?, save: @escaping (Name, Data?) -> Bool,
         savedInstallations: @escaping () throws -> [String] = { [] },
         forgetAbandoned: @escaping (Name) -> Void = { _ in }, send: @escaping Send) {
        self.name = name
        self.load = load; self.save = save; self.savedInstallations = savedInstallations
        self.forgetAbandoned = forgetAbandoned; self.send = send
        open(name)
    }

    static func shared(_ app: AppStore, _ name: Name) -> ReviewSkipStore {
        let server = LocalStore.server(app.baseURL)
        // A previous send can still write this address's pending list when it returns.
        if let store = app.reviewSkipStores[server] {
            store.open(name)
            return store
        }
        let store = local(name, server: server) { [weak app] list in
            guard let app, LocalStore.server(app.baseURL) == server else { throw CancellationError() }
            try await app.client.sendReviewSkips(list)
        }
        app.reviewSkipStores[server] = store
        return store
    }

    static func local(_ name: Name, server: String, in store: LocalStore = .shared, send: @escaping Send) -> ReviewSkipStore {
        func id(_ row: LocalRecord) -> String {
            String(row.key.split(separator: "\u{1f}", omittingEmptySubsequences: false).last ?? "")
        }
        return ReviewSkipStore(name, load: { name in
            try store.record(server: server, kind: name.kind, id: name.id)?.payload
        }, save: { name, data in
            do {
                if let data { try store.put(server: server, kind: name.kind, id: name.id, data: data) }
                else { try store.remove(server: server, kind: name.kind, id: name.id) }
                return true
            } catch { return false }
        }, savedInstallations: {
            try store.records(server: server, kind: installationKind).map(id)
        }, forgetAbandoned: { open in
            for kind in [installationKind, scopeKind] {
                for row in (try? store.records(kind: kind)) ?? [] where row.updated < Date.now.addingTimeInterval(-abandonedAfter) {
                    if row.server != server || kind != open.kind || id(row) != open.id { try? store.remove(server: row.server, kind: kind, id: id(row)) }
                }
            }
        }, send: send)
    }

    /// Unsent skips waiting to reach the open server.
    var pendingList: ReviewSkipList { pending[name] ?? ReviewSkipList() }

    /// Names the server that answers now. A batch that is out finishes first, and the skips of this name follow it.
    func open(_ name: Name) {
        self.name = name
        takenOver = []
        reopened = true
        do {
            if pending[name] == nil { pending[name] = try saved(name) }
            if case .scope = name { try takeOverInstallations() }
            // A record whose take-over is not saved yet is the only saved copy.
            if takenOver.isEmpty { forgetAbandoned(name) }
        } catch {
            // A record that cannot be read now can hold skips, so nothing is written over or removed.
            takenOver = []
        }
    }

    /// Records a skipped card locally until `POST /api/review-skips` accepts it.
    func enqueue(_ item: ReviewItem, at: Double, whole: Bool, messagesThrough: Int? = nil) {
        if pending[name] == nil { open(name) }
        keep(pendingList.skipping(item, at: at, whole: whole, messagesThrough: messagesThrough).limited(), for: name)
    }

    /// Sends unsent skips, newest first, `limit` at a time. Returns true when the server accepted
    /// a batch or refused one skip by its place. Any other failure keeps every skip.
    func sendPending() async -> Bool {
        guard !sending else { return false }
        sending = true
        defer { sending = false }
        var changed = false
        if pending[name] == nil { open(name) }
        while true {
            reopened = false
            let batch = pendingList.limited(to: ReviewSkipList.limit)
            guard !batch.isEmpty else { break }
            var ended = batch.entries
            var accepted = true
            do { try await send(batch) }
            catch let refusal as ReviewSkipRefusal where batch.keys.indices.contains(refusal.index) {
                let key = batch.keys[refusal.index]
                ended = ended.filter { $0.key == key }
                accepted = false
            } catch {
                // The skips that moved while the batch was out have no other sender.
                if reopened { continue }
                break
            }
            // A skip made while the batch was out differs from what was sent, so it stays queued.
            // The batch can have moved to another name while it was out.
            var removed = false
            for name in Array(pending.keys) {
                // `keep` can empty another list of this loop.
                guard let list = pending[name] else { continue }
                let left = list.entries.filter { ended[$0.key] != $0.value }
                guard left.count < list.entries.count else { continue }
                keep(ReviewSkipList(left), for: name)
                removed = true
            }
            // A refusal that ended nothing would repeat forever.
            guard accepted || removed || reopened else { break }
            changed = true
        }
        return changed
    }

    private func saved(_ name: Name) throws -> ReviewSkipList {
        try load(name).flatMap { try? JSONDecoder().decode(ReviewSkipList.self, from: $0) } ?? ReviewSkipList()
    }

    /// Moves the skips that wait under old names of this address to the lasting name.
    private func takeOverInstallations() throws {
        var list = pendingList
        let held = pending.keys.filter { $0.kind == Self.installationKind }
        for old in Set(held).union(try savedInstallations().map { .installation($0) }) {
            let older = try pending[old] ?? saved(old)
            guard !older.isEmpty else { continue }
            list = list.merging(older)
            pending[old] = older
            takenOver.insert(old)
        }
        if !takenOver.isEmpty { keep(list.limited(), for: name) }
    }

    private func keep(_ list: ReviewSkipList, for name: Name) {
        pending[name] = list
        guard save(name, list.isEmpty ? nil : (try? JSONEncoder().encode(list))), name == self.name else { return }
        // The old records go only after their skips are saved under the lasting name.
        for old in takenOver where save(old, nil) {
            pending[old] = ReviewSkipList()
            takenOver.remove(old)
        }
    }
}

extension ReviewResponse {
    var skipStoreName: ReviewSkipStore.Name? {
        scope.map { .scope($0) } ?? installationId.map { .installation($0) }
    }
}

extension APIClient {
    /// Sends unsent skips to `POST /api/review-skips`.
    func sendReviewSkips(_ list: ReviewSkipList) async throws {
        var request = try self.request(try url("/api/review-skips"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = RequestLimits.standard
        request.httpBody = try JSONEncoder().encode(list)
        let (data, response) = try await self.data(for: request)
        if let refusal = Self.reviewSkipRefusal(status: (response as? HTTPURLResponse)?.statusCode, data: data) { throw refusal }
        try Self.validate(response, data: data)
    }

    /// The one skip that our server names in a refusal. Nil for every other answer.
    static func reviewSkipRefusal(status: Int?, data: Data) -> ReviewSkipRefusal? {
        struct Body: Decodable {
            struct Failure: Decodable {
                struct Detail: Decodable { let index: Int }
                let code: String
                let detail: Detail
            }
            let error: Failure
        }
        guard status == 400, let failure = (try? JSONDecoder().decode(Body.self, from: data))?.error,
              failure.code == "validation" else { return nil }
        return ReviewSkipRefusal(index: failure.detail.index)
    }
}
