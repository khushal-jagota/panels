import Foundation
import SwiftData
import Observation
import os
import XCTest
import UserNotifications
@testable import RegularStaff

@MainActor final class OfflineTests: XCTestCase {
    func testCachedVioletAvatarAndSharePortraitUsePurple() throws {
        let data = Data("""
        {"avatar":{"character":"wizard","eyes":"joy"},"colour":"colour-7",
         "avatar_default":{"character":"diver","eyes":"round"},"colour_default":"colour-7"}
        """.utf8)
        let entry = try APIClient.decoder().decode(AvatarEntry.self, from: data)
        let portrait = try JSONDecoder().decode(AvatarLook.self, from: data)
        XCTAssertEqual(entry.colour, "colour-13")
        XCTAssertEqual(entry.colourDefault, "colour-13")
        XCTAssertEqual(entry.avatarDefault, Avatar(character: "diver", eyes: "round"))
        XCTAssertEqual(portrait, AvatarLook(avatar: Avatar(character: "wizard", eyes: "joy"), colour: "colour-13"))
        XCTAssertEqual(entry.look, portrait)
    }

    func testCacheEvictionCannotEvictDraftOrOutboxAndServerPartitionsSurviveReopen() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("test.store")
        let store = LocalStore(url: url)
        try store.put(server: "a", kind: "draft", id: "text", data: Data("Keep my words".utf8))
        try store.outgoing.enqueue(pending("send"), server: "a")
        for index in 0..<100 { try await store.cacheResponse(server: "a", id: String(index), data: Data([1])) }
        let reopened = LocalStore(url: url)
        XCTAssertEqual(reopened.draft(server: "a", id: "text"), "Keep my words")
        XCTAssertNil(reopened.draft(server: "b", id: "text"))
        XCTAssertEqual(try reopened.records(server: "a", kind: "cache").count, LocalStore.cacheLimit)
        try await reopened.cacheResponse(server: "a", id: "after launch", data: Data([1]))
        XCTAssertEqual(try reopened.records(server: "a", kind: "cache").count, LocalStore.cacheLimit, "Pages from before the launch count too")
        XCTAssertEqual(try reopened.outgoing.work(server: "a", id: "send")?.message?.senderMessageId, "send")
        XCTAssertNil(try reopened.outgoing.work(server: "b", id: "send"))
    }
    func testLaunchVideoSweepPreservesAllFilesUntilDraftAndOutgoingOwnershipIsReadable() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let videos = directory.appendingPathComponent("videos")
        try FileManager.default.createDirectory(at: videos, withIntermediateDirectories: true)
        let store = LocalStore(url: directory.appendingPathComponent("phone.store"))
        func piece(_ name: String) -> ConversationSend.Piece {
            .init(piece: name.hasSuffix(".jpg") ? "image" : name.hasSuffix(".pdf") ? "file" : "attachment_upload",
                savedFile: SavedFile(id: name, fileName: name, filePath: "videos/" + name, byteCount: 1))
        }
        for name in ["draft.mov", "draft.jpg", "outbox.mov", "outbox.pdf", "orphan.mov"] {
            try Data([1]).write(to: videos.appendingPathComponent(name))
        }
        try store.put(server: "a", kind: "attachments", id: "note", data: JSONEncoder().encode([piece("draft.mov"), piece("draft.jpg")]))
        let work = PendingWork(id: "video", created: .now, kind: .message, owner: .ticket("ticket"),
            message: ConversationSend(conversationId: nil, content: [piece("outbox.mov"), piece("outbox.pdf")], senderMessageId: "video", sentAtUnixMilliseconds: 1))
        try store.outgoing.enqueue(work, server: "b")
        let allFiles: Set<String> = ["draft.mov", "draft.jpg", "outbox.mov", "outbox.pdf", "orphan.mov"]
        try store.put(server: "a", kind: "attachments", id: "malformed", data: Data("broken".utf8))
        try await store.sweepUnownedVideoFiles(in: directory)
        XCTAssertEqual(Set(try FileManager.default.contentsOfDirectory(atPath: videos.path)), allFiles,
                       "An unreadable draft may own any file, so cleanup must preserve all files")

        let storeURL = directory.appendingPathComponent("phone.store")
        let originalPayload = try replaceOutgoingPayload(Data("broken".utf8), storeURL: storeURL, server: "b", id: "video")
        try store.put(server: "a", kind: "attachments", id: "malformed", data: Data("[]".utf8))
        try await store.sweepUnownedVideoFiles(in: directory)
        XCTAssertEqual(Set(try FileManager.default.contentsOfDirectory(atPath: videos.path)), allFiles,
                       "An unreadable outgoing row must also defer the entire sweep")

        try replaceOutgoingPayload(originalPayload, storeURL: storeURL, server: "b", id: "video")
        try await store.sweepUnownedVideoFiles(in: directory)
        let owned: Set<String> = ["draft.mov", "draft.jpg", "outbox.mov", "outbox.pdf"]
        XCTAssertEqual(Set(try FileManager.default.contentsOfDirectory(atPath: videos.path)), owned)

        // Risk: a phone that is low on space loses a file that a page still shows, or keeps a
        // sent file that no page needs.
        try store.outgoing.settle(server: "b", id: "video", state: .sent)
        try await store.sweepUnownedVideoFiles(in: directory, phoneIsLowOnSpace: true)
        XCTAssertEqual(Set(try FileManager.default.contentsOfDirectory(atPath: videos.path)), owned,
                       "The chat still shows the sent message from this phone")
        try store.put(server: "b", kind: OutgoingStore.settledMessagesKind, id: "conversation", data: JSONEncoder().encode(["video": 1.0]))
        try await store.sweepUnownedVideoFiles(in: directory)
        XCTAssertEqual(Set(try FileManager.default.contentsOfDirectory(atPath: videos.path)), owned, "With space, sent files keep their day")
        try await store.sweepUnownedVideoFiles(in: directory, phoneIsLowOnSpace: true)
        XCTAssertEqual(Set(try FileManager.default.contentsOfDirectory(atPath: videos.path)), ["draft.mov", "draft.jpg"])
    }

    func testBackgroundCacheRefreshesIdenticalPayloadAndReadsLatestAcrossContexts() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("test.store")
        let store = LocalStore(url: url)
        store.saveDraft("Keep", server: "a", id: "draft")
        let revision = store.workRevision
        try await store.cacheResponse(server: "a", id: "same", data: Data([1]), updated: Date(timeIntervalSince1970: 1))
        XCTAssertEqual(try store.record(server: "a", kind: "cache", id: "same")?.payload, Data([1]))
        store.saveError = "Couldn’t save on this phone: temporary failure"
        try await store.cacheResponse(server: "a", id: "same", data: Data([1]), updated: Date(timeIntervalSince1970: 3))
        XCTAssertEqual(store.saveError, "Couldn’t save on this phone: temporary failure")
        XCTAssertEqual(try store.record(server: "a", kind: "cache", id: "same")?.updated, Date(timeIntervalSince1970: 1), "The same page is not written again only for its date")
        let later = 1 + ResponseCacheWriter.unchangedPageDateInterval
        try await store.cacheResponse(server: "a", id: "same", data: Data([1]), updated: Date(timeIntervalSince1970: later))
        XCTAssertEqual(try store.record(server: "a", kind: "cache", id: "same")?.updated, Date(timeIntervalSince1970: later))
        try await store.cacheResponse(server: "a", id: "same", data: Data([2]), updated: Date(timeIntervalSince1970: later + 1))
        XCTAssertEqual(try store.record(server: "a", kind: "cache", id: "same")?.payload, Data([2]))
        XCTAssertNil(try store.record(server: "b", kind: "cache", id: "same"))
        XCTAssertEqual(store.workRevision, revision)
        let reopened = LocalStore(url: url)
        XCTAssertEqual(try reopened.record(server: "a", kind: "cache", id: "same")?.payload, Data([2]))
        XCTAssertEqual(reopened.draft(server: "a", id: "draft"), "Keep")
    }
    func testFailedBackgroundCacheKeepsLiveResourceDraftAndDurableError() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = LocalStore(url: directory.appendingPathComponent("phone.store"), cacheWrite: { throw CocoaError(.fileWriteUnknown) })
        let api = APIClient(baseURL: URL(string: "https://cache-failure.invalid")!)
        let server = LocalStore.server(api.baseURL)
        store.saveDraft("Unfinished words", server: server, id: "composer")
        store.saveError = "An earlier durable save failed."
        let transport = ResourceTransport(versions: { _, keys in
            ResourceVersions(epoch: "epoch", resources: keys.map { .init(key: $0, revision: "1") })
        }, read: { _, _, _ in ResourceRead(data: Data("\"Live content\"".utf8), epoch: "epoch", revision: "1") })
        let owner = ResourceOwner(api: api, transport: transport, cacheStore: store)
        let handle = owner.handle(ResourceRegistration<String>(key: "/api/example"))
        handle.acquire(); defer { handle.release(); owner.stop() }
        await handle.refresh()
        XCTAssertEqual(handle.value, "Live content")
        await store.flushCache()
        for _ in 0..<100 where store.cacheErrors[server] == nil { await Task.yield() }
        XCTAssertNotNil(store.cacheErrors[server])
        XCTAssertNil(handle.error, "A cache failure is not a failed authoritative read")
        XCTAssertEqual(handle.value, "Live content")
        XCTAssertEqual(store.draft(server: server, id: "composer"), "Unfinished words")
        XCTAssertEqual(store.saveError, "An earlier durable save failed.")
    }

    /// Risk: the next key press in another chat removes the warning, and words that are only in
    /// memory look saved.
    func testAFailedSaveWarnsUntilItWorksOrItsRecordLeaves() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("phone.store")
        var refuses = false
        let store = LocalStore(url: url, beforeSave: { if refuses { throw CocoaError(.fileWriteUnknown) } })
        func failDraft(_ id: String) {
            refuses = true; defer { refuses = false }
            store.saveDraft("Words", server: "a", id: id)
        }
        failDraft("one")
        XCTAssertNotNil(store.saveError)
        store.saveDraft("Other words", server: "a", id: "other")
        XCTAssertEqual(store.draft(server: "a", id: "other"), "Other words")
        XCTAssertNotNil(store.saveError, "Another draft does not save the first one")
        try store.outgoing.enqueue(pending("sent", conversation: "c"), server: "a")
        XCTAssertNotNil(store.saveError, "A message with other words does not save it either")
        XCTAssertNil(LocalStore(url: url).saveError, "A restart brings back no old warning")
        store.saveDraft("Words", server: "a", id: "one")
        XCTAssertNil(store.saveError)

        failDraft("one")
        XCTAssertNotNil(store.saveError)
        try store.remove(server: "a", kind: "draft", id: "one")
        XCTAssertNil(store.saveError, "Nothing is left to save")
    }

    /// Risk: Send or a decision saves the words in the outbox, and the warning stays with nothing left to save.
    func testAnOutboxSaveThatTakesTheWordsEndsTheirWarning() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        var refuses = false
        let store = LocalStore(url: directory.appendingPathComponent("phone.store"),
                               beforeSave: { if refuses { throw CocoaError(.fileWriteUnknown) } })
        func fail(_ id: String) {
            refuses = true; defer { refuses = false }
            store.saveDraft("Words", server: "a", id: id)
            try? store.put(server: "a", kind: "attachments", id: id, data: Data("[]".utf8))
            XCTAssertNotNil(store.saveError)
        }
        fail("chat")
        try store.outgoing.enqueue(pending("sent", conversation: "c"), server: "a",
                                   capturedDraft: store.outgoing.captureDraft(server: "a", id: "chat"))
        XCTAssertNil(store.saveError)

        fail("note")
        let approval = PendingWork(id: "approval", created: .now, kind: .approval, ticketID: "ticket", draftID: "note")
        try await store.writeOutgoing(server: "a") { try $0.enqueue(approval, server: "a") }
        XCTAssertNil(store.saveError)
    }

    func testRestoredResourceEnvelopeIsStaleAndFailedLookupCannotReturnOldContent() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = LocalStore(url: directory.appendingPathComponent("phone.store"))
        let api = APIClient(baseURL: URL(string: "https://restored-resource.invalid")!)
        let key = "/api/example"
        let transport = ResourceTransport(versions: { _, keys in
            ResourceVersions(epoch: "epoch", resources: keys.map { .init(key: $0, revision: "1") })
        }, read: { _, _, _ in ResourceRead(data: Data("\"Live content\"".utf8), epoch: "epoch", revision: "1") })
        let first = ResourceOwner(api: api, transport: transport, cacheStore: store)
        let original = first.handle(ResourceRegistration<String>(key: key))
        await original.refresh(); await store.flushCache(); first.stop()
        let failing = ResourceTransport(versions: { _, _ in throw URLError(.timedOut) },
                                        read: { _, _, _ in throw URLError(.timedOut) })
        let restored = ResourceOwner(api: api, transport: failing, cacheStore: store)
        let handle = restored.handle(ResourceRegistration<String>(key: key))
        XCTAssertNil(handle.value, "Acquiring a cold handle does not fetch or decode saved data on main")
        handle.acquire(); handle.release()
        await handle.entry.restoring?.value
        XCTAssertEqual(handle.value, "Live content", "A quick departure cannot strand async cache restoration")
        XCTAssertNil(handle.entry.restoring)
        XCTAssertTrue(handle.isStale)
        do {
            let _: String = try await restored.read(ResourceRegistration<String>(key: key))
            XCTFail("A failed fresh lookup cannot return saved content as current")
        } catch { XCTAssertNotNil(handle.failure); XCTAssertNil(ServerReadFailure.note(error), "The failed lookup stays a connection failure") }
        XCTAssertEqual(handle.value, "Live content", "Saved display remains useful after the failed read")
        restored.stop()
    }

    /// Risk: after a restart with no network, a Ticket or a Manager page says nothing about the files
    /// that this phone can open (old fix 2e90ce41ff).
    func testFileListsOpenOfflineAfterARestart() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = LocalStore(url: directory.appendingPathComponent("phone.store"))
        let api = APIClient(baseURL: URL(string: "https://file-lists.invalid")!)
        func page(_ path: String, _ folder: String) -> Data {
            Data(#"{"revision":"1","directory":"\#(folder)","offset":0,"total":1,"entries":[{"key":"k","path":"\#(path)","label":"\#(path)","kind":"1","href":null,"directory":null,"child_count":0}]}"#.utf8)
        }
        let answers = ["/api/artifact-catalog/ticket/t?directory=&offset=0": page("ticket.md", ""),
                       "/api/artifact-catalog/ticket/t?directory=my%20files&offset=0": page("folder.md", "my files"),
                       "/api/artifact-catalog/manager/m?directory=&offset=0": page("manager.md", "")]
        let lists = [ArtifactResources.page(.init(kind: .ticket, id: "t")), ArtifactResources.page(.init(kind: .ticket, id: "t"), directory: "my files"),
                     ArtifactResources.page(.init(kind: .manager, id: "m"))]
        let first = ResourceOwner(api: api, transport: ResourceTransport(versions: { _, _ in throw URLError(.badURL) }, read: { _, key, versioned in
            guard !versioned, let data = answers[key] else { throw URLError(.badURL) }
            return ResourceRead(data: data)
        }), cacheStore: store)
        for list in lists { _ = try await first.read(list) }
        await store.flushCache(); first.stop()

        let offline = ResourceOwner(api: api, transport: ResourceTransport(versions: { _, _ in throw URLError(.notConnectedToInternet) },
            read: { _, _, _ in throw URLError(.notConnectedToInternet) }), cacheStore: store)
        defer { offline.stop() }
        var shown: [String] = []
        for list in lists { shown += await offline.held(list)?.entries.map(\.path) ?? [] }
        XCTAssertEqual(shown, ["ticket.md", "folder.md", "manager.md"])
        let page = offline.handle(lists[0])
        await page.refresh()
        XCTAssertNil(page.error, "The connection banner explains the loss")
        XCTAssertEqual(page.value?.total, 1, "The list stays after the read that failed")
        let unread = await offline.held(ArtifactResources.page(.init(kind: .ticket, id: "other")))
        XCTAssertNil(unread)
    }

    func testReplaceableCacheQueueBoundsPendingBytesAndCoalescesExactServerKeys() {
        let pending = ResponseCacheWriter.Pending(entryLimit: 2, byteLimit: 4)
        func write(_ server: String, _ id: String, _ bytes: [UInt8]) -> ResponseCacheWriter.Write {
            .init(server: server, id: id, data: Data(bytes), updated: .now)
        }
        XCTAssertTrue(pending.append(write("a", "same", [1, 1])))
        XCTAssertFalse(pending.append(write("a", "same", [2])))
        XCTAssertEqual(pending.count, 1)
        XCTAssertEqual(pending.byteCount, 1)
        XCTAssertFalse(pending.append(write("b", "same", [3, 3])))
        XCTAssertEqual(pending.count, 2)
        XCTAssertFalse(pending.append(write("a", "new", [4, 4, 4])))
        XCTAssertEqual(pending.count, 1)
        XCTAssertEqual(pending.byteCount, 3)
        XCTAssertEqual(pending.next()?.id, "new")
        XCTAssertNil(pending.next())
        XCTAssertTrue(pending.append(write("a", "after-idle", [5])))
    }

    func testBackgroundCacheEvictsByRefreshedAgeAndBytesWithoutTouchingWork() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = LocalStore(url: directory.appendingPathComponent("test.store"))
        store.saveDraft("Keep", server: "a", id: "draft")
        for index in 0..<LocalStore.cacheLimit {
            try await store.cacheResponse(server: "a", id: String(index), data: Data([1]), updated: Date(timeIntervalSince1970: Double(index)))
        }
        try await store.cacheResponse(server: "a", id: "0", data: Data([1]), updated: Date(timeIntervalSince1970: 100))
        try await store.cacheResponse(server: "b", id: "new", data: Data([1]), updated: Date(timeIntervalSince1970: 101))
        XCTAssertNotNil(try store.record(server: "a", kind: "cache", id: "0"))
        XCTAssertNil(try store.record(server: "a", kind: "cache", id: "1"))
        try await store.cacheResponse(server: "b", id: "large", data: Data(repeating: 2, count: LocalStore.cacheByteLimit), updated: Date(timeIntervalSince1970: 102))
        XCTAssertNil(try store.record(server: "a", kind: "cache", id: "0"))
        XCTAssertNil(try store.record(server: "b", kind: "cache", id: "new"))
        try await store.cacheResponse(server: "b", id: "too-large", data: Data(count: LocalStore.cacheByteLimit + 1))
        XCTAssertNil(try store.record(server: "b", kind: "cache", id: "too-large"))
        XCTAssertEqual(store.draft(server: "a", id: "draft"), "Keep")
    }
    /// Only HTTP 410 with `device_removed`, answered by the home itself, counts as Remove; after
    /// a redirect another server answered, as for the browser and the Mac app. The test injects
    /// the announcement, so it never erases a simulator app that hosts it.
    func testOnlyTheHomesRemovedAnswerStopsRequestsAndTellsTheApp() async throws {
        let heard = OSAllocatedUnfairLock(initialState: [URL]())
        let real = DeviceRemoval.announce
        DeviceRemoval.announce = { home in heard.withLock { $0.append(home) } }
        defer { DeviceRemoval.announce = real; DeviceRemoval.startAgain() }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeviceRefusalStub.self]
        let home = APIClient(baseURL: URL(string: "https://removed-\(UUID().uuidString.lowercased()).invalid")!, session: URLSession(configuration: config))

        DeviceRefusalStub.redirected.withLock { $0 = false }
        DeviceRefusalStub.code.withLock { $0 = "gone" }
        let other = try await home.data(for: home.request(home.url("/api/managers")))
        XCTAssertThrowsError(try APIClient.validate(other.1, data: other.0)) { XCTAssertEqual(($0 as? APIError)?.status, 410) }
        XCTAssertTrue(heard.withLock { $0 }.isEmpty, "Another 410 is not a removal")
        XCTAssertFalse(DeviceRemoval.isRemoved(from: home.baseURL))

        DeviceRefusalStub.code.withLock { $0 = DeviceRemoval.code }
        DeviceRefusalStub.redirected.withLock { $0 = true }
        let redirected = try await home.data(for: home.request(home.url("/api/managers")))
        XCTAssertNotEqual(redirected.1.url?.host, home.baseURL.host, "The stub answers from a redirected address")
        XCTAssertTrue(heard.withLock { $0 }.isEmpty, "A refusal after a redirect is not the home's")
        XCTAssertFalse(DeviceRemoval.isRemoved(from: home.baseURL))

        DeviceRefusalStub.redirected.withLock { $0 = false }
        // The home can remove this iPhone and then accept it again under a new ID. Requests from
        // before that still carry the old ID, and their late answers must never erase.
        let before = try home.request(home.url("/api/managers"))
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data([1]).write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        try NativeClientIdentity.adopt(UUID().uuidString)
        _ = try await home.data(for: before)
        _ = try await home.upload(for: before, fromFile: file)
        try NativeClientIdentity.forget()
        _ = try await home.data(for: before)
        XCTAssertNil(NativeClientIdentity.current())
        XCTAssertTrue(heard.withLock { $0 }.isEmpty, "A refusal of an ID that this iPhone no longer has is not a removal")
        XCTAssertFalse(DeviceRemoval.isRemoved(from: home.baseURL))

        let removed = try await home.data(for: home.request(home.url("/api/managers")))
        XCTAssertThrowsError(try APIClient.validate(removed.1, data: removed.0)) { XCTAssertEqual(($0 as? APIError)?.status, 410) }
        XCTAssertEqual(heard.withLock { $0 }, [home.baseURL])
        // After removal nothing more leaves for that home: a later request would carry a new id
        // and add the phone again. It tells the app again, in case no screen heard the first
        // refusal.
        XCTAssertThrowsError(try home.request(home.url("/api/devices"))) { XCTAssertEqual(($0 as? APIError)?.status, 410) }
        XCTAssertEqual(heard.withLock { $0 }.count, 2)
        // The erase forgets the ID, and still nothing leaves, also when a caller made a new ID meanwhile.
        try NativeClientIdentity.forget()
        XCTAssertThrowsError(try home.request(home.url("/api/devices")))
        _ = try NativeClientIdentity.deviceID()
        XCTAssertThrowsError(try home.request(home.url("/api/devices")))

        XCTAssertTrue(DeviceRemoval.concernsSavedHome(home.baseURL, saved: home.baseURL))
        XCTAssertFalse(DeviceRemoval.concernsSavedHome(home.baseURL, saved: URL(string: "https://other.invalid")!))
        XCTAssertFalse(DeviceRemoval.concernsSavedHome(home.baseURL, saved: nil))
        DeviceRemoval.startAgain()
        XCTAssertNoThrow(try home.request(home.url("/api/devices")))

        // The live socket's removal close counts only when its handshake was answered by the home.
        let saved = URL(string: "https://fern-home.example.ts.net")!
        XCTAssertTrue(DeviceRemoval.answered(by: saved, response: URL(string: "wss://fern-home.example.ts.net/api/live")))
        XCTAssertFalse(DeviceRemoval.answered(by: saved, response: URL(string: "wss://elsewhere.example.ts.net/api/live")))
        XCTAssertFalse(DeviceRemoval.answered(by: saved, response: URL(string: "wss://fern-home.example.ts.net:8443/api/live")))
        XCTAssertFalse(DeviceRemoval.answered(by: saved, response: nil))
    }

    /// One phone keeps one id. Only the app creates it, and a keychain that cannot be read fails
    /// the request and never makes a new id.
    func testDeviceIDMovesToTheKeychainOnceAndAFailedReadMakesNoNewID() throws {
        struct Locked: Error {}
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "device-id-\(UUID().uuidString)"))
        let key = NativeClientIdentity.legacyKey
        let keychain = NativeClientIdentity.Keychain.memory()

        defaults.set("app-earlier-id", forKey: key)
        XCTAssertEqual(try NativeClientIdentity.resolve(keychain: keychain, defaults: defaults, inExtension: false), "app-earlier-id")
        XCTAssertEqual(try keychain.read(), Data("app-earlier-id".utf8))
        XCTAssertNil(defaults.string(forKey: key))
        XCTAssertEqual(try NativeClientIdentity.resolve(keychain: keychain, defaults: defaults, inExtension: false), "app-earlier-id")

        let extensionDefaults = try XCTUnwrap(UserDefaults(suiteName: "device-id-extension-\(UUID().uuidString)"))
        extensionDefaults.set("extension-earlier-id", forKey: key)
        XCTAssertEqual(try NativeClientIdentity.resolve(keychain: keychain, defaults: extensionDefaults, inExtension: true), "app-earlier-id")
        XCTAssertNil(extensionDefaults.string(forKey: key))
        // Before the app has run, the extension uses its own earlier id and never writes the shared one.
        let empty = NativeClientIdentity.Keychain.memory()
        extensionDefaults.set("extension-earlier-id", forKey: key)
        XCTAssertEqual(try NativeClientIdentity.resolve(keychain: empty, defaults: extensionDefaults, inExtension: true), "extension-earlier-id")
        XCTAssertNil(try empty.read())
        extensionDefaults.removeObject(forKey: key)
        XCTAssertThrowsError(try NativeClientIdentity.resolve(keychain: empty, defaults: extensionDefaults, inExtension: true))

        // Before the first unlock the read fails. That fails the request and makes no id.
        let wrote = OSAllocatedUnfairLock(initialState: false)
        let locked = NativeClientIdentity.Keychain(read: { throw Locked() }, store: { _ in wrote.withLock { $0 = true } }, remove: {})
        XCTAssertThrowsError(try NativeClientIdentity.resolve(keychain: locked, defaults: defaults, inExtension: false))
        XCTAssertFalse(wrote.withLock { $0 })
    }

    /// A kill at any point of the erase leaves an app that cannot reach the home, and the next
    /// launch runs the whole erase again until every step succeeded.
    func testEraseForgetsTheHomeFirstAndAnInterruptedEraseRunsAgainSafely() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let marker = directory.appendingPathComponent("RegularStaffDeviceRemoved")
        let order = OSAllocatedUnfairLock(initialState: [String]())
        let failing = OSAllocatedUnfairLock(initialState: true)
        struct Failed: Error {}
        let plan = DeviceErasePlan(marker: marker, steps: [
            .init(name: "address and id") {
                XCTAssertTrue(FileManager.default.fileExists(atPath: marker.path), "The marker is saved before anything is forgotten")
                order.withLock { $0.append("address and id") }
            },
            .init(name: "saved copy") {
                order.withLock { $0.append("saved copy") }
                if failing.withLock({ $0 }) { throw Failed() }
            },
            .init(name: "settings") { order.withLock { $0.append("settings") } },
        ])
        let erased = await plan.run()
        XCTAssertFalse(erased)
        XCTAssertTrue(plan.pending, "A failed step keeps the marker for the next launch")
        XCTAssertEqual(order.withLock { $0 }, ["address and id", "saved copy", "settings"])
        failing.withLock { $0 = false }
        let rerun = await plan.run()
        XCTAssertTrue(rerun)
        XCTAssertFalse(plan.pending)
        let again = await plan.run()
        XCTAssertTrue(again, "A second full run is safe")
        XCTAssertEqual(order.withLock { $0 }.count, 9)

        let store = LocalStore(url: directory.appendingPathComponent("test.store"))
        store.saveDraft("Fictional unsent words", server: "a", id: "text")
        try store.outgoing.enqueue(pending("unsent"), server: "a")
        try await store.cacheResponse(server: "a", id: "read", data: Data([1]))
        let video = directory.appendingPathComponent("videos/clip.mov")
        try FileManager.default.createDirectory(at: video.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data([1]).write(to: video)
        XCTAssertTrue(store.isOpen)
        try store.eraseAll()
        try store.eraseAll()
        XCTAssertNil(store.draft(server: "a", id: "text"))
        XCTAssertNil(try store.outgoing.work(server: "a", id: "unsent"))
        XCTAssertTrue(try store.records(kind: "cache").isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: video.path))
        store.saveDraft("A new start", server: "b", id: "text")
        XCTAssertEqual(LocalStore(url: directory.appendingPathComponent("test.store")).draft(server: "b", id: "text"), "A new start")
    }
    /// Risk: after Remove and Start again in one run, the same home is still treated as
    /// removed or the old first connection stays "connecting", so the phone erases itself
    /// again or never opens the home. Only the saved home's refusal erases.
    func testStartAgainAfterAnEraseOpensTheSameHomeWithoutAnotherErase() async throws {
        let suite = "app-entry-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { UserDefaults().removePersistentDomain(forName: suite) }
        let real = DeviceRemoval.announce
        DeviceRemoval.announce = { _ in }
        defer { DeviceRemoval.announce = real; DeviceRemoval.startAgain() }
        let home = URL(string: "https://fern-home.example.ts.net")!
        var saved: URL?
        var erases = 0
        var keepsWrites = [Bool]()
        let entry = AppEntry(home: nil, erasePending: false, effects: .init(
            saved: { saved }, save: { saved = $0 },
            erase: { erases += 1; return true },
            keepsWrites: { keepsWrites.append($0) },
            firstConnection: { FirstConnection(resume: $0, check: { _ in .ready(newDeviceID: nil) }, retryInterval: .milliseconds(10), defaults: defaults) }))

        let first = entry.firstConnection
        try await connect(entry, to: home)
        XCTAssertEqual(entry.home, home)
        XCTAssertEqual(saved, home)

        XCTAssertFalse(entry.refused(by: URL(string: "https://other-home.example.ts.net")!), "Another home's refusal never erases")
        // The home accepts this iPhone under a new ID before the app hears the refusal of the old one.
        DeviceRemoval.refused(by: home, deviceID: try NativeClientIdentity.deviceID())
        try NativeClientIdentity.adopt(UUID().uuidString)
        XCTAssertFalse(entry.refused(by: home))
        DeviceRemoval.refused(by: home, deviceID: try NativeClientIdentity.deviceID())
        XCTAssertTrue(entry.refused(by: home))
        XCTAssertNil(entry.home)
        XCTAssertEqual(keepsWrites.first, false, "New saves stop before the open screens leave")
        XCTAssertFalse(entry.acceptsLinks, "The removed screen takes no connect link")
        try await waitUntil { entry.removal == .erased }
        XCTAssertFalse(entry.refused(by: home), "A later refusal does not start a second erase")

        entry.startAgain()
        XCTAssertNil(entry.removal)
        XCTAssertTrue(entry.acceptsLinks)
        XCTAssertEqual(keepsWrites.last, true)
        XCTAssertFalse(entry.firstConnection === first, "Start again begins a new first connection")
        XCTAssertEqual(entry.firstConnection.phase, .scanning)

        try await connect(entry, to: home)
        XCTAssertEqual(entry.home, home, "The same home opens again")
        XCTAssertFalse(DeviceRemoval.isRemoved(from: home), "Requests to the home leave again")
        XCTAssertEqual(erases, 1)

        // A kill during the erase: the next launch finishes it and does not resume a home it was trying.
        defaults.set(home.absoluteString, forKey: FirstConnection.pendingKey)
        let relaunch = AppEntry(home: home, erasePending: true, effects: .init(
            saved: { nil }, save: { _ in XCTFail("No home is saved while the erase is pending") },
            erase: { true }, keepsWrites: { _ in },
            firstConnection: { FirstConnection(resume: $0, check: { _ in .ready(newDeviceID: nil) }, defaults: defaults) }))
        XCTAssertNil(relaunch.home)
        XCTAssertEqual(relaunch.removal, .erasing)
        XCTAssertEqual(relaunch.firstConnection.phase, .scanning)
        XCTAssertNil(defaults.string(forKey: FirstConnection.pendingKey))
    }

    private func connect(_ entry: AppEntry, to home: URL) async throws {
        entry.firstConnection.connect(to: home)
        try await waitUntil { entry.firstConnection.connectedHome == home }
        entry.connected(home)
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while !condition() {
            guard ContinuousClock.now < deadline else { return XCTFail("Timed out") }
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    /// Risk: the screen says "It erased what it kept" while the old id or a recording stays,
    /// because a failed delete or an unsaved marker was ignored.
    func testEveryFailedEraseStepIsReported() async throws {
        struct Refused: Error {}
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)

        let blocked = directory.appendingPathComponent("blocked")
        try Data().write(to: blocked)
        let ran = OSAllocatedUnfairLock(initialState: 0)
        let plan = DeviceErasePlan(marker: blocked.appendingPathComponent("RegularStaffDeviceRemoved"), steps: [
            .init(name: "address and id") { ran.withLock { $0 += 1 } },
        ])
        let erased = await plan.run()
        XCTAssertFalse(erased, "An unsaved marker is a failed erase")
        XCTAssertEqual(ran.withLock { $0 }, 1)

        let defaults = try XCTUnwrap(UserDefaults(suiteName: "device-forget-\(UUID().uuidString)"))
        let stuck = NativeClientIdentity.Keychain(read: { Data("kept".utf8) }, store: { _ in }, remove: { throw Refused() })
        XCTAssertThrowsError(try NativeClientIdentity.forget(keychain: stuck, defaults: defaults))

        let store = LocalStore(url: directory.appendingPathComponent("test.store"))
        let recordings = directory.appendingPathComponent("recordings")
        try FileManager.default.createDirectory(at: recordings, withIntermediateDirectories: true)
        try Data([1]).write(to: recordings.appendingPathComponent("voice.m4a"))
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: recordings.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: recordings.path) }
        XCTAssertThrowsError(try store.eraseAll())
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: recordings.path)
        XCTAssertNoThrow(try store.eraseAll())
        XCTAssertFalse(FileManager.default.fileExists(atPath: recordings.path))
    }

    /// Risk: a screen that leaves during the erase saves a draft or a recording after the store
    /// was erased, so the removed phone keeps it.
    func testTheStoreKeepsNothingNewFromTheEraseUntilStartAgain() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = LocalStore(url: directory.appendingPathComponent("test.store"))
        store.refuseWrites()
        store.saveDraft("Fictional words typed on the way out", server: "a", id: "text")
        XCTAssertThrowsError(try store.put(server: "a", kind: "attachments", id: "text", data: Data([1])))
        XCTAssertThrowsError(try store.outgoing.enqueue(pending("late"), server: "a"))
        do { try await store.cacheResponse(server: "a", id: "read", data: Data([1])); XCTFail("A cached read was kept") } catch {}
        XCTAssertNil(store.draft(server: "a", id: "text"))
        XCTAssertTrue(try store.records(kind: "attachments").isEmpty)

        store.acceptWrites()
        store.saveDraft("A new start", server: "b", id: "text")
        XCTAssertEqual(store.draft(server: "b", id: "text"), "A new start")
        XCTAssertNoThrow(try store.outgoing.enqueue(pending("new"), server: "b"))
    }
    func testCachedReadsAndPlainDraftsDoNotInvalidateOutgoingWorkButEnqueueAndRemovalDo() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = LocalStore(url: directory.appendingPathComponent("test.store"))
        let outbox = Outbox(store: store)
        let changes = OSAllocatedUnfairLock(initialState: 0)
        withObservationTracking { _ = outbox.entries("a") } onChange: { changes.withLock { $0 += 1 } }
        try await store.cacheResponse(server: "a", id: "read", data: Data([1]))
        try await store.cacheResponse(server: "a", id: "read", data: Data([2]))
        try store.remove(server: "a", kind: "cache", id: "read")
        XCTAssertEqual(changes.withLock { $0 }, 0)
        try store.outgoing.enqueue(pending("stable", conversation: "c"), server: "a")
        XCTAssertEqual(changes.withLock { $0 }, 1)
        XCTAssertEqual(outbox.entries("a").map(\.id), ["stable"])
        withObservationTracking { _ = outbox.entries("a") } onChange: { changes.withLock { $0 += 1 } }
        try store.remove(server: "a", kind: "outbox", id: "stable")
        XCTAssertEqual(changes.withLock { $0 }, 2)
        XCTAssertTrue(outbox.entries("a").isEmpty)
        // A key press saves the draft. It must not wake every saved-work observer.
        withObservationTracking { _ = store.workRevision } onChange: { changes.withLock { $0 += 1 } }
        store.saveDraft("Keep the typed words", server: "a", id: "text")
        XCTAssertEqual(changes.withLock { $0 }, 2)
        XCTAssertEqual(store.draft(server: "a", id: "text"), "Keep the typed words")
    }
    func testClearFinishedRemovesExpiredRowsAndRepairsOldOrphansAcrossReopen() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("test.store")
        let store = LocalStore(url: url)
        let outbox = Outbox(store: store)
        let now = Date(), day: TimeInterval = 24 * 60 * 60
        func work(_ id: String, _ kind: PendingWork.Kind, _ state: PendingWork.State, completedAge: TimeInterval) -> PendingWork {
            PendingWork(id: id, created: now.addingTimeInterval(-3 * day), kind: kind, state: state, completed: now.addingTimeInterval(-completedAge))
        }
        for row in [work("old-sent", .message, .sent, completedAge: day), work("recent-sent", .message, .sent, completedAge: day - 60),
                    work("old-refused-decision", .approval, .failed, completedAge: day), work("refused-message", .message, .failed, completedAge: 30 * day),
                    work("waiting", .message, .waiting, completedAge: 30 * day), work("recording", .voice, .recording, completedAge: 30 * day)] {
            try outbox.save(row, server: "a")
        }
        try outbox.save(work("other-server", .message, .sent, completedAge: 2 * day), server: "b")
        try outbox.save(work("legacy-orphan", .message, .sent, completedAge: 2 * day), server: "a")
        let container = try ModelContainer(for: Schema([LocalRecord.self, OutgoingMetadata.self]),
            configurations: [ModelConfiguration(url: url)])
        let context = ModelContext(container)
        let key = LocalStore.key("a", "outbox", "legacy-orphan")
        context.delete(try XCTUnwrap(context.fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { $0.key == key })).first))
        try context.save()

        let upgrading = LocalStore(url: url)
        XCTAssertNotNil(try upgrading.outgoing.summary(server: "a", id: "legacy-orphan"))
        XCTAssertNil(try upgrading.record(server: "a", kind: "outbox", id: "legacy-orphan"))
        let revision = upgrading.workRevision
        Outbox(store: upgrading).clearFinished("a", now: now)
        XCTAssertEqual(upgrading.workRevision, revision + 1, "One save for the whole batch")

        let reopened = LocalStore(url: url)
        let expected: Set<String> = ["recent-sent", "refused-message", "waiting", "recording"]
        XCTAssertEqual(Set(try reopened.outgoing.allSummaries(server: "a").map(\.id)), expected)
        XCTAssertEqual(Set(Outbox(store: reopened).entries("a").map(\.id)), expected)
        XCTAssertEqual(try reopened.records(server: "a", kind: "outbox").count, expected.count)
        XCTAssertEqual(try reopened.outgoing.allSummaries(server: "b").map(\.id), ["other-server"])
    }
    func testEnqueueAndComposerClearShareDurableSave() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("test.store")
        var failSave = false
        let store = LocalStore(url: url, beforeSave: { if failSave { throw CocoaError(.fileWriteUnknown) } })
        store.saveDraft("Unsent", server: "a", id: "draft")
        let attachments = Data("[{\"name\":\"photo.jpg\",\"bytes\":\"AQID\"}]".utf8)
        try store.put(server: "a", kind: "attachments", id: "draft", data: attachments)
        let outgoing = try store.outgoing
        let capture = try outgoing.captureDraft(server: "a", id: "draft")
        let work = pending("stable", conversation: "c")
        failSave = true
        XCTAssertThrowsError(try outgoing.enqueue(work, server: "a", capturedDraft: capture))
        XCTAssertNotNil(store.outgoingError)
        for inspected in [store, LocalStore(url: url)] {
            XCTAssertEqual(inspected.draft(server: "a", id: "draft"), "Unsent")
            XCTAssertEqual(try inspected.record(server: "a", kind: "attachments", id: "draft")?.payload, attachments)
            XCTAssertNil(try inspected.outgoing.summary(server: "a", id: work.id))
        }
        failSave = false
        store.saveDraft("Other words", server: "a", id: "other")
        XCTAssertNotNil(store.outgoingError, "Another draft does not save the message")
        try outgoing.enqueue(work, server: "a", capturedDraft: capture)
        XCTAssertNil(store.outgoingError)
        let reopened = LocalStore(url: url)
        XCTAssertEqual(reopened.draft(server: "a", id: "draft"), "")
        XCTAssertEqual(try reopened.record(server: "a", kind: "attachments", id: "draft")?.payload, Data("[]".utf8))
        XCTAssertEqual(try reopened.outgoing.work(server: "a", id: "stable")?.message?.sentAtUnixMilliseconds, 123)
        store.saveDraft("Captured", server: "a", id: "draft")
        let older = try outgoing.captureDraft(server: "a", id: "draft")
        store.saveDraft("Newer words", server: "a", id: "draft")
        try outgoing.enqueue(pending("next", conversation: "c"), server: "a", capturedDraft: older)
        XCTAssertEqual(store.draft(server: "a", id: "draft"), "Newer words")
        XCTAssertThrowsError(try outgoing.enqueue(work, server: "a", capturedDraft: try outgoing.captureDraft(server: "a", id: "draft")))
        XCTAssertEqual(LocalStore(url: url).draft(server: "a", id: "draft"), "Newer words")
    }
    func testApprovalWriterSharesSequenceAndPublishesCommittedWork() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("test.store")
        let store = LocalStore(url: url)
        let proposal = TicketProposal(field: "brief", body: "Review this", proposedBy: "worker", createdAt: 1, proposalID: 1)
        let command = DecisionCommand(decision: "approve", field: proposal.field, proposalID: proposal.proposalID)
        let approval = PendingWork(id: "approval", created: .now, kind: .approval, ticketID: "ticket",
            protectedDecisionBody: try APIClient.encodeReviewDecision(command), protectedProposalCreatedAt: proposal.createdAt)
        try store.outgoing.enqueue(pending("before"), server: "a")
        let save = Task { @MainActor in
            try await store.writeOutgoing(server: "a", beforePublish: {
                XCTAssertEqual(try? store.outgoing.work(server: "a", id: "approval")?.protectedDecisionBody, approval.protectedDecisionBody)
            }) {
                try $0.enqueueDecision(approval, server: "a", proposal: proposal)
            }
        }
        await Task.yield()
        try store.outgoing.enqueue(pending("concurrent"), server: "a")
        try await save.value
        let reopened = try LocalStore(url: url).outgoing
        let rows = try reopened.allSummaries(server: "a")
        XCTAssertEqual(rows.map(\.sequence), [1, 2, 3])
        XCTAssertEqual(rows.first?.id, "before")
        XCTAssertEqual(Set(rows.dropFirst().map(\.id)), ["approval", "concurrent"])
        for row in rows { XCTAssertEqual(try reopened.work(server: "a", id: row.id)?.id, row.id) }
    }

    func testOwnersMessagesShareOneLaneWhateverTheirDestination() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = LocalStore(url: directory.appendingPathComponent("test.store"))
        try store.outgoing.enqueue(pending("known", conversation: "c"), server: "a")
        try store.outgoing.enqueue(pending("current"), server: "a")
        XCTAssertEqual(try store.outgoing.runnable(server: "a").map(\.id), ["known"])
    }
    private func pending(_ id: String, conversation: String? = nil, created: Date = .now) -> PendingWork {
        PendingWork(id: id, created: created, kind: .message, owner: .chief,
            message: ConversationSend(conversationId: conversation, content: [.init(text: id)], backendKey: "backend", model: "model", reasoningEffort: "high", senderMessageId: id, sentAtUnixMilliseconds: 123))
    }
    func testRequiredUpdateRetainsPendingIdentityAndDraftWithoutReplay() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = LocalStore(url: directory.appendingPathComponent("test.store"))
        let api = APIClient(baseURL: URL(string: "https://update-\(UUID().uuidString).invalid")!)
        let server = LocalStore.server(api.baseURL)
        store.saveDraft("More unsent words", server: server, id: "draft")
        let outbox = Outbox(store: store)
        try outbox.save(pending("stable", conversation: "c"), server: server)
        NativeBuildGate.requireUpdate(api.baseURL)
        await outbox.drain(api: api)
        let saved = try XCTUnwrap(outbox.entries(server).first)
        XCTAssertEqual(saved.state, .waiting)
        XCTAssertEqual(saved.message?.senderMessageId, "stable")
        XCTAssertEqual(store.draft(server: server, id: "draft"), "More unsent words")
    }
    /// The retry mark: only a refused message shows a note and a retry, and a retry by tap
    /// keeps the bubble where it was.
    func testOnlyRefusedMessageOffersTryAgainAndRetryKeepsItsBubble() async throws {
        let api = APIClient(baseURL: URL(string: "https://retry-\(UUID().uuidString.lowercased()).invalid")!)
        let server = LocalStore.server(api.baseURL)
        defer { try? LocalStore.shared.remove(server: server, kind: "outbox", ids: Outbox.shared.entries(server).map(\.id)) }
        func message(_ id: String, _ state: PendingWork.State, note: String? = nil) -> PendingWork {
            PendingWork(id: id, created: .now.addingTimeInterval(-120), kind: .message, state: state, note: note ?? (state == .failed ? "Not delivered. The backend did not start" : ""), owner: .chief,
                message: ConversationSend(conversationId: "c", content: [.init(text: id)], senderMessageId: id, sentAtUnixMilliseconds: 1))
        }
        try Outbox.shared.save(message("waiting", .waiting), server: server)
        try Outbox.shared.save(message("refused", .failed), server: server)
        try Outbox.shared.save(message("unconfirmed", .sent), server: server)
        try LocalStore.shared.outgoing.markDeliveryUncertain(server: server, id: "unconfirmed")
        let model = ConversationModel()
        model.conversationID = "c"
        model.restore(owner: .chief, api: api)
        XCTAssertEqual(model.rows.map(\.id), ["waiting", "refused", "unconfirmed"])
        XCTAssertNil(model.rows[0].undelivered)
        XCTAssertEqual(model.rows[1].undelivered?.sign.action, .tryAgain)
        XCTAssertEqual(model.rows[1].undelivered?.head, "Not delivered. The backend did not start.")
        let unconfirmed = try XCTUnwrap(model.rows[2].undelivered)
        XCTAssertNil(unconfirmed.sign.action, "The gray sign opens the menu and never sends")
        XCTAssertEqual(unconfirmed.head, "May have arrived. If you send it again, it can arrive twice.")
        XCTAssertEqual(unconfirmed.actions, [.sendAgain, .copyMessage, .dismiss], "Edit could send it twice")
        await model.retry("refused")
        XCTAssertEqual(model.rows.map(\.id), ["waiting", "refused", "unconfirmed"], "The retried message keeps its bubble")
        XCTAssertNil(model.rows[1].undelivered)
        XCTAssertNil(Outbox.shared.work(server, id: "refused"), "A refused original has no receipt to wait for")
        // Send again: the original leaves in the same save, and its bubble stays one bubble.
        await model.retry("unconfirmed")
        XCTAssertEqual(model.rows.map(\.id), ["waiting", "refused", "unconfirmed"])
        XCTAssertNil(model.rows[2].undelivered)
        XCTAssertNil(Outbox.shared.work(server, id: "unconfirmed"))
        // The answer of a live page keeps its page when it goes again. A page that has its answer takes no other.
        let page = AnsweredPage(sequence: 7, place: 0, fields: [.init(name: "Size", values: ["Small"])])
        for (id, note) in [("again", "Not delivered. The backend did not start"), ("late", "Not sent. This page has its answer already")] {
            var answer = message(id, .failed, note: note)
            answer.message?.answersPage = page
            try Outbox.shared.save(answer, server: server)
        }
        model.syncOutbox()
        func actions(_ id: String) -> [Undelivered.Action]? { model.rows.first { $0.id == id }?.undelivered?.actions }
        XCTAssertEqual(actions("late"), [.copyMessage, .dismiss])
        XCTAssertEqual(actions("again"), [.tryAgain, .chooseModel, .copyMessage, .copyError, .dismiss])
        XCTAssertEqual(model.pages.sent, [:], "A refused answer leaves the page open")
        await model.retry("again")
        XCTAssertEqual(model.pages.sent, ["7:0": [.init(name: "Size", values: ["Small"])]])
        let sent = try XCTUnwrap(Outbox.shared.entries(server).compactMap(\.message).first { $0.answersPage != nil && $0.content.words == "again" })
        let body = try JSONSerialization.jsonObject(with: ConversationSendBody(sent).data) as? NSDictionary
        XCTAssertEqual(body?["answers_page"] as? NSDictionary, ["sequence": 7, "place": 0, "fields": [["Size", ["Small"]]]])
    }
}

