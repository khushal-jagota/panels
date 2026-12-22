import Foundation
import Observation
import SwiftData

@Model final class LocalRecord {
    @Attribute(.unique) var key: String
    var server: String
    var kind: String
    var payload: Data
    // `updated` collides with Core Data's isUpdated KVC getter.
    var updatedAt: Date
    var updated: Date { updatedAt }
    init(key: String, server: String, kind: String, payload: Data, updated: Date) {
        self.key = key; self.server = server; self.kind = kind; self.payload = payload; self.updatedAt = updated
    }
}

/// A page that shows a draft's files.
@MainActor protocol DraftFilesPage: AnyObject {
    var filesDraft: LocalStore.FilesDraft { get }
    /// The page's own list, while its last save failed.
    var unsavedFiles: [ConversationSend.Piece]? { get }
    func showFiles(_ files: [ConversationSend.Piece])
}

/// A box that shows a draft's text. When spoken words arrive, the saved draft and
/// every open box of that draft update in one step on the main thread.
@MainActor protocol DraftTextPage: AnyObject {
    var textDraft: LocalStore.FilesDraft { get }
    func showDraft(_ text: String)
    func refreshPendingVoice()
}

/// Cached reads are evictable by count and size. Finished outgoing work is cleared by
/// `Outbox.clearFinished`. Drafts, recordings and unfinished work have no age limit.
@MainActor @Observable final class LocalStore {
    static let shared = LocalStore()
    nonisolated static let cacheLimit = 96
    nonisolated static let cacheByteLimit = 16 * 1024 * 1024
    private var container: ModelContainer?
    private var cacheWriter: ResponseCacheWriter?
    private let durableWrites = NSLock()
    private let outgoingWriter = DispatchQueue(label: "app.panels.outgoing", qos: .userInitiated)
    private var startupError: Error?
    @ObservationIgnored private var videoStartupSweep: Task<Void, Never>?
    private let beforeSave: (() throws -> Void)?
    /// The store file, and the folder whose other files belong to this store.
    private let location: URL
    private let onPayloadDecode: (() -> Void)?
    // Cached GET responses are handed to their screen by the caller. Only durable
    // user work needs to wake draft restoration and outgoing-work observers.
    private(set) var workRevision = 0
    private var outgoingRevisions: [String: Int] = [:]
    func outgoingRevision(_ server: String) -> Int { outgoingRevisions[server, default: 0] }
    var saveError: String?
    /// The saves that failed and did not work since, with the reason. Another save that works
    /// leaves them, so the warning stays while something is not saved.
    @ObservationIgnored private var failedSaves: [String: String] = [:]
    /// True from the start of an erase after Remove until Start again. A screen that leaves
    /// during the erase can try to save on its way out; nothing new is kept then.
    private(set) var refusesWrites = false
    struct WritesRefused: LocalizedError {
        var errorDescription: String? { "This iPhone was removed, so it keeps nothing new." }
    }
    func refuseWrites() { refusesWrites = true }
    func acceptWrites() { refusesWrites = false }
    private func admitWrite() throws { if refusesWrites { throw WritesRefused() } }
    /// Why the last outgoing save failed. A card that shows this reason takes the place of the line.
    private(set) var outgoingReason: String?
    var outgoingError: String? { outgoingReason.map { "Couldn’t save outgoing work: \($0)" } }
    private(set) var cacheErrors: [String: String] = [:]
    private var cacheWriteGenerations: [String: Int] = [:]

