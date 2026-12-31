import Foundation
import ImageIO
import Observation
import UniformTypeIdentifiers

@MainActor protocol ConversationDraftEditor: AnyObject {
    func displayDraft(_ draft: String)
}

@MainActor @Observable final class ComposerDraft: DraftFilesPage, DraftTextPage {
    private let store: LocalStore
    @ObservationIgnored let imageWorkStarted: @Sendable () -> Void
    init(store: LocalStore = .shared, imageWorkStarted: @escaping @Sendable () -> Void = {}) {
        self.store = store
        self.imageWorkStarted = imageWorkStarted
    }

    @ObservationIgnored weak var focusedEditor: (any ConversationDraftEditor)?
    private(set) var editCount = 0
    private(set) var generation = 0
    var commandQuery: String?
    var draft = "" {
        didSet {
            pendingNote = nil
            editCount += 1
            if !draft.hasPrefix("/") { commandQuery = nil }
            focusedEditor?.displayDraft(draft)
            saveDraft()
        }
    }
    private(set) var persistenceAPI: APIClient?
    private(set) var persistenceOwner: ConversationOwner?
    private var restoring = false
    private(set) var customDraftID: String?
    var draftKey: String { customDraftID ?? Self.messageBox(of: persistenceOwner) }
    private static func messageBox(of owner: ConversationOwner?) -> String { "conversation:" + (owner?.savedName ?? "") }
    func moveToMessageBox(of owner: ConversationOwner) { move(to: Self.messageBox(of: owner)) }
    /// The words, files and voice notes of another saved draft come into this one.
    func take(_ draftID: String) {
        guard let api = persistenceAPI, let owner = persistenceOwner, draftID != draftKey else { return }
        do { try store.outgoing.moveVoice(server: LocalStore.server(api.baseURL), from: draftID, to: draftKey) }
        catch { sendError = error.localizedDescription }
        let other = ComposerDraft(store: store)
        other.restore(owner: owner, api: api, draftID: draftID)
        other.move(to: draftKey)
    }
    /// Its words and files go below what the draft `box` holds. A voice note that is not written out
    /// yet still needs this draft.
    private func move(to box: String) {
        refreshPendingVoice()
        guard let server = filesDraft.server, !hasPendingVoice else { return }
        if !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let text = [store.draft(server: server, id: box) ?? "", draft].filter { !$0.isEmpty }.joined(separator: "\n\n")
            store.saveDraft(text, server: server, id: box)
            store.notifyDraftChanged(server: server, id: box, text: text)
            draft = ""
        }
        guard !attachments.isEmpty || !filesInPreparation.isEmpty else { return }
        let held = (try? store.record(server: server, kind: "attachments", id: box))
            .flatMap { try? JSONDecoder().decode([ConversationSend.Piece].self, from: $0.payload) } ?? []
        do { try store.saveFinishedFile(held + attachments, server: server, id: box) }
        catch { sendError = "Attachments could not be saved: \(error.localizedDescription)"; return }
        // A file still in preparation lands in the box too.
        store.moveFilesInPreparation(from: filesDraft, to: .init(server: server, id: box))
        attachments = []
    }
    var voiceDraftID: String? { persistenceAPI == nil ? nil : draftKey }
    var textDraft: LocalStore.FilesDraft { filesDraft }
    /// A returning decision field can still send edits based on the text before dictation.
    @ObservationIgnored private var pendingNote: (old: String, spoken: String)?
    func showDraft(_ text: String) {
        guard draft != text else { return }
        let old = pendingNote?.old ?? draft
        restoring = true
        draft = text
        restoring = false
        if !text.isEmpty {
            let added = text.hasPrefix(old) ? String(text.dropFirst(old.count)) : text
            pendingNote = (old, added.trimmingCharacters(in: .whitespacesAndNewlines))
        }
    }

    var decisionText: String {
        get { draft }
        set {
            guard newValue != draft else { return }
            guard let pendingNote else { draft = newValue; return }
            guard newValue != pendingNote.old else { return }
            // The field can already show the transcription, or still be editing the old note.
            let added = newValue.hasPrefix(pendingNote.old) ? String(newValue.dropFirst(pendingNote.old.count)) : newValue
            if added.contains(pendingNote.spoken) { draft = newValue }
            else {
                draft = OutgoingStore.joinVoiceTranscript(pendingNote.spoken, to: newValue)
                self.pendingNote = pendingNote
            }
        }
    }

    private(set) var hasPendingVoice = false
    func refreshPendingVoice() {
        guard let api = persistenceAPI else { hasPendingVoice = false; return }
        let server = LocalStore.server(api.baseURL)
        hasPendingVoice = ((try? store.outgoing.summaries(server: server, draftID: draftKey)) ?? [])
            .contains { $0.kind == PendingWork.Kind.voice.rawValue && $0.holdsDraft }
    }
    private func saveDraft() {
        guard !restoring, let api = persistenceAPI else { return }
        store.saveDraft(draft, server: LocalStore.server(api.baseURL), id: draftKey)
    }

    /// A new draft also resets the chat window. A changed address for the same home keeps both.
    @discardableResult
    func restore(owner: ConversationOwner, api: APIClient, draftID: String? = nil) -> Bool {
        if let prior = persistenceAPI, persistenceOwner == owner, customDraftID == draftID,
           prior.baseURL == api.baseURL || LocalStore.server(prior.baseURL) == LocalStore.server(api.baseURL) {
            if prior.baseURL != api.baseURL {
                persistenceAPI = api
                generation += 1
            }
            return false
        }
        generation += 1
        draftPreparationID = nil; preparedAttachments = []
        sendError = nil
        persistenceAPI = api; persistenceOwner = owner; customDraftID = draftID; restoring = true
        store.openFilesPage(self)
        store.openDraftPage(self)
        refreshPendingVoice()
        defer { restoring = false }
        attachments = []
        draft = store.draft(server: LocalStore.server(api.baseURL), id: draftKey) ?? ""
        if let data = try? store.record(server: LocalStore.server(api.baseURL), kind: "attachments", id: draftKey)?.payload {
            attachments = (try? JSONDecoder().decode([ConversationSend.Piece].self, from: data)) ?? []
        }
        return true
    }
    func reloadDraft() {
        pendingNote = nil
        guard let api = persistenceAPI else { return }
        restoring = true
        defer { restoring = false }
        let server = LocalStore.server(api.baseURL)
        // Assign only changed values: each assignment counts as a composer edit, which blocks
        // restoring a refused draft.
        let storedDraft = store.draft(server: server, id: draftKey) ?? ""
        let storedAttachments = (try? store.record(server: server, kind: "attachments", id: draftKey))
            .flatMap { try? JSONDecoder().decode([ConversationSend.Piece].self, from: $0.payload) } ?? []
        if draft != storedDraft { draft = storedDraft }
        if attachments != storedAttachments { attachments = storedAttachments }
    }

    var sending = false
    var sendError: String?
    @ObservationIgnored private let memoryDraftID = UUID().uuidString
    var filesDraft: LocalStore.FilesDraft {
        guard let api = persistenceAPI else { return .init(server: nil, id: memoryDraftID) }
        return .init(server: LocalStore.server(api.baseURL), id: draftKey)
    }
    var filesInPreparation: [LocalStore.FilePreparation] { store.filesInPreparation(for: filesDraft) }
    var failedAttachment: String? { attachments.compactMap { $0.preparationError ?? $0.savedFile?.preparationError }.first }
    var filesOff: String? { HomeNeed.attachmentUploads.reason(homeLevel: persistenceAPI?.homeCompatibility.level) }
    private var draftPreparationID: UUID?
    var preparingDraftPhotos: Bool { draftPreparationID != nil }
    var importsInFlight = 0
    var preparingPhoto: Bool { importsInFlight > 0 || !filesInPreparation.isEmpty || preparingDraftPhotos }
    private var preparedAttachments: [ConversationSend.Piece] = []
    var hasDraft: Bool { !draft.isEmpty || !attachments.isEmpty }
    @ObservationIgnored private var attachmentsUnsaved = false
    var attachments: [ConversationSend.Piece] = [] {
        didSet {
            editCount += 1
            attachmentsUnsaved = false
            guard !restoring, let api = persistenceAPI else { return }
            do {
                try store.put(server: LocalStore.server(api.baseURL), kind: "attachments", id: draftKey, data: JSONEncoder().encode(attachments))
            }
            catch {
                attachmentsUnsaved = true
                sendError = "Attachments could not be saved: \(error.localizedDescription)"
            }
        }
    }
    @discardableResult func attachPhoto(fileName: String, data: @escaping @Sendable () -> Data?) async -> Bool {
        await attachPhoto(fileName: fileName, type: .jpeg) {
            await Task.detached(priority: .userInitiated, operation: data).value
        }
    }

    /// Keep the draft busy while the picker or camera supplies the photo.
    /// A dropped or pasted photo that fails has no tile, so the box says why.
    @discardableResult func attachPhoto(fileName: String, type: UTType, tileOnFailure: Bool = true,
                                        load: @escaping @MainActor () async throws -> Data?) async -> Bool {
        await addFile(fileName, kind: .photo, tileOnFailure: tileOnFailure) { _ in
            guard let bytes = try await load() else { throw ConversationImagePreparation.Failure.unreadable }
            try Task.checkCancellation()
            return try await self.photo(bytes, type: type, fileName: fileName)
        } != nil
    }
    /// The source stays alive until its file is copied into the phone store.
    @discardableResult func attachVideo(fileName: String, load: @escaping @MainActor () async throws -> URL,
                                       release: @escaping @MainActor (URL) -> Void = { _ in }) async -> Bool {
        let store = self.store
        let added = await addFile(fileName, kind: .video) { identity in
            let source = try await load()
            defer { release(source) }
            try Task.checkCancellation()
            let video = try await VideoAttachments.importFile(source, fileName: fileName) { progress in
                Task { @MainActor in store.setPreparationProgress(progress, of: identity) }
            }
            return .init(piece: "attachment_upload",
                         mediaType: UTType(filenameExtension: (video.fileName as NSString).pathExtension)?.preferredMIMEType ?? "video/mp4",
                         fileName: video.fileName, savedFile: video)
        }
        return added?.savedFile.map { $0.preparationError == nil } ?? false
    }
    @discardableResult func attachFile(_ url: URL, type: UTType?,
        fileSize: @escaping @Sendable (URL) throws -> Int? = { try $0.resourceValues(forKeys: [.fileSizeKey]).fileSize },
        copy: @escaping @Sendable (URL, URL) throws -> Void = { try FileManager.default.copyItem(at: $0, to: $1) }) async -> Bool {
        let image = type?.conforms(to: .image) == true
        return await addFile(url.lastPathComponent, kind: image ? .photo : .file) { _ in
            if image { return try await ConversationImagePreparation.prepareFile(url, in: LocalStore.directory, imageWorkStarted: self.imageWorkStarted) }
            return try await Task.detached(priority: .userInitiated) {
                try FileAttachments.piece(url, type: type, in: LocalStore.directory, fileSize: fileSize, copy: copy)
            }.value
        } != nil
    }
    @discardableResult func attach(_ data: Data, type: UTType?, fileName: String) async -> Bool {
        guard type?.conforms(to: .image) == true else {
            return await addFile(fileName, kind: .file, tileOnFailure: false) { _ in
                try await Task.detached(priority: .userInitiated) {
                    try FileAttachments.piece(data, type: type, fileName: fileName, in: LocalStore.directory)
                }.value
            } != nil
        }
        return await attachPhoto(fileName: fileName, type: .image, tileOnFailure: false) { data }
    }
    /// `UTType.image` names no format, so the bytes name it.
    private func photo(_ data: Data, type: UTType, fileName: String) async throws -> ConversationSend.Piece {
        let original = try await Task.detached(priority: .userInitiated) {
            let format = type != .image ? type
                : CGImageSourceCreateWithData(data as CFData, nil).flatMap(CGImageSourceGetType).flatMap { UTType($0 as String) } ?? .png
            let name = (fileName as NSString).pathExtension.isEmpty ? fileName + "." + (format.preferredFilenameExtension ?? "png") : fileName
            let saved = try FileAttachments.save(data, fileName: name, in: FileAttachments.folder(in: LocalStore.directory))
            return ConversationSend.Piece(piece: "image", mediaType: format.preferredMIMEType ?? "image/jpeg", fileName: saved.fileName, savedFile: saved)
        }.value
        var kept: SavedFile?
        defer { if let saved = original.savedFile, saved != kept { try? FileManager.default.removeItem(at: saved.fileURL) } }
        guard let prepared = try await ConversationImagePreparation.prepare([original], in: LocalStore.directory, imageWorkStarted: imageWorkStarted).first else {
            throw ConversationImagePreparation.Failure.unreadable
        }
        kept = prepared.savedFile
        return prepared
    }
    /// The file goes to the draft that it was picked for, or to the draft that its note moved to.
    private func addFile(_ fileName: String, kind: LocalStore.FilePreparation.Kind, tileOnFailure: Bool = true,
                         prepare: @escaping @MainActor (UUID) async throws -> ConversationSend.Piece) async -> ConversationSend.Piece? {
        if let filesOff { sendError = filesOff; return nil }
        let identity = UUID()
        let store = self.store
        let (results, result) = AsyncThrowingStream<ConversationSend.Piece, Error>.makeStream()
        let work = Task {
            do {
                await store.waitForVideoStartupSweep()
                result.yield(try await prepare(identity))
                result.finish()
            } catch { result.finish(throwing: error) }
        }
        // Remove ends the wait at once, even if the load itself does not stop.
        store.beginPreparation(fileName, kind: kind, for: filesDraft, identity: identity) { work.cancel(); result.finish() }
        defer { store.endPreparation(identity) }
        do {
            var ready: ConversationSend.Piece?
            for try await piece in results { ready = piece }
            guard let ready, store.isInPreparation(identity) else { return nil }
            try await finish(ready, preparation: identity)
            return store.isInPreparation(identity) ? ready : nil
        } catch {
            guard let draft = store.draftOfPreparation(identity) else { return nil }
            if !tileOnFailure, draft == filesDraft { sendError = error.localizedDescription; return nil }
            do {
                try await finish(.init(piece: "file", fileName: fileName, preparationError: error.localizedDescription), preparation: identity)
            } catch { sendError = "Attachment could not be saved: \(error.localizedDescription)" }
            return nil
        }
    }
    private struct DraftFiles: Equatable {
        let page: [ConversationSend.Piece]?
        let saved: Data?
        /// A list from an older build holds the bytes of each file, so it is read off the main actor.
        func pieces() async throws -> [ConversationSend.Piece] {
            if let page { return page }
            guard let saved else { return [] }
            return try await Task.detached(priority: .userInitiated) { try JSONDecoder().decode([ConversationSend.Piece].self, from: saved) }.value
        }
    }
    private func files(of draft: LocalStore.FilesDraft) throws -> DraftFiles {
        guard let server = draft.server else { return DraftFiles(page: attachments, saved: nil) }
        if let unsaved = store.unsavedFiles(of: draft) { return DraftFiles(page: unsaved, saved: nil) }
        return DraftFiles(page: nil, saved: try store.record(server: server, kind: "attachments", id: draft.id)?.payload)
    }
    private func finish(_ piece: ConversationSend.Piece, preparation identity: UUID) async throws {
        while let draft = store.draftOfPreparation(identity) {
            let list = try files(of: draft)
            var next = try await list.pieces() + [piece]
            if piece.piece == "image" {
                next = try await ConversationImagePreparation.prepare(next,
                    alreadyPrepared: preparedAttachments + [piece], in: LocalStore.directory, imageWorkStarted: imageWorkStarted)
            }
            // Another file can arrive, or leave, during this work, and so can this one.
            guard store.draftOfPreparation(identity) == draft, try files(of: draft) == list else { continue }
            if piece.piece == "image", draft == filesDraft { preparedAttachments = next }
            guard let server = draft.server else { attachments = next; return }
            do { try store.saveFinishedFile(next, server: server, id: draft.id) }
            catch {
                guard draft == filesDraft else { throw error }
                // The page keeps the file, and its own save says why it is not kept on the phone.
                attachments = next
            }
            return
        }
    }
    var unsavedFiles: [ConversationSend.Piece]? { attachmentsUnsaved ? attachments : nil }
    func removeInPreparation(_ identity: UUID) { store.removePreparation(identity) }
    func showFiles(_ files: [ConversationSend.Piece]) {
        restoring = true
        attachments = files
        restoring = false
    }
    static let changedBeforeSend = "The text or files changed before the send. Try again."
    func preparedContent(updateDraft: Bool = true) async throws -> [ConversationSend.Piece] {
        if let failedAttachment { throw NSError(domain: "AttachmentPreparation", code: 1, userInfo: [NSLocalizedDescriptionKey: failedAttachment]) }
        guard !preparingPhoto else { throw CancellationError() }
        let revision = editCount
        let generation = self.generation
        let captured = attachments
        let identity = UUID()
        draftPreparationID = identity
        defer { if draftPreparationID == identity { draftPreparationID = nil } }
        func checkUnchanged() throws {
            guard generation == self.generation else { throw CancellationError() }
            guard revision == editCount else { throw APIError(status: 0, message: Self.changedBeforeSend) }
        }
        let prepared: [ConversationSend.Piece]
        do {
            if !captured.isEmpty { await store.waitForVideoStartupSweep() }
            prepared = try await ConversationImagePreparation.prepare(captured,
                alreadyPrepared: preparedAttachments, in: LocalStore.directory, imageWorkStarted: imageWorkStarted)
        } catch {
            try checkUnchanged()
            throw error
        }
        try checkUnchanged()
        // The User can pick a file after the tap on Send.
        guard importsInFlight == 0, filesInPreparation.isEmpty else { throw CancellationError() }
        if updateDraft {
            if prepared != attachments { attachments = prepared }
            preparedAttachments = prepared
        }
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        return (text.isEmpty ? [] : [.init(text: text)]) + prepared
    }
}