@MainActor final class OutboxRecoveryTests: XCTestCase {
    private var directory: URL!
    private var store: LocalStore!
    private var api: APIClient!
    private let server = "https://offline-test.invalid"
    private var storeURL: URL { directory.appendingPathComponent("test.store") }
    override func setUp() async throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        store = LocalStore(url: storeURL)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [OfflineProtocol.self]
        api = APIClient(baseURL: URL(string: server)!, session: URLSession(configuration: configuration))
#if SWIFT_PACKAGE
        let url = Bundle.module.url(forResource: "ticket-full", withExtension: "json", subdirectory: "Fixtures")!
#else
        let url = Bundle(for: Self.self).url(forResource: "ticket-full", withExtension: "json")!
#endif
        OfflineProtocol.state.reset(ticket: try Data(contentsOf: url))
    }
    override func tearDown() async throws { try? FileManager.default.removeItem(at: directory) }
    func testUnknownTicketShowsActionsUntilTheStageArrives() throws {
        let ticket = try APIClient.decoder().decode(TicketDetail.self, from: OfflineProtocol.state.ticket)
        let unknown = TicketActionState(ticket: nil, manifest: nil, liveTerminal: nil)
        XCTAssertTrue(TicketActionState(ticket: ticket, manifest: nil, liveTerminal: nil).disabled(.change))
        XCTAssertTrue(unknown.showsChanges)
        XCTAssertTrue(unknown.disabled(.change))
        XCTAssertTrue(unknown.disabled(.maintenance))
        XCTAssertFalse(unknown.disabled(.copyLink))
        XCTAssertFalse(TicketActionState(ticket: nil, manifest: nil, liveTerminal: true).showsChanges)
        XCTAssertEqual(unknown.reason(.offline, server: "Home"), "You’re offline.")
        XCTAssertFalse(TicketActionState(ticket: ticket, manifest: nil, liveTerminal: false).disabled(.change))
        XCTAssertFalse(TicketActionState(ticket: ticket, manifest: nil, liveTerminal: true).showsChanges)
    }

    // Risk: a custom workflow can go directly from final approval to Done.
    func testFinalApprovalWithoutConsequencesShowsDone() throws {
        let manifest = TicketWorkerType(workerType: nil, label: "Custom", stages: [
            .init(id: "needs_wireframe", label: "Review design", gatingField: "wireframe", isTerminal: false, ownershipMode: "worker"),
            .init(id: "done", label: "Done", gatingField: nil, isTerminal: true, ownershipMode: nil)
        ], fields: [.init(id: "wireframe", label: "Design")],
            ceilingRange: ["needs_wireframe", "done"], advance: ["needs_wireframe": "done"])
        let pending = TicketPresentation(ticket: try APIClient.decoder().decode(TicketDetail.self, from: OfflineProtocol.state.ticket), manifest: manifest)
        XCTAssertTrue(pending.finalApproval)
        XCTAssertEqual(ApprovalWords(ends: pending.finalApproval).action, "Finish")
        XCTAssertTrue(ReviewWorkerManifest(workflow: manifest).selectionApprovesPending(ceiling: "done", waitingStage: "needs_wireframe"))
        var payload = try XCTUnwrap(JSONSerialization.jsonObject(with: OfflineProtocol.state.ticket) as? [String: Any])
        payload["stage"] = "done"
        payload["ceiling"] = "done"
        payload["pending_proposal"] = NSNull()
        let completed = try APIClient.decoder().decode(TicketDetail.self, from: JSONSerialization.data(withJSONObject: payload))
        let presentation = TicketPresentation(ticket: completed, manifest: manifest)
        XCTAssertNil(presentation.currentField)
        XCTAssertFalse(TicketActionState(ticket: completed, manifest: manifest, liveTerminal: false).showsChanges)
        XCTAssertTrue(presentation.isComplete("wireframe"))
    }

    private func relaunch() -> Outbox { store = LocalStore(url: storeURL); return Outbox(store: store) }
    private func message(_ id: String, conversation: String? = "conversation", at: TimeInterval = 1) -> PendingWork {
        PendingWork(id: id, created: Date(timeIntervalSinceNow: at - 60), kind: .message, owner: .ticket("ticket"),
            message: ConversationSend(conversationId: conversation, content: [.init(text: id)], backendKey: conversation == nil ? "codex" : nil,
                senderMessageId: id, sentAtUnixMilliseconds: Int64(at * 1000)))
    }
    private var tinyPhoto: ConversationSend.Piece {
        .init(piece: "image", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", mediaType: "image/png", fileName: "photo.png")
    }

    private func json(_ data: Data) throws -> NSDictionary { try JSONSerialization.jsonObject(with: data) as! NSDictionary }

    // MARK: Messages

    func testMessagesLandOnceInOrderAcrossLostConnectionLostResponseAndRelaunch() async throws {
        var outbox = Outbox(store: store)
        try store.outgoing.enqueue(message("first"), server: server)
        try store.outgoing.enqueue(message("second", at: 2), server: server)
        OfflineProtocol.state.offline = true
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.entries(server).map(\.state), [.waiting, .waiting])

        outbox = relaunch()
        OfflineProtocol.state.offline = false
        OfflineProtocol.state.loseResponse = true
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.writes, ["first"], "The second waits behind the first in its conversation")
        XCTAssertEqual(outbox.entries(server).map(\.state), [.waiting, .waiting], "A lost response is not shown")

        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.writes, ["first", "first", "second"])
        let bodies = OfflineProtocol.state.messageBodies.filter { $0.0 == "first" }.map(\.1)
        XCTAssertEqual(bodies.count, 2); XCTAssertEqual(try json(bodies[0]), try json(bodies[1]), "A resend is the exact body that went out")
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, ["first", "second"], "The server keeps one of each")
        XCTAssertEqual(outbox.entries(server).map(\.state), [.sent, .sent])
    }
    func testProxyRestartBeforeSendUsesNoAttemptAndDeliversOnce() async throws {
        let previous = UserDefaults.standard.object(forKey: "regularstaff.baseURL")
        defer {
            UserDefaults.standard.set(previous, forKey: "regularstaff.baseURL")
            HomesStub.reset()
        }
        let address = URL(string: "https://offline-test-renamed.invalid")!
        let proof = HomeLocation(address: address, id: "fern", number: 2)
        try SettingsServerAddress.select(SavedHome(address: address, location: proof))
        HomesStub.answer { _ in .location(502, "Bad Gateway", nil) }
        let app = try XCTUnwrap(AppStore.openSavedHome(session: HomesStub.session()))
        _ = await app.checkSavedHome()
        XCTAssertEqual(app.baseURL, address)
        let key = LocalStore.server(address)
        var clock = Date.now
        let outbox = Outbox(store: store, now: { clock })
        try store.outgoing.enqueue(message("restart"), server: key)
        await outbox.drain(api: app.client)
        XCTAssertEqual(outbox.work(key, id: "restart")?.state, .waiting)
        XCTAssertEqual(try store.outgoing.summary(server: key, id: "restart")?.unsettledAttempts, 0)
        XCTAssertTrue(HomesStub.requests.allSatisfy { $0.url?.path == "/api/server-link" })
        clock += 60
        let recovered = APIClient(baseURL: address, session: api.session)
        await outbox.drain(api: recovered)
        await outbox.drain(api: recovered)
        XCTAssertEqual(OfflineProtocol.state.writes, ["restart"])
        XCTAssertEqual(outbox.work(key, id: "restart")?.state, .sent)
    }

    func testConnectLinkBeforeMoveQuestionKeepsTheUpgradeDraftAndWaitingMessage() async throws {
        let previous = UserDefaults.standard.object(forKey: "regularstaff.baseURL")
        HomesStub.reset()
        defer {
            UserDefaults.standard.set(previous, forKey: "regularstaff.baseURL")
            HomesStub.reset()
        }
        UserDefaults.standard.set(server, forKey: "regularstaff.baseURL")
        store.saveDraft("still editing", server: server, id: "chief")
        try store.outgoing.enqueue(message("link"), server: server)
        let next = URL(string: "https://offline-test-renamed.invalid")!
        let active = #"{"server_id":"fern","move_number":2,"state":"active"}"#
        HomesStub.answer { request in
            if request.url?.host == "offline-test.invalid" {
                return .location(503, #"{"server_id":"fern","move_number":1,"state":"moved","server_url":"https://offline-test-renamed.invalid"}"#, nil)
            }
            if request.url?.path == "/api/server-link" { return .json(active) }
            return .location(200, "{}", Data(active.utf8).base64EncodedString())
        }
        let app = try XCTUnwrap(AppStore.openSavedHome(session: HomesStub.session()))
        let result = await app.changeHome(to: next)
        XCTAssertEqual(result, .changed)
        XCTAssertEqual(app.baseURL, next)
        let oldChecks = HomesStub.requests.filter { $0.url?.host == "offline-test.invalid" }
        XCTAssertEqual(oldChecks.map { $0.url?.path }, ["/api/server-link"])
        let key = LocalStore.server(app.baseURL)
        XCTAssertEqual(store.draft(server: key, id: "chief"), "still editing")
        XCTAssertEqual(try store.outgoing.work(server: key, id: "link")?.state, .waiting)
    }

    func testConnectAfterUpgradeCarriesTheOldDraftAndWaitingSendOnlyAfterProof() async throws {
        let previous = UserDefaults.standard.object(forKey: "regularstaff.baseURL")
        defer {
            UserDefaults.standard.set(previous, forKey: "regularstaff.baseURL")
            HomesStub.reset()
        }
        UserDefaults.standard.set(server, forKey: "regularstaff.baseURL")
        store.saveDraft("still here", server: server, id: "chief")
        try store.outgoing.enqueue(message("legacy"), server: server)
        HomesStub.answer { _ in .location(503, #"{"server_id":"fern","move_number":1,"state":"moved","server_url":"https://offline-test-renamed.invalid"}"#, nil) }
        let app = try XCTUnwrap(AppStore.openSavedHome(session: HomesStub.session()))
        let pending = await app.checkSavedHome()
        let question = try XCTUnwrap(pending)
        XCTAssertEqual(app.baseURL, api.baseURL)
        HomesStub.answer { _ in .json(#"{"server_id":"other","move_number":2,"state":"active"}"#) }
        let rejected = await app.changeHome(to: question.destination, move: question)
        XCTAssertEqual(rejected, .kept(.unreachable))
        XCTAssertNil(SettingsServerAddress.selection()?.location)
        HomesStub.answer { _ in .json(#"{"server_id":"fern","move_number":2,"state":"active"}"#) }
        let accepted = await app.changeHome(to: question.destination, move: question)
        XCTAssertEqual(accepted, .changed)
        let key = LocalStore.server(question.destination)
        XCTAssertEqual(store.draft(server: key, id: "chief"), "still here")
        XCTAssertEqual(try store.outgoing.work(server: key, id: "legacy")?.state, .waiting)
        let another = HomeLocation(address: URL(string: "https://another.invalid")!, id: "other", number: 0)
        try SettingsServerAddress.select(SavedHome(address: another.address, location: another))
        XCTAssertEqual(LocalStore.server(question.destination), server, "Background photo preparation keeps its original key")
    }

    func testMoveAfterALostWriteReplyKeepsTheActionUnconfirmed() async throws {
        let previous = UserDefaults.standard.object(forKey: "regularstaff.baseURL")
        defer { UserDefaults.standard.set(previous, forKey: "regularstaff.baseURL") }
        let proof = HomeLocation(address: api.baseURL, id: "fern", number: 1)
        try SettingsServerAddress.select(SavedHome(address: proof.address, location: proof))
        let app = AppStore(baseURL: proof.address, session: api.session)
        OfflineProtocol.state.moveOnDrop = true
        OfflineProtocol.state.loseResponse = true
        let body = try XCTUnwrap(message("accepted").message)
        do {
            _ = try await app.client.sendConversation(.ticket("ticket"), message: body)
            XCTFail("The reply was lost")
        } catch {
            XCTAssertEqual((error as? URLError)?.code, .networkConnectionLost)
            XCTAssertTrue(ServerActionFailure.mayBeDone(error))
        }
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, ["accepted"])
        XCTAssertEqual(app.baseURL.host, "offline-test-renamed.invalid")
    }

    func testMoveAfterAcceptanceRetriesTheSameMessageOnlyAtTheNewHome() async throws {
        let previous = UserDefaults.standard.object(forKey: "regularstaff.baseURL")
        defer { UserDefaults.standard.set(previous, forKey: "regularstaff.baseURL") }
        let proof = HomeLocation(address: api.baseURL, id: "fern", number: 1)
        try SettingsServerAddress.select(SavedHome(address: proof.address, location: proof))
        let app = AppStore(baseURL: proof.address, session: api.session)
        let old = app.client
        OfflineProtocol.state.moveOnDrop = true
        OfflineProtocol.state.loseResponse = true
        try store.outgoing.enqueue(message("crossing"), server: server)
        var clock = Date.now
        let outbox = Outbox(store: store, now: { clock })
        await outbox.drain(api: old)
        XCTAssertEqual(app.baseURL.host, "offline-test-renamed.invalid")
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, ["crossing"])
        XCTAssertEqual(try store.outgoing.summary(server: server, id: "crossing")?.unsettledAttempts, 0)
        clock += 60
        await outbox.drain(api: old)
        XCTAssertEqual(OfflineProtocol.state.writes, ["crossing"])
        await outbox.drain(api: app.client)
        let bodies = OfflineProtocol.state.messageBodies
        XCTAssertEqual(bodies.count, 2)
        XCTAssertEqual(try json(XCTUnwrap(bodies.first?.1)), try json(XCTUnwrap(bodies.last?.1)))
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, ["crossing"])
        XCTAssertEqual(outbox.work(server, id: "crossing")?.state, .sent)
    }

    func testMoveDuringUploadKeepsReservationAndUsesNoAttempt() async throws {
        let previous = UserDefaults.standard.object(forKey: "regularstaff.baseURL")
        defer { UserDefaults.standard.set(previous, forKey: "regularstaff.baseURL") }
        let proof = HomeLocation(address: api.baseURL, id: "fern", number: 1)
        try SettingsServerAddress.select(SavedHome(address: proof.address, location: proof))
        let app = AppStore(baseURL: proof.address, session: api.session)
        let clip = SavedFile(id: "clip", fileName: "clip.mov", filePath: UUID().uuidString + ".mov", byteCount: 19)
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        try Data("video fixture bytes".utf8).write(to: clip.fileURL(in: LocalStore.directory))
        defer { try? FileManager.default.removeItem(at: clip.fileURL(in: LocalStore.directory)) }
        let work = PendingWork(id: "moving", created: .now, kind: .message, owner: .ticket("ticket"),
            message: ConversationSend(conversationId: "conversation", content: [.init(piece: "local_video", savedFile: clip)],
                senderMessageId: "moving", sentAtUnixMilliseconds: 1))
        try store.outgoing.enqueue(work, server: server)
        OfflineProtocol.state.moveOnDrop = true
        OfflineProtocol.state.interruptUpload = true
        let outbox = Outbox(store: store)
        await outbox.drain(api: app.client)
        XCTAssertEqual(app.baseURL.host, "offline-test-renamed.invalid")
        XCTAssertEqual(try store.outgoing.summary(server: server, id: work.id)?.unsettledAttempts, 0)
        XCTAssertTrue(OfflineProtocol.state.writes.isEmpty)
        await relaunch().drain(api: app.client)
        XCTAssertEqual(OfflineProtocol.state.uploadTransfers, ["upload-1", "upload-1"])
        XCTAssertEqual(OfflineProtocol.state.uploadReservations, 1)
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, ["moving"])
    }

    func testScanAfterRenameSendsTheWaitingMessageOnce() async throws {
        let old = api.baseURL
        let renamed = URL(string: "https://offline-test-renamed.invalid")!
        let previous = UserDefaults.standard.object(forKey: "regularstaff.baseURL")
        defer {
            UserDefaults.standard.set(previous, forKey: "regularstaff.baseURL")
            HomesStub.reset()
        }
        let proof = HomeLocation(address: old, id: "fern", number: 2)
        try SettingsServerAddress.select(SavedHome(address: old, location: proof))
        try store.outgoing.enqueue(message("rename"), server: server)
        let header = Data(#"{"server_id":"fern","move_number":2,"state":"active"}"#.utf8).base64EncodedString()
        HomesStub.answer { _ in .location(200, "{}", header) }
        let app = AppStore(baseURL: old, session: HomesStub.session())
        let model = ConversationModel(outbox: Outbox(store: store))
        model.restore(owner: .ticket("ticket"), api: app.client)
        model.composer.draft = "keep typing"
        let revision = model.composer.editCount
        let change = await app.changeHome(to: renamed)
        model.restore(owner: .ticket("ticket"), api: app.client)
        XCTAssertEqual(model.composer.draft, "keep typing")
        XCTAssertEqual(model.composer.editCount, revision, "The open editor must not reload its draft")
        XCTAssertEqual(change, .changed)
        XCTAssertEqual(SettingsServerAddress.selection()?.location?.address, renamed)
        let outbox = relaunch()
        let client = APIClient(baseURL: renamed, session: api.session)
        await outbox.drain(api: client)
        await outbox.drain(api: client)
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, ["rename"])
        XCTAssertEqual(OfflineProtocol.state.writes, ["rename"])
    }

    func testOfflineUpgradeKeepsDraftFileMessageAndSkipThroughRenameAndAddressReuse() async throws {
        let suite = "homes-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let old = api.baseURL
        let renamed = URL(string: "https://new-name.invalid")!
        defaults.set(old.absoluteString, forKey: "regularstaff.baseURL")
        store.saveDraft("draft", server: server, id: "chief")
        let file = Data("fictional document".utf8)
        try store.put(server: server, kind: "attachments", id: "chief", data: file)
        try store.put(server: server, kind: ReviewSkipStore.scopeKind, id: "scope", data: Data("skip".utf8))
        try store.outgoing.enqueue(message("unsent"), server: server)
        let outbox = relaunch()
        func checkWork(_ url: URL) throws {
            let key = LocalStore.server(url, in: defaults)
            XCTAssertEqual(store.draft(server: key, id: "chief"), "draft")
            XCTAssertEqual(try store.record(server: key, kind: "attachments", id: "chief")?.payload, file)
            XCTAssertNotNil(try store.record(server: key, kind: ReviewSkipStore.scopeKind, id: "scope"))
            XCTAssertEqual(outbox.entries(key).map(\.id), ["unsent"])
        }
        try checkWork(XCTUnwrap(SettingsServerAddress.saved(in: defaults)))
        for address in [old, renamed] {
            let proof = HomeLocation(address: address, id: "original", number: 0)
            try SettingsServerAddress.select(SavedHome(address: address, location: proof), in: defaults)
            try checkWork(address)
        }
        let other = HomeLocation(address: old, id: "other", number: 0)
        try SettingsServerAddress.select(SavedHome(address: old, location: other), in: defaults)
        let isolated = LocalStore.server(old, in: defaults)
        XCTAssertNil(store.draft(server: isolated, id: "chief"))
        XCTAssertTrue(outbox.entries(isolated).isEmpty)
        XCTAssertNotNil(try store.outgoing.work(server: server, id: "unsent"))
    }

    /// A person can go back to an address that they left. After an announced move, the new address stays.
    func testThePersonCanGoBackToAnEarlierAddressButAnOldAddressDoesNotWinOverAMove() throws {
        let suite = "earlier-address-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { UserDefaults().removePersistentDomain(forName: suite) }
        let first = URL(string: "https://first.invalid")!, second = URL(string: "https://second.invalid")!, third = URL(string: "https://third.invalid")!
        func go(to address: URL, _ number: Int) throws {
            try SettingsServerAddress.select(SavedHome(address: address, location: HomeLocation(address: address, id: "fern", number: number)), in: defaults)
        }
        try go(to: first, 5)
        try go(to: second, 9_007_199_254_740_991)
        try go(to: first, 5)
        XCTAssertEqual(SettingsServerAddress.saved(in: defaults), first)
        try go(to: second, 9_007_199_254_740_991)
        try go(to: first, 5)

        // The first address announces a move.
        let saved = try XCTUnwrap(SettingsServerAddress.selection(in: defaults))
        try SettingsServerAddress.confirm(HomeLocation(address: third, id: "fern", number: 6), replacing: saved, in: defaults)
        XCTAssertThrowsError(try go(to: first, 5))
        XCTAssertEqual(SettingsServerAddress.saved(in: defaults), third)
    }

    /// Risk: the User types the saved server in another spelling, and the unsent message stays
    /// behind with the old one or goes out a second time.
    func testATypedSpellingOfTheSavedServerKeepsTheUnsentMessageAndSendsItOnce() async throws {
        let suite = "typed-server-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { UserDefaults().removePersistentDomain(forName: suite) }
        let saved = try XCTUnwrap(URL(string: "https://Offline-Test.example/"))
        SettingsServerAddress.save(saved, in: defaults)
        try store.outgoing.enqueue(message("unsent"), server: LocalStore.server(saved))
        let outbox = relaunch()
        XCTAssertEqual(SettingsServerAddress.saved(in: defaults), saved, "The update leaves the saved spelling")
        let typed = try XCTUnwrap(SettingsServerAddress.typed("offline-test.example", in: defaults))
        XCTAssertEqual(typed, saved)
        SettingsServerAddress.save(typed, in: defaults)
        let api = APIClient(baseURL: typed, session: self.api.session)
        XCTAssertEqual(outbox.entries(LocalStore.server(typed)).map(\.id), ["unsent"])
        await outbox.drain(api: api)
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.writes, ["unsent"])
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, ["unsent"])
    }
    /// A lost PUT needs a new reservation, while a lost send reply must retain its ready token.
    func testVideoRestartsInterruptedUploadAndResendsFrozenReferenceOnceAfterRelaunch() async throws {
        for (piece, name) in [("attachment_upload", "clip.mov"), ("image", "photo.jpg"), ("file", "note.pdf")] {
            OfflineProtocol.state.reset(ticket: OfflineProtocol.state.ticket)
            store = LocalStore(url: directory.appendingPathComponent(name + ".store"))
            try await restartInterruptedUpload(piece, name)
        }
    }
    private func restartInterruptedUpload(_ piece: String, _ name: String) async throws {
        let relativePath = UUID().uuidString + "-" + name
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        let file = LocalStore.directory.appendingPathComponent(relativePath)
        defer { try? FileManager.default.removeItem(at: file) }
        try Data("video fixture bytes".utf8).write(to: file)
        let saved = SavedFile(id: "clip", fileName: name, filePath: relativePath, byteCount: 19)
        let size: Int? = piece == "image" ? 40 : nil
        let original = PendingWork(id: "with-video", created: .now, kind: .message, owner: .ticket("ticket"),
            message: ConversationSend(conversationId: "conversation", content: [.init(piece: piece, savedFile: saved, width: size, height: size)],
                senderMessageId: "with-video", sentAtUnixMilliseconds: 1))
        func relaunch() -> Outbox { store = LocalStore(url: directory.appendingPathComponent(name + ".store")); return Outbox(store: store) }
        try store.outgoing.enqueue(original, server: server)
        var outbox = Outbox(store: store)
        OfflineProtocol.state.offline = true
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: original.id)?.state, .waiting)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
        OfflineProtocol.state.offline = false
        OfflineProtocol.state.interruptUpload = true
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: original.id)?.state, .waiting)
        XCTAssertEqual(OfflineProtocol.state.uploadReservations, 1)
        XCTAssertTrue(OfflineProtocol.state.messageBodies.isEmpty)

        OfflineProtocol.state.loseResponseIDs = [original.id]
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.uploadReservations, 2)
        XCTAssertEqual(OfflineProtocol.state.uploadTransfers, ["upload-1", "upload-2"])
        XCTAssertEqual(outbox.work(server, id: original.id)?.state, .waiting)
        let firstBody = try XCTUnwrap(OfflineProtocol.state.messageBodies.first?.1)
        let content = try XCTUnwrap(try json(firstBody)["content"] as? [[String: Any]])
        var expected: [String: Any] = ["piece": "attachment_upload", "upload_id": "upload-2"]
        if piece == "image" { expected["width"] = 40; expected["height"] = 40 }
        XCTAssertEqual(content as NSArray, [expected] as NSArray, name)

        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: original.id)?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, [original.id])
        XCTAssertEqual(OfflineProtocol.state.uploadTransfers, ["upload-1", "upload-2"], "A lost send reply never uploads again")
        XCTAssertEqual(try json(firstBody), try json(XCTUnwrap(OfflineProtocol.state.messageBodies.last?.1)))
    }

    private func savedVideoMessage(_ id: String, file name: String, writeBytes: Bool = true) throws -> (PendingWork, URL) {
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        let relativePath = UUID().uuidString + "-" + name
        let file = LocalStore.directory.appendingPathComponent(relativePath)
        if writeBytes { try Data("video fixture bytes".utf8).write(to: file) }
        let video = SavedFile(id: id + "-clip", fileName: name, filePath: relativePath, byteCount: 19)
        let work = PendingWork(id: id, created: Date(timeIntervalSinceNow: -60), kind: .message, owner: .ticket("ticket"),
            message: ConversationSend(conversationId: "conversation", content: [.init(text: "Watch this"), .init(piece: "local_video", savedFile: video)],
                senderMessageId: id, sentAtUnixMilliseconds: 1))
        return (work, file)
    }

    /// An upload that keeps dropping while the phone is online must not hold its conversation's
    /// line for good.
    func testUploadThatKeepsDroppingFailsAfterTheBoundAndTheTextBehindItGoes() async throws {
        let (video, file) = try savedVideoMessage("dropping-video", file: "dropping.mov")
        defer { try? FileManager.default.removeItem(at: file) }
        var clock = Date.now
        let outbox = Outbox(store: store, now: { clock })
        try store.outgoing.enqueue(video, server: server)
        try store.outgoing.enqueue(message("behind", at: 2), server: server)
        OfflineProtocol.state.dropEveryUpload = true
        for _ in 1..<Outbox.unsettledAttemptBound {
            await outbox.drain(api: api); clock += 60
            OfflineProtocol.state.offline = true
            await outbox.drain(api: api); clock += 60
            OfflineProtocol.state.offline = false
        }
        XCTAssertEqual(outbox.entries(server).map(\.state), [.waiting, .waiting], "The text waits while the upload still has tries")
        XCTAssertTrue(OfflineProtocol.state.deliveredMessages.isEmpty)
        await outbox.drain(api: api); clock += 60
        let failed = try XCTUnwrap(outbox.work(server, id: video.id))
        XCTAssertEqual(failed.state, .failed)
        XCTAssertEqual(failed.note, Outbox.droppedUploadNote)
        XCTAssertEqual(try store.outgoing.summary(server: server, id: video.id)?.attempted, false,
                       "The message itself never went out, so Edit cannot send it twice")
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: "behind")?.state, .sent, "The line moves on past the failed upload")
        XCTAssertEqual(OfflineProtocol.state.uploadTransfers.count, Outbox.unsettledAttemptBound)

        OfflineProtocol.state.dropEveryUpload = false
        let retried = await outbox.retry(video.id, api: api)
        XCTAssertEqual(retried, video.id, "Try Again keeps the message's identity")
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: video.id)?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, ["behind", video.id])
    }

    func testMissingVideoBytesFailAtOnceAndTheTextBehindItGoes() async throws {
        let (video, _) = try savedVideoMessage("gone-video", file: "gone.mov", writeBytes: false)
        let outbox = Outbox(store: store)
        try store.outgoing.enqueue(video, server: server)
        try store.outgoing.enqueue(message("behind", at: 2), server: server)
        await outbox.drain(api: api)
        let failed = try XCTUnwrap(outbox.work(server, id: video.id))
        XCTAssertEqual(failed.state, .failed)
        XCTAssertEqual(failed.note, Outbox.missingFileNote)
        XCTAssertEqual(OfflineProtocol.state.uploadReservations, 0)
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: "behind")?.state, .sent)
    }

    /// Risk: a message goes out without the file that failed, or Try Again uploads each file again.
    func testAFileThatFailsHoldsItsMessageAndTheOtherFileUploadsOnce() async throws {
        var files: [URL] = []
        defer { for file in files { try? FileManager.default.removeItem(at: file) } }
        var pieces: [ConversationSend.Piece] = []
        for name in ["good.txt", "bad.txt"] {
            let piece = try FileAttachments.piece(Data(name.utf8), type: .plainText, fileName: name, in: LocalStore.directory)
            files.append(try XCTUnwrap(piece.savedFile).fileURL); pieces.append(piece)
        }
        var clock = Date.now
        let outbox = Outbox(store: store, now: { clock })
        var work = message("two-files")
        work.message?.content = pieces
        try store.outgoing.enqueue(work, server: server)
        OfflineProtocol.state.droppedFile = "bad.txt"
        for _ in 0..<Outbox.unsettledAttemptBound { await outbox.drain(api: api); clock += 60 }
        XCTAssertEqual(outbox.work(server, id: work.id)?.note, Outbox.droppedUploadNote)
        XCTAssertTrue(OfflineProtocol.state.messageBodies.isEmpty)
        OfflineProtocol.state.droppedFile = nil
        let retried = await outbox.retry(work.id, api: api)
        XCTAssertEqual(retried, work.id)
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: work.id)?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.reservedFiles.filter { $0 == "good.txt 8" }.count, 1)
        let content = try json(XCTUnwrap(OfflineProtocol.state.messageBodies.last?.1))["content"] as? [[String: Any]]
        XCTAssertEqual(content?.map { $0["upload_id"] as? String }, ["upload-1", "upload-\(OfflineProtocol.state.uploadReservations)"])
    }

    /// Risk: a home without space, or an old home, holds the line for five tries, or gives no reason.
    func testAFileThatTheHomeCannotTakeFailsAtOnceWithTheReason() async throws {
        let (first, file) = try savedVideoMessage("full", file: "large.pdf")
        defer { try? FileManager.default.removeItem(at: file) }
        let outbox = Outbox(store: store)
        try store.outgoing.enqueue(first, server: server)
        try store.outgoing.enqueue(message("behind", at: 2), server: server)
        OfflineProtocol.state.refusedFile = ("large.pdf", 507, "The disk is full. Free some disk space, then try again.")
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: "full")?.state, .failed)
        XCTAssertEqual(outbox.work(server, id: "full")?.note, "Not sent. The disk is full. Free some disk space, then try again.")
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: "behind")?.state, .sent)

        OfflineProtocol.state.homeLevel = 1
        var old = APIClient(baseURL: api.baseURL, session: api.session)
        old.homeCompatibility = HomeCompatibility(minimum: 1)
        let (second, other) = try savedVideoMessage("old-home", file: "small.pdf")
        defer { try? FileManager.default.removeItem(at: other) }
        try store.outgoing.enqueue(second, server: server)
        await outbox.drain(api: old)
        XCTAssertEqual(outbox.work(server, id: "old-home")?.note, "Not sent. " + HomeNeed.message)
        XCTAssertEqual(OfflineProtocol.state.uploadReservations, 0)
        let model = ConversationModel(outbox: outbox)
        model.restore(owner: .ticket("ticket"), api: old)
        let attached = await model.composer.attach(Data("Map".utf8), type: .plainText, fileName: "map.txt")
        XCTAssertFalse(attached)
        XCTAssertEqual(model.composer.sendError, HomeNeed.message)

        OfflineProtocol.state.homeLevel = 2
        let nextID = await outbox.retry("old-home", api: old)
        await outbox.drain(api: old)
        XCTAssertEqual(outbox.work(server, id: try XCTUnwrap(nextID))?.state, .sent)
    }

    // MARK: Saves of older builds

    private var oldNote: ConversationSend.Piece { .init(piece: "file", data: "YWJj", mediaType: "text/plain", fileName: "note.txt") }

    /// Risk: a message that an older build saved with its files inside stays behind after the
    /// update. Or a message that the home can hold already goes out with other content, and
    /// the home refuses it.
    func testFilesInsideAnOldSaveMoveToDiskUnlessTheHomeCanHoldThem() async throws {
        var untried = message("untried"), tried = message("tried", at: 2)
        untried.message?.content += [tinyPhoto, oldNote, oldNote]
        tried.message?.content += [oldNote]
        var answer = question
        answer.questions[0].attachments = [oldNote]
        for work in [untried, tried] { try store.outgoing.enqueue(work, server: server) }
        try store.outgoing.enqueue(PendingWork(id: "answer", created: .now, kind: .askAnswer, owner: .chief, askAnswer: answer), server: server)
        try store.outgoing.beginAttempt(server: server, id: "tried")
        try store.put(server: server, kind: "attachments", id: "note", data: JSONEncoder().encode([tinyPhoto, oldNote]))
        let questions = ["1", "2"].map { LocalStore.questionDraftPrefix + $0 }
        for id in questions { try store.put(server: server, kind: "attachments", id: id, data: JSONEncoder().encode([oldNote])) }
        let before = try XCTUnwrap(store.record(server: server, kind: "outbox", id: "tried")?.payload)
        let draftDate = try store.record(server: server, kind: "attachments", id: "note")?.updated

        let outbox = relaunch()
        XCTAssertEqual(try store.record(server: server, kind: "outbox", id: "tried")?.payload, before)
        XCTAssertEqual(try store.record(server: server, kind: "attachments", id: "note")?.updated, draftDate)
        let draft = try JSONDecoder().decode([ConversationSend.Piece].self,
            from: XCTUnwrap(store.record(server: server, kind: "attachments", id: "note")?.payload))
        let sent = try XCTUnwrap(outbox.work(server, id: "untried")?.message?.content)
        let answered = try XCTUnwrap(outbox.work(server, id: "answer")?.askAnswer?.questions[0].attachments)
        let asked = try questions.flatMap {
            try JSONDecoder().decode([ConversationSend.Piece].self, from: XCTUnwrap(store.record(server: server, kind: "attachments", id: $0)?.payload))
        }
        XCTAssertEqual(asked.map(\.savedBytes), [Data("abc".utf8), Data("abc".utf8)])
        XCTAssertEqual(Set(asked.compactMap { $0.savedFile?.id }).count, 2, "One answer sends the files of both questions")
        defer { for file in (draft + sent + answered + asked).compactMap(\.savedFile) { try? FileManager.default.removeItem(at: file.fileURL) } }
        XCTAssertEqual(sent.map(\.fileName), [nil, "photo.png", "note.txt", "note.txt"])
        XCTAssertTrue((draft + sent + answered).allSatisfy { $0.data == nil })
        XCTAssertEqual(sent.map(\.savedBytes), [nil, Data(base64Encoded: tinyPhoto.data!), Data("abc".utf8), Data("abc".utf8)])
        XCTAssertEqual(Set(sent.compactMap { $0.savedFile?.id }).count, 3, "Two equal files stay two uploads")
        XCTAssertEqual(draft.map(\.savedBytes), [Data(base64Encoded: tinyPhoto.data!), Data("abc".utf8)])
        XCTAssertEqual(answered.map(\.savedBytes), [Data("abc".utf8)])

        await outbox.drain(api: api)
        XCTAssertEqual(["untried", "tried", "answer"].map { outbox.work(server, id: $0)?.state }, [.sent, .sent, .sent])
        let bodies = try OfflineProtocol.state.messageBodies.map { try json($0.1)["content"] as? [[String: Any]] }
        XCTAssertEqual(bodies.first??.dropFirst().map { $0["piece"] as? String }, ["attachment_upload", "attachment_upload", "attachment_upload"])
        XCTAssertEqual(bodies.last??.last as NSDictionary?, ["piece": "file", "data": "YWJj", "media_type": "text/plain", "file_name": "note.txt"])
    }

    /// Risk: the app stops while it moves an old file, or the disk is full, and the file is lost.
    func testAStopWhileOldFilesMoveLeavesTheOldSave() throws {
        try store.put(server: server, kind: "attachments", id: "note", data: JSONEncoder().encode([oldNote]))
        var work = message("untried")
        work.message?.content += [oldNote]
        try store.outgoing.enqueue(work, server: server)
        let payloads = { (store: LocalStore) in
            [try store.record(server: self.server, kind: "attachments", id: "note")?.payload,
             try store.record(server: self.server, kind: "outbox", id: "untried")?.payload]
        }
        let before = try payloads(store)

        store = LocalStore(url: storeURL, beforeSave: { throw CocoaError(.fileWriteUnknown) })
        XCTAssertEqual(try payloads(store), before)

        let root = directory.appendingPathComponent("full")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try Data().write(to: FileAttachments.folder(in: root))
        let container = try ModelContainer(for: Schema([LocalRecord.self, OutgoingMetadata.self]),
                                           configurations: [ModelConfiguration(url: storeURL)])
        OutgoingStore.moveInlineFiles(in: container, root: root)
        XCTAssertEqual(try payloads(LocalStore(url: storeURL, beforeSave: { throw CocoaError(.fileWriteUnknown) })), before)

        store = LocalStore(url: storeURL)
        let moved = try XCTUnwrap(store.outgoing.work(server: server, id: "untried")?.message?.content.last)
        defer { try? FileManager.default.removeItem(at: moved.savedFile!.fileURL) }
        XCTAssertEqual(moved.savedBytes, Data("abc".utf8))
    }

    /// A request lost before admission must not strand its local file behind an expired ready
    /// token. Accepted tokens remain pinned and are never replaced.
    func testExpiredUnadmittedVideoReferencesRefreshWithoutChangingMessageOrDecisionIdentity() async throws {
        let relativePath = UUID().uuidString + "-expiry.mov"
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        let file = LocalStore.directory.appendingPathComponent(relativePath)
        defer { try? FileManager.default.removeItem(at: file) }
        try Data("expiry video".utf8).write(to: file)
        let video = SavedFile(id: "expiry-clip", fileName: "expiry.mov", filePath: relativePath, byteCount: 12)
        let piece = ConversationSend.Piece(piece: "local_video", savedFile: video)
        let message = PendingWork(id: "expiry-message", created: .now, kind: .message, owner: .ticket("ticket"),
            message: ConversationSend(conversationId: "conversation", content: [piece],
                senderMessageId: "expiry-message", sentAtUnixMilliseconds: 1))
        try store.outgoing.enqueue(message, server: server)
        var outbox = Outbox(store: store)
        OfflineProtocol.state.loseMessageBeforeCommit = true
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: message.id)?.state, .waiting)
        XCTAssertEqual(OfflineProtocol.state.uploadReservations, 1)
        OfflineProtocol.state.expireReadyUploads()
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: message.id)?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.writes, [message.id, message.id])
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, [message.id])
        XCTAssertEqual(OfflineProtocol.state.uploadReservations, 2)

        var original = try decision("expiry-decision", guidance: "Keep this note")
        original.decisionAttachments = [piece]
        original.decisionConversationID = try APIClient.decoder().decode(TicketDetail.self, from: OfflineProtocol.state.ticket).conversationId
        OfflineProtocol.state.loseDecisionBeforeCommit = true
        try outbox.enqueue(original, api: api)
        await outbox.drain(api: api)
        let first = try XCTUnwrap(outbox.work(server, id: original.id)?.protectedDecisionBody)
        OfflineProtocol.state.expireReadyUploads()
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: original.id)?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.decisionBodies.map(\.0), [original.id, original.id])
        XCTAssertNotEqual(OfflineProtocol.state.decisionBodies.last?.1, first)
        XCTAssertEqual(OfflineProtocol.state.decisionOutcomes, 1)
        XCTAssertEqual(OfflineProtocol.state.uploadReservations, 4)
    }

    func testFirstMessageResendsWithoutDestinationAndLaterMessagesJoinTheConversationItCreated() async throws {
        var outbox = Outbox(store: store)
        try store.outgoing.enqueue(message("start", conversation: nil), server: server)
        try store.outgoing.enqueue(message("follow", conversation: nil, at: 2), server: server)
        OfflineProtocol.state.createdConversation = "created"
        OfflineProtocol.state.loseResponseIDs = ["follow"]
        OfflineProtocol.state.loseResponse = true
        await outbox.drain(api: api)
        outbox = relaunch()
        await outbox.drain(api: api)
        outbox = relaunch()
        await outbox.drain(api: api)
        let sent = OfflineProtocol.state.messageBodies
        XCTAssertEqual(sent.map(\.0), ["start", "start", "follow", "follow"])
        XCTAssertEqual(try json(sent[2].1), try json(sent[3].1), "Every send of the follow-up is the same body")
        XCTAssertEqual(try json(sent[0].1), try json(sent[1].1), "The creating message resends unchanged, with no destination")
        let start = try JSONSerialization.jsonObject(with: sent[1].1) as! [String: Any]
        XCTAssertNil(start["conversation_id"]); XCTAssertEqual(start["backend_key"] as? String, "codex")
        let follow = try JSONSerialization.jsonObject(with: sent[3].1) as! [String: Any]
        XCTAssertEqual(follow["conversation_id"] as? String, "created")
        XCTAssertNil(follow["backend_key"], "Creation settings stay with the creating message")
        XCTAssertEqual(outbox.entries(server).map(\.state), [.sent, .sent])
    }
    func testRefusedMessageShowsItsReasonAndReleasesItsConversation() async throws {
        let outbox = Outbox(store: store)
        let draftID = "conversation:ticket/ticket"
        store.saveDraft("  refused  ", server: server, id: draftID)
        let draft = try store.outgoing.captureDraft(server: server, id: draftID)
        try store.outgoing.enqueue(message("refused"), server: server, capturedDraft: draft)
        try store.outgoing.enqueue(message("after", at: 2), server: server)
        OfflineProtocol.state.refuseMessageIDs = ["refused"]
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: "refused")?.state, .failed)
        XCTAssertEqual(outbox.work(server, id: "refused")?.note, "Not delivered. The backend did not start")
        XCTAssertEqual(store.draft(server: server, id: draftID), "", "The words stay in the bubble")
        store.saveDraft("edited after refusal", server: server, id: draftID)
        XCTAssertEqual(store.draft(server: server, id: draftID), "edited after refusal")
        XCTAssertEqual(outbox.work(server, id: "after")?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.writes, ["refused", "after"], "A refusal is never resent by itself")
    }
    /// Risk: the words of a refused message go when another message leaves its box, or when Edit
    /// thinks that they are still in the box. Or Edit doubles the words that are there.
    func testARefusedMessageKeepsItsWordsWhenTheBoxHoldsOthers() async throws {
        let outbox = Outbox(store: store)
        let draftID = "conversation:ticket/ticket"
        func fromReview(_ id: String, words: String) throws {
            store.saveDraft(words, server: server, id: draftID)
            var work = message(id)
            work.message?.content = [.init(text: words)]
            work.message?.ownerReadThroughSequence = 0
            try store.outgoing.enqueue(work, server: server, capturedDraft: store.outgoing.captureDraft(server: server, id: draftID))
        }
        OfflineProtocol.state.refuseMessageIDs = ["first", "again"]
        try fromReview("first", words: "Refused words")
        await outbox.drain(api: api)
        XCTAssertEqual(store.draft(server: server, id: draftID), "Refused words")
        try fromReview("other", words: "Other words")
        XCTAssertNotNil(outbox.work(server, id: "first"), "It never went")
        await outbox.drain(api: api)
        try fromReview("again", words: "Refused words")
        XCTAssertNil(outbox.work(server, id: "first"), "The same words are the same message")
        await outbox.drain(api: api)

        let (model, _) = chat()
        model.composer.draft = "Refused words "
        model.editFailed("again")
        XCTAssertEqual(model.composer.draft, "Refused words ", "They are in the box already")
        XCTAssertNil(outbox.work(server, id: "again"))

        OfflineProtocol.state.refuseMessageIDs.insert("last")
        try fromReview("last", words: "Last words")
        await outbox.drain(api: api)
        let (later, _) = chat()
        later.composer.draft = "Typed later"
        later.editFailed("last")
        XCTAssertEqual(later.composer.draft, "Typed later\n\nLast words")
    }
    /// Risk: a message that the home never took, or that was withdrawn there, keeps its question
    /// mark, and each change at the home asks for it again.
    func testNoRecordAndAWithdrawalSettleAMessageThatMayHaveArrived() async throws {
        var clock = Date.now
        let outbox = Outbox(store: store, now: { clock })
        for id in ["never-came", "withdrawn"] {
            try store.outgoing.enqueue(message(id), server: server)
            try store.outgoing.beginAttempt(server: server, id: id)
            _ = try store.outgoing.countUnsettledAttempt(server: server, id: id, bound: 1, note: "Reply lost", now: clock)
        }
        OfflineProtocol.state.ownerOutcomes = ["withdrawn": ["outcome": "discarded"]]
        OfflineProtocol.state.missingOwnerSends = ["never-came"]
        await outbox.readOpenResults(api: api)
        XCTAssertNil(outbox.work(server, id: "withdrawn"))
        XCTAssertEqual(try store.outgoing.summary(server: server, id: "never-came")?.possiblyArrived, true, "Its request can still be on its way")
        clock += 61
        await outbox.readOpenResults(api: api)
        let settled = try XCTUnwrap(store.outgoing.summary(server: server, id: "never-came"))
        XCTAssertEqual(settled.messageState(banner: nil, now: clock).undelivered?.head, "Not delivered. Your home could not be reached.")
        XCTAssertTrue(try store.outgoing.openResults(server: server).isEmpty)
        XCTAssertTrue(OfflineProtocol.state.writes.isEmpty)
    }
    /// Uncertain, and a fate this build does not know, settle without a resend. They stay not
    /// confirmed, after a day too, until the home says that the message is there.
    func testUncertainAndUnknownFatesSettleOnceUnconfirmedAndNeverResend() async throws {
        var outbox = Outbox(store: store)
        try store.outgoing.enqueue(message("uncertain"), server: server)
        try store.outgoing.enqueue(message("unknown", at: 2), server: server)
        try store.outgoing.enqueue(message("after", at: 3), server: server)
        OfflineProtocol.state.messageFates = ["uncertain": "uncertain", "unknown": "handed_to_a_future_relay"]
        await outbox.drain(api: api)
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.writes, ["uncertain", "unknown", "after"], "Neither is ever resent, and the lane moves on")
        for id in ["uncertain", "unknown"] {
            XCTAssertEqual(outbox.work(server, id: id)?.state, .sent)
            XCTAssertEqual(try store.outgoing.summary(server: server, id: id)?.deliveryUncertain, true)
        }
        _ = try store.outgoing.expire(server: server, now: .now.addingTimeInterval(3 * 24 * 60 * 60))
        XCTAssertEqual(outbox.entries(server).map(\.id), ["uncertain", "unknown"])
        try store.outgoing.confirmDelivered(server: server, ids: ["uncertain"])
        XCTAssertEqual(try store.outgoing.summary(server: server, id: "uncertain")?.possiblyArrived, false)
        XCTAssertNil(try store.outgoing.summary(server: server, id: "uncertain")?.messageState(banner: nil, now: .distantFuture).undelivered)
    }
    // MARK: The message box

    private func chat(_ conversation: String? = "conversation",
                      imageWorkStarted: @escaping @Sendable () -> Void = {}) -> (model: ConversationModel, outbox: Outbox) {
        let outbox = Outbox(store: store)
        let model = ConversationModel(outbox: outbox, imageWorkStarted: imageWorkStarted)
        model.conversationID = conversation
        model.restore(owner: .ticket("ticket"), api: api)
        return (model, outbox)
    }
    private func configuration(_ json: String) throws -> ConversationConfiguration {
        try APIClient.decoder().decode(ConversationConfiguration.self, from: Data(json.utf8))
    }
    private func settle(_ model: ConversationModel? = nil) async throws {
        for _ in 0..<500 {
            if try store.outgoing.runnable(server: server).isEmpty { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertTrue(try store.outgoing.runnable(server: server).isEmpty, "Every saved message has an answer")
        model?.syncOutbox()
    }
    private func send(_ words: String, from model: ConversationModel) async throws -> String {
        model.composer.draft = words
        let sent = await model.send(to: .ticket("ticket"))
        XCTAssertTrue(sent, "A send succeeds when it is saved")
        let id = try XCTUnwrap(model.outgoing.last?.id)
        try await settle(model)
        return id
    }
    private func row(_ key: String, _ sequence: Int, kind: String = "prompt", text: String = "Hello", sender: String? = nil) -> [String: Any] {
        var row: [String: Any] = ["kind": "row", "key": key, "source_sequence": sequence, "order": ["sequence": sequence, "slot": 0],
            "body": ["kind": "inline", "value": ["kind": kind, "content": [["piece": "text", "text": text]]]]]
        if let sender { row["sender_message_id"] = sender }
        return row
    }

    func testAcceptedMessageReconcilesBySenderIDWithoutDuplicate() async throws {
        let (model, _) = chat(nil)
        OfflineProtocol.state.createdConversation = "created"
        let id = try await send("Hello", from: model)
        let created = try store.outgoing.summary(server: server, id: id)?.conversationID
        XCTAssertEqual(created, "created")
        model.selectConversation(created)
        XCTAssertEqual(model.outgoing.map(\.id), [id])
        OfflineProtocol.state.viewItems = [row("e1", 1, sender: id)]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.items.first?.id, id)
        XCTAssertTrue(model.outgoing.isEmpty)
    }

    /// Risk: the User's own send leaves them where they were reading, so the message lands out of
    /// sight. Each send that draws a message is a move to the end, as on the web, including one
    /// whose delivery is not yet known.
    func testEachOwnSendThatDrawsAMessageIsAMoveToTheEnd() async throws {
        let (model, _) = chat()
        model.composer.draft = " \n "
        let blank = await model.send(to: .ticket("ticket"))
        XCTAssertFalse(blank)
        XCTAssertEqual(model.ownSends, 0, "A send that draws nothing moves nothing")
        model.composer.draft = "First"
        _ = await model.send(to: .ticket("ticket"))
        XCTAssertEqual(model.ownSends, 1, "A saved send counts at once")
        XCTAssertEqual(model.rows.map(\.text), ["First"])
        try await settle(model)
        OfflineProtocol.state.messageAnswer = ["fate": "uncertain"]
        _ = try await send("Second", from: model)
        XCTAssertEqual(model.ownSends, 2, "An uncertain send drew its message too")
        XCTAssertEqual(model.rows.map(\.text), ["First", "Second"])
    }

    // The single-page retry does not prove that a second page survives storage or reaches an older home as words.
    func testPageReplyKeepsBothAnswersThroughRefusal() async throws {
        let (model, _) = chat()
        var scopes: [AnswersScope] = []
        defer { for scope in scopes { KeptAnswers.shared.forget(scope) } }
        for sequence in [4, 8] {
            let url = api.baseURL.appendingPathComponent("api/conversation/conversations/conversation/files/page_\(sequence)_0")
            let link = try XCTUnwrap(ConversationFileLink(url, baseURL: api.baseURL, label: "Poster.html").flatMap(MessagePageLink.init))
            let scope = AnswersScope(server: server, page: link)
            scopes.append(scope)
            model.pages.offer(link, active: true)
            let choice = try XCTUnwrap(PageAnswers.Message(["title": "Poster", "form": 1, "hidden": [String](),
                "fields": [["Size", ["A\(sequence)"]]], "initial": [[Any]]()]))
            KeptAnswers.shared.hear(choice, in: scope, page: link.address, name: "")
            if sequence == 4 {
                try XCTUnwrap(model.replyAnswers.tiles.first).remove()
                XCTAssertTrue(model.replyAnswers.tiles.isEmpty)
                let other = try XCTUnwrap(PageAnswers.Message(["title": "Poster", "form": 1, "hidden": [String](),
                    "fields": [["Size", ["A2"]]], "initial": [[Any]]()]))
                KeptAnswers.shared.hear(other, in: scope, page: link.address, name: "")
                KeptAnswers.shared.hear(choice, in: scope, page: link.address, name: "")
                XCTAssertEqual(model.replyAnswers.tiles.count, 1)
            }
        }
        let card = AnswersScope(server: server, owner: .ticket("ticket"), reviewMessageID: "card")
        XCTAssertEqual(model.pages.reply(in: card, conversationID: "conversation", only: 8).pages.map(\.key), ["8:0"])
        let stub = OfflineProtocol.state
        stub.messageAnswer = ["fate": "refused", "refusal_reason": "backend_did_not_start"]
        let original = try await send("Window", from: model)
        XCTAssertEqual(model.replyAnswers.tiles.count, 2)
        stub.messageAnswer = nil
        await model.retry(original)
        try await settle(model)
        XCTAssertTrue(model.replyAnswers.tiles.isEmpty)
        let (reopened, _) = chat()
        XCTAssertEqual(Set(reopened.pages.sent.keys), ["4:0", "8:0"], "A home without multi-page status still has both local answers")
        XCTAssertEqual(stub.messageBodies.count, 2)
        for (_, data) in stub.messageBodies {
            let body = try JSONSerialization.jsonObject(with: data) as! [String: Any]
            XCTAssertNil(body["answers_page"])
            XCTAssertEqual((body["answers_pages"] as? [Any])?.count, 2)
            XCTAssertEqual(body["owner_finished_sequences"] as? [Int], [4, 8])
            XCTAssertEqual(body["owner_read_through_sequence"] as? Int, 0)
            let text = try XCTUnwrap((body["content"] as? [[String: Any]])?.first?["text"] as? String)
            let bubble = ReplyAnswers.split(text)
            XCTAssertEqual(bubble.words, "Window")
            XCTAssertEqual(bubble.tiles.flatMap(\.sections).flatMap(\.answers).map(\.words), ["A4", "A8"])
        }
    }

    func testExplicitRefusalRetriesInPlaceWithNewDeliveryIdentity() async throws {
        let (model, _) = chat()
        OfflineProtocol.state.messageAnswer = ["fate": "refused", "refusal_reason": "backend_did_not_start"]
        let original = try await send("Hello", from: model)
        XCTAssertEqual(model.rows.first?.messageID, original)
        XCTAssertEqual(model.rows.first?.undelivered?.sign.action, .tryAgain)
        XCTAssertEqual(model.composer.draft, "", "The words stay in the bubble")
        XCTAssertNil(model.composer.sendError)
        OfflineProtocol.state.messageAnswer = nil
        await model.retry(original)
        try await settle(model)
        let next = try XCTUnwrap(model.outgoing.first?.id)
        XCTAssertNotEqual(next, original)
        XCTAssertEqual(model.rows.map(\.id), [original], "The bubble keeps its place")
        XCTAssertEqual(OfflineProtocol.state.writes, [original, next])
        OfflineProtocol.state.viewItems = [row("e1", 1, kind: "prompt_refused", sender: original),
            row("e2", 2, kind: "agent_message", text: "A new reply"), row("e3", 3, sender: next)]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.rows.map(\.id), ["e2", original],
                       "The resend keeps its bubble's identity and draws where the server recorded it, as on the web")
        XCTAssertEqual(model.latestMessage?.text, "Hello")
    }

    func testRetryUploadsTheFileAgainWithoutDuplicatingFilenameInText() async throws {
        let (model, _) = chat()
        model.composer.attachments = [.init(piece: "file", data: "YQ==", mediaType: "text/plain", fileName: "note.txt")]
        OfflineProtocol.state.messageAnswer = ["fate": "refused", "refusal_reason": "backend_did_not_start"]
        let id = try await send("Read this", from: model)
        OfflineProtocol.state.messageAnswer = nil
        await model.retry(id)
        try await settle(model)
        XCTAssertEqual(OfflineProtocol.state.messageBodies.count, 2)
        let body = try json(XCTUnwrap(OfflineProtocol.state.messageBodies.last?.1))
        let content = try XCTUnwrap(body["content"] as? [[String: Any]])
        XCTAssertEqual(content.count, 2)
        XCTAssertEqual(content.first?["text"] as? String, "Read this")
        XCTAssertEqual(content.last as NSDictionary?, ["piece": "attachment_upload", "upload_id": "upload-2"])
        XCTAssertEqual(OfflineProtocol.state.reservedFiles, ["note.txt 1", "note.txt 1"])
        XCTAssertTrue(model.composer.attachments.isEmpty)
    }

    /// The server dropped a message that was out of date. The outbox never sends it again by
    /// itself. The User can.
    func testSuppressedDeliveryIsExplicitAndDoesNotRetry() async throws {
        let (model, outbox) = chat()
        OfflineProtocol.state.messageAnswer = ["fate": "suppressed", "reason": "no longer current"]
        let id = try await send("Stale notice", from: model)
        XCTAssertEqual(model.rows.first?.undelivered?.head, "Not delivered. No longer current.")
        XCTAssertEqual(model.rows.first?.undelivered?.sign.action, .tryAgain)
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.writes, [id])
    }

    /// A send answers at acceptance; its later outcome arrives as a receipt, even outside the loaded window.
    func testReceiptSettlesAcceptedMessageEvenOutsideLoadedWindow() async throws {
        let (model, _) = chat()
        let id = try await send("Hello", from: model)
        XCTAssertNil(model.rows.first?.note, "Acceptance shows no status")
        OfflineProtocol.state.viewReceipts = [id: "prompt_uncertain"]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.rows.first?.saved?.deliveryUncertain, true)
        XCTAssertNil(model.rows.first?.undelivered, "It says nothing in its first minute")
        OfflineProtocol.state.viewReceipts = [id: "prompt_refused"]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.rows.first?.undelivered?.title, "Not delivered")
        XCTAssertEqual(model.rows.first?.saved?.deliveryUncertain, false)
        OfflineProtocol.state.viewReceipts = [id: "prompt_discarded"]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.rows.first?.note, "discarded without being delivered")
        XCTAssertEqual(OfflineProtocol.state.writes, [id], "A receipt never resends by itself")
    }

    func testQueueKeepsOneVisualIdentityThroughDelivery() async throws {
        let (model, _) = chat()
        model.deliveryMode = "queue"
        let id = try await send("Hello", from: model)
        XCTAssertEqual(try json(XCTUnwrap(OfflineProtocol.state.messageBodies.first?.1))["mode"] as? String, "queue")
        XCTAssertNil(model.rows.first?.note)
        XCTAssertEqual(model.latestMessage?.id, id)
        OfflineProtocol.state.viewItems = [row("e1", 1, sender: id)]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.rows.map(\.id), [id])
        XCTAssertNil(model.rows.first?.note)
        XCTAssertEqual(model.latestMessage?.text, "Hello")
    }

    func testQueuePromotionSuppressionIsShown() async throws {
        let (model, _) = chat()
        let id = try await send("Hello", from: model)
        func change(_ json: String) throws -> ConversationHeldChange {
            try APIClient.decoder().decode(ConversationHeldChange.self, from: Data(json.utf8))
        }
        // A successful HTTP response can still leave the message in the queue.
        XCTAssertFalse(try change(#"{"promoted":true,"fate":"queued"}"#).succeeded)
        XCTAssertFalse(try change(#"{"promoted":false}"#).succeeded)
        XCTAssertTrue(try change(#"{"promoted":true,"fate":"injected"}"#).succeeded)
        let suppressed = try change(#"{"promoted":true,"fate":"suppressed","reason":"no longer current"}"#)
        XCTAssertFalse(suppressed.succeeded)
        model.applyHeldChange(suppressed, senderID: id)
        XCTAssertEqual(model.rows.first?.undelivered?.head, "Not delivered. No longer current.")
    }

    func testRequestKeepsQueueModeUntilCurrentStatusClearsIt() async throws {
        let (model, _) = chat()
        let current = try APIClient.decoder().decode(ConversationStatus.self, from: Data(
            #"{"authority":"current","turn_running":true,"rest":{"plan_progress":{}},"pending_permission":{"kind":"permission","request_id":"p","row_key":"row","source_sequence":1}}"#.utf8))
        XCTAssertEqual(model.effectiveDeliveryMode, "steer")
        model.status = current
        XCTAssertEqual(model.effectiveDeliveryMode, "queue")
        model.endTail(generation: model.beginTail())
        XCTAssertEqual(model.status?.authority, "stale")
        _ = try await send("After the turn", from: model)
        XCTAssertEqual(try json(XCTUnwrap(OfflineProtocol.state.messageBodies.last?.1))["mode"] as? String, "queue")
        model.status = current
        model.deliveryMode = "send_now"
        XCTAssertEqual(model.effectiveDeliveryMode, "send_now")
        model.deliveryMode = "steer"
        model.status?.pendingPermission = nil
        XCTAssertEqual(model.effectiveDeliveryMode, "steer")
    }

    // Only a real model change is named in a send, because the server holds a message that names
    // a model until a new turn.
    func testSendCarriesOnlyARealModelChange() async throws {
        func runs(_ model: String) throws -> ConversationConfiguration {
            try configuration(#"{"backend_key":"claude","model":"MODEL","reasoning_effort":"medium"}"#.replacingOccurrences(of: "MODEL", with: model))
        }
        let (model, outbox) = chat()
        func sent(_ words: String, from model: ConversationModel) async throws -> (ConversationSend, NSDictionary) {
            let id = try await send(words, from: model)
            return (try XCTUnwrap(outbox.work(server, id: id)?.message), try json(XCTUnwrap(OfflineProtocol.state.messageBodies.last?.1)))
        }
        model.applyConfiguration(try runs("opus"))
        model.applyConfiguration(try runs("opus-next"))
        XCTAssertEqual(model.selectedModel, "opus-next")
        let (steer, _) = try await sent("Steer this", from: model)
        XCTAssertEqual(steer.mode, "steer")
        XCTAssertNil(steer.model)
        XCTAssertNil(steer.reasoningEffort)
        model.selectedModel = "sonnet"
        let (change, changeBody) = try await sent("Switch", from: model)
        XCTAssertEqual(change.model, "sonnet")
        XCTAssertNil(change.reasoningEffort)
        XCTAssertNil(change.backendKey)
        XCTAssertNil(changeBody["reasoning_effort"])
        XCTAssertNil(changeBody["backend_key"])
        model.reasoningEffort = nil
        let (reset, resetBody) = try await sent("Reset effort", from: model)
        XCTAssertTrue(reset.reasoningEffortIsSet, "The saved message keeps a level that was taken away")
        XCTAssertTrue(resetBody["reasoning_effort"] is NSNull)
        let creation = ConversationModel(outbox: outbox)
        creation.restore(owner: .manager("new"), api: api)
        creation.applyConfiguration(try runs("opus"))
        creation.composer.draft = "Start"
        _ = await creation.send(to: .manager("new"))
        let start = try XCTUnwrap(creation.outgoing.last.flatMap { outbox.work(server, id: $0.id)?.message })
        XCTAssertEqual(start.backendKey, "claude")
        XCTAssertEqual(start.model, "opus")
        XCTAssertEqual(start.reasoningEffort, "medium")
        try await settle(creation)
    }

    // A refresh while a turn is running must neither drop the new account nor interrupt the old one.
    func testAccountChoiceSurvivesRefreshAndRefusalInTheSameConversation() async throws {
        let (model, _) = chat()
        let current = try configuration(#"{"backend_key":"claude","account_id":"claude","model":"alias","reasoning_effort":"high"}"#)
        model.applyConfiguration(current)
        model.status = try APIClient.decoder().decode(ConversationStatus.self, from: Data(
            #"{"authority":"current","turn_running":true,"rest":{"plan_progress":{}}}"#.utf8))
        let card = try ConversationTests.modelCard()
        let choice = ModelChoice(backend: "claude@acc_work", model: "alias", effort: "high")
        model.choose(choice, on: card, account: "acc_work")
        model.applyConfiguration(current)
        OfflineProtocol.state.messageAnswer = ["fate": "refused", "refusal_reason": "backend_did_not_start"]
        let original = try await send("Read this", from: model)
        let first = try json(XCTUnwrap(OfflineProtocol.state.messageBodies.last?.1))
        XCTAssertEqual(first["conversation_id"] as? String, "conversation")
        XCTAssertEqual(first["mode"] as? String, "queue")
        XCTAssertEqual(first["account_id"] as? String, "acc_work")
        XCTAssertEqual(first["model"] as? String, "alias")
        XCTAssertEqual(first["reasoning_effort"] as? String, "high")
        OfflineProtocol.state.messageAnswer = nil
        model.choose(ModelChoice(backend: "claude@acc_studio", model: "alias", effort: "high"), on: card, account: "acc_studio")
        await model.retry(original)
        try await settle(model)
        let retry = try json(XCTUnwrap(OfflineProtocol.state.messageBodies.last?.1))
        XCTAssertEqual(retry["account_id"] as? String, "acc_studio")
        XCTAssertEqual(retry["content"] as? NSArray, first["content"] as? NSArray)
        model.applyConfiguration(try configuration(#"{"backend_key":"claude","account_id":"acc_studio","model":"alias","reasoning_effort":"high"}"#))
        XCTAssertFalse(model.switchingAccount)
        XCTAssertEqual(model.effectiveDeliveryMode, "steer")
    }

    // A refresh can overwrite the picked program when both programs have a model with the same name.
    func testProgramChangeStaysWithTheNextMessage() async throws {
        let (model, _) = chat()
        let current = try configuration(#"{"backend_key":"codex","account_id":"codex","model":"alias","reasoning_effort":"high"}"#)
        model.applyConfiguration(current)
        let card = try ConversationTests.modelCard()
        model.choose(ModelChoice(backend: "claude", model: "alias", effort: "high"), on: card, account: "claude")
        model.applyConfiguration(current)
        _ = try await send("Continue", from: model)
        let body = try json(XCTUnwrap(OfflineProtocol.state.messageBodies.last?.1))
        XCTAssertEqual(body["conversation_id"] as? String, "conversation")
        XCTAssertEqual(body["backend_key"] as? String, "claude")
        XCTAssertEqual(body["account_id"] as? String, "claude")
        XCTAssertEqual(body["model"] as? String, "alias")
    }

    // Risk: a new reasoning level alone names the default model, which pins a chat that runs
    // on no named model and holds the message until a new turn.
    func testReasoningChangeKeepsAnUnnamedModelUnnamed() async throws {
        let card = try ConversationTests.modelCard()
        let (model, outbox) = chat()
        model.applyConfiguration(try configuration(#"{"backend_key":"claude","reasoning_effort":"low"}"#))
        model.choose(ModelChoice(backend: "claude", model: "alias", effort: "high"), on: card)
        let id = try await send("Think harder", from: model)
        let message = try XCTUnwrap(outbox.work(server, id: id)?.message)
        XCTAssertNil(message.model)
        XCTAssertEqual(message.reasoningEffort, "high")
        // The other model only offers low. The next request must clear high, not pick low.
        var picks = ModelChoice(backend: "claude", model: "alias", effort: "high")
        picks.model = "other"
        picks.dropMissingEffort(in: [card])
        model.choose(picks, on: card)
        _ = try await send("Change model", from: model)
        let body = try json(XCTUnwrap(OfflineProtocol.state.messageBodies.last?.1))
        XCTAssertEqual(body["model"] as? String, "other", "A real choice is still named")
        XCTAssertTrue(body["reasoning_effort"] is NSNull)
    }

    func testPhotoPreparationRunsOffMainActorAndAcceptedPhotosAreNotPreparedAgain() async throws {
        let probe = PhotoPreparationProbe()
        let (model, _) = chat(imageWorkStarted: { probe.observe() })
        let photo = try ConversationTests.heicPhoto()
        let attachment = Task {
            await model.composer.attachPhoto(fileName: "Picture.heic") {
                XCTAssertFalse(Thread.isMainThread, "Camera encoding must use the same background intake boundary")
                return photo
            }
        }
        await fulfillment(of: [probe.started], timeout: 3)
        defer { probe.release() }
        XCTAssertTrue(model.preparingPhoto)
        XCTAssertEqual(model.composer.filesInPreparation.map(\.fileName), ["Picture.heic"])
        model.composer.draft = "The main actor remains available"
        let sentDuringPreparation = await model.send(to: .ticket("ticket"))
        XCTAssertFalse(sentDuringPreparation)
        XCTAssertTrue(try store.outgoing.allSummaries(server: server).isEmpty, "Nothing was saved to send")
        probe.release()
        let attached = await attachment.value
        XCTAssertTrue(attached)
        XCTAssertFalse(model.preparingPhoto)
        XCTAssertFalse(probe.usedMainThread)
        XCTAssertEqual(probe.count, 1)
        let second = await model.composer.attach(try ConversationTests.jpegPhoto(size: 16), type: .jpeg, fileName: "Normal.jpg")
        XCTAssertTrue(second)
        XCTAssertEqual(probe.count, 2, "Adding a photo must not decode the accepted first photo again")
        _ = try await model.composer.preparedContent()
        _ = try await model.composer.preparedContent()
        XCTAssertEqual(probe.count, 2, "Send capture must reuse accepted photo preparation")
        XCTAssertEqual(model.composer.draft, "The main actor remains available")
    }

    func testLensChangeOrFirstConversationIDDuringPhotoPreparationSendsOnce() async throws {
        for initialID in ["conversation", nil] {
            let priorWrites = OfflineProtocol.state.writes.count
            let probe = PhotoPreparationProbe()
            let (model, _) = chat(initialID, imageWorkStarted: { probe.observe() })
            model.composer.attachments = [.init(piece: "image", data: try ConversationTests.heicPhoto().base64EncodedString(),
                mediaType: "image/heic", fileName: "Restored.heic")]
            model.composer.draft = "Original"
            let send = Task { await model.send(to: .ticket("ticket")) }
            await fulfillment(of: [probe.started], timeout: 3)
            if initialID == nil { model.selectConversation("conversation") }
            else { model.lens = .team }
            probe.release()
            let accepted = await send.value
            XCTAssertTrue(accepted)
            try await settle(model)
            XCTAssertEqual(OfflineProtocol.state.writes.count, priorWrites + 1)
            let body = try json(XCTUnwrap(OfflineProtocol.state.messageBodies.last?.1))
            XCTAssertEqual(body["conversation_id"] as? String, "conversation")
            XCTAssertEqual(model.composer.draft, "")
        }
    }

    func testRestoredPhotoPreparationCannotSendAfterDraftOrDestinationChanges() async throws {
        for change in ["draft", "destination", "file"] {
            let probe = PhotoPreparationProbe()
            let (model, _) = chat("original", imageWorkStarted: { probe.observe() })
            model.composer.attachments = [.init(piece: "image", data: try ConversationTests.heicPhoto().base64EncodedString(),
                mediaType: "image/heic", fileName: "Restored.heic")]
            model.composer.draft = "Original"
            let original = model.composer.attachments
            let send = Task { await model.send(to: .ticket("ticket")) }
            await fulfillment(of: [probe.started], timeout: 3)
            defer { probe.release() }
            XCTAssertTrue(model.preparingPhoto)
            let release = DispatchSemaphore(value: 0)
            var pick: Task<Bool, Never>?
            if change == "draft" { model.composer.draft = "New words" }
            else if change == "destination" { model.selectConversation("new-destination") }
            else {
                let started = expectation(description: "Another file is in preparation")
                pick = Task {
                    await model.composer.attachFile(URL(fileURLWithPath: "/late.txt"), type: .plainText, fileSize: { _ in 4 }, copy: { _, copy in
                        started.fulfill(); _ = release.wait(timeout: .now() + 5); try Data("Late".utf8).write(to: copy)
                    })
                }
                await fulfillment(of: [started], timeout: 5)
            }
            probe.release()
            let accepted = await send.value
            release.signal()
            _ = await pick?.value
            XCTAssertFalse(accepted)
            XCTAssertEqual(model.composer.draft, change == "draft" ? "New words" : "Original")
            if change == "draft" { XCTAssertEqual(model.composer.attachments, original) }
            XCTAssertEqual(model.composer.sendError, change == "draft" ? ComposerDraft.changedBeforeSend : nil)
            XCTAssertFalse(model.preparingPhoto)
            XCTAssertTrue(try store.outgoing.allSummaries(server: server).isEmpty, "Nothing was saved to send")
        }
    }

    /// Risk: the queue change works, the read after it fails, and the box says that the change failed.
    func testAQueueChangeThatWorkedShowsNoErrorWhenTheNextReadFails() async throws {
        let (model, _) = chat()
        model.applyConfiguration(try configuration(#"{"backend_key":"codex","held_prompts":[{"held_prompt_id":"held","sender_message_id":"queued","text":"Queued"}]}"#))
        let prompt = try XCTUnwrap(model.heldPrompts.first)
        var succeeded = 0
        func change() async { await model.changeQueue(prompt, .sendNow, owner: .ticket("ticket"), using: api) { succeeded += 1 } }

        await change()
        XCTAssertEqual(succeeded, 0)
        XCTAssertNotNil(model.composer.sendError, "A change that did not reach the server says so")

        OfflineProtocol.state.heldChange = #"{"promoted":false}"#
        await change()
        XCTAssertEqual(succeeded, 0, "The server took the line in the same moment")
        XCTAssertNil(model.composer.sendError)

        OfflineProtocol.state.heldChange = #"{"promoted":true,"fate":"started"}"#
        OfflineProtocol.state.configuration = "{}"
        await change()
        XCTAssertEqual(succeeded, 1)
        XCTAssertNil(model.composer.sendError, "The change worked")
        XCTAssertNotNil(model.error, "The read that failed reports as a read")
    }

    /// Risk: a message that another device queued left the screen between the queue and its row, or
    /// showed as the User's own words, because the outbox rebuilt a list that it does not own.
    func testAMessageFromAnotherDeviceStaysOnScreenFromTheQueueToItsRow() async throws {
        let (model, _) = chat()
        model.lens = .team
        let words = #""sender_message_id":"desk","sender_label":"Release notes","sender":{"kind":"ticket","id":"t_1"},"text":"Desk""#
        func read(_ queue: String, latest: Int, revision: Int) throws {
            model.applyConfiguration(try configuration(#"{"backend_key":"codex","latest_sequence":\#(latest),\#(queue)}"#), revision: revision)
        }
        func shown() -> [String] {
            model.waitingPrompts.map { "tray: \($0.queueSender ?? "User")" } + model.rows.map { "thread: \($0.own ? "User" : $0.senderLabel ?? "")" }
        }
        func frame(_ from: Int, to: Int, _ rows: [[String: Any]]) async throws {
            let json: [String: Any] = ["from_sequence": from, "coverage": ["through_sequence": to], "lens": "team", "upserts": rows,
                "scope_changes": [["scope": ["kind": "timeline", "key": NSNull()], "item_keys": rows.map { $0["key"]! }, "removed_keys": []]],
                "removed_keys": [], "invalidated_scopes": [],
                "status": ["authority": "current", "turn_running": true, "rest": ["plan_progress": [:]]]]
            let applied = await model.applyTail(.changes(try APIClient.decoder().decode(ConversationTailChanges.self, from: JSONSerialization.data(withJSONObject: json))), using: api)
            XCTAssertTrue(applied)
        }
        model.beginTail()
        let opening = #"{"supported_lenses":["focus","team","full"],"coverage":{"through_sequence":1},"page":{"items":[]},"status":{"authority":"current","turn_running":true,"rest":{"plan_progress":{}}}}"#
        let opened = await model.applyTail(.snapshot(try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(opening.utf8))), using: api)
        XCTAssertTrue(opened)

        try read(#""held_prompts":[{"held_prompt_id":"held",\#(words)}]"#, latest: 1, revision: 4)
        XCTAssertEqual(shown(), ["tray: Release notes"])
        model.lens = .focus
        XCTAssertEqual(shown(), [], "The tray follows the lens, as on the web")
        model.lens = .team
        // While the agent starts, an older home names the message in neither list.
        try read(#""held_prompts":[]"#, latest: 1, revision: 5)
        XCTAssertEqual(shown(), ["thread: Release notes"])
        try read(#""held_prompts":[],"pending_messages":[{\#(words)}]"#, latest: 1, revision: 5)
        XCTAssertEqual(shown(), ["thread: Release notes"])
        _ = try await send("From this phone", from: model)
        XCTAssertEqual(shown(), ["thread: Release notes", "thread: User"], "An outbox change keeps the other device's message")
        model.lens = .focus
        XCTAssertEqual(shown(), ["thread: User"], "Focus leaves out another agent's message, as it does its row")
        model.lens = .team
        model.beginTail()
        _ = await model.applyTail(.snapshot(try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(opening.utf8))), using: api)
        try read(#""held_prompts":[]"#, latest: 2, revision: 6)
        XCTAssertEqual(shown(), ["thread: Release notes", "thread: User"], "The message stays until the thread has its row")
        var arrived = row("e2", 2, sender: "desk")
        arrived["body"] = ["kind": "inline", "value": ["kind": "prompt", "sender_label": "Release notes", "sender": ["kind": "ticket", "id": "t_1"],
                                                   "content": [["piece": "text", "text": "Desk"]]]]
        try await frame(1, to: 2, [arrived])
        XCTAssertEqual(shown(), ["thread: Release notes", "thread: User"])
        XCTAssertEqual(model.rows.map(\.id).first, "desk", "The row takes the message's place under one ID")
        XCTAssertTrue(model.pendingMessages.isEmpty)
    }

    /// Risk: the phone keeps a message that no read names, and it never leaves. The server counts
    /// one queue change when the agent takes the message and one more for its outcome.
    func testAMessageThatNoReadNamesLeavesWithItsOutcomeOrItsRemoval() throws {
        for removedHere in [false, true] {
            let (model, _) = chat()
            func read(_ queue: String, revision: Int) throws {
                model.applyConfiguration(try configuration(#"{"backend_key":"codex",\#(queue)}"#), revision: revision)
            }
            try read(#""held_prompts":[{"held_prompt_id":"held","sender_message_id":"desk","text":"Desk"}]"#, revision: 4)
            XCTAssertEqual(model.waitingPrompts.count, 1)
            if removedHere {
                model.applyHeldChange(try APIClient.decoder().decode(ConversationHeldChange.self, from: Data(#"{"discarded":true}"#.utf8)), senderID: "desk")
                XCTAssertTrue(model.waitingPrompts.isEmpty)
            }
            try read(#""held_prompts":[]"#, revision: 5)
            XCTAssertEqual(model.rows.map(\.text), removedHere ? [] : ["Desk"])
            try read(#""held_prompts":[]"#, revision: 6)
            XCTAssertTrue(model.rows.isEmpty)
        }
    }

    /// Risk: Edit on a queued message loses its words when the reply is lost or the app closes, or
    /// puts them in the box while the message still waits at the home, so that they go twice.
    func testQueuedEditFillsTheBoxOnceAlsoAfterALostReplyAndARestart() async throws {
        let queue = #"{"backend_key":"codex","held_prompts":[{"held_prompt_id":"held","sender_message_id":"desk","text":"Queued words"}]}"#
        OfflineProtocol.state.configuration = queue
        OfflineProtocol.state.setTicketConversation("conversation")
        var (model, _) = chat()
        model.applyConfiguration(try configuration(queue))
        model.composer.draft = "Typed before"
        await model.editQueued(try XCTUnwrap(model.heldPrompts.first), owner: .ticket("ticket"), using: api)
        XCTAssertEqual(model.composer.draft, "Typed before", "The home did not confirm the removal")
        store = LocalStore(url: storeURL)
        (model, _) = chat()
        OfflineProtocol.state.heldChange = #"{"discarded":true}"#
        OfflineProtocol.state.configuration = #"{"backend_key":"codex","held_prompts":[]}"#
        await model.readConfiguration(.ticket("ticket"), using: api)
        await model.readConfiguration(.ticket("ticket"), using: api)
        XCTAssertEqual(model.composer.draft, "Typed before\n\nQueued words")
        XCTAssertTrue(model.heldPrompts.isEmpty)
        XCTAssertTrue(OfflineProtocol.state.writes.isEmpty)
        XCTAssertEqual(Set(OfflineProtocol.state.queuedEditIDs).count, 1, "Each try is the same edit")

        // The agent took it first: the home says no, and nothing changes.
        model.applyConfiguration(try configuration(queue))
        OfflineProtocol.state.heldChange = #"{"discarded":false}"#
        await model.editQueued(try XCTUnwrap(model.heldPrompts.first), owner: .ticket("ticket"), using: api)
        XCTAssertEqual(model.composer.draft, "Typed before\n\nQueued words")
    }

    /// Risk: a new conversation makes the home refuse the repeated edit, and the phone deletes the
    /// only copy of words that wait in no queue.
    func testQueuedEditThatANewConversationRefusesPutsTheWordsInTheBoxOnce() async throws {
        let model = try await refusedEditAfterANewConversation(queue: #"{"backend_key":"codex","held_prompts":[]}"#)
        await model.readConfiguration(.ticket("ticket"), using: api)
        XCTAssertEqual(model.composer.draft, "Typed before\n\nQueued words")
    }

    /// Risk: the same refusal for a message that moved to the new conversation puts its words in the
    /// box too, so that they go twice.
    func testQueuedEditRefusedForAMessageThatStillWaitsLeavesItThere() async throws {
        let model = try await refusedEditAfterANewConversation(queue: Self.queuedWords)
        XCTAssertEqual(model.composer.draft, "Typed before")
        XCTAssertEqual(model.heldPrompts.map(\.senderMessageId), ["desk"])
    }

    private static let queuedWords = #"{"backend_key":"codex","held_prompts":[{"held_prompt_id":"held","sender_message_id":"desk","text":"Queued words"}]}"#

    /// Edit loses its answer, the Worker gets a new conversation, and the home refuses the repeat.
    private func refusedEditAfterANewConversation(queue: String) async throws -> ConversationModel {
        OfflineProtocol.state.configuration = Self.queuedWords
        let (model, _) = chat()
        model.applyConfiguration(try configuration(Self.queuedWords))
        model.composer.draft = "Typed before"
        await model.editQueued(try XCTUnwrap(model.heldPrompts.first), owner: .ticket("ticket"), using: api)
        OfflineProtocol.state.setTicketConversation("next")
        OfflineProtocol.state.heldStatus = 409
        OfflineProtocol.state.heldChange = #"{"error":{"message":"the conversation is not the Ticket's active conversation"}}"#
        OfflineProtocol.state.configuration = queue
        model.selectConversation("next")
        await model.readConfiguration(.ticket("ticket"), using: api)
        return model
    }

    /// Risk: a message from Review that the home took and refused later, or one that possibly
    /// arrived, never gets its final result, because no chat is open.
    func testOpenResultsAreReadOnceAndNothingIsSent() async throws {
        let outbox = Outbox(store: store)
        var review = message("review"); review.message?.ownerReadThroughSequence = 3
        try store.outgoing.enqueue(review, server: server)
        try store.outgoing.enqueue(message("doubt", at: 2), server: server)
        OfflineProtocol.state.messageFates = ["doubt": "uncertain"]
        await outbox.drain(api: api)
        OfflineProtocol.state.ownerOutcomes = ["review": ["outcome": "refused", "refusal_reason": "attachment_not_supported", "reason": "raw words"],
                                               "doubt": ["outcome": "delivered"]]
        let writes = OfflineProtocol.state.writes
        await outbox.readOpenResults(api: api)
        XCTAssertEqual(outbox.work(server, id: "review")?.state, .failed)
        XCTAssertEqual(outbox.work(server, id: "review")?.note, Undelivered.note("Not delivered", ConversationDelivery.refusalText("attachment_not_supported")))
        XCTAssertEqual(try store.outgoing.summary(server: server, id: "doubt")?.possiblyArrived, false)
        XCTAssertTrue(try store.outgoing.openResults(server: server).isEmpty)
        XCTAssertEqual(OfflineProtocol.state.writes, writes)
    }

    /// Risk: a machine without the agent refuses the first message of a chat, the home removes the
    /// conversation, and the message looks sent or is gone.
    func testARefusedFirstMessageStaysWithTheReasonOfTheHome() async throws {
        let outbox = Outbox(store: store)
        OfflineProtocol.state.createdConversation = "removed"
        try store.outgoing.enqueue(message("first", conversation: nil), server: server)
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: "first")?.state, .sent)
        let sentence = "Claude Code is not installed on this machine."
        OfflineProtocol.state.ownerOutcomes = ["first": ["outcome": "refused", "refusal_reason": "backend_did_not_start",
                                                         "refusal_code": "agent_not_installed", "reason": sentence]]
        await outbox.readOpenResults(api: api)
        let owner = try XCTUnwrap(outbox.work(server, id: "first")?.owner)
        let shown = try XCTUnwrap(store.outgoing.conversationSummaries(server: server, owner: owner, conversationID: nil).first)
        XCTAssertEqual(shown.id, "first")
        XCTAssertTrue(shown.refused)
        XCTAssertTrue(shown.note.contains(sentence), shown.note)
        XCTAssertFalse(shown.wordsInBox, "The words stay in the bubble")
        let resend = await outbox.retry("first", api: api)
        await outbox.drain(api: api)
        let sent = try XCTUnwrap(OfflineProtocol.state.messageBodies.last)
        XCTAssertEqual(sent.0, resend)
        XCTAssertNil(try json(sent.1)["conversation_id"], "The removed conversation cannot take it")
    }

    /// Risk: after the update, a message that an older build could not confirm looks delivered.
    func testAnOlderBuildsUnconfirmedNoteBecomesASavedFact() throws {
        try store.outgoing.enqueue(message("old"), server: server)
        try store.outgoing.settle(server: server, id: "old", state: .sent, note: "Delivery unconfirmed")
        store = LocalStore(url: storeURL)
        let saved = try XCTUnwrap(store.outgoing.summary(server: server, id: "old"))
        XCTAssertTrue(saved.deliveryUncertain)
        XCTAssertNil(saved.expiresAt)
        XCTAssertEqual(saved.note, "")
    }

    /// Risk: this phone's own messages always draw after those of other devices, and then trade
    /// places when the rows arrive.
    func testMessagesWithoutRowsKeepTheServersOrder() async throws {
        let (model, _) = chat()
        let own = try await send("Phone", from: model)
        for order in [[own, "desk"], ["desk", own]] {
            let waiting = order.map { #"{"sender_message_id":"\#($0)","text":"\#($0 == own ? "Phone" : "Desk")"}"# }.joined(separator: ",")
            model.applyConfiguration(try configuration(#"{"backend_key":"codex","pending_messages":[\#(waiting)]}"#))
            XCTAssertEqual(model.rows.map(\.id), order)
        }
    }

    /// Risk: another read brings the new queue facts first, so the next frame sees no change and
    /// the queue on screen stays old.
    func testAFrameReadsAQueueChangeThatAnotherReadBroughtFirst() async throws {
        let (model, _) = chat()
        func reads() -> Int { OfflineProtocol.state.requests.count }
        func frame(_ first: Bool = false) async throws {
            model.followConfiguration(.ticket("ticket"), using: api, firstFrame: first) { true }
            try await Task.sleep(for: .milliseconds(200))
        }
        OfflineProtocol.state.configuration = #"{"backend_key":"codex","held_prompts":[{"held_prompt_id":"held","sender_message_id":"desk","text":"Desk"}]}"#
        try await frame(true)
        XCTAssertEqual(model.waitingPrompts.count, 1)
        let quiet = reads()
        try await frame()
        XCTAssertEqual(reads(), quiet, "A frame with the same facts reads nothing")
        OfflineProtocol.state.viewStatus = ["authority": "current", "turn_running": true, "waiting_messages_revision": 7, "rest": ["plan_progress": [:]]]
        OfflineProtocol.state.configuration = #"{"backend_key":"codex","held_prompts":[]}"#
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.status?.waitingMessagesRevision, 7)
        XCTAssertEqual(model.waitingPrompts.count, 1, "The refresh reads no queue")
        try await frame()
        XCTAssertTrue(model.waitingPrompts.isEmpty)
    }

    /// Risk: the phone cannot save the box's files, so the next file starts from the older saved
    /// list and removes the files that the User sees.
    func testAFileAfterAFailedSaveKeepsTheFilesThatThePageShows() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = LocalStore(url: directory.appendingPathComponent("test.store"))
        let model = ConversationModel(outbox: Outbox(store: store))
        model.restore(owner: .ticket("ticket"), api: api)
        store.refuseWrites()
        await model.composer.attach(Data("First".utf8), type: .plainText, fileName: "first.txt")
        XCTAssertNotNil(model.composer.sendError)
        store.acceptWrites()
        let added = await model.composer.attachFile(URL(fileURLWithPath: "/second.txt"), type: .plainText, fileSize: { _ in 6 }, copy: { try Data("Second".utf8).write(to: $1) })
        XCTAssertTrue(added)
        XCTAssertEqual(model.composer.attachments.map(\.fileName), ["first.txt", "second.txt"])
    }

    /// Risk: a load that never ends holds the message, and its file comes back after Remove.
    func testRemoveOnAFileInPreparationFreesTheMessageAtOnce() async throws {
        let (model, _) = chat()
        model.composer.draft = "Without the file"
        let started = expectation(description: "The file is in preparation"), release = DispatchSemaphore(value: 0)
        let pick = Task {
            await model.composer.attachFile(URL(fileURLWithPath: "/slow.txt"), type: .plainText, fileSize: { _ in 4 }, copy: { _, copy in
                started.fulfill(); _ = release.wait(timeout: .now() + 5); try Data("Slow".utf8).write(to: copy)
            })
        }
        await fulfillment(of: [started], timeout: 5)
        model.composer.removeInPreparation(try XCTUnwrap(model.composer.filesInPreparation.first?.id))
        XCTAssertFalse(model.preparingPhoto)
        let added = await pick.value
        XCTAssertFalse(added, "The wait ends before the load does")
        let sent = await model.send(to: .ticket("ticket"))
        XCTAssertTrue(sent)
        release.signal()
        try await settle(model)
        XCTAssertTrue(model.composer.attachments.isEmpty)
        XCTAssertNil(model.composer.sendError)
    }

    /// Risk: the phone shows a page as answered for a day after its answer left the queue.
    func testAWithdrawnAnswerOpensItsPageAgainFromEitherDevice() async throws {
        let (model, outbox) = chat()
        func answer(_ id: String) throws {
            var work = message(id)
            work.message?.answersPage = AnsweredPage(sequence: 7, place: 0, fields: [.init(name: "Size", values: ["Small"])])
            work.state = .sent
            try store.outgoing.save(work, server: server)
            model.syncOutbox()
            XCTAssertEqual(Array(model.pages.sent.keys), ["7:0"])
        }
        let removed = try APIClient.decoder().decode(ConversationHeldChange.self, from: Data(#"{"discarded":true}"#.utf8))
        try answer("here")
        model.applyHeldChange(removed, senderID: "here")
        XCTAssertEqual(model.pages.sent, [:])

        try answer("in-chat")
        OfflineProtocol.state.viewReceipts = ["in-chat": "prompt_discarded"]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.pages.sent, [:])

        try answer("elsewhere")
        OfflineProtocol.state.ownerOutcomes = ["elsewhere": ["outcome": "pending"]]
        await outbox.readOpenResults(api: api)
        XCTAssertEqual(try store.outgoing.summary(server: server, id: "elsewhere")?.answersPage, "7:0", "It still waits in the queue")
        OfflineProtocol.state.ownerOutcomes = ["elsewhere": ["outcome": "discarded"]]
        await outbox.readOpenResults(api: api)
        model.syncOutbox()
        XCTAssertEqual(model.pages.sent, [:])
    }

    /// Risk: a queued message from another device is dropped as out of date, and nothing on the
    /// phone says why. The row that the server writes for it gives no reason.
    func testADroppedMessageFromAnotherDeviceSaysWhy() throws {
        let (model, _) = chat()
        model.applyHeldChange(try APIClient.decoder().decode(ConversationHeldChange.self,
            from: Data(#"{"promoted":true,"fate":"suppressed","reason":"no longer current"}"#.utf8)), senderID: "desk")
        XCTAssertEqual(model.composer.sendError, "Not delivered. No longer current")
    }

    /// A message whose row reached the screen once must never draw again by itself, even with no
    /// saved copy of the chat.
    func testSentMessageThatReachedTheTranscriptNeverDrawsAgainByItself() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [OfflineProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://offline-test-\(UUID().uuidString.lowercased()).invalid")!, session: URLSession(configuration: configuration))
        let shared = LocalStore.server(api.baseURL)
        defer {
            try? LocalStore.shared.remove(server: shared, kind: "outbox", ids: Outbox.shared.entries(shared).map(\.id))
            try? LocalStore.shared.remove(server: shared, kind: "settled-messages", id: "conversation")
        }
        try LocalStore.shared.outgoing.enqueue(message("seen"), server: shared)
        try LocalStore.shared.outgoing.enqueue(message("unseen", at: 2), server: shared)
        await Outbox.shared.drain(api: api)
        XCTAssertEqual(Outbox.shared.work(shared, id: "seen")?.state, .sent)
        let model = ConversationModel()
        model.conversationID = "conversation"
        model.restore(owner: .ticket("ticket"), api: api)
        let held = #"{"backend_key":"codex","held_prompts":[{"held_prompt_id":"desk","sender_message_id":"desk","text":"desk"}]}"#
        model.applyConfiguration(try APIClient.decoder().decode(ConversationConfiguration.self, from: Data(held.utf8)))
        func prompt(_ id: String, _ sequence: Int) -> [String: Any] {
            ["kind": "row", "key": "e\(sequence)", "sender_message_id": id, "source_sequence": sequence, "order": ["sequence": sequence, "slot": 0],
             "body": ["kind": "inline", "value": ["kind": "prompt", "content": [["piece": "text", "text": id]]]]]
        }
        OfflineProtocol.state.viewItems = [prompt("seen", 3), prompt("desk", 4)]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.rows.map(\.id), ["seen", "desk", "unseen"], "The server's rows, then the message it has not shown yet")
        OfflineProtocol.state.viewItems = [["kind": "row", "key": "e9", "source_sequence": 9, "order": ["sequence": 9, "slot": 0],
            "body": ["kind": "inline", "value": ["kind": "agent_message", "content": [["piece": "text", "text": "Later reply"]]]]]]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.rows.map(\.text), ["Later reply", "unseen"])
        await LocalStore.shared.flushCache()
        try LocalStore.shared.remove(server: shared, kind: "cache", ids: LocalStore.shared.records(server: shared, kind: "cache").map { String($0.key.split(separator: "\u{1f}").last ?? "") })
        let reopened = ConversationModel()
        reopened.conversationID = "conversation"
        reopened.restore(owner: .ticket("ticket"), api: api)
        XCTAssertEqual(reopened.rows.map(\.id), ["unseen"], "Only a message the server has not shown draws before its rows arrive")
        XCTAssertTrue(reopened.transcriptLoading, "The chat says that its messages are loading")
    }

    /// A message sent from another screen can enter this chat's outbox after its row arrived. It
    /// settles when the outbox loads, so it never draws again by itself.
    func testSentMessageSettlesWhenTheOutboxLoadsAfterItsRow() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [OfflineProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://offline-test-\(UUID().uuidString.lowercased()).invalid")!, session: URLSession(configuration: configuration))
        let shared = LocalStore.server(api.baseURL)
        defer {
            try? LocalStore.shared.remove(server: shared, kind: "outbox", ids: Outbox.shared.entries(shared).map(\.id))
            try? LocalStore.shared.remove(server: shared, kind: "settled-messages", id: "conversation")
        }
        let now = Date().timeIntervalSince1970
        let busy = Dictionary(uniqueKeysWithValues: (0..<400).map { ("other-\($0)", now) })
        try LocalStore.shared.put(server: shared, kind: "settled-messages", id: "conversation", data: JSONEncoder().encode(busy))
        let model = ConversationModel()
        model.conversationID = "conversation"
        model.restore(owner: .ticket("ticket"), api: api)
        OfflineProtocol.state.viewItems = [["kind": "row", "key": "e3", "sender_message_id": "late", "source_sequence": 3, "order": ["sequence": 3, "slot": 0],
            "body": ["kind": "inline", "value": ["kind": "prompt", "content": [["piece": "text", "text": "late"]]]]]]
        await model.refresh(using: api, transcript: true)
        try LocalStore.shared.outgoing.enqueue(message("late"), server: shared)
        await Outbox.shared.drain(api: api)
        XCTAssertEqual(Outbox.shared.work(shared, id: "late")?.state, .sent)
        model.syncOutbox()
        XCTAssertEqual(model.rows.map(\.id), ["late"], "The server's row alone")
        await LocalStore.shared.flushCache()
        try LocalStore.shared.remove(server: shared, kind: "cache", ids: LocalStore.shared.records(server: shared, kind: "cache").map { String($0.key.split(separator: "\u{1f}").last ?? "") })
        let reopened = ConversationModel()
        reopened.conversationID = "conversation"
        reopened.restore(owner: .ticket("ticket"), api: api)
        XCTAssertEqual(reopened.rows.map(\.id), [], "The message does not come back as a local bubble")
    }

    /// The delivery receipt can come before the message's row. The bubble stays until the row
    /// arrives, and the row replaces it in one update and keeps the sent photo from this phone,
    /// so it does not turn into a spinner.
    func testSentMessageStaysUntilItsServerRowReplacesIt() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [OfflineProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://offline-test-\(UUID().uuidString.lowercased()).invalid")!, session: URLSession(configuration: configuration))
        let shared = LocalStore.server(api.baseURL)
        defer {
            try? LocalStore.shared.remove(server: shared, kind: "outbox", ids: Outbox.shared.entries(shared).map(\.id))
            try? LocalStore.shared.remove(server: shared, kind: "settled-messages", id: "conversation")
        }
        let model = ConversationModel()
        model.conversationID = "conversation"
        model.restore(owner: .ticket("ticket"), api: api)
        await model.refresh(using: api, transcript: true)
        let sent = PendingWork(id: "sent", created: Date(timeIntervalSinceNow: -59), kind: .message, owner: .ticket("ticket"),
            message: ConversationSend(conversationId: "conversation", content: [.init(text: "sent"), tinyPhoto], senderMessageId: "sent", sentAtUnixMilliseconds: 1000))
        try LocalStore.shared.outgoing.enqueue(sent, server: shared)
        await Outbox.shared.drain(api: api)
        model.syncOutbox()
        XCTAssertEqual(model.rows.map(\.id), ["sent"])
        OfflineProtocol.state.viewReceipts = ["sent": "prompt"]
        OfflineProtocol.state.viewReceiptSequences = ["sent": 3]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.rows.map(\.id), ["sent"], "The receipt came first: the bubble stays")
        model.syncOutbox()
        XCTAssertEqual(model.rows.map(\.id), ["sent"], "An outbox update keeps it too")
        OfflineProtocol.state.viewItems = [["kind": "row", "key": "e3", "sender_message_id": "sent", "source_sequence": 3, "order": ["sequence": 3, "slot": 0],
            "body": ["kind": "inline", "value": ["kind": "prompt", "content": [["piece": "text", "text": "sent"]]]]]]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.rows.map(\.id), ["sent"])
        XCTAssertNotNil(model.rows.first?.item, "The server's row replaced the bubble")
        XCTAssertEqual(model.rows.first?.attachments.map(\.fileName), ["photo.png"], "The row draws the photo from this phone")
        XCTAssertTrue(model.outgoing.isEmpty)
    }

    /// Risk: more rows than one page holds come after a sent message before this phone reads
    /// them. Its row never arrives, and the bubble that waits for it stays at the end for good.
    func testSentMessageLeavesWhenTheNewestPageHasPassedItsRow() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [OfflineProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://offline-test-\(UUID().uuidString.lowercased()).invalid")!, session: URLSession(configuration: configuration))
        let shared = LocalStore.server(api.baseURL)
        defer {
            try? LocalStore.shared.remove(server: shared, kind: "outbox", ids: Outbox.shared.entries(shared).map(\.id))
            try? LocalStore.shared.remove(server: shared, kind: "settled-messages", id: "conversation")
        }
        func reply(_ sequence: Int) -> [String: Any] {
            ["kind": "row", "key": "e\(sequence)", "source_sequence": sequence, "order": ["sequence": sequence, "slot": 0],
             "body": ["kind": "inline", "value": ["kind": "agent_message", "text": "Reply \(sequence)"]]]
        }
        let model = ConversationModel()
        model.conversationID = "conversation"
        model.restore(owner: .ticket("ticket"), api: api)
        func send(_ id: String) async throws {
            try LocalStore.shared.outgoing.enqueue(message(id), server: shared)
            await Outbox.shared.drain(api: api)
            model.syncOutbox()
            XCTAssertTrue(model.outgoing.contains { $0.id == id })
        }
        func refresh() async throws {
            await model.refresh(using: api, transcript: true)
            try await Task.sleep(for: .milliseconds(200))
        }
        OfflineProtocol.state.viewItems = [reply(2), reply(9)]
        try await send("sent")
        OfflineProtocol.state.viewReceipts = ["sent": "prompt"]
        OfflineProtocol.state.viewReceiptSequences = ["sent": 3]
        try await refresh()
        XCTAssertEqual(model.outgoing.map(\.id), ["sent"], "The page starts before its row: the bubble waits, though a later row is here")
        OfflineProtocol.state.viewItems = [reply(9)]
        await model.refresh(using: api, transcript: true)
        XCTAssertTrue(model.outgoing.isEmpty, "The page starts after its row: the bubble leaves")
        model.syncOutbox()
        XCTAssertTrue(model.outgoing.isEmpty, "and an outbox update does not bring it back")

        // The page can pass the row before the receipt arrives. It can also start with the turn
        // that the message opened, which has the same sequence.
        try await send("late")
        OfflineProtocol.state.viewReceipts = ["late": "prompt"]
        OfflineProtocol.state.viewReceiptSequences = ["late": 9]
        try await refresh()
        XCTAssertTrue(model.outgoing.isEmpty, "The bubble leaves with the receipt")
    }

    func testLateRefusalAfterAcceptanceTriesAgainOnceAndFoldsTheRefusedRow() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [OfflineProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://offline-test-\(UUID().uuidString.lowercased()).invalid")!, session: URLSession(configuration: configuration))
        let shared = LocalStore.server(api.baseURL)
        defer { try? LocalStore.shared.remove(server: shared, kind: "outbox", ids: Outbox.shared.entries(shared).map(\.id)) }
        func row(_ sender: String, kind: String, sequence: Int) -> [String: Any] {
            ["kind": "row", "key": "e\(sequence)", "sender_message_id": sender, "source_sequence": sequence,
             "body": ["kind": "inline", "value": ["kind": kind, "reason": "backend_did_not_start", "content": [["piece": "text", "text": "late"]]]]]
        }
        try LocalStore.shared.outgoing.enqueue(message("late"), server: shared)
        await Outbox.shared.drain(api: api)
        XCTAssertEqual(Outbox.shared.work(shared, id: "late")?.state, .sent, "Acceptance settles the message")
        let model = ConversationModel()
        model.conversationID = "conversation"
        model.restore(owner: .ticket("ticket"), api: api)
        OfflineProtocol.state.viewItems = [row("late", kind: "prompt_refused", sequence: 7)]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(Outbox.shared.work(shared, id: "late")?.state, .failed, "The later refusal reopens it")
        XCTAssertEqual(model.rows.map(\.id), ["late"])
        XCTAssertEqual(model.rows.first?.undelivered?.head, "Not delivered. The backend did not start.")
        XCTAssertEqual(model.rows.first?.messageID, "late")

        OfflineProtocol.state.viewReceipts = ["late": "prompt_refused"]
        OfflineProtocol.state.viewReceiptSequences = ["late": 7]
        await model.retry("late")
        await Outbox.shared.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.writes.count, 2, "Try Again sends it once")
        let resendID = try XCTUnwrap(OfflineProtocol.state.writes.last)
        XCTAssertNotEqual(resendID, "late", "Home keeps the refused ID's answer, so the resend needs its own")
        let resend = try json(XCTUnwrap(OfflineProtocol.state.messageBodies.last?.1))
        XCTAssertEqual(resend["reconciles_sequence"] as? Int, 7, "The resend names the refused row")
        XCTAssertEqual(Outbox.shared.work(shared, id: resendID)?.state, .sent)
        OfflineProtocol.state.viewItems = [row(resendID, kind: "prompt", sequence: 9)]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.rows.map(\.id), ["late"], "One bubble, in the refused message's place")
        XCTAssertNil(model.rows.first?.undelivered)

        try LocalStore.shared.outgoing.enqueue(message("elsewhere", at: 2), server: shared)
        await Outbox.shared.drain(api: api)
        let status: [String: Any] = ["authority": "current", "turn_running": true, "rest": ["plan_progress": [:]]]
        let snapshot: [String: Any] = ["page": ["items": [row(resendID, kind: "prompt", sequence: 9), row("elsewhere", kind: "prompt_refused", sequence: 10)],
            "older": NSNull()], "status": status, "coverage": ["through_sequence": 10]]
        model.beginTail()
        _ = await model.applyTail(.snapshot(try APIClient.decoder().decode(ConversationSnapshot.self, from: JSONSerialization.data(withJSONObject: snapshot))), using: api)
        XCTAssertEqual(Outbox.shared.work(shared, id: "elsewhere")?.state, .failed)
        let fold: [String: Any] = ["lens": "focus", "from_sequence": 10, "coverage": ["through_sequence": 11], "upserts": [], "scope_changes": [],
            "removed_keys": ["e10"], "invalidated_scopes": [], "status": status]
        let applied = await model.applyTail(.changes(try APIClient.decoder().decode(ConversationTailChanges.self, from: JSONSerialization.data(withJSONObject: fold))), using: api)
        XCTAssertTrue(applied)
        XCTAssertNil(Outbox.shared.work(shared, id: "elsewhere"), "The folded refusal is settled")
        XCTAssertFalse(model.rows.contains { $0.id == "elsewhere" })
        XCTAssertEqual(OfflineProtocol.state.writes.count, 3, "Nothing sends it a second time")

        // A first message's start can be refused after acceptance, which retires its
        // conversation, so Try Again must join or start the current one.
        OfflineProtocol.state.createdConversation = "C1"
        try LocalStore.shared.outgoing.enqueue(message("first", conversation: nil, at: 3), server: shared)
        await Outbox.shared.drain(api: api)
        XCTAssertEqual(Outbox.shared.work(shared, id: "first")?.message?.conversationId, "C1", "Acceptance names the new conversation")
        XCTAssertEqual(try LocalStore.shared.outgoing.reopenRefused(server: shared, id: "first", note: "Not delivered. The backend did not start"), true)
        OfflineProtocol.state.viewReceipts = ["first": "prompt_refused"]
        OfflineProtocol.state.viewReceiptSequences = ["first": 4]
        let retried = await Outbox.shared.retry("first", api: api)
        await Outbox.shared.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.writes.count, 5)
        XCTAssertEqual(OfflineProtocol.state.writes.last, try XCTUnwrap(retried))
        let restart = try json(XCTUnwrap(OfflineProtocol.state.messageBodies.last?.1))
        XCTAssertNil(restart["conversation_id"], "The retry does not target the retired conversation")
        XCTAssertNil(restart["reconciles_sequence"], "A row of the retired conversation is not named in the current one")
        XCTAssertEqual(restart["backend_key"] as? String, "codex", "It keeps the settings it was composed with")
    }
    /// Risk: after a restart, or offline, the phone does not know where the refused row is. The
    /// resend then names no row, and the server keeps the refused message beside its new copy.
    func testResendAfterARestartNamesTheRefusedRowAndKeepsItsFirstChoice() async throws {
        var (model, outbox) = chat()
        model.deliveryMode = "queue"
        OfflineProtocol.state.messageAnswer = ["fate": "refused", "refusal_reason": "backend_did_not_start"]
        let refused = try await send("Later", from: model)
        XCTAssertFalse(OfflineProtocol.state.requests.contains { $0.contains("/owner-sends/") }, "A first send asks nothing before it goes")
        OfflineProtocol.state.messageAnswer = nil
        store = LocalStore(url: storeURL)
        (model, outbox) = chat()
        model.deliveryMode = "steer"
        OfflineProtocol.state.offline = true
        await model.retry(refused)
        for _ in 0..<500 where !OfflineProtocol.state.requests.contains(where: { $0.hasSuffix("/view/receipts") }) {
            try await Task.sleep(for: .milliseconds(10))
        }
        let resend = try XCTUnwrap(model.outgoing.first?.id)
        XCTAssertNotEqual(resend, refused)
        XCTAssertEqual(outbox.work(server, id: resend)?.state, .waiting)

        OfflineProtocol.state.viewReceipts = [refused: "prompt_refused"]
        OfflineProtocol.state.viewReceiptSequences = [refused: 7]
        OfflineProtocol.state.loseResponseIDs = [resend]
        OfflineProtocol.state.offline = false
        await relaunch().drain(api: api)
        OfflineProtocol.state.viewReceiptSequences = [refused: 8]
        await relaunch().drain(api: api)
        let bodies = OfflineProtocol.state.messageBodies.filter { $0.0 == resend }.map(\.1)
        XCTAssertEqual(bodies.count, 2)
        XCTAssertEqual(try json(bodies[0]), try json(bodies[1]), "The server refuses the same ID with other content")
        XCTAssertEqual(try json(bodies[0])["reconciles_sequence"] as? Int, 7)
        XCTAssertEqual(try json(bodies[0])["mode"] as? String, "queue", "The box uses Steer now, and the message keeps Queue")
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, [resend])
    }

    /// Risk: a message saved without a conversation, for example from Review to The Boss, is refused
    /// later. Its resend asks nothing, so the refused message stays beside its new copy.
    func testResendOfAFirstMessageNamesTheRefusedRow() async throws {
        let current = try XCTUnwrap(APIClient.decoder().decode(TicketDetail.self, from: OfflineProtocol.state.ticket).conversationId)
        OfflineProtocol.state.createdConversation = current
        let outbox = Outbox(store: store)
        try store.outgoing.enqueue(message("first", conversation: nil), server: server)
        await outbox.drain(api: api)
        XCTAssertTrue(try store.outgoing.reopenRefused(server: server, id: "first", note: "Not delivered"))
        OfflineProtocol.state.viewReceipts = ["first": "prompt_refused"]
        OfflineProtocol.state.viewReceiptSequences = ["first": 4]
        let resend = await outbox.retry("first", api: api)
        await outbox.drain(api: api)
        let sent = try XCTUnwrap(OfflineProtocol.state.messageBodies.last)
        XCTAssertEqual(sent.0, resend)
        let body = try json(sent.1)
        XCTAssertNil(body["conversation_id"])
        XCTAssertEqual(body["reconciles_sequence"] as? Int, 4)
    }

    /// Risk: a restart of the home answers the question with a 502, and the phone forgets the
    /// place for good. Or the question gets no answer, and the message waits for ever.
    func testAResendWaitsForTheHomeButNotForAQuestionThatTimesOutTwice() async throws {
        func refusedResend(_ id: String) async throws -> String {
            try store.outgoing.enqueue(message(id), server: server)
            OfflineProtocol.state.messageAnswer = ["fate": "refused", "refusal_reason": "backend_did_not_start"]
            let outbox = Outbox(store: store)
            await outbox.drain(api: api)
            OfflineProtocol.state.messageAnswer = nil
            OfflineProtocol.state.viewReceipts = [id: "prompt_refused"]
            OfflineProtocol.state.viewReceiptSequences = [id: 7]
            let next = await outbox.retry(id, api: api)
            await outbox.drain(api: api)
            return try XCTUnwrap(next)
        }
        func body(_ id: String) throws -> NSDictionary? {
            try OfflineProtocol.state.messageBodies.last { $0.0 == id }.map { try json($0.1) }
        }
        OfflineProtocol.state.refusalQuestionStatus = 502
        let restarted = try await refusedResend("restarted")
        XCTAssertNil(try body(restarted))
        XCTAssertEqual(try store.outgoing.work(server: server, id: restarted)?.state, .waiting)
        OfflineProtocol.state.refusalQuestionStatus = 200
        await relaunch().drain(api: api)
        XCTAssertEqual(try body(restarted)?["reconciles_sequence"] as? Int, 7)

        OfflineProtocol.state.refusalQuestionError = .timedOut
        let silent = try await refusedResend("silent")
        XCTAssertNil(try body(silent), "One timeout: the message waits")
        let offline = relaunch()
        offline.networkAvailable = false
        await offline.drain(api: api)
        XCTAssertNil(try body(silent), "A timeout without a connection does not count")
        await relaunch().drain(api: api)
        let sent = try XCTUnwrap(body(silent), "The second timeout, also after a restart of the app")
        XCTAssertNil(sent["reconciles_sequence"])
        XCTAssertEqual(try store.outgoing.work(server: server, id: silent)?.state, .sent)
    }

    /// Risk: the new fields stop an update from opening the store, and the waiting messages are lost.
    func testMessagesWaitingInTheStoreOfAnOlderBuildStillGoOut() async throws {
        let url = directory.appendingPathComponent("older.store")
        func save() throws {
            let container = try ModelContainer(for: Schema([LocalRecord.self, OlderBuild.OutgoingMetadata.self]),
                configurations: [ModelConfiguration(url: url)])
            let context = ModelContext(container)
            var resend = message("resend", at: 2)
            resend.priorMessageIDs = ["refused"]
            for (index, work) in [message("plain"), resend].enumerated() {
                let key = LocalStore.key(server, "outbox", work.id)
                context.insert(LocalRecord(key: key, server: server, kind: "outbox", payload: try JSONEncoder().encode(work), updated: work.created))
                context.insert(OlderBuild.OutgoingMetadata(key: key, server: server, work: work, sequence: Int64(index + 1)))
            }
            try context.save()
        }
        try save()
        OfflineProtocol.state.viewReceipts = ["refused": "prompt_refused"]
        OfflineProtocol.state.viewReceiptSequences = ["refused": 7]
        let outbox = Outbox(store: LocalStore(url: url))
        XCTAssertEqual(outbox.entries(server).map(\.state), [.waiting, .waiting])
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, ["plain", "resend"])
        let bodies = try OfflineProtocol.state.messageBodies.map { try json($0.1) }
        XCTAssertNil(bodies.first?["reconciles_sequence"])
        XCTAssertEqual(bodies.last?["reconciles_sequence"] as? Int, 7)
    }

    /// Risk: a conversation that lost its saved session refuses each copy, and the phone still
    /// offers Try again or another model, or forgets the reason at a restart.
    func testMissingSavedSessionStopsResendsAlsoAfterARestart() async throws {
        let sentence = "original session ID is missing"
        func refusal(_ sender: String, missing: Bool) -> [String: Any] {
            var row = self.row("e7", 7, kind: "prompt_refused", sender: sender)
            var value: [String: Any] = ["kind": "prompt_refused", "reason": "backend_did_not_start", "refusal_detail": sentence,
                "content": [["piece": "text", "text": "Hello"]]]
            if missing { value["saved_session_missing"] = true }
            row["body"] = ["kind": "inline", "value": value]
            return row
        }
        var (model, outbox) = chat()
        let id = try await send("Hello", from: model)
        OfflineProtocol.state.viewItems = [refusal(id, missing: false)]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.rows.first?.undelivered?.cause, .refused, "Without the flag nothing changes")
        OfflineProtocol.state.viewItems = [refusal(id, missing: true)]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.rows.first?.undelivered?.actions, [.edit, .copyMessage, .copyError, .dismiss], "Each copy is refused too")
        XCTAssertNil(model.rows.first?.undelivered?.sign.action)
        XCTAssertEqual(model.rows.first?.undelivered?.error, "Original session ID is missing")
        store = LocalStore(url: storeURL)
        (model, outbox) = chat()
        XCTAssertEqual(model.outgoing.first?.undelivered?.cause, .savedSessionMissing, "Saved with the message")

        // A receipt does not say why. The full outcome stops the copy before it goes out.
        OfflineProtocol.state.viewItems = []
        model.removeFailed(id)
        let other = try await send("Again", from: model)
        OfflineProtocol.state.viewReceipts = [other: "prompt_refused"]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(model.rows.first { $0.id == other }?.undelivered?.sign.action, .tryAgain)
        OfflineProtocol.state.ownerOutcomes = [other: ["outcome": "refused", "refusal_reason": "backend_did_not_start", "reason": sentence, "saved_session_missing": true]]
        let writes = OfflineProtocol.state.writes
        await model.retry(other)
        try await settle(model)
        XCTAssertEqual(OfflineProtocol.state.writes, writes, "Nothing went out")
        let stopped = try XCTUnwrap(model.outgoing.last)
        XCTAssertEqual(stopped.undelivered?.cause, .savedSessionMissing)
        XCTAssertEqual(stopped.undelivered?.error, "Original session ID is missing")
        XCTAssertEqual(outbox.work(server, id: stopped.id)?.state, .failed)

        // The row can come after a receipt that saved no reason.
        let late = try await send("Once more", from: model)
        OfflineProtocol.state.viewReceipts = [late: "prompt_refused"]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(outbox.work(server, id: late)?.note, "Not delivered")
        OfflineProtocol.state.viewItems = [refusal(late, missing: true)]
        await model.refresh(using: api, transcript: true)
        XCTAssertEqual(relaunch().work(server, id: late)?.note, Undelivered.note("Not delivered", sentence))

        let turn = ConversationItemPresentation.turnFailure("rate limit", savedSessionMissing: true)
        XCTAssertEqual(turn.reason, "The saved session is missing. Start a new conversation to go on.")
        XCTAssertFalse(turn.offersAnotherModel)
    }

    func testPhoto422RestoresDraftAndRetryClearsOnlyThatDraft() async throws {
        store.saveDraft("  Original words  ", server: server, id: "photo-draft")
        try store.put(server: server, kind: "attachments", id: "photo-draft", data: JSONEncoder().encode([tinyPhoto]))
        let original = PendingWork(id: "photo", created: .now, kind: .message, owner: .ticket("ticket"),
            message: ConversationSend(conversationId: "conversation", content: [.init(text: "Original words"), tinyPhoto], senderMessageId: "photo", sentAtUnixMilliseconds: 123, ownerReadThroughSequence: 1))
        try store.outgoing.enqueue(original, server: server, capturedDraft: store.outgoing.captureDraft(server: server, id: "photo-draft"))
        XCTAssertEqual(store.draft(server: server, id: "photo-draft"), "")
        OfflineProtocol.state.messageStatus = 422
        await Outbox(store: store).drain(api: api)
        let outbox = relaunch()
        let refused = try XCTUnwrap(outbox.work(server, id: "photo"))
        XCTAssertEqual(refused.state, .failed)
        XCTAssertEqual(store.draft(server: server, id: "photo-draft"), "  Original words  ")
        let restored = try JSONDecoder().decode([ConversationSend.Piece].self,
            from: XCTUnwrap(store.record(server: server, kind: "attachments", id: "photo-draft")?.payload))
        XCTAssertEqual(restored, refused.message?.content.filter { $0.piece != "text" })
        XCTAssertEqual(restored.map(\.savedBytes), [Data(base64Encoded: tinyPhoto.data!)])
        OfflineProtocol.state.messageStatus = 200
        let retried = await outbox.retry("photo", api: api)
        let nextID = try XCTUnwrap(retried)
        XCTAssertEqual(outbox.work(server, id: nextID)?.priorMessageIDs, ["photo"])
        XCTAssertEqual(store.draft(server: server, id: "photo-draft"), "")
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: nextID)?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.writes, ["photo", nextID])
        XCTAssertEqual(OfflineProtocol.state.uploadReservations, 1)
    }
    /// A message can wait offline while its Manager is archived. The server refuses it, and the
    /// words stay in its bubble until the person sends them again after Restore.
    func testMessageToAnArchivedManagerKeepsItsWordsUntilANewSendAfterRestore() async throws {
        let draftID = "conversation:manager/garden"
        store.saveDraft("Water the beds", server: server, id: draftID)
        let waiting = PendingWork(id: "waiting", created: .now, kind: .message, owner: .manager("garden"),
            message: ConversationSend(conversationId: "conversation", content: [.init(text: "Water the beds")], senderMessageId: "waiting", sentAtUnixMilliseconds: 123))
        try store.outgoing.enqueue(waiting, server: server, capturedDraft: store.outgoing.captureDraft(server: server, id: draftID))
        XCTAssertEqual(store.draft(server: server, id: draftID), "")
        OfflineProtocol.state.messageStatus = 400
        var outbox = Outbox(store: store)
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: "waiting")?.state, .failed)
        XCTAssertEqual(outbox.work(server, id: "waiting")?.displayText, "Water the beds")

        OfflineProtocol.state.messageStatus = 200
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.writes, ["waiting"], "Restore alone sends nothing")
        let retried = await outbox.retry("waiting", api: api)
        let nextID = try XCTUnwrap(retried)
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: nextID)?.state, .sent)
        XCTAssertEqual(store.draft(server: server, id: draftID), "")
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, [nextID])
    }
    private var notificationReply: NotificationReply {
        .init(serverURL: api.baseURL, conversationID: "conversation", messageID: "source", owner: .manager("garden"), name: "Garden")
    }

    func testRefusedReplyAlertsOnceAndRetryClearsIt() async throws {
        let outbox = Outbox(store: store)
        let suite = UUID().uuidString
        defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
        var notices = [UNNotificationRequest](), removed = [String]()
        let selected = api.baseURL
        let controller = NotificationController(registrationEnabled: false, replyOutbox: outbox,
            defaults: UserDefaults(suiteName: suite)!, notificationAuthorization: { .denied },
            selectedServer: { selected }, removeLocalNotifications: { removed += $0 },
            postLocalNotification: { notices.append($0) })
        await controller.refresh(using: api)
        OfflineProtocol.state.messageAnswer = ["fate": "refused", "refusal_reason": "backend_did_not_start"]
        await controller.receivedReply(notificationReply, text: "Private reply", notificationID: "push")
        let id = try XCTUnwrap(outbox.entries(server).first?.id)
        let notice = try XCTUnwrap(notices.first)
        XCTAssertEqual(notice.identifier, "reply-failed-" + id)
        XCTAssertEqual(notice.content.title, "Reply not delivered")
        XCTAssertEqual(notice.content.body, "Garden")
        XCTAssertEqual(NotificationRouting.parse(notice.content.userInfo)?.destination, .orchestrator("garden"))
        XCTAssertEqual(NotificationRouting.parse(notice.content.userInfo)?.conversationID, "conversation")
        XCTAssertEqual(Set(notice.content.userInfo.keys), ["route", "server_url", "failed_reply_conversation"])
        await controller.syncReplyAlerts(for: api.baseURL)
        XCTAssertEqual(notices.count, 1)
        let retry = await outbox.retry(id, api: api)
        let next = try XCTUnwrap(retry)
        try await settle()
        await controller.syncReplyAlerts(for: api.baseURL)
        XCTAssertEqual(removed, [notice.identifier])
        XCTAssertEqual(notices.map(\.identifier), [notice.identifier, "reply-failed-" + next])
        OfflineProtocol.state.messageAnswer = nil
        let sent = await outbox.retry(next, api: api)
        let last = try XCTUnwrap(sent)
        try await settle()
        XCTAssertEqual(outbox.work(server, id: last)?.state, .sent)
        await controller.syncReplyAlerts(for: api.baseURL)
        XCTAssertEqual(removed, notices.map(\.identifier))
    }

    func testPendingReplyRefusedWithinBackgroundWindow() async throws {
        let outbox = Outbox(store: store)
        let suite = UUID().uuidString
        defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
        var notices = [String]()
        let selected = api.baseURL
        let controller = NotificationController(registrationEnabled: false, replyOutbox: outbox,
            defaults: UserDefaults(suiteName: suite)!, notificationAuthorization: { .denied },
            selectedServer: { selected }, postLocalNotification: { notices.append($0.content.title) })
        await controller.refresh(using: api)
        OfflineProtocol.state.pendingReads = 1
        OfflineProtocol.state.replyOutcome = "refused"
        try store.outgoing.enqueue(message("ordinary"), server: server)
        await controller.receivedReply(notificationReply, text: "Private reply", notificationID: "push")
        let id = try XCTUnwrap(outbox.entries(server).first { $0.id != "ordinary" }?.id)
        XCTAssertEqual(OfflineProtocol.state.replyReads, [id, id])
        XCTAssertEqual(OfflineProtocol.state.writes.sorted(), [id, "ordinary"].sorted())
        XCTAssertEqual(notices, ["Reply not delivered"])
    }

    func testOnlyDiscardWithReasonOffersRetryAndAlerts() async throws {
        let outbox = Outbox(store: store)
        let suite = UUID().uuidString
        defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
        var alerts = [String]()
        let controller = NotificationController(replyOutbox: outbox, defaults: UserDefaults(suiteName: suite)!,
            postLocalNotification: { alerts.append($0.identifier) })
        OfflineProtocol.state.replyOutcome = "discarded"
        let withdrawn = try outbox.enqueueNotificationReply(notificationReply, text: "Withdraw", notificationID: "a", api: api)
        await outbox.drain(api: api)
        await controller.syncReplyAlerts(for: api.baseURL)
        XCTAssertEqual(outbox.work(server, id: withdrawn)?.state, .sent)
        XCTAssertNil(outbox.retryDelay(server: server))
        XCTAssertTrue(alerts.isEmpty)
        let retry = await outbox.retry(withdrawn, api: api)
        XCTAssertNil(retry)

        OfflineProtocol.state.discardReason = "The request expired"
        let refused = try outbox.enqueueNotificationReply(notificationReply, text: "Expired", notificationID: "b", api: api)
        await outbox.drain(api: api)
        await controller.syncReplyAlerts(for: api.baseURL)
        XCTAssertEqual(outbox.work(server, id: refused)?.state, .failed)
        XCTAssertEqual(outbox.work(server, id: refused)?.note, "Not delivered. The request expired")
        XCTAssertEqual(alerts, ["reply-failed-" + refused])
    }

    func testSlowReplyReadLeavesTheSameRecipientFreeToSend() async throws {
        let outbox = Outbox(store: store)
        let gate = DispatchSemaphore(value: 0)
        OfflineProtocol.state.replyGate = gate
        OfflineProtocol.state.replyStatus = 404
        let id = try outbox.enqueueNotificationReply(notificationReply, text: "Reply", notificationID: "push", api: api)
        let drain = Task { await outbox.drain(api: api) }
        for _ in 0..<500 where OfflineProtocol.state.replyReads.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(OfflineProtocol.state.replyReads, [id])
        var next = message("ordinary")
        next.owner = notificationReply.owner
        try store.outgoing.enqueue(next, server: server)
        await outbox.drain(api: api)
        for _ in 0..<500 where !OfflineProtocol.state.writes.contains(next.id) { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(OfflineProtocol.state.writes, [id, next.id])
        gate.signal()
        await drain.value
        XCTAssertNil(outbox.retryDelay(server: server), "An older home has no result endpoint")
        XCTAssertEqual(OfflineProtocol.state.replyReads, [id])
    }

    func testLateReplyRefusalSurvivesRelaunchWithoutRepeating() async throws {
        let suite = UUID().uuidString
        defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
        var notices = [UNNotificationRequest](), removed = [String]()
        func controller(_ outbox: Outbox) -> NotificationController {
            NotificationController(replyOutbox: outbox, defaults: UserDefaults(suiteName: suite)!,
                                   removeLocalNotifications: { removed += $0 },
                                   postLocalNotification: { notices.append($0) })
        }
        var outbox = Outbox(store: store)
        let id = try outbox.enqueueNotificationReply(notificationReply, text: "Private reply", notificationID: "push", api: api)
        OfflineProtocol.state.replyOutcome = "pending"
        await outbox.drain(api: api)
        XCTAssertNotNil(outbox.retryDelay(server: server))
        await controller(outbox).syncReplyAlerts(for: api.baseURL)
        XCTAssertTrue(notices.isEmpty)
        outbox = relaunch()
        OfflineProtocol.state.replyOutcome = "refused"
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: id)?.note, "Not delivered. The selected model is unavailable")
        XCTAssertNil(outbox.retryDelay(server: server))
        await controller(outbox).syncReplyAlerts(for: api.baseURL)
        XCTAssertEqual(notices.count, 1)
        outbox = relaunch()
        await outbox.drain(api: api)
        await controller(outbox).syncReplyAlerts(for: api.baseURL)
        XCTAssertEqual(notices.count, 1)
        XCTAssertEqual(OfflineProtocol.state.writes, [id])
        let body = try JSONSerialization.jsonObject(with: XCTUnwrap(OfflineProtocol.state.messageBodies.last?.1)) as? [String: Any]
        XCTAssertEqual(body?["notification_name"] as? String, "Garden")

        // Home has a push for this one. The phone stays quiet, and Remove clears the push.
        OfflineProtocol.state.refusalHasPush = true
        let pushed = try outbox.enqueueNotificationReply(notificationReply, text: "Another reply", notificationID: "push", api: api)
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: pushed)?.state, .failed)
        await controller(outbox).syncReplyAlerts(for: api.baseURL)
        XCTAssertEqual(notices.count, 1)
        try outbox.removeFailed(pushed, server: server)
        await controller(outbox).syncReplyAlerts(for: api.baseURL)
        XCTAssertEqual(removed, ["reply-failed-" + pushed])
    }

    func testWaitingStoppedAndVisibleRepliesStayQuiet() async throws {
        let outbox = Outbox(store: store)
        let suite = UUID().uuidString
        defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
        let controller = NotificationController(replyOutbox: outbox, defaults: UserDefaults(suiteName: suite)!,
            postLocalNotification: { _ in XCTFail("No alert expected") })
        let id = try outbox.enqueueNotificationReply(notificationReply, text: "Private reply", notificationID: "push", api: api)
        OfflineProtocol.state.offline = true
        await outbox.drain(api: api)
        await controller.syncReplyAlerts(for: api.baseURL)
        try store.outgoing.beginAttempt(server: server, id: id)
        _ = try store.outgoing.countUnsettledAttempt(server: server, id: id, bound: 1, note: "Timeout")
        await controller.syncReplyAlerts(for: api.baseURL)
        let notice = NotificationController.replyAlert(.unconfirmed, id: id, server: api.baseURL, reply: notificationReply)
        XCTAssertEqual(notice.content.title, "Reply may not have arrived")
        XCTAssertEqual(notice.content.body, "Garden")
        try store.outgoing.requeue(server: server, id: id)
        try store.outgoing.settle(server: server, id: id, state: .failed, note: "Refused")
        controller.visibleConversationID = "conversation"
        await controller.syncReplyAlerts(for: api.baseURL)
        controller.visibleConversationID = nil
        await controller.syncReplyAlerts(for: api.baseURL)
    }

    func testNotificationReplySurvivesOfflineRelaunchAndLostResponseWithOneIdentity() async throws {
        var outbox = Outbox(store: store)
        let reply = NotificationReply(serverURL: api.baseURL, conversationID: "conversation", messageID: "conversation:7", owner: .ticket("ticket"))
        let id = try outbox.enqueueNotificationReply(reply, text: "Reply from notification", notificationID: "push-7", api: api)
        OfflineProtocol.state.offline = true
        await outbox.drain(api: api)
        outbox = relaunch()
        XCTAssertEqual(try outbox.enqueueNotificationReply(reply, text: "Reply from notification", notificationID: "push-7", api: api), id)
        XCTAssertEqual(outbox.entries(server).count, 1)
        OfflineProtocol.state.offline = false
        OfflineProtocol.state.loseResponse = true
        OfflineProtocol.state.responseError = .cancelled
        await outbox.drain(api: api)
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.writes, [id, id])
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, [id])
        XCTAssertEqual(outbox.work(server, id: id)?.state, .sent)
    }

    func testNotificationReplySendsWhenTheOfflineFlagWentStale() async throws {
        let outbox = Outbox(store: store)
        outbox.networkAvailable = false
        let reply = NotificationReply(serverURL: api.baseURL, conversationID: "conversation", messageID: "conversation:7", owner: .ticket("ticket"))
        let id = try outbox.enqueueNotificationReply(reply, text: "Reply from notification", notificationID: "push-7", api: api)
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, [id])
        XCTAssertEqual(outbox.work(server, id: id)?.state, .sent)
        XCTAssertNil(outbox.retryDelay(server: server), "A delivered reply needs no further read")
    }

    /// Risk: while the server does not answer, each wake of the outbox reads the saved photos
    /// again and writes to storage.
    func testUnreachableServerBackoffSkipsPayloadAndSavesUntilRetryDeadline() async throws {
        var clock = Date.now
        var decodes = 0
        let local = LocalStore(url: directory.appendingPathComponent("backoff.store"), onPayloadDecode: { decodes += 1 })
        let outbox = Outbox(store: local, now: { clock })
        let photo = ConversationSend.Piece(piece: "image", data: Data(repeating: 7, count: 512 * 1024).base64EncodedString(), mediaType: "image/jpeg", fileName: "photo.jpg")
        for id in ["outage-a", "outage-b"] {
            try local.outgoing.enqueue(PendingWork(id: id, created: clock, kind: .message, owner: .ticket(id),
                message: ConversationSend(conversationId: id, content: [.init(text: id), photo], senderMessageId: id, sentAtUnixMilliseconds: 1)), server: server)
        }
        OfflineProtocol.state.offline = true
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.retryDelay(server: server), Outbox.initialRetryDelay)
        let read = decodes, revision = local.outgoingRevision(server), requests = OfflineProtocol.state.requests.count
        for _ in 0..<4 { clock += 1; await outbox.drain(api: api) }
        XCTAssertEqual(decodes, read)
        XCTAssertEqual(local.outgoingRevision(server), revision)
        XCTAssertEqual(OfflineProtocol.state.requests.count, requests)
        XCTAssertEqual(outbox.entries(server).map(\.state), [.waiting, .waiting])
        OfflineProtocol.state.offline = false
        clock += 1
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages.sorted(), ["outage-a", "outage-b"])
    }

    /// Risk: the outbox keeps its own clock while the connection is lost, or stays quiet when it
    /// returns. An item that the server answered must keep its own wait, and nothing goes twice.
    func testUnreachedWorkFollowsTheConnectionAndAnsweredWorkKeepsItsWait() async throws {
        var clock = Date.now
        let outbox = Outbox(store: store, now: { clock })
        let connection = ServerConnection(server: api.baseURL, now: { 0 })
        let client = APIClient(baseURL: api.baseURL, session: api.session, serverConnection: connection)
        connection.serverAnswered = { [server] in outbox.serverAnswered(server) }
        connection.begin()
        func save(_ id: String) throws {
            try store.outgoing.enqueue(PendingWork(id: id, created: clock, kind: .message, owner: .ticket(id),
                message: ConversationSend(conversationId: id, content: [.init(text: id)], senderMessageId: id, sentAtUnixMilliseconds: 1)), server: server)
        }
        func wait(until done: () -> Bool) async throws {
            for _ in 0..<500 where !done() { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertTrue(done())
        }
        // The loop's own timer sleeps in real time, and a 20 second wait is too long to help this
        // test pass.
        try save("busy")
        OfflineProtocol.state.messageStatus = 503
        for pause in [5.0, 10, 0] { await outbox.drain(api: client); clock += pause }
        XCTAssertEqual(OfflineProtocol.state.writes, ["busy", "busy", "busy"])

        let first = await connection.nextTry(server: client.baseURL)
        connection.lost(URLError(.cannotConnectToHost), attempt: try XCTUnwrap(first))
        OfflineProtocol.state.offline = true
        try save("new")
        let loop = Task { await outbox.run(api: client) }
        defer { loop.cancel() }
        func everyItemTried() -> Bool { (outbox.retryDelay(server: server, connectionLost: true) ?? 0) > 2 }
        try await wait(until: everyItemTried)
        func asked() -> Int { OfflineProtocol.state.requests.count { !$0.hasSuffix("/api/meta") } }
        let requests = asked()
        clock += 6
        await outbox.drain(api: client)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(asked(), requests, "Its own time passed, and it asks nothing")
        OfflineProtocol.state.offline = false
        OfflineProtocol.state.messageStatus = 502
        try save("late")
        await outbox.drain(api: client)
        try await wait(until: everyItemTried)
        XCTAssertEqual(asked(), requests + 1)

        OfflineProtocol.state.messageStatus = 200
        connection.tryNow()
        let second = await connection.nextTry(server: client.baseURL)
        connection.connected(second)
        try await wait { ["new", "late"].allSatisfy { outbox.work(server, id: $0)?.state == .sent } }
        XCTAssertEqual(OfflineProtocol.state.writes.sorted(), ["busy", "busy", "busy", "late", "late", "new"], "The answered item keeps its own wait")
        clock += 14
        await outbox.drain(api: client)
        try await wait { outbox.work(server, id: "busy")?.state == .sent }
        XCTAssertEqual(OfflineProtocol.state.writes.sorted(), ["busy", "busy", "busy", "busy", "late", "late", "new"], "Each goes once more")

        connection.lost(URLError(.networkConnectionLost), attempt: second)
        OfflineProtocol.state.offline = true
        try save("held")
        await outbox.drain(api: client)
        try await wait(until: everyItemTried)
        let held = OfflineProtocol.state.requests.count
        clock += 27
        await outbox.drain(api: client)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(OfflineProtocol.state.requests.count, held)
        OfflineProtocol.state.offline = false
        clock += 4
        await outbox.drain(api: client)
        try await wait { outbox.work(server, id: "held")?.state == .sent }
    }

    func testServerErrorsFailAMessageAfterTheBoundAndItsLaneMovesOn() async throws {
        var clock = Date.now
        let outbox = Outbox(store: store, now: { clock })
        var queued = message("first")
        queued.message?.mode = "queue"
        try store.outgoing.enqueue(queued, server: server)
        try store.outgoing.enqueue(message("second", at: 2), server: server)
        OfflineProtocol.state.messageStatus = 503
        OfflineProtocol.state.writesPaused = true
        await outbox.drain(api: api); clock += 60
        XCTAssertEqual(try store.outgoing.summary(server: server, id: "first")?.unsettledAttempts, 0)
        OfflineProtocol.state.writesPaused = false
        for _ in 1..<Outbox.unsettledAttemptBound {
            await outbox.drain(api: api); clock += 60
            OfflineProtocol.state.offline = true
            await outbox.drain(api: api); clock += 60
            OfflineProtocol.state.offline = false
            OfflineProtocol.state.messageStatus = 502
            await outbox.drain(api: api); clock += 60
            OfflineProtocol.state.messageStatus = 503
        }
        XCTAssertEqual(outbox.entries(server).map(\.state), [.waiting, .waiting], "The second waits behind the first")
        await outbox.drain(api: api); clock += 60
        let first = try XCTUnwrap(outbox.work(server, id: "first"))
        XCTAssertEqual(first.state, .failed)
        XCTAssertEqual(first.note, "Not sent. Server returned HTTP 503.")
        OfflineProtocol.state.messageStatus = 200
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: "second")?.state, .sent, "The lane moves on past the failed item")
        let retried = await outbox.retry("first", api: api)
        XCTAssertEqual(retried, "first", "The server may hold it already, so Try Again keeps its identity")
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: "first")?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.writes, Array(repeating: "first", count: 2 * Outbox.unsettledAttemptBound - 1) + ["second", "second", "first"])
        XCTAssertEqual(try json(XCTUnwrap(OfflineProtocol.state.messageBodies.last?.1))["mode"] as? String, "queue", "and its first choice")
        XCTAssertEqual(OfflineProtocol.state.deliveredMessages, ["first", "second"])
    }

    // MARK: Decisions

    private func decision(_ id: String, kind: PendingWork.Kind = .approval, guidance: String? = nil) throws -> PendingWork {
        let detail = try APIClient.decoder().decode(TicketDetail.self, from: OfflineProtocol.state.ticket)
        let proposal = try XCTUnwrap(detail.pendingProposal)
        return PendingWork(id: id, created: .now, kind: kind, ticketID: detail.id, proposal: proposal,
            approval: kind == .approval ? ReviewApproval(proposalID: proposal.proposalID, nextCeiling: "needs_implementation",
                nextHolder: .init(kind: "owner", id: "owner"), expectedStageReviewers: detail.stageReviewers) : nil,
            guidance: guidance ?? (kind == .sendBack ? "Keep these exact words" : nil))
    }
    func testUnreceivedLegacyShortcutCannotReplaceANewerPlan() async throws {
        let outbox = Outbox(store: store)
        var original = try decision("legacy-shortcut")
        original.approval?.expectedStageReviewers = nil
        try outbox.enqueue(original, api: api)
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: original.id)?.state, .failed)
        XCTAssertTrue(OfflineProtocol.state.decisionBodies.isEmpty)
    }

    func testApprovalFromAnOldSheetWakesTheMovedHomesSender() async throws {
        let previous = UserDefaults.standard.object(forKey: "regularstaff.baseURL")
        defer { UserDefaults.standard.set(previous, forKey: "regularstaff.baseURL") }
        let old = HomeLocation(address: api.baseURL, id: "fern", number: 1)
        let next = HomeLocation(address: URL(string: "https://offline-test-renamed.invalid")!, id: "fern", number: 2)
        try SettingsServerAddress.select(SavedHome(address: old.address, location: old))
        let sheet = try XCTUnwrap(api)
        try SettingsServerAddress.select(SavedHome(address: next.address, location: next))
        let current = APIClient(baseURL: next.address, session: sheet.session)
        let outbox = Outbox(store: store)
        // Let the current sender finish its first pass. Its five-second timer must not wake it.
        try store.outgoing.enqueue(message("busy"), server: server)
        OfflineProtocol.state.messageStatus = 503
        let loop = Task { await outbox.run(api: current) }
        defer { loop.cancel() }
        for _ in 0..<200 where (outbox.retryDelay(server: server) ?? 0) <= 2 {
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTAssertGreaterThan(outbox.retryDelay(server: server) ?? 0, 2)
        let approval = try decision("open-sheet")
        try outbox.enqueue(approval, api: sheet)
        for _ in 0..<200 where outbox.work(server, id: approval.id)?.state != .sent {
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTAssertEqual(outbox.work(server, id: approval.id)?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.decisionBodies.map { $0.0 }, [approval.id])
    }

    func testDecisionLostAfterCommitRelaunchesFromItsReceiptWithoutAnotherSubmit() async throws {
        var outbox = Outbox(store: store)
        var original = try decision("committed", guidance: "  Exact approval note 🪶  ")
        original.draftID = "approval-guidance"
        store.saveDraft(original.guidance!, server: server, id: "approval-guidance")
        original.decisionDraftUpdatedAt = try store.outgoing.captureDraft(server: server, id: "approval-guidance").text?.updated
        OfflineProtocol.state.loseDecisionAfterCommit = true
        try outbox.enqueue(original, api: api)
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: original.id)?.state, .waiting, "A lost response is not shown")
        XCTAssertEqual(store.draft(server: server, id: "approval-guidance"), "  Exact approval note 🪶  ", "A lost response cannot clear the draft")
        OfflineProtocol.state.bumpProposalID()
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: original.id)?.state, .sent)
        XCTAssertEqual(store.draft(server: server, id: "approval-guidance"), "", "The applied receipt clears the captured draft")
        XCTAssertEqual(OfflineProtocol.state.decisionOutcomes, 1)
        XCTAssertEqual(OfflineProtocol.state.decisionBodies.count, 1)
    }
    func testDecisionLostBeforeCommitResubmitsOnlyItsOperationAndFrozenBytes() async throws {
        var outbox = Outbox(store: store)
        let original = try decision("null-retry", kind: .sendBack)
        OfflineProtocol.state.loseDecisionBeforeCommit = true
        try outbox.enqueue(original, api: api)
        await outbox.drain(api: api)
        let body = try XCTUnwrap(outbox.work(server, id: original.id)?.protectedDecisionBody)
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: original.id)?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.decisionBodies.map(\.0), [original.id, original.id])
        XCTAssertEqual(OfflineProtocol.state.decisionBodies.map(\.1), [body, body])
        XCTAssertEqual(OfflineProtocol.state.decisionOutcomes, 1)
    }
    /// Risk: a decision that was taken back goes out anyway, or Undo removes one that the server may hold.
    func testUndoTakesADecisionBackOnlyBeforeItsSubmit() async throws {
        var outbox = Outbox(store: store)
        OfflineProtocol.state.offline = true
        try outbox.enqueue(try decision("undone"), api: api)
        await outbox.drain(api: api)
        outbox = relaunch()
        XCTAssertEqual(try store.outgoing.summary(server: server, id: "undone")?.canUndo, true, "A receipt lookup is not a submit")
        let undone = try await outbox.undoDecision("undone", server: server)
        XCTAssertTrue(undone)
        OfflineProtocol.state.offline = false
        await outbox.drain(api: api)
        XCTAssertTrue(OfflineProtocol.state.decisionBodies.isEmpty)
        XCTAssertTrue(outbox.entries(server).isEmpty)

        OfflineProtocol.state.loseDecisionAfterCommit = true
        try outbox.enqueue(try decision("gone"), api: api)
        await outbox.drain(api: api)
        let late = try await outbox.undoDecision("gone", server: server)
        XCTAssertFalse(late)
        XCTAssertEqual(outbox.work(server, id: "gone")?.state, .waiting)
    }
    /// Risk: a decision's pictures and files are lost before sending, sent in bytes that differ
    /// between attempts, or land twice when a reply is lost.
    func testDecisionWithAttachmentIsFrozenFirstResentUnchangedAndLandsOnceAcrossLostReplies() async throws {
        var outbox = Outbox(store: store)
        var original = try decision("with-photo", guidance: "See the picture")
        original.draftID = "photo-guidance"
        original.decisionAttachments = [tinyPhoto]
        store.saveDraft("See the picture", server: server, id: "photo-guidance")
        try store.put(server: server, kind: "attachments", id: "photo-guidance", data: JSONEncoder().encode([tinyPhoto]))
        original.decisionDraftUpdatedAt = try store.outgoing.captureDraft(server: server, id: "photo-guidance").text?.updated
        OfflineProtocol.state.loseDecisionBeforeCommit = true
        try outbox.enqueue(original, api: api)
        let saved = try XCTUnwrap(outbox.work(server, id: original.id))
        XCTAssertNil(saved.decisionAttachments, "The pictures live only in the frozen body")
        let body = try XCTUnwrap(saved.protectedDecisionBody)
        let posted = try XCTUnwrap(try json(body)["attachments"] as? [[String: String]])
        XCTAssertEqual(posted, [["piece": "image", "data": tinyPhoto.data!, "media_type": "image/png", "file_name": "photo.png"]])
        await outbox.drain(api: api)
        OfflineProtocol.state.loseDecisionAfterCommit = true
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: original.id)?.state, .waiting, "A lost response is not shown")
        XCTAssertNotEqual(try store.record(server: server, kind: "attachments", id: "photo-guidance")?.payload, Data("[]".utf8),
                          "A lost response cannot clear the note's pictures")
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: original.id)?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.decisionBodies.map(\.0), [original.id, original.id])
        XCTAssertEqual(OfflineProtocol.state.decisionBodies.map(\.1), [body, body])
        XCTAssertEqual(OfflineProtocol.state.decisionOutcomes, 1)
        XCTAssertEqual(try store.record(server: server, kind: "attachments", id: "photo-guidance")?.payload, Data("[]".utf8),
                       "The applied receipt clears the note's pictures with its words")
        XCTAssertEqual(store.draft(server: server, id: "photo-guidance"), "")
    }
    /// Receipt recovery must not clear a newer note attachment.
    func testVideoDecisionFreezesAfterUploadAndKeepsOneOperationAcrossLostReplies() async throws {
        let relativePath = UUID().uuidString + "-decision.mov"
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        let file = LocalStore.directory.appendingPathComponent(relativePath)
        defer { try? FileManager.default.removeItem(at: file) }
        try Data("decision video".utf8).write(to: file)
        let video = SavedFile(id: "decision-clip", fileName: "decision.mov", filePath: relativePath, byteCount: 14)
        let piece = ConversationSend.Piece(piece: "local_video", savedFile: video)
        var original = try decision("video-decision", guidance: "Exact video note")
        original.draftID = "video-guidance"
        original.decisionConversationID = try APIClient.decoder().decode(TicketDetail.self, from: OfflineProtocol.state.ticket).conversationId
        original.decisionAttachments = [piece]
        store.saveDraft("Exact video note", server: server, id: "video-guidance")
        try store.put(server: server, kind: "attachments", id: "video-guidance", data: JSONEncoder().encode([piece]))
        original.decisionDraftUpdatedAt = try store.outgoing.captureDraft(server: server, id: "video-guidance").text?.updated
        var outbox = Outbox(store: store)
        OfflineProtocol.state.offline = true
        try outbox.enqueue(original, api: api)
        XCTAssertNotNil(outbox.work(server, id: original.id)?.decisionIntent)
        XCTAssertNil(outbox.work(server, id: original.id)?.protectedDecisionBody)
        await outbox.drain(api: api)
        OfflineProtocol.state.offline = false
        OfflineProtocol.state.loseDecisionBeforeCommit = true
        outbox = relaunch()
        await outbox.drain(api: api)
        let frozen = try XCTUnwrap(outbox.work(server, id: original.id)?.protectedDecisionBody)
        let attachment = try XCTUnwrap((try json(frozen)["attachments"] as? [[String: Any]])?.first)
        XCTAssertEqual(attachment["piece"] as? String, "attachment_upload")
        XCTAssertNil(attachment["local_video"])
        OfflineProtocol.state.loseDecisionAfterCommit = true
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: original.id)?.state, .waiting)
        var newer = piece; newer.fileName = "Newer edit.mov"
        let newerBytes = try JSONEncoder().encode([newer])
        try store.put(server: server, kind: "attachments", id: "video-guidance", data: newerBytes)
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: original.id)?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.decisionBodies.map(\.0), [original.id, original.id])
        XCTAssertEqual(OfflineProtocol.state.decisionBodies.map(\.1), [frozen, frozen])
        XCTAssertEqual(OfflineProtocol.state.decisionOutcomes, 1)
        XCTAssertEqual(OfflineProtocol.state.uploadReservations, 1)
        XCTAssertEqual(try store.record(server: server, kind: "attachments", id: "video-guidance")?.payload, newerBytes)
    }

    func testChangedProposalRefusesBothDecisionKindsOnTheirItemAndKeepsGuidance() async throws {
        let outbox = Outbox(store: store)
        try outbox.enqueue(try decision("approve"), api: api)
        OfflineProtocol.state.bumpProposalID()
        try outbox.enqueue(try decision("return", kind: .sendBack), api: api)
        OfflineProtocol.state.bumpProposalID()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.entries(server).map(\.state), [.failed, .failed])
        XCTAssertEqual(outbox.entries(server).first?.note, "Not sent. Proposal changed")
        let frozen = try XCTUnwrap(outbox.entries(server).last?.protectedDecisionBody)
        XCTAssertEqual(try APIClient.decoder().decode(DecisionCommand.self, from: frozen).message, "Keep these exact words")
    }

    // MARK: Mark read

    func testMarkReadCoalescesToTheHighestPointAndResendsAfterALostResponse() async throws {
        var outbox = Outbox(store: store)
        OfflineProtocol.state.offline = true
        for through in [3, 9, 5] {
            try store.outgoing.enqueueMarkRead(server: server, owner: .chief, conversationID: "conversation", through: through)
        }
        try store.outgoing.enqueueMarkRead(server: server, owner: .chief, conversationID: "other", through: 2)
        await outbox.drain(api: api)
        let saved = outbox.entries(server)
        XCTAssertEqual(saved.map(\.readThroughSequence), [9, 2], "One waiting read per conversation, at the highest point")
        outbox = relaunch()
        OfflineProtocol.state.offline = false
        OfflineProtocol.state.loseResponse = true
        await outbox.drain(api: api)
        outbox = relaunch()
        await outbox.drain(api: api)
        let reads = OfflineProtocol.state.reads
        XCTAssertEqual(reads.count, 3, "One lost read is sent again; nothing else repeats")
        XCTAssertEqual(Set(reads.filter { $0.0 == "conversation" }.map(\.1)), [9])
        XCTAssertEqual(Set(reads.filter { $0.0 == "other" }.map(\.1)), [2])
        XCTAssertEqual(outbox.entries(server).map(\.state), [.sent, .sent])
        try outbox.store.outgoing.enqueueMarkRead(server: server, owner: .chief, conversationID: "conversation", through: 9)
        XCTAssertEqual(outbox.entries(server).count, 2, "A point already sent is not saved again")
    }

    func testAnOpenChatSendsItsNewestReadPointOnceInEachIntervalAndSavesTheRestWhenThePersonLeaves() async throws {
        let open = Outbox(store: store, openReadInterval: 60)
        var outbox = open
        func read(_ through: Int) { open.readOpenChat(owner: .chief, conversationID: "conversation", through: through, api: api) }
        for through in 1...3 { read(through) }
        for _ in 0..<200 where OfflineProtocol.state.reads.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(OfflineProtocol.state.reads.map(\.1), [3])
        XCTAssertTrue(outbox.entries(server).isEmpty, "An open chat writes no read points")
        await outbox.saveOpenReads()
        XCTAssertEqual(outbox.entries(server).map(\.state), [.sent])
        XCTAssertEqual(OfflineProtocol.state.reads.count, 1, "A sent point is only saved")
        read(4)
        for _ in 0..<200 where OfflineProtocol.state.reads.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
        for through in 5...9 { read(through) }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(OfflineProtocol.state.reads.map(\.1), [3, 4], "New rows wait for the interval")
        OfflineProtocol.state.offline = true
        await outbox.saveOpenReads()
        await outbox.drain(api: api)
        outbox = relaunch()
        XCTAssertEqual(outbox.entries(server).compactMap(\.readThroughSequence).max(), 9, "Review knows it after a relaunch, also with no connection")
        OfflineProtocol.state.offline = false
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.entries(server).map(\.readThroughSequence), [9], "One sent read point stays for each chat")
    }

    // MARK: Ask answers

    private let question = AskAnswer(conversationID: "conversation", request: .userInput(requestID: "request-1"),
        questions: [.init(id: "colourChoice", prompt: "Which colour?", answers: ["blue"], labels: ["Blue"])])
    func testUpgradeRestoresWaitingAskIDBeforeAnotherAnswerCanBeSaved() throws {
        let work = PendingWork(id: "old-answer", created: .now, kind: .askAnswer, owner: .chief, askAnswer: question)
        try store.outgoing.enqueue(work, server: server)
        // The optional metadata column is empty after upgrading an older store.
        let container = try ModelContainer(for: Schema([LocalRecord.self, OutgoingMetadata.self]),
                                           configurations: [ModelConfiguration(url: storeURL)])
        let context = ModelContext(container)
        let old = try XCTUnwrap(context.fetch(FetchDescriptor<OutgoingMetadata>()).first)
        old.askID = nil
        try context.save()
        XCTAssertNil(try store.outgoing.summary(server: server, id: work.id)?.askID)

        let outbox = relaunch()
        let summaries = try store.outgoing.summaries(server: server, conversationID: question.conversationID)
        XCTAssertNil(outbox.work(server, id: work.id)?.notificationName)
        XCTAssertEqual(summaries.map(\.askID), ["request-1"], "The card sees the old answer")
        XCTAssertThrowsError(try outbox.enqueueAskAnswer(question, owner: .chief, api: api))
        let next = AskAnswer(conversationID: question.conversationID, request: .userInput(requestID: "request-2"),
                             questions: question.questions)
        try store.outgoing.enqueue(.init(id: "next-answer", created: .now, kind: .askAnswer, owner: .chief, askAnswer: next), server: server)
        XCTAssertEqual(outbox.entries(server).compactMap { $0.askAnswer?.request.id }, ["request-1", "request-2"])
    }

    func testVideoAnswerRetriesTheSameUploadOnItsOwnQuestion() async throws {
        let (message, file) = try savedVideoMessage("answer", file: "palette.mov")
        defer { try? FileManager.default.removeItem(at: file) }
        var answer = question
        let video = try XCTUnwrap(message.message?.content.last)
        answer.questions.append(.init(id: "sample", prompt: "Sample?", answers: [], labels: [], attachments: [video]))
        var outbox = Outbox(store: store)
        let operation = try outbox.enqueueAskAnswer(answer, owner: .ticket("ticket"), api: api)
        XCTAssertThrowsError(try outbox.enqueueAskAnswer(answer, owner: .ticket("ticket"), api: api))
        OfflineProtocol.state.loseAnswerBeforeSave = true
        await outbox.drain(api: api)
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: operation)?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.uploadReservations, 1)
        XCTAssertEqual(OfflineProtocol.state.answers, [operation, operation])
        for body in OfflineProtocol.state.answerBodies {
            let fields = try XCTUnwrap(body["answers"] as? [String: [String: Any]])
            XCTAssertNil(fields["colourChoice"]?["attachments"])
            XCTAssertEqual(fields["sample"]?["attachments"] as? [[String: String]],
                           [["piece": "attachment_upload", "upload_id": "upload-1"]])
        }
    }

    /// Risk: a file in an answer that drops again and again holds the line of its agent for good.
    func testAnAnswerWhoseFileKeepsDroppingFailsAfterTheBound() async throws {
        let (message, file) = try savedVideoMessage("answer", file: "sample.pdf")
        defer { try? FileManager.default.removeItem(at: file) }
        var answer = question
        answer.questions[0].attachments = [try XCTUnwrap(message.message?.content.last)]
        var clock = Date.now
        let outbox = Outbox(store: store, now: { clock })
        let operation = "answer"
        try store.outgoing.enqueue(PendingWork(id: operation, created: .now, kind: .askAnswer, owner: .ticket("ticket"), askAnswer: answer), server: server)
        OfflineProtocol.state.dropEveryUpload = true
        for _ in 0..<Outbox.unsettledAttemptBound {
            XCTAssertEqual(outbox.work(server, id: operation)?.state, .waiting)
            await outbox.drain(api: api); clock += 60
        }
        XCTAssertEqual(outbox.work(server, id: operation)?.state, .failed)
        XCTAssertEqual(outbox.work(server, id: operation)?.note, Outbox.droppedUploadNote)
        XCTAssertTrue(OfflineProtocol.state.answers.isEmpty)
    }

    func testExpiredGrantsAndFilesNeverBecomeChatMessages() async throws {
        let outbox = Outbox(store: store)
        OfflineProtocol.state.answerFate = "refused"
        let permission = AskAnswer(conversationID: "conversation", request: .permission(askID: "a", optionID: "once"),
            questions: [.init(id: "a", prompt: "Export?", answers: ["once"], labels: ["Allow once"])])
        var withFile = question
        withFile.questions[0].attachments = [.init(piece: "file", data: "YWJj", mediaType: "text/plain", fileName: "sample.txt")]
        for answer in [permission, withFile, decline()] {
            let operation = try outbox.enqueueAskAnswer(answer, owner: .chief, api: api)
            await outbox.drain(api: api)
            XCTAssertEqual(outbox.work(server, id: operation)?.state, .failed)
            XCTAssertNil(outbox.work(server, id: Outbox.lateAnswerMessageID(operationID: operation)))
        }
        XCTAssertTrue(OfflineProtocol.state.writes.isEmpty)
    }

    private func decline(draftID: String? = nil) -> AskAnswer {
        AskAnswer(conversationID: "conversation", request: .decline(requestID: "request-1"),
                  questions: [.init(id: "colourChoice", prompt: "Which colour?", answers: [], labels: [], draftID: draftID)])
    }
    /// Risk: a decline goes out twice, is lost offline, or carries the answer it replaces.
    func testDeclineWaitsOfflineGoesOutOnceAndThenClearsTheAnswer() async throws {
        store.saveDraft("A long answer", server: server, id: "answer:colour")
        var outbox = Outbox(store: store)
        let withWords = AskAnswer(conversationID: "conversation", request: .decline(requestID: "request-1"), questions: question.questions)
        XCTAssertThrowsError(try outbox.enqueueAskAnswer(withWords, owner: .ticket("ticket"), api: api))
        OfflineProtocol.state.offline = true
        let operation = try outbox.enqueueAskAnswer(decline(draftID: "answer:colour"), owner: .ticket("ticket"), api: api)
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: operation)?.state, .waiting)
        XCTAssertEqual(store.draft(server: server, id: "answer:colour"), "A long answer")

        outbox = relaunch()
        OfflineProtocol.state.offline = false
        OfflineProtocol.state.loseResponse = true
        await outbox.drain(api: api)
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: operation)?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.answers, [operation], "Its receipt settles the lost reply")
        XCTAssertEqual(OfflineProtocol.state.answerBodies.first as? [String: String], ["request_id": "request-1", "operation_id": operation])
        XCTAssertTrue(OfflineProtocol.state.requests.contains("POST /api/conversation/conversations/conversation/user-input-declines"))
        XCTAssertEqual(store.draft(server: server, id: "answer:colour"), "")
        XCTAssertTrue(OfflineProtocol.state.writes.isEmpty)
    }
    /// Risk: a refused decline deletes the answer or blocks it.
    func testRefusedDeclineKeepsTheAnswerWhichCanStillGoOut() async throws {
        let outbox = Outbox(store: store)
        store.saveDraft("Blue", server: server, id: "answer:colour")
        OfflineProtocol.state.answerFate = "refused"
        OfflineProtocol.state.pendingUserInput = "request-1"
        let declined = try outbox.enqueueAskAnswer(decline(draftID: "answer:colour"), owner: .ticket("ticket"), api: api)
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: declined)?.state, .failed)
        XCTAssertEqual(outbox.work(server, id: declined)?.note, "Not sent. The decline was not taken. The question still waits.")
        XCTAssertEqual(store.draft(server: server, id: "answer:colour"), "Blue")
        OfflineProtocol.state.answerFate = "applied"
        let answered = try outbox.enqueueAskAnswer(question, owner: .ticket("ticket"), api: api)
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: answered)?.state, .sent)
        XCTAssertEqual(OfflineProtocol.state.answers, [declined, answered])
    }
    /// Risk: an older build cannot read a saved decline and holds or loses the work behind it.
    func testAnUnknownSavedAskKindFailsAloneAndLaterWorkGoesOut() async throws {
        let work = PendingWork(id: "decline", created: .now, kind: .askAnswer, owner: .ticket("ticket"), askAnswer: decline())
        try store.outgoing.enqueue(work, server: server)
        try store.outgoing.enqueue(message("behind"), server: server)
        let payload = String(decoding: try JSONEncoder().encode(work), as: UTF8.self)
        let unknown = payload.replacingOccurrences(of: #""decline":{"#, with: #""laterKind":{"#)
        XCTAssertNotEqual(unknown, payload)
        try replaceOutgoingPayload(Data(unknown.utf8), storeURL: storeURL, server: server, id: work.id)
        let outbox = relaunch()
        await outbox.drain(api: api)
        let row = try XCTUnwrap(store.outgoing.summary(server: server, id: work.id))
        XCTAssertTrue(row.refused)
        XCTAssertEqual(row.note, "This saved item could not be read.")
        XCTAssertTrue(OfflineProtocol.state.answers.isEmpty)
        XCTAssertEqual(OfflineProtocol.state.writes, ["behind"])
    }

    func testRefusedAskKeepsItsDraftAndAnExplicitRetryCanBecomeALateMessage() async throws {
        var outbox = Outbox(store: store)
        OfflineProtocol.state.answerFate = "refused"
        OfflineProtocol.state.pendingUserInput = "request-2"
        let draftID = "review-ask:conversation"
        store.saveDraft("  Blue  ", server: server, id: draftID)
        let operation = try outbox.enqueueAskAnswer(question, owner: .ticket("ticket"), api: api, draftID: draftID)
        await outbox.drain(api: api)
        XCTAssertTrue(OfflineProtocol.state.writes.isEmpty, "Another waiting ask may hide this one")
        XCTAssertEqual(outbox.work(server, id: operation)?.state, .failed)
        XCTAssertEqual(outbox.work(server, id: operation)?.note, "Not sent. The answer was not taken. The question still waits.")
        XCTAssertEqual(store.draft(server: server, id: draftID), "  Blue  ")
        store.saveDraft("A newer draft", server: server, id: draftID)

        OfflineProtocol.state.pendingUserInput = nil
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.answers, [operation], "The refusal waits for the owner")
        let retried = await outbox.retry(operation, api: api)
        XCTAssertEqual(retried, operation)
        await outbox.drain(api: api)
        await outbox.drain(api: api)
        outbox = relaunch()
        await outbox.drain(api: api)

        let late = Outbox.lateAnswerMessageID(operationID: operation)
        XCTAssertEqual(OfflineProtocol.state.answers, [operation, operation], "Retry reuses the operation ID")
        XCTAssertEqual(OfflineProtocol.state.writes, [late], "One late message, sent once")
        let body = try JSONSerialization.jsonObject(with: XCTUnwrap(OfflineProtocol.state.messageBodies.first?.1)) as! [String: Any]
        XCTAssertEqual(body["conversation_id"] as? String, "conversation")
        XCTAssertEqual((body["content"] as? [[String: Any]])?.first?["text"] as? String, "Answer to \"Which colour?\": Blue")
        XCTAssertEqual(outbox.work(server, id: operation)?.state, .sent)
        XCTAssertEqual(outbox.work(server, id: late)?.state, .sent)
        XCTAssertEqual(store.draft(server: server, id: draftID), "A newer draft")
        let sentAnswer = try XCTUnwrap(OfflineProtocol.state.answerBodies.first)
        let answers = (sentAnswer["answers"] as? [String: Any])?["colourChoice"] as? [String: Any]
        XCTAssertEqual(answers?["answers"] as? [String], ["blue"], "Question IDs reach the server as named")
    }
    func testAnswerRefusedWithAnHTTPErrorShowsTheServerReasonImmediately() async throws {
        let outbox = Outbox(store: store)
        OfflineProtocol.state.answerStatus = 409
        OfflineProtocol.state.pendingUserInput = "request-1"
        let operation = try outbox.enqueueAskAnswer(question, owner: .ticket("ticket"), api: api)
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: operation)?.state, .failed)
        XCTAssertEqual(outbox.work(server, id: operation)?.note, "Not sent. The conversation is not the Ticket's active conversation")
        XCTAssertEqual(OfflineProtocol.state.answers, [operation])
        XCTAssertTrue(OfflineProtocol.state.writes.isEmpty)
    }
    // The home keeps the first answer to a card. A second one of the same kind is the first that got lost.
    func testAConnectionAnswerSurvivesALostReplyAndSaysWhenItCameTooLate() async throws {
        let answer = AskAnswer(conversationID: "conversation", request: .connection(cardID: "cc1", answer: "once"),
                               questions: [.init(id: "cc1", prompt: "Send email", answers: ["once"], labels: ["Allow once"])])
        for (fate, state) in [("applied", PendingWork.State.sent), ("refused", .failed)] {
            OfflineProtocol.state.answerFate = fate
            var outbox = Outbox(store: store)
            OfflineProtocol.state.loseResponse = true
            let operation = try outbox.enqueueAskAnswer(answer, owner: .ticket("ticket"), api: api)
            await outbox.drain(api: api)
            outbox = relaunch()
            await outbox.drain(api: api)
            XCTAssertEqual(outbox.work(server, id: operation)?.state, state)
            if state == .failed {
                XCTAssertEqual(outbox.closedCards["cc1"]?.state, "declined")
                XCTAssertEqual(outbox.work(server, id: operation)?.note,
                               "Your answer came too late, so it did not count. This request is closed: You said no. Nothing was sent.")
            }
            await outbox.drain(api: api)
        }
        XCTAssertEqual(OfflineProtocol.state.answerBodies.map { $0["answer"] as? String }, Array(repeating: "once", count: 4))
        XCTAssertTrue(OfflineProtocol.state.writes.isEmpty, "A late answer never becomes a message")
    }
    func testRefusedAskAnswerWithAReceiptSendsNothingMore() async throws {
        let outbox = Outbox(store: store)
        OfflineProtocol.state.answerFate = "refused"
        let operation = try outbox.enqueueAskAnswer(question, owner: .ticket("ticket"), api: api)
        OfflineProtocol.state.answerReceipts[operation] = "applied"
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.answers, [operation])
        XCTAssertTrue(OfflineProtocol.state.writes.isEmpty, "A receipt means the answer landed")
        XCTAssertEqual(outbox.work(server, id: operation)?.state, .sent)
        XCTAssertEqual(outbox.entries(server).count, 1)
    }
    func testLostAskAnswerChecksItsReceiptBeforeAnythingElse() async throws {
        var outbox = Outbox(store: store)
        let lost = try outbox.enqueueAskAnswer(question, owner: .ticket("ticket"), api: api)
        OfflineProtocol.state.loseResponse = true
        await outbox.drain(api: api)
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.requests.filter { $0.contains("answer") }, [
            "POST /api/conversation/conversations/conversation/user-input-answers",
            "GET /api/conversation/conversations/conversation/answer-receipts/\(lost)",
        ], "The first answer landed before its response was lost: its receipt settles it")
        XCTAssertEqual(outbox.work(server, id: lost)?.state, .sent)

        let unsaved = try outbox.enqueueAskAnswer(question, owner: .ticket("ticket"), api: api)
        OfflineProtocol.state.loseAnswerBeforeSave = true
        await outbox.drain(api: api)
        outbox = relaunch()
        await outbox.drain(api: api)
        XCTAssertEqual(OfflineProtocol.state.answers, [lost, unsaved, unsaved], "No receipt after a lost response: the same answer again")
        XCTAssertEqual(outbox.work(server, id: unsaved)?.state, .sent)
        XCTAssertTrue(OfflineProtocol.state.writes.isEmpty)
    }

    // MARK: Recordings

    func testTranscriptionPersistsDraftBeforeDeletingAudioAndDoesNotAppendTwice() async throws {
        let file = "test-\(UUID()).m4a"
        let url = LocalStore.directory.appendingPathComponent(file)
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        try Data([1, 2, 3]).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        store.saveDraft("Typed", server: server, id: "guidance")
        let outbox = Outbox(store: store)
        try outbox.save(PendingWork(id: "audio", created: .now, kind: .voice, audioFile: file, draftID: "guidance"), server: server)
        await outbox.drain(api: api)
        await relaunch().drain(api: api)
        XCTAssertEqual(store.draft(server: server, id: "guidance"), "Typed Recorded words")
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
        XCTAssertEqual(OfflineProtocol.state.writes, ["voice"])
    }

    func testRecordingIsInFlightOnlyWhileItsTranscriptionRequestRuns() async throws {
        let file = "test-\(UUID()).m4a"
        let url = LocalStore.directory.appendingPathComponent(file)
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        try Data([1, 2, 3]).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let outbox = Outbox(store: store)
        try outbox.save(PendingWork(id: "audio", created: .now, kind: .voice, audioFile: file, draftID: "guidance"), server: server)
        OfflineProtocol.state.offline = true
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: "audio")?.state, .waiting)
        XCTAssertTrue(DecisionGuidance.voicePending(store: store, server: server, draftID: "guidance"))
        XCTAssertTrue(outbox.transcriptionsInFlight.isEmpty, "A dropped request leaves the recording saved, not transcribing")

        OfflineProtocol.state.offline = false
        let gate = DispatchSemaphore(value: 0)
        OfflineProtocol.state.voiceGate = gate
        let online = relaunch()
        let drain = Task { await online.drain(api: api) }
        for _ in 0..<500 where online.transcriptionsInFlight.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(online.transcriptionsInFlight, ["audio"])
        gate.signal()
        await drain.value
        XCTAssertTrue(online.transcriptionsInFlight.isEmpty)
        XCTAssertFalse(DecisionGuidance.voicePending(store: store, server: server, draftID: "guidance"))
        XCTAssertEqual(online.work(server, id: "audio")?.state, .sent)
    }

    /// Risk: repeated phone timeouts with no other sign of the server must never exhaust
    /// retries and give up on an offline voice recording.
    func testOfflineVoiceNoteNeverStopsAfterRepeatedTimeouts() async throws {
        let file = "test-\(UUID()).m4a"
        let url = LocalStore.directory.appendingPathComponent(file)
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        try Data([1, 2, 3]).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let connection = ServerConnection(server: api.baseURL)
        connection.begin()
        let trackedAPI = APIClient(baseURL: api.baseURL, session: api.session, serverConnection: connection)
        let outbox = Outbox(store: store)
        try outbox.save(PendingWork(id: "offline-voice", created: .now, kind: .voice, audioFile: file, draftID: "chat-draft"), server: server)
        OfflineProtocol.state.voiceTimeout = true
        for _ in 0..<(Outbox.unsettledAttemptBound + 2) {
            await relaunch().drain(api: trackedAPI)
        }
        let summary = try XCTUnwrap(try store.outgoing.summary(server: server, id: "offline-voice"))
        XCTAssertEqual(summary.state, PendingWork.State.waiting.rawValue)
        XCTAssertEqual(summary.unsettledAttempts, 0)
        XCTAssertTrue(FileManager.default.fileExists(atPath: url.path))
    }

    /// Risk: a voice timeout while the server answers other requests used to loop forever.
    func testVoiceNoteStopsAfterFiveTimeoutsWhenServerAnswersOtherRequestsAndRetryWorks() async throws {
        let file = "test-\(UUID()).m4a"
        let url = LocalStore.directory.appendingPathComponent(file)
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        try Data([1, 2, 3]).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let connection = ServerConnection(server: api.baseURL)
        connection.begin()
        let trackedAPI = APIClient(baseURL: api.baseURL, session: api.session, serverConnection: connection)
        store.saveDraft("For Rosa:", server: server, id: "chat-draft")
        let outbox = Outbox(store: store)
        try outbox.save(PendingWork(id: "timeout-voice", created: .now, kind: .voice, audioFile: file, draftID: "chat-draft"), server: server)
        let baseURL = trackedAPI.baseURL
        OfflineProtocol.state.voiceTimeout = true
        OfflineProtocol.state.onVoiceAttempt = {
            let group = DispatchGroup()
            group.enter()
            Task { @MainActor in
                let other = connection.attempt(server: baseURL)
                connection.answered(other)
                group.leave()
            }
            _ = group.wait(timeout: .now() + 5)
        }
        for attempt in 1..<Outbox.unsettledAttemptBound {
            await relaunch().drain(api: trackedAPI)
            let summary = try XCTUnwrap(try store.outgoing.summary(server: server, id: "timeout-voice"))
            XCTAssertEqual(summary.state, PendingWork.State.waiting.rawValue, "Attempt \(attempt) still waits")
            XCTAssertEqual(summary.unsettledAttempts, attempt)
        }
        await relaunch().drain(api: trackedAPI)
        let failed = try XCTUnwrap(try store.outgoing.summary(server: server, id: "timeout-voice"))
        XCTAssertEqual(failed.state, PendingWork.State.failed.rawValue)
        XCTAssertEqual(failed.unsettledAttempts, Outbox.unsettledAttemptBound)
        XCTAssertTrue(FileManager.default.fileExists(atPath: url.path), "Failed voice note keeps its recording for Retry")

        OfflineProtocol.state.voiceTimeout = false
        OfflineProtocol.state.onVoiceAttempt = nil
        let recovered = relaunch()
        _ = await recovered.retry("timeout-voice", api: trackedAPI)
        await recovered.drain(api: trackedAPI)
        XCTAssertEqual(recovered.work(server, id: "timeout-voice")?.state, .sent)
        XCTAssertEqual(store.draft(server: server, id: "chat-draft"), "For Rosa: Recorded words")
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }

    /// Risk: an open chat box writes its full text on each key press. Spoken words arriving
    /// in the outbox must update the saved draft and the open box in one step, preserving order.
    func testTypingBeforeAndAfterVoiceArrivalKeepsAllTextInOrder() async throws {
        let file = "test-\(UUID()).m4a"
        let url = LocalStore.directory.appendingPathComponent(file)
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        try Data([1, 2, 3]).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let outbox = Outbox(store: store)
        let model = ConversationModel(outbox: outbox)
        model.restore(owner: .chief, api: api)
        let draftID = try XCTUnwrap(model.composer.voiceDraftID)
        model.composer.draft = "For Rosa:"
        try outbox.save(PendingWork(id: "chat-voice", created: .now, kind: .voice, audioFile: file, draftID: draftID), server: server)
        await outbox.drain(api: api)
        XCTAssertEqual(model.composer.draft, "For Rosa: Recorded words")
        model.composer.draft += " today"
        XCTAssertEqual(model.composer.draft, "For Rosa: Recorded words today")
        XCTAssertEqual(store.draft(server: server, id: draftID), "For Rosa: Recorded words today")
    }

    /// Risk: sending while a recording waits or failed would drop the spoken words.
    func testSendDoesNothingWhileDraftHasPendingVoice() async throws {
        let outbox = Outbox(store: store)
        let model = ConversationModel(outbox: outbox)
        model.restore(owner: .chief, api: api)
        let draftID = try XCTUnwrap(model.composer.voiceDraftID)
        model.composer.draft = "Typed draft"
        try outbox.save(PendingWork(id: "pending-voice", created: .now, kind: .voice, state: .waiting, audioFile: "v.m4a", draftID: draftID), server: server)
        XCTAssertTrue(model.composer.hasPendingVoice)
        let sentWaiting = await model.send(to: .chief)
        XCTAssertFalse(sentWaiting)
        XCTAssertEqual(model.composer.draft, "Typed draft")

        try store.outgoing.settle(server: server, id: "pending-voice", state: .failed, note: "Did not become words")
        XCTAssertTrue(model.composer.hasPendingVoice)
        let sentFailed = await model.send(to: .chief)
        XCTAssertFalse(sentFailed)

        try store.remove(server: server, kind: "outbox", id: "pending-voice")
        XCTAssertFalse(model.composer.hasPendingVoice)
        let sentAfterCancel = await model.send(to: .chief)
        XCTAssertTrue(sentAfterCancel)
        XCTAssertEqual(model.composer.draft, "")
    }

    /// Risk: when the home is down (proxy 502/503/504 with `homeDidNotAnswer`), five tries
    /// would stop in about a minute instead of keeping "Becomes words when it's back".
    func testVoiceNoteWaitsWhenHomeDoesNotAnswerMoreThanFiveTimes() async throws {
        let file = "test-\(UUID()).m4a"
        let url = LocalStore.directory.appendingPathComponent(file)
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        try Data([1, 2, 3]).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let outbox = Outbox(store: store)
        try outbox.save(PendingWork(id: "home-down-voice", created: .now, kind: .voice, audioFile: file, draftID: "chat-draft"), server: server)
        OfflineProtocol.state.voiceStatus = 502
        for _ in 0..<(Outbox.unsettledAttemptBound + 2) {
            await relaunch().drain(api: api)
        }
        let summary = try XCTUnwrap(try store.outgoing.summary(server: server, id: "home-down-voice"))
        XCTAssertEqual(summary.state, PendingWork.State.waiting.rawValue)
        XCTAssertEqual(summary.unsettledAttempts, 0)
        XCTAssertTrue(FileManager.default.fileExists(atPath: url.path))
    }

    /// Risk: answering one question by voice and starting a recording on the next question
    /// before the first transcript arrives must keep both drafts and pending states isolated.
    func testQuestionAnsweredByVoiceAndNextQuestionRecordedBeforeFirstArrives() async throws {
        let file1 = "test-\(UUID()).m4a", file2 = "test-\(UUID()).m4a"
        let url1 = LocalStore.directory.appendingPathComponent(file1)
        let url2 = LocalStore.directory.appendingPathComponent(file2)
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        try Data([1, 2, 3]).write(to: url1)
        try Data([4, 5, 6]).write(to: url2)
        defer { try? FileManager.default.removeItem(at: url1); try? FileManager.default.removeItem(at: url2) }
        let outbox = Outbox(store: store)
        let first = ComposerDraft(store: outbox.store)
        let second = ComposerDraft(store: outbox.store)
        first.restore(owner: .chief, api: api, draftID: "answer:q1")
        second.restore(owner: .chief, api: api, draftID: "answer:q2")
        try outbox.save(PendingWork(id: "q1-voice", created: .now, kind: .voice, state: .waiting, audioFile: file1, draftID: "answer:q1"), server: server)
        let gate = DispatchSemaphore(value: 0)
        OfflineProtocol.state.voiceGate = gate
        let drainFirst = Task { await outbox.drain(api: api) }
        for _ in 0..<500 where !outbox.transcriptionsInFlight.contains("q1-voice") { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(outbox.transcriptionsInFlight.contains("q1-voice"))

        try outbox.save(PendingWork(id: "q2-voice", created: .now, kind: .voice, state: .recording, audioFile: file2, draftID: "answer:q2"), server: server)
        XCTAssertTrue(first.hasPendingVoice)
        XCTAssertTrue(second.hasPendingVoice)

        gate.signal()
        await drainFirst.value
        XCTAssertEqual(first.draft, "Recorded words")
        XCTAssertFalse(first.hasPendingVoice)
        XCTAssertTrue(second.hasPendingVoice)
        XCTAssertEqual(outbox.work(server, id: "q2-voice")?.state, .recording)

        OfflineProtocol.state.voiceGate = nil
        var q2Waiting = try XCTUnwrap(outbox.work(server, id: "q2-voice"))
        q2Waiting.state = .waiting
        try outbox.save(q2Waiting, server: server)
        await outbox.drain(api: api)
        XCTAssertEqual(second.draft, "Recorded words")
        XCTAssertFalse(second.hasPendingVoice)
    }

#if os(iOS)
    /// Risk: a second box opened on the same draft must not treat a live recording as
    /// interrupted and send an unfinished file.
    func testSecondBoxOnSameDraftDoesNotSendLiveRecording() async throws {
        let file = "test-\(UUID()).m4a"
        let url = LocalStore.directory.appendingPathComponent(file)
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        try Data([1, 2, 3]).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let outbox = Outbox(store: store)
        var live = PendingWork(id: "live-voice", created: .now, kind: .voice, audioFile: file, draftID: "shared-draft")
        live.state = .recording
        try outbox.save(live, server: server)
        let first = VoiceRecorder(outbox: outbox)
        let second = VoiceRecorder(outbox: outbox)
        first.simulateRecording(work: live, api: api)
        second.restore(api: api, draftID: "shared-draft", savedWork: outbox.entries(server, draftID: "shared-draft"))
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: "live-voice")?.state, .recording)
        XCTAssertTrue(OfflineProtocol.state.writes.isEmpty)
        first.preserve()
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: "live-voice")?.state, .sent)
        XCTAssertEqual(store.draft(server: server, id: "shared-draft"), "Recorded words")
    }

    /// Risk: cancelling a slow transcription and starting a new recording must not let the
    /// old drain (whether it succeeds or fails) clear or fail the new recording.
    func testCancelDuringSlowTranscriptionAndNewRecordingIsNotWipedByOldResult() async throws {
        func makeAudio(_ id: String) throws -> (PendingWork, URL) {
            let file = "test-\(id)-\(UUID()).m4a"
            let url = LocalStore.directory.appendingPathComponent(file)
            try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
            try Data([1, 2, 3]).write(to: url)
            let work = PendingWork(id: id, created: .now, kind: .voice, state: .recording, audioFile: file, draftID: "race-draft")
            return (work, url)
        }
        let (first, url1) = try makeAudio("first")
        let (second, url2) = try makeAudio("second")
        let (third, url3) = try makeAudio("third")
        defer {
            try? FileManager.default.removeItem(at: url1)
            try? FileManager.default.removeItem(at: url2)
            try? FileManager.default.removeItem(at: url3)
        }
        let outbox = Outbox(store: store)
        let recorder = VoiceRecorder(outbox: outbox)
        defer { recorder.cancel() }

        try outbox.save(first, server: server)
        recorder.simulateRecording(work: first, api: api)
        let gate1 = DispatchSemaphore(value: 0)
        OfflineProtocol.state.voiceGate = gate1
        let stop1 = Task { await recorder.stop(api: api) }
        for _ in 0..<500 where !outbox.transcriptionsInFlight.contains("first") { try await Task.sleep(for: .milliseconds(10)) }
        recorder.cancel()
        try outbox.save(second, server: server)
        recorder.simulateRecording(work: second, api: api)
        gate1.signal()
        _ = await stop1.value
        XCTAssertEqual(recorder.phase, .recording)
        XCTAssertEqual(outbox.work(server, id: "second")?.state, .recording)

        let gate2 = DispatchSemaphore(value: 0)
        OfflineProtocol.state.voiceGate = gate2
        OfflineProtocol.state.voiceStatus = 400
        let stop2 = Task { await recorder.stop(api: api) }
        for _ in 0..<500 where !outbox.transcriptionsInFlight.contains("second") { try await Task.sleep(for: .milliseconds(10)) }
        recorder.cancel()
        try outbox.save(third, server: server)
        recorder.simulateRecording(work: third, api: api)
        gate2.signal()
        _ = await stop2.value
        XCTAssertEqual(recorder.phase, .recording)
        XCTAssertNil(recorder.error)
        XCTAssertEqual(outbox.work(server, id: "third")?.state, .recording)
    }

    /// Risk: when the last composer showing a recorder leaves mid-recording, the audio must
    /// be preserved and transcribed into the draft.
    func testComposerLeavingDuringRecordingPreservesAndTranscribesIntoDraft() async throws {
        let file = "test-\(UUID()).m4a"
        let url = LocalStore.directory.appendingPathComponent(file)
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        try Data([1, 2, 3]).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let outbox = Outbox(store: store)
        let recorder = VoiceRecorder(outbox: outbox)
        let composerID = UUID()
        recorder.shown(by: composerID)
        let live = PendingWork(id: "leaving-voice", created: .now, kind: .voice, state: .recording, audioFile: file, draftID: "leaving-draft")
        try outbox.save(live, server: server)
        recorder.simulateRecording(work: live, api: api)
        recorder.hidden(by: composerID)
        await outbox.drain(api: api)
        XCTAssertEqual(outbox.work(server, id: "leaving-voice")?.state, .sent)
        XCTAssertEqual(store.draft(server: server, id: "leaving-draft"), "Recorded words")
    }

    /// Risk: a silent recording that waited offline must keep its sound for Retry when no
    /// speech is heard, and must not show that failure on another draft.
    func testEmptyTranscriptKeepsTheRecordingForRetry() async throws {
        let file = "test-\(UUID()).m4a"
        let url = LocalStore.directory.appendingPathComponent(file)
        try FileManager.default.createDirectory(at: LocalStore.directory, withIntermediateDirectories: true)
        try Data([1, 2, 3]).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        var clock = Date.now
        let outbox = Outbox(store: store, now: { clock })
        let recorder = VoiceRecorder(outbox: outbox)
        try outbox.save(PendingWork(id: "silent-voice", created: .now, kind: .voice, state: .waiting, audioFile: file, draftID: "silent-draft"), server: server)
        OfflineProtocol.state.offline = true
        await outbox.drain(api: api)
        recorder.restore(api: api, draftID: "silent-draft", savedWork: outbox.entries(server, draftID: "silent-draft"))
        XCTAssertEqual(recorder.phase, .saved)

        clock += 6
        OfflineProtocol.state.offline = false
        OfflineProtocol.state.voiceTranscript = ""
        await outbox.drain(api: api)
        recorder.restore(api: api, draftID: "silent-draft", savedWork: outbox.entries(server, draftID: "silent-draft"))
        XCTAssertEqual(recorder.phase, .failed)
        XCTAssertEqual(recorder.error, "No speech heard")
        XCTAssertTrue(FileManager.default.fileExists(atPath: url.path))

        recorder.restore(api: api, draftID: "other-draft", savedWork: [])
        XCTAssertEqual(recorder.phase, .idle)
        XCTAssertNil(recorder.error)

        recorder.restore(api: api, draftID: "silent-draft", savedWork: outbox.entries(server, draftID: "silent-draft"))
        OfflineProtocol.state.voiceTranscript = "Recorded words"
        _ = await recorder.transcribe(api: api)
        for _ in 0..<500 where outbox.work(server, id: "silent-voice")?.state != .sent { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(store.draft(server: server, id: "silent-draft"), "Recorded words")
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }
#endif
}