    init(url: URL? = nil, cacheWrite: (@Sendable () throws -> Void)? = nil, beforeSave: (() throws -> Void)? = nil, onPayloadDecode: (() -> Void)? = nil) {
        self.beforeSave = beforeSave
        self.onPayloadDecode = onPayloadDecode
        let location = url ?? Self.file
        self.location = location
        do {
            if url == nil { Self.removeRetiredStore() }
            try FileManager.default.createDirectory(at: location.deletingLastPathComponent(), withIntermediateDirectories: true)
            container = try ModelContainer(for: Schema([LocalRecord.self, OutgoingMetadata.self]), configurations: [ModelConfiguration(url: location)])
            if let container { cacheWriter = ResponseCacheWriter(container: container, beforeWrite: cacheWrite) }
        } catch { container = nil; startupError = error; saveError = "Couldn’t open saved work: \(error.localizedDescription)" }
        if let container {
            do { try OutgoingStore.backfillAskIDs(in: container) }
            catch { outgoingFailed(error) }
            // It ends before the first page or send reads a record, and before the sweep below.
            OutgoingStore.moveInlineFiles(in: container, root: Self.directory, beforeSave: beforeSave)
        }
        // Cleanup is optional and must never make an already-open store unavailable.
        if url == nil, let container {
            let directory = Self.directory
            videoStartupSweep = Task.detached(priority: .utility) {
                try? Self.sweepVideoFiles(in: directory, container: container, phoneIsLowOnSpace: Self.isLowOnSpace(directory))
            }
        }
    }
    /// 1 GiB: room for four files of the largest size.
    nonisolated static let lowSpace: Int64 = 1024 * 1024 * 1024
    nonisolated private static func isLowOnSpace(_ directory: URL) -> Bool {
        guard let free = try? directory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage else { return false }
        return free < lowSpace
    }
    /// Each writer of a new file waits for this launch-only sweep, so the sweep cannot remove a
    /// file that no record names yet.
    func waitForVideoStartupSweep() async { await videoStartupSweep?.value }

    func sweepUnownedVideoFiles(in directory: URL, phoneIsLowOnSpace: Bool = false) async throws {
        guard let container else { throw startupError ?? CocoaError(.fileReadUnknown) }
        try await Task.detached(priority: .utility) {
            try Self.sweepVideoFiles(in: directory, container: container, phoneIsLowOnSpace: phoneIsLowOnSpace)
        }.value
    }
    nonisolated private static func sweepVideoFiles(in directory: URL, container: ModelContainer, phoneIsLowOnSpace: Bool) throws {
        let videos = FileAttachments.folder(in: directory)
        guard FileManager.default.fileExists(atPath: videos.path) else { return }
        let context = ModelContext(container)
        context.autosaveEnabled = false
        let payloads = try OutgoingStore.videoOwnershipPayloads(in: context, phoneIsLowOnSpace: phoneIsLowOnSpace)
        // An unreadable record may own any file. Preserve everything until it is readable.
        guard let owned = OutgoingStore.ownedVideoFiles(payloads) else { return }
        for file in try FileManager.default.contentsOfDirectory(at: videos, includingPropertiesForKeys: nil) {
            if !owned.contains("videos/" + file.lastPathComponent) {
                try FileManager.default.removeItem(at: file)
            }
        }
    }
    nonisolated static var directory: URL {
        if let path = ProcessInfo.processInfo.environment["PANELS_STORE_DIRECTORY"] { return URL(fileURLWithPath: path) }
        return URL.applicationSupportDirectory.appendingPathComponent("PanelsPhoneStore", isDirectory: true)
    }
    nonisolated static var file: URL { directory.appendingPathComponent("phone.store") }
    /// Earlier builds kept a migrated store and its recordings here. This build starts
    /// fresh: their drafts, unsent work and recordings are dropped once.
    nonisolated static let retiredDirectory = URL.applicationSupportDirectory.appendingPathComponent("PanelsPhone", isDirectory: true)
    private static func removeRetiredStore() {
        guard ProcessInfo.processInfo.environment["PANELS_STORE_DIRECTORY"] == nil,
              FileManager.default.fileExists(atPath: retiredDirectory.path) else { return }
        try? FileManager.default.removeItem(at: retiredDirectory)
    }
    nonisolated static func server(_ url: URL, in defaults: UserDefaults = .standard) -> String {
        origin(SettingsServerAddress.storage(url, in: defaults))
    }

    /// Network checks always compare the actual origins, even when two addresses share saved work.
    nonisolated static func origin(_ url: URL) -> String {
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        parts.scheme = parts.scheme?.lowercased(); parts.host = parts.host?.lowercased()
        parts.path = ""; parts.query = nil; parts.fragment = nil
        if (parts.scheme == "https" && parts.port == 443) || (parts.scheme == "http" && parts.port == 80) { parts.port = nil }
        return parts.string!
    }
    var outgoing: OutgoingStore {
        get throws {
            try admitWrite()
            guard let container else { throw startupError ?? CocoaError(.fileWriteUnknown) }
            return OutgoingStore(container: container, writes: durableWrites, beforeSave: beforeSave,
                onPayloadDecode: onPayloadDecode, changed: { [weak self] in self?.outgoingChanged($0, taken: $1) },
                failed: { [weak self] in self?.outgoingFailed($0) })
        }
    }

