import Foundation
import SwiftData

/// Replaceable cache work is bounded before entering the actor mailbox, user work never enters
/// this queue, and one drain serializes writes.
actor ResponseCacheWriter {
    struct Write: Sendable {
        let server: String
        let id: String
        let data: Data
        let updated: Date
        var completion: (@Sendable (String?) -> Void)? = nil
        var key: String { LocalStore.key(server, "cache", id) }
    }

    /// A small lock protects admission only; it never covers disk I/O.
    final class Pending: @unchecked Sendable {
        private let lock = NSLock()
        private var writes: [String: Write] = [:]
        private var order: [String] = []
        private var bytes = 0
        private var draining = false
        let entryLimit: Int
        let byteLimit: Int

        init(entryLimit: Int = LocalStore.cacheLimit, byteLimit: Int = LocalStore.cacheByteLimit) {
            self.entryLimit = entryLimit; self.byteLimit = byteLimit
        }
        func append(_ write: Write) -> Bool {
            lock.lock(); defer { lock.unlock() }
            guard write.data.count <= byteLimit else { return false }
            if let old = writes.removeValue(forKey: write.key) { bytes -= old.data.count }
            order.removeAll { $0 == write.key }
            while !order.isEmpty && (order.count >= entryLimit || bytes + write.data.count > byteLimit) {
                let key = order.removeFirst()
                bytes -= writes.removeValue(forKey: key)?.data.count ?? 0
            }
            guard entryLimit > 0 else { return false }
            writes[write.key] = write; order.append(write.key); bytes += write.data.count
            guard !draining else { return false }
            draining = true
            return true
        }
        func next() -> Write? {
            lock.lock(); defer { lock.unlock() }
            guard !order.isEmpty else { draining = false; return nil }
            let key = order.removeFirst()
            let write = writes.removeValue(forKey: key)
            bytes -= write?.data.count ?? 0
            return write
        }
        var count: Int { lock.lock(); defer { lock.unlock() }; return writes.count }
        var byteCount: Int { lock.lock(); defer { lock.unlock() }; return bytes }
    }

    private let container: ModelContainer
    private let beforeWrite: (@Sendable () throws -> Void)?
    private var context: ModelContext?
    private struct SavedPage { let bytes: Int; let updated: Date }
    /// The size and date of each saved page, read once for each launch.
    private var savedPages: [String: SavedPage]?
    /// A page that did not change is not written again only for its date, until this much later.
    static let unchangedPageDateInterval: TimeInterval = 5 * 60
    nonisolated let pending = Pending()

    init(container: ModelContainer, beforeWrite: (@Sendable () throws -> Void)? = nil) {
        self.container = container; self.beforeWrite = beforeWrite
    }

    nonisolated func enqueue(server: String, id: String, data: Data, updated: Date,
                             completion: @escaping @Sendable (String?) -> Void) {
        guard pending.append(Write(server: server, id: id, data: data, updated: updated, completion: completion)) else { return }
        Task { await drain() }
    }

    func flush() { drain() }

    private func drain() {
        while let write = pending.next() {
            do {
                try put(server: write.server, id: write.id, data: write.data, updated: write.updated)
                write.completion?(nil)
            } catch { write.completion?(error.localizedDescription) }
        }
    }

    func read(server: String, id: String) throws -> Data? {
        let context = ModelContext(container); context.autosaveEnabled = false
        let key = LocalStore.key(server, "cache", id)
        return try context.fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { $0.key == key })).first?.payload
    }

    func put(server: String, id: String, data: Data, updated: Date) throws {
        guard data.count <= LocalStore.cacheByteLimit else { return }
        try beforeWrite?()
        let context: ModelContext
        if let existing = self.context { context = existing }
        else {
            context = ModelContext(container)
            context.autosaveEnabled = false
            self.context = context
        }
        let key = LocalStore.key(server, "cache", id)
        var pages = try savedPages ?? readSavedPages()
        do {
            let record = try context.fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { $0.key == key })).first
            pages[key] = SavedPage(bytes: data.count, updated: updated)
            if let record {
                if record.payload != data { record.payload = data; record.updatedAt = updated }
                else if abs(updated.timeIntervalSince(record.updatedAt)) >= Self.unchangedPageDateInterval { record.updatedAt = updated }
            } else {
                context.insert(LocalRecord(key: key, server: server, kind: "cache", payload: data, updated: updated))
            }
            var bytes = 0
            for (index, page) in pages.sorted(by: { $0.value.updated > $1.value.updated }).enumerated() {
                bytes += page.value.bytes
                guard index >= LocalStore.cacheLimit || bytes > LocalStore.cacheByteLimit else { continue }
                pages[page.key] = nil
                let old = page.key
                for row in try context.fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { $0.key == old })) { context.delete(row) }
            }
            if context.hasChanges { try context.save() }
            savedPages = pages
        } catch { context.rollback(); throw error }
    }

    /// SQLite writes a sorted read of the payloads to a temporary file, so this read has no order.
    private func readSavedPages() throws -> [String: SavedPage] {
        let context = ModelContext(container); context.autosaveEnabled = false
        var pages: [String: SavedPage] = [:]
        for row in try context.fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { $0.kind == "cache" })) {
            pages[row.key] = SavedPage(bytes: row.payload.count, updated: row.updatedAt)
        }
        return pages
    }

    /// The store was erased.
    func forgetSavedPages() { savedPages = nil }
}