private final class OfflineState: @unchecked Sendable {
    private let lock = NSLock()
    private var values = Values()
    private struct Values {
        var offline = false
        var responseError: URLError.Code = .networkConnectionLost
        var writesPaused = false
        var moveOnDrop = false
        var loseResponse = false
        var loseAnswerBeforeSave = false
        var ticket = Data()
        var writes: [String] = []
        var messageBodies: [(String, Data)] = []
        var deliveredMessages: [String] = []
        var refuseMessageIDs: Set<String> = []
        var loseResponseIDs: Set<String> = []
        var messageFates: [String: String] = [:]
        var replyOutcome = "delivered"
        var pendingReads = 0
        var discardReason: String?
        var refusalHasPush = false
        var replyGate: DispatchSemaphore?
        var replyStatus = 200
        var messageAnswer: [String: String]?
        var viewItems: [[String: Any]] = []
        var viewStatus: [String: Any]?
        var heldChange: String?
        var heldStatus = 200
        var queuedEditIDs: [String] = []
        var configuration: String?
        var viewReceipts: [String: String] = [:]
        var ownerOutcomes: [String: [String: Any]] = [:]
        var missingOwnerSends: Set<String> = []
        var viewReceiptSequences: [String: Int] = [:]
        var refusalQuestionStatus = 200
        var refusalQuestionError: URLError.Code?
        var createdConversation: String?
        var requests: [String] = []
        var reads: [(String, Int)] = []
        var answers: [String] = []
        var answerBodies: [[String: Any]] = []
        var answerFate = "applied"
        var answerReceipts: [String: String] = [:]
        var answerStatus = 200
        var pendingUserInput: String?
        var decisionReceipts: [String: Data] = [:]
        var recordedDecisions: [(String, Data)] = []
        var decisionOutcomes = 0
        var messageStatus = 200
        var loseDecisionBeforeCommit = false
        var loseDecisionAfterCommit = false
        var voiceGate: DispatchSemaphore?
        var voiceTimeout = false
        var voiceStatus = 200
        var voiceTranscript = "Recorded words"
        var onVoiceAttempt: (@Sendable () -> Void)?
        var uploadStatuses: [String: [String: Any]] = [:]
        var homeLevel = 2
        var uploadReservations = 0
        var reservedFiles: [String] = []
        var refusedFile: (name: String, status: Int, message: String)?
        var reservationStatus = 200
        var droppedFile: String?
        var uploadTransfers: [String] = []
        var interruptUpload = false
        var dropEveryUpload = false
        var loseMessageBeforeCommit = false
    }
    private func value<T>(_ key: KeyPath<Values, T>) -> T { lock.withLock { values[keyPath: key] } }
    private func store<T>(_ key: WritableKeyPath<Values, T>, _ new: T) { lock.withLock { values[keyPath: key] = new } }
    var offline: Bool { get { value(\.offline) } set { store(\.offline, newValue) } }
    var responseError: URLError.Code { get { value(\.responseError) } set { store(\.responseError, newValue) } }
    var writesPaused: Bool { get { value(\.writesPaused) } set { store(\.writesPaused, newValue) } }
    var moveOnDrop: Bool { get { value(\.moveOnDrop) } set { store(\.moveOnDrop, newValue) } }
    var loseResponse: Bool { get { value(\.loseResponse) } set { store(\.loseResponse, newValue) } }
    var loseAnswerBeforeSave: Bool { get { value(\.loseAnswerBeforeSave) } set { store(\.loseAnswerBeforeSave, newValue) } }
    var refuseMessageIDs: Set<String> { get { value(\.refuseMessageIDs) } set { store(\.refuseMessageIDs, newValue) } }
    var loseResponseIDs: Set<String> { get { value(\.loseResponseIDs) } set { store(\.loseResponseIDs, newValue) } }
    var messageFates: [String: String] { get { value(\.messageFates) } set { store(\.messageFates, newValue) } }
    var pendingReads: Int { get { value(\.pendingReads) } set { store(\.pendingReads, newValue) } }
    var discardReason: String? { get { value(\.discardReason) } set { store(\.discardReason, newValue) } }
    var queuedEditIDs: [String] { value(\.queuedEditIDs) }
    var replyGate: DispatchSemaphore? { get { value(\.replyGate) } set { store(\.replyGate, newValue) } }
    var replyStatus: Int { get { value(\.replyStatus) } set { store(\.replyStatus, newValue) } }
    var replyReads: [String] {
        requests.filter { $0.hasPrefix("GET /api/conversation/owner-sends/") }.map { String($0.split(separator: "/").last!) }
    }
    var refusalHasPush: Bool { get { value(\.refusalHasPush) } set { store(\.refusalHasPush, newValue) } }
    var replyOutcome: String { get { value(\.replyOutcome) } set { store(\.replyOutcome, newValue) } }
    var messageAnswer: [String: String]? { get { value(\.messageAnswer) } set { store(\.messageAnswer, newValue) } }
    var viewItems: [[String: Any]] { get { value(\.viewItems) } set { store(\.viewItems, newValue) } }
    var viewStatus: [String: Any]? { get { value(\.viewStatus) } set { store(\.viewStatus, newValue) } }
    var heldChange: String? { get { value(\.heldChange) } set { store(\.heldChange, newValue) } }
    var heldStatus: Int { get { value(\.heldStatus) } set { store(\.heldStatus, newValue) } }
    var configuration: String? { get { value(\.configuration) } set { store(\.configuration, newValue) } }
    var viewReceipts: [String: String] { get { value(\.viewReceipts) } set { store(\.viewReceipts, newValue) } }
    var viewReceiptSequences: [String: Int] { get { value(\.viewReceiptSequences) } set { store(\.viewReceiptSequences, newValue) } }
    var refusalQuestionStatus: Int { get { value(\.refusalQuestionStatus) } set { store(\.refusalQuestionStatus, newValue) } }
    var refusalQuestionError: URLError.Code? { get { value(\.refusalQuestionError) } set { store(\.refusalQuestionError, newValue) } }
    var missingOwnerSends: Set<String> { get { value(\.missingOwnerSends) } set { store(\.missingOwnerSends, newValue) } }
    var ownerOutcomes: [String: [String: Any]] { get { value(\.ownerOutcomes) } set { store(\.ownerOutcomes, newValue) } }
    var createdConversation: String? { get { value(\.createdConversation) } set { store(\.createdConversation, newValue) } }
    var answerFate: String { get { value(\.answerFate) } set { store(\.answerFate, newValue) } }
    var answerReceipts: [String: String] { get { value(\.answerReceipts) } set { store(\.answerReceipts, newValue) } }
    var answerStatus: Int { get { value(\.answerStatus) } set { store(\.answerStatus, newValue) } }
    var pendingUserInput: String? { get { value(\.pendingUserInput) } set { store(\.pendingUserInput, newValue) } }
    var messageStatus: Int { get { value(\.messageStatus) } set { store(\.messageStatus, newValue) } }
    var loseDecisionBeforeCommit: Bool { get { value(\.loseDecisionBeforeCommit) } set { store(\.loseDecisionBeforeCommit, newValue) } }
    var loseDecisionAfterCommit: Bool { get { value(\.loseDecisionAfterCommit) } set { store(\.loseDecisionAfterCommit, newValue) } }
    var voiceGate: DispatchSemaphore? { get { value(\.voiceGate) } set { store(\.voiceGate, newValue) } }
    var voiceTimeout: Bool { get { value(\.voiceTimeout) } set { store(\.voiceTimeout, newValue) } }
    var voiceStatus: Int { get { value(\.voiceStatus) } set { store(\.voiceStatus, newValue) } }
    var voiceTranscript: String { get { value(\.voiceTranscript) } set { store(\.voiceTranscript, newValue) } }
    var onVoiceAttempt: (@Sendable () -> Void)? { get { value(\.onVoiceAttempt) } set { store(\.onVoiceAttempt, newValue) } }
    var interruptUpload: Bool { get { value(\.interruptUpload) } set { store(\.interruptUpload, newValue) } }
    var dropEveryUpload: Bool { get { value(\.dropEveryUpload) } set { store(\.dropEveryUpload, newValue) } }
    var loseMessageBeforeCommit: Bool { get { value(\.loseMessageBeforeCommit) } set { store(\.loseMessageBeforeCommit, newValue) } }
    var homeLevel: Int { get { value(\.homeLevel) } set { store(\.homeLevel, newValue) } }
    var refusedFile: (name: String, status: Int, message: String)? { get { value(\.refusedFile) } set { store(\.refusedFile, newValue) } }
    var droppedFile: String? { get { value(\.droppedFile) } set { store(\.droppedFile, newValue) } }
    var reservedFiles: [String] { value(\.reservedFiles) }
    var uploadReservations: Int { value(\.uploadReservations) }
    var uploadTransfers: [String] { value(\.uploadTransfers) }
    var ticket: Data { value(\.ticket) }
    var writes: [String] { value(\.writes) }
    var messageBodies: [(String, Data)] { value(\.messageBodies) }
    var deliveredMessages: [String] { value(\.deliveredMessages) }
    var requests: [String] { value(\.requests) }
    var reads: [(String, Int)] { value(\.reads) }
    var answers: [String] { value(\.answers) }
    var answerBodies: [[String: Any]] { value(\.answerBodies) }
    var decisionBodies: [(String, Data)] { value(\.recordedDecisions) }
    var decisionOutcomes: Int { value(\.decisionOutcomes) }
    func reset(ticket: Data) { lock.withLock { values = Values(); values.ticket = ticket } }
    func expireReadyUploads() {
        lock.withLock {
            for id in Array(values.uploadStatuses.keys) where values.uploadStatuses[id]?["state"] as? String == "ready" {
                values.uploadStatuses[id]?["expires_at"] = Date().timeIntervalSince1970 - 1
            }
        }
    }
    private func admitUploads(_ body: [String: Any], key: String) {
        for piece in body[key] as? [[String: Any]] ?? [] {
            if let uploadID = piece["upload_id"] as? String {
                values.uploadStatuses[uploadID]?["state"] = "admitted"
            }
        }
    }
    func setTicketConversation(_ id: String) {
        lock.withLock {
            var value = try! JSONSerialization.jsonObject(with: values.ticket) as! [String: Any]
            value["conversation_id"] = id
            values.ticket = try! JSONSerialization.data(withJSONObject: value)
        }
    }
    func bumpProposalID() {
        lock.withLock {
            var value = try! JSONSerialization.jsonObject(with: values.ticket) as! [String: Any]
            var proposal = value["pending_proposal"] as! [String: Any]
            proposal["proposal_id"] = (proposal["proposal_id"] as! Int) + 1
            value["pending_proposal"] = proposal
            values.ticket = try! JSONSerialization.data(withJSONObject: value)
        }
    }
    private static func isAskAnswer(_ path: String) -> Bool { path.hasSuffix("-answers") || path.hasSuffix("/user-input-declines") }
    func status(_ request: URLRequest) -> Int {
        lock.withLock {
            let path = request.url!.path
            if path.hasSuffix("/attachment-uploads") { return values.reservationStatus }
            let refusalQuestion = path.hasSuffix("/view/receipts") || path.contains("/owner-sends/")
            if refusalQuestion, values.refusalQuestionStatus != 200 { return values.refusalQuestionStatus }
            if path.contains("/owner-sends/") { return values.replyStatus }
            if path.contains("/held-prompts/") { return values.heldStatus }
            if path.hasSuffix("voice-transcriptions") { return values.voiceStatus }
            return path.hasSuffix("/send") ? values.messageStatus : Self.isAskAnswer(path) ? values.answerStatus : 200
        }
    }
    private func requestBody(_ request: URLRequest) -> Data {
        var data = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; data.append(buffer, count: count) }
        }
        return data
    }
    private func respond(_ data: Data) throws -> Data {
        if values.loseResponse { values.loseResponse = false; throw URLError(values.responseError) }
        return data
    }
    func response(_ request: URLRequest) throws -> Data {
        try lock.withLock {
            let path = request.url!.path
            values.requests.append("\(request.httpMethod ?? "GET") \(path)")
            if values.offline { throw URLError(.notConnectedToInternet) }
            if path == "/api/meta" { return Data(#"{"ios_home_compatibility_level":\#(values.homeLevel)}"#.utf8) }
            if path.contains("/attachment-uploads") {
                if request.httpMethod == "POST" {
                    let body = try JSONSerialization.jsonObject(with: requestBody(request)) as! [String: Any]
                    values.reservationStatus = 200
                    if let refused = values.refusedFile, refused.name == body["filename"] as? String {
                        values.reservationStatus = refused.status
                        return try JSONSerialization.data(withJSONObject: ["error": ["code": "refused", "message": refused.message]])
                    }
                    values.reservedFiles.append("\(body["filename"]!) \(body["byte_count"]!)")
                    values.uploadReservations += 1
                    let id = "upload-\(values.uploadReservations)"
                    let status: [String: Any] = ["upload_id": id, "destination": body["destination"]!,
                        "filename": body["filename"]!, "byte_count": body["byte_count"]!, "received_bytes": 0,
                        "state": "reserved", "media_type": NSNull(), "expires_at": Date().timeIntervalSince1970 + 86400,
                        "error": NSNull()]
                    values.uploadStatuses[id] = status
                    return try JSONSerialization.data(withJSONObject: status)
                }
                let id = path.hasSuffix("/bytes") ? String(path.split(separator: "/").dropLast().last!) : request.url!.lastPathComponent
                var status = values.uploadStatuses[id]!
                if request.httpMethod == "PUT" {
                    values.uploadTransfers.append(id)
                    // A move copies the reservation before this PUT reaches the home.
                    if !values.moveOnDrop { status["state"] = "transferring"; values.uploadStatuses[id] = status }
                    if values.interruptUpload { values.interruptUpload = false; throw URLError(.networkConnectionLost) }
                    if values.dropEveryUpload || values.droppedFile == status["filename"] as? String { throw URLError(.networkConnectionLost) }
                    status["state"] = "ready"; status["media_type"] = "video/quicktime"
                    status["received_bytes"] = status["byte_count"]
                } else if request.httpMethod == "DELETE" { status["state"] = "cancelled" }
                values.uploadStatuses[id] = status
                return try JSONSerialization.data(withJSONObject: status)
            }
            if path.contains("/decision-operations/") {
                let operationID = request.url!.lastPathComponent
                if request.httpMethod != "POST" {
                    return values.decisionReceipts[operationID] ?? Data(#"{"receipt_contract":1,"receipt":null}"#.utf8)
                }
                let data = requestBody(request)
                values.recordedDecisions.append((operationID, data))
                if values.loseDecisionBeforeCommit { values.loseDecisionBeforeCommit = false; throw URLError(.networkConnectionLost) }
                if let existing = values.decisionReceipts[operationID] { return existing }
                let body = try JSONSerialization.jsonObject(with: data) as! [String: Any]
                let ticket = try JSONSerialization.jsonObject(with: values.ticket) as! [String: Any]
                let current = ticket["pending_proposal"] as? [String: Any]
                let refused = (body["proposal_id"] as? Int) != (current?["proposal_id"] as? Int)
                let value: [String: Any] = ["receipt_contract": 1, "receipt": [
                    "operation_id": operationID, "ticket_id": String(path.split(separator: "/")[2]),
                    "decision": body["decision"]!, "field": body["field"]!, "proposal_id": body["proposal_id"]!,
                    "outcome": refused ? "refused" : "applied", "created_at": 100,
                    "transition": refused ? NSNull() : ["stage": "needs_implementation", "ceiling": "needs_implementation", "ceiling_holder": ["kind": "owner", "id": "owner"], "ticket_status": "ready", "proposal_id": 16],
                    "error": refused ? ["code": "changed_proposal", "message": "Proposal changed", "detail": [:]] : NSNull()
                ]]
                let response = try JSONSerialization.data(withJSONObject: value)
                values.decisionReceipts[operationID] = response; values.decisionOutcomes += 1
                if !refused { admitUploads(body, key: "attachments") }
                if values.loseDecisionAfterCommit { values.loseDecisionAfterCommit = false; throw URLError(.networkConnectionLost) }
                return response
            }
            if path.contains("/answer-receipts/") {
                let operationID = request.url!.lastPathComponent
                let receipt: Any = values.answerReceipts[operationID].map { ["operation_id": operationID, "fate": $0] } ?? NSNull()
                return try JSONSerialization.data(withJSONObject: ["receipt": receipt])
            }
            if let error = values.refusalQuestionError, path.hasSuffix("/view/receipts") || path.contains("/owner-sends/") { throw URLError(error) }
            if path.contains("/owner-sends/") {
                if values.missingOwnerSends.contains(request.url!.lastPathComponent) { return Data(#"{"outcome":null}"#.utf8) }
                if let outcome = values.ownerOutcomes[request.url!.lastPathComponent] {
                    return try JSONSerialization.data(withJSONObject: ["outcome": outcome])
                }
                if values.pendingReads > 0 {
                    values.pendingReads -= 1
                    return Data(#"{"outcome":{"outcome":"pending"}}"#.utf8)
                }
                var outcome: [String: Any] = ["outcome": values.replyOutcome, "refusal_reason": "model_resolution_failed"]
                outcome["reason"] = values.discardReason
                if values.refusalHasPush { outcome["refusal_has_push"] = true }
                return try JSONSerialization.data(withJSONObject: ["outcome": outcome])
            }
            if path.hasSuffix("/view/receipts") {
                return try JSONSerialization.data(withJSONObject: ["receipts": values.viewReceipts.map { id, fate in
                    var receipt: [String: Any] = ["sender_message_id": id, "fate": fate]
                    receipt["source_sequence"] = values.viewReceiptSequences[id]
                    return receipt
                }])
            }
            if path.hasSuffix("/view") {
                let input: Any = values.pendingUserInput.map { ["kind": "user_input", "request_id": $0, "row_key": "input", "source_sequence": 2] } ?? NSNull()
                return try JSONSerialization.data(withJSONObject: ["page": ["items": values.viewItems, "older": NSNull()],
                    "status": values.viewStatus ?? ["authority": "current", "turn_running": true, "rest": ["plan_progress": [:]], "pending_user_input": input]])
            }
            if path.contains("/held-prompts/") {
                if let query = request.url?.query, query.contains("for=edit") { values.queuedEditIDs.append(query) }
                guard let change = values.heldChange else { throw URLError(.networkConnectionLost) }
                return Data(change.utf8)
            }
            if let configuration = values.configuration, path.hasPrefix("/api/conversation/conversations/"), path.split(separator: "/").count == 4 {
                return Data(configuration.utf8)
            }
            if request.httpMethod != "POST" { return values.ticket }
            let data = requestBody(request)
            let body = try JSONSerialization.jsonObject(with: data) as! [String: Any]
            if path.hasSuffix("/owner-read") {
                let through = body["through_sequence"] as! Int
                values.reads.append((String(path.split(separator: "/")[3]), through))
                return try respond(JSONSerialization.data(withJSONObject: ["owner_read_through_sequence": through]))
            }
            if path.hasPrefix("/api/connections/cards/") {
                values.answerBodies.append(body)
                let state = values.answerFate == "refused" ? "declined" : "allowed_once"
                return try respond(Data(#"{"kind":"connection_card","card_id":"cc1","state":"\#(state)","delivery":null,"words":{"title":"Send email in Gmail","line":null,"detail":null,"settled":"\#(state == "declined" ? "You said no. Nothing was sent." : "Allowed once. Sent.")"},"card":{"type":"action","service":"gmail","service_name":"Gmail","account_id":"ca1","account_name":null,"tool":"send_email","input":"{}","outcome":null}}"#.utf8))
            }
            if Self.isAskAnswer(path) {
                let operationID = body["operation_id"] as! String
                values.answers.append(operationID); values.answerBodies.append(body)
                if values.answerStatus != 200 { return Data(#"{"error":{"message":"the conversation is not the Ticket's active conversation"}}"#.utf8) }
                if values.loseAnswerBeforeSave { values.loseAnswerBeforeSave = false; throw URLError(.networkConnectionLost) }
                if values.answerFate != "refused" { values.answerReceipts[operationID] = values.answerFate }
                return try respond(JSONSerialization.data(withJSONObject: ["fate": values.answerFate]))
            }
            if path.hasSuffix("voice-transcriptions") {
                if values.voiceTimeout { throw URLError(.timedOut) }
                if values.voiceStatus == 502 { return Data() }
                if values.voiceStatus >= 400 { return Data(#"{"error":{"message":"Voice transcription rejected."}}"#.utf8) }
                values.writes.append("voice")
                return try respond(JSONSerialization.data(withJSONObject: ["transcript": values.voiceTranscript]))
            }
            let id = body["sender_message_id"] as! String
            values.writes.append(id); values.messageBodies.append((id, data))
            if values.messageStatus == 400 { return Data(#"{"error":{"code":"validation","message":"Manager \"Garden beds\" is archived. Restore it before you send it a message."}}"#.utf8) }
            if values.messageStatus == 422 { return Data(#"{"detail":"unsupported or invalid conversation image"}"#.utf8) }
            if let answer = values.messageAnswer { return try JSONSerialization.data(withJSONObject: answer) }
            if values.refuseMessageIDs.contains(id) {
                return try JSONSerialization.data(withJSONObject: ["fate": "refused", "refusal_reason": "backend_did_not_start"])
            }
            if values.loseMessageBeforeCommit { values.loseMessageBeforeCommit = false; throw URLError(.networkConnectionLost) }
            admitUploads(body, key: "content")
            if !values.deliveredMessages.contains(id) { values.deliveredMessages.append(id) }
            let conversation = body["conversation_id"] as? String ?? values.createdConversation ?? "conversation"
            if values.loseResponseIDs.remove(id) != nil { throw URLError(.networkConnectionLost) }
            return try respond(JSONSerialization.data(withJSONObject: ["conversation_id": conversation,
                "fate": values.messageFates[id] ?? "accepted", "message_id": id]))
        }
    }
}
private final class OfflineProtocol: URLProtocol, @unchecked Sendable {
    static let state = OfflineState()
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host?.lowercased().hasPrefix("offline-test") == true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        if request.url?.path.hasSuffix("voice-transcriptions") == true {
            Self.state.onVoiceAttempt?()
            _ = Self.state.voiceGate?.wait(timeout: .now() + 10)
        }
        if Self.state.writesPaused, request.url?.path.hasSuffix("/send") == true {
            let fields = ["X-Regular-Staff-Write-Admitted": "false", "Content-Type": "application/json"]
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 503, httpVersion: nil, headerFields: fields)!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(#"{"error":{"code":"update_in_progress","message":"Paused"}}"#.utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        let source = Self.state.moveOnDrop && request.url?.host == "offline-test.invalid"
        let active = source ? #"{"server_id":"fern","move_number":1,"state":"active"}"# : #"{"server_id":"fern","move_number":2,"state":"active"}"#
        if request.url?.path == "/api/server-link" {
            let moved = source && (!Self.state.uploadTransfers.isEmpty || !Self.state.deliveredMessages.isEmpty)
            let body = moved ? #"{"server_id":"fern","move_number":1,"state":"moved","server_url":"https://offline-test-renamed.invalid"}"# : active
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: moved ? 503 : 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        do {
            let data = try Self.state.response(request)
            let location = source || request.url?.host == "offline-test-renamed.invalid" ? Data(active.utf8).base64EncodedString() : nil
            if request.url?.path.contains("/owner-sends/") == true, let gate = Self.state.replyGate {
                DispatchQueue.global().async {
                    _ = gate.wait(timeout: .now() + 10)
                    self.finish(data, location: location)
                }
            } else { finish(data, location: location) }
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
    private func finish(_ data: Data, location: String?) {
        // The home writes JSON and its identity. A 502 comes from Tailscale, in place of a home that restarts.
        let status = Self.state.status(request)
        var fields = ["Content-Type": "application/json"]
        if let location { fields["x-panels-server-location"] = location }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil,
            headerFields: status == 502 ? nil : fields)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

enum OlderBuild {
    @Model final class OutgoingMetadata {
        #Index<OutgoingMetadata>([\.server, \.expiresAt], [\.audioFile], [\.server, \.state], [\.server, \.kind], [\.server, \.conversationID], [\.server, \.lane, \.sequence], [\.server, \.ownerKey], [\.server, \.draftID])
        @Attribute(.unique) var key: String
        var server: String
        var identity: String
        var ownerKey: String?
        var conversationID: String?
        var ownerReadThroughSequence: Int?
        var ticketID: String?
        var draftID: String?
        var audioFile: String?
        var expiresAt: Date?
        var lane: String
        var kind: String
        var state: String
        var note: String = ""
        var omitCreationSettings: Bool = false
        var omitModel: Bool = false
        var omitEffort: Bool = false
        var created: Date
        var completed: Date?
        var sequence: Int64
        var attempted: Bool = false
        var unsettledAttempts: Int = 0
        var proposalField: String?
        @Attribute(originalName: "proposalRevision") var proposalID: Int?
        var proposalCreatedAt: Double?
        var videoDelivery: Data? = nil
        var askID: String?

        init(key: String, server: String, work: PendingWork, sequence: Int64) {
            let current = RegularStaff.OutgoingMetadata(key: key, server: server, work: work, sequence: sequence)
            self.key = key; self.server = server; self.sequence = sequence
            identity = current.identity; ownerKey = current.ownerKey; conversationID = current.conversationID
            lane = current.lane; kind = current.kind; state = current.state; created = current.created
        }
    }
}

@MainActor @discardableResult
func replaceOutgoingPayload(_ payload: Data, storeURL: URL, server: String, id: String) throws -> Data {
    let container = try ModelContainer(for: Schema([LocalRecord.self, OutgoingMetadata.self]),
        configurations: [ModelConfiguration(url: storeURL)])
    let context = ModelContext(container)
    let key = LocalStore.key(server, "outbox", id)
    let row = try XCTUnwrap(context.fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { $0.key == key })).first)
    let original = row.payload
    row.payload = payload
    try context.save()
    return original
}

private final class DeviceRefusalStub: URLProtocol, @unchecked Sendable {
    static let code = OSAllocatedUnfairLock(initialState: "")
    static let redirected = OSAllocatedUnfairLock(initialState: false)
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let answered = Self.redirected.withLock { $0 } ? URL(string: "https://redirected.invalid\(request.url?.path ?? "")")! : request.url!
        let body = Data(#"{"error":{"code":"\#(Self.code.withLock { $0 })","message":"x","detail":{}}}"#.utf8)
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: answered, statusCode: 410, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