    func writeOutgoing<Value: Sendable>(server: String, beforePublish: () -> Void = {},
                                        _ operation: @escaping @Sendable (OutgoingStore) throws -> Value) async throws -> Value {
        try admitWrite()
        guard let container else { throw startupError ?? CocoaError(.fileWriteUnknown) }
        let writes = durableWrites
        let (result, saved, taken) = await withCheckedContinuation { continuation in
            outgoingWriter.async {
                var saved = false, taken: [String] = []
                let outgoing = OutgoingStore(container: container, writes: writes, changed: { saved = true; taken += $1 })
                let result = Result { try operation(outgoing) }
                continuation.resume(returning: (result, saved, taken))
            }
        }
        do {
            let value = try result.get()
            if saved {
                // Review pins the saved card before the queue sees the new fact.
                beforePublish()
                outgoingChanged(server, taken: taken)
            }
            return value
        } catch {
            if !(error is OutgoingStore.StoreError) { outgoingFailed(error) }
            throw error
        }
    }

    func readOutgoing<Value: Sendable>(_ read: @escaping @Sendable (OutgoingStore) throws -> Value) async throws -> Value {
        guard let container else { throw startupError ?? CocoaError(.fileReadUnknown) }
        let writes = durableWrites
        return try await Task.detached(priority: .userInitiated) {
            try read(OutgoingStore(container: container, writes: writes))
        }.value
    }

    private func outgoingChanged(_ server: String, taken: [String]) {
        // The outbox holds these words now, so nothing is left to save under their drafts.
        if !failedSaves.isEmpty { settled(taken.flatMap { [Self.key(server, "draft", $0), Self.key(server, "attachments", $0)] }) }
        outgoingRevisions[server, default: 0] += 1
        workRevision += 1
        for case let page as any DraftTextPage in draftPages.allObjects where page.textDraft.server == server {
            page.refreshPendingVoice()
        }
        if saveError == outgoingError { saveError = failedSaves.values.first }
        outgoingReason = nil
    }

    private func settled(_ keys: [String]) {
        for key in keys { failedSaves[key] = nil }
        if failedSaves.isEmpty { saveError = nil }
    }
    private func outgoingFailed(_ error: Error) {
        outgoingReason = error.localizedDescription
        saveError = outgoingError
    }
    func records(server: String, kind: String) throws -> [LocalRecord] {
        _ = workRevision
        return try readContext().fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { $0.server == server && $0.kind == kind }, sortBy: [SortDescriptor(\.updatedAt)]))
    }
    /// Every server's rows of one kind.
    func records(kind: String) throws -> [LocalRecord] {
        try readContext().fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { $0.kind == kind }))
    }
    func record(server: String, kind: String, id: String) throws -> LocalRecord? {
        let key = Self.key(server, kind, id)
        // A fresh read sees background saves without reusing registered models.
        let context = try readContext()
        return try context.fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { $0.key == key })).first
    }
    /// Each question of an ask has its own draft, and one answer sends the files of all of them.
    nonisolated static let questionDraftPrefix = "answer:"
    nonisolated static func key(_ server: String, _ kind: String, _ id: String) -> String { [server, kind, id].joined(separator: "\u{1f}") }
    private func readContext() throws -> ModelContext {
        guard let container else { throw startupError ?? CocoaError(.fileReadUnknown) }
        return OutgoingStore.makeContext(container)
    }
    func cacheResponse(server: String, id: String, data: Data, updated: Date = .now) async throws {
        try admitWrite()
        guard let cacheWriter else { throw startupError ?? CocoaError(.fileWriteUnknown) }
        cacheWriteGenerations[server, default: 0] += 1
        let generation = cacheWriteGenerations[server]
        do {
            try await cacheWriter.put(server: server, id: id, data: data, updated: updated)
            if cacheWriteGenerations[server] == generation { cacheErrors[server] = nil }
        } catch {
            if cacheWriteGenerations[server] == generation { cacheErrors[server] = "Couldn’t cache this response: \(error.localizedDescription)" }
            throw error
        }
    }
    /// Admission is synchronous and bounded. A cache save never delays live content.
    func enqueueCacheResponse(server: String, id: String, data: Data, updated: Date = .now) {
        guard !refusesWrites else { return }
        guard let cacheWriter else {
            cacheErrors[server] = "Couldn’t open the response cache."
            return
        }
        cacheWriteGenerations[server, default: 0] += 1
        let generation = cacheWriteGenerations[server]
        cacheWriter.enqueue(server: server, id: id, data: data, updated: updated) { [weak self] error in
            Task { @MainActor in
                guard let self, self.cacheWriteGenerations[server] == generation else { return }
                self.cacheErrors[server] = error.map { "Couldn’t cache this response: \($0)" }
            }
        }
    }
    func cachedResponse(server: String, id: String) async -> Data? { try? await cacheWriter?.read(server: server, id: id) }
    func flushCache() async { await cacheWriter?.flush() }

    func put(server: String, kind: String, id: String, data: Data) throws {
        precondition(kind != "outbox", "Outgoing work is saved through LocalStore.outgoing.")
        try admitWrite()
        do {
            try withDraftWrites(kind) {
                let context = try readContext()
                let key = Self.key(server, kind, id)
                let existing = try context.fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { $0.key == key })).first
                if let record = existing { record.payload = data; record.updatedAt = .now }
                else { context.insert(LocalRecord(key: Self.key(server, kind, id), server: server, kind: kind, payload: data, updated: .now)) }
                try beforeSave?()
                try context.save()
            }
            // A plain draft save is read back only by its own composer. Waking every
            // saved-work observer on each key press made typing lag.
            if kind != "draft" { workRevision += 1 }
            settled([Self.key(server, kind, id)])
        } catch {
            let reason = "Couldn’t save on this phone: \(error.localizedDescription)"
            failedSaves[Self.key(server, kind, id)] = reason
            saveError = reason
            throw error
        }
    }
    func remove(server: String, kind: String, id: String) throws {
        try remove(server: server, kind: kind, ids: [id])
    }
    /// One save and one observer wake for the whole batch.
    func remove(server: String, kind: String, ids: [String]) throws {
        guard !ids.isEmpty else { return }
        try admitWrite()
        if kind == "outbox" { try outgoing.remove(server: server, ids: ids); return }
        try withDraftWrites(kind) {
            let context = try readContext()
            let keys = ids.map { Self.key(server, kind, $0) }
            let rows = try context.fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { keys.contains($0.key) }))
            for row in rows { context.delete(row) }
            try context.save()
        }
        if kind != "cache" { workRevision += 1 }
        if !failedSaves.isEmpty { settled(ids.map { Self.key(server, kind, $0) }) }
    }
    /// False when the store could not open. Its files can then be deleted from disk.
    var isOpen: Bool { container != nil }

    /// After Remove: every saved record and unsent message leaves, and every file beside
    /// the store, such as recordings and artifact copies. The store itself stays open.
    func eraseAll() throws {
        guard let container else { throw startupError ?? CocoaError(.fileWriteUnknown) }
        try durableWrites.withLock {
            let context = OutgoingStore.makeContext(container)
            try context.delete(model: LocalRecord.self)
            try context.delete(model: OutgoingMetadata.self)
            try context.save()
        }
        // Every other file in the store's folder, such as recordings and videos. A file that
        // stays fails the erase, so the app never says it erased what it still holds.
        let manager = FileManager.default
        for file in try manager.contentsOfDirectory(at: location.deletingLastPathComponent(), includingPropertiesForKeys: nil)
        where !file.lastPathComponent.hasPrefix(location.lastPathComponent) {
            do { try manager.removeItem(at: file) }
            catch CocoaError.fileNoSuchFile {}
        }
        saveError = nil; outgoingReason = nil; cacheErrors = [:]; failedSaves = [:]
        for server in outgoingRevisions.keys { outgoingRevisions[server, default: 0] += 1 }
        workRevision += 1
    }
    private func withDraftWrites(_ kind: String, save: () throws -> Void) throws {
        if kind == "draft" || kind == "attachments" {
            try durableWrites.withLock(save)
        } else {
            try save()
        }
    }
    func draft(server: String, id: String) -> String? {
        guard let data = try? record(server: server, kind: "draft", id: id)?.payload else { return nil }
        return String(data: data, encoding: .utf8)
    }
    /// Drafts whose files were carried to a new ID in this run. Preparation of a file ends
    /// with the app, so this is not saved.
    @ObservationIgnored var carriedDrafts: [String: String] = [:]
    /// Copies a draft's files to its new ID. A file still in preparation follows them.
    func carryAttachments(server: String, from old: String, to new: String) {
        carriedDrafts[Self.key(server, "attachments", old)] = new
        // A failed save shows in `saveError`.
        guard let files = try? record(server: server, kind: "attachments", id: old)?.payload,
              (try? record(server: server, kind: "attachments", id: new)) == nil else { return }
        try? put(server: server, kind: "attachments", id: new, data: files)
    }
    /// Where a file that was picked for this draft belongs now.
    func attachmentsDraft(server: String, id: String) -> String {
        var id = id
        while let next = carriedDrafts[Self.key(server, "attachments", id)] { id = next }
        return id
    }
    func note(server: String, id: String) -> SavedNote? {
        SavedNote(text: draft(server: server, id: id), files: try? record(server: server, kind: "attachments", id: id)?.payload)
    }

    // MARK: Files in preparation

    /// The draft that a file belongs to. A page with no server keeps its files in memory only.
    struct FilesDraft: Equatable { let server: String?; let id: String }
    struct FilePreparation: Identifiable {
        enum Kind { case photo, video, file }
        let id: UUID
        let draft: FilesDraft
        let fileName: String
        let kind: Kind
        /// Stops the load and the wait for it.
        let cancel: @MainActor () -> Void
        var progress: Double = 0
    }
    /// Each file from the moment the User picks it until it is in its draft's list. Every page
    /// that shows the draft shows the file, and no send leaves without it.
    private var filesInPreparation: [FilePreparation] = []
    func filesInPreparation(for draft: FilesDraft) -> [FilePreparation] {
        filesInPreparation.filter { currentDraft($0.draft) == draft }
    }
    func beginPreparation(_ fileName: String, kind: FilePreparation.Kind, for draft: FilesDraft, identity: UUID, cancel: @escaping @MainActor () -> Void) {
        filesInPreparation.append(FilePreparation(id: identity, draft: draft, fileName: fileName, kind: kind, cancel: cancel))
    }
    func isInPreparation(_ id: UUID) -> Bool { filesInPreparation.contains { $0.id == id } }
    /// The User removed the file before it was ready.
    func removePreparation(_ id: UUID) {
        guard let at = filesInPreparation.firstIndex(where: { $0.id == id }) else { return }
        filesInPreparation.remove(at: at).cancel()
    }
    func setPreparationProgress(_ progress: Double, of id: UUID) {
        guard let at = filesInPreparation.firstIndex(where: { $0.id == id }) else { return }
        filesInPreparation[at].progress = progress
    }
    func endPreparation(_ id: UUID) { filesInPreparation.removeAll { $0.id == id } }
    /// A reviewer change can carry a note to a new draft while its file is prepared.
    func currentDraft(_ draft: FilesDraft) -> FilesDraft {
        guard let server = draft.server else { return draft }
        return FilesDraft(server: server, id: attachmentsDraft(server: server, id: draft.id))
    }
    @ObservationIgnored private let filesPages = NSHashTable<AnyObject>.weakObjects()
    func openFilesPage(_ page: any DraftFilesPage) { filesPages.add(page) }
    @ObservationIgnored private let draftPages = NSHashTable<AnyObject>.weakObjects()
    func openDraftPage(_ page: any DraftTextPage) { draftPages.add(page) }
    /// Updates every open box of a draft on the main thread, right after the saved draft changes.
    func notifyDraftChanged(server: String, id: String, text: String) {
        let target = FilesDraft(server: server, id: id)
        for case let page as any DraftTextPage in draftPages.allObjects where page.textDraft == target {
            page.showDraft(text)
        }
    }
    /// The list of a page of this draft whose last save failed. It holds files that no saved list has.
    func unsavedFiles(of draft: FilesDraft) -> [ConversationSend.Piece]? {
        for case let page as any DraftFilesPage in filesPages.allObjects where page.filesDraft == draft {
            if let files = page.unsavedFiles { return files }
        }
        return nil
    }
    /// Saves a draft's list with a file that finished, and shows it on every open page of the
    /// draft. A page that kept its older list saved it over the new file.
    func saveFinishedFile(_ files: [ConversationSend.Piece], server: String, id: String) throws {
        try put(server: server, kind: "attachments", id: id, data: JSONEncoder().encode(files))
        for case let page as any DraftFilesPage in filesPages.allObjects where page.filesDraft == FilesDraft(server: server, id: id) {
            page.showFiles(files)
        }
    }
    func saveDraft(_ value: String, server: String, id: String) {
        do { try put(server: server, kind: "draft", id: id, data: Data(value.utf8)) }
        catch { saveError = "Draft could not be saved: \(error.localizedDescription)" }
    }
}
