import AVFoundation
import XCTest
@testable import Panels

/// The share sheet sends without the app's outbox, so it holds its own retry rule: Try Again
/// after a lost reply sends the exact first message, and new text makes a new message.
/// The extension's model builds on macOS, so this runs in the offline host package.
@MainActor final class ShareRetryTests: XCTestCase {
    override func tearDown() { ShareRequestStub.reset() }

    private func model(finished: @escaping () -> Void) async -> (ShareModel, URLSession) {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ShareRequestStub.self]
        let session = URLSession(configuration: configuration)
        let model = ShareModel(client: ShareClient(baseURL: URL(string: "https://share-test.example")!, session: session),
                               saved: .memory(), finish: finished)
        await model.load([])
        return (model, session)
    }

    func testOpenSheetUsesTheNewAddressOnlyForTheVerifiedHome() async throws {
        let old = URL(string: "https://first.invalid")!
        let new = URL(string: "https://second.invalid")!
        let opened = SavedHome(address: old, location: HomeLocation(address: old, id: "fern", number: 0))
        let moved = SavedHome(address: new, location: HomeLocation(address: new, id: "fern", number: 1))
        let session = HomesStub.session()
        defer { HomesStub.reset(); session.invalidateAndCancel() }
        HomesStub.answer { _ in .json(#"{"server_id":"fern","move_number":1,"state":"active"}"#) }
        let client = ShareClient(home: opened, session: session, read: { moved })
        let current = try await client.current()
        XCTAssertEqual(current.baseURL, new)
        HomesStub.answer { _ in .json(#"{"server_id":"pine","move_number":2,"state":"active"}"#) }
        let denied = try? await client.current()
        XCTAssertNil(denied)
        XCTAssertTrue(HomesStub.requests.allSatisfy { $0.url?.path == "/api/server-link" && $0.httpMethod == "GET" })
    }

    func testSuggestedManagerMustStillBeActiveAtThisHome() async throws {
        let (plain, session) = await model { }
        defer { session.invalidateAndCancel() }
        let client = try XCTUnwrap(plain.client)
        XCTAssertEqual(plain.destination, .chief)
        let manager = ShareManager(id: "launch", title: "Launch plan", project: "Demo")
        let id = ShareSuggestion.identifier(home: client.baseURL, owner: .manager(manager.id))
        let saved = SavedShareManagers.memory()
        func open(_ suggestion: String) -> ShareModel {
            let sheet = ShareModel(client: client, suggestion: suggestion, saved: saved) { XCTFail("Unexpected send") }
            sheet.message = "A link"
            return sheet
        }
        ShareRequestStub.active = [manager]
        let active = open(id)
        XCTAssertFalse(active.canSend)
        await active.load([])
        XCTAssertEqual(active.destination, .manager(manager))
        XCTAssertTrue(active.canSend)

        let other = open(ShareSuggestion.identifier(home: URL(string: "https://elsewhere.example")!, owner: .manager(manager.id)))
        await other.load([])
        XCTAssertEqual(other.destination, .choose)
        XCTAssertFalse(other.canSend)

        let manual = open(id)
        manual.destination = .chief
        await manual.load([])
        XCTAssertEqual(manual.destination, .chief)

        // The list of this home is there at once at the next share. Another home never shows it.
        XCTAssertEqual(ShareModel(client: client, saved: saved) {}.managers, [manager])
        XCTAssertEqual(ShareModel(client: ShareClient(baseURL: URL(string: "https://elsewhere.example")!, session: session), saved: saved) {}.managers, [])

        ShareRequestStub.active = []
        let stale = open(id)
        XCTAssertFalse(stale.canSend)
        await stale.load([])
        XCTAssertEqual(stale.destination, .choose)
        await stale.send()
        XCTAssertTrue(ShareRequestStub.sends.isEmpty)
        stale.destination = .chief
        XCTAssertTrue(stale.canSend)
    }

    private func identity(_ body: Data) throws -> String {
        try XCTUnwrap((JSONSerialization.jsonObject(with: body) as? [String: Any])?["sender_message_id"] as? String)
    }

    func testTryAgainAfterALostReplySendsTheExactMessage() async throws {
        var finished = false
        let (model, session) = await model { finished = true }
        defer { session.invalidateAndCancel(); ShareFiles.clear() }
        // A shared video: once the server records the message, its upload is linked, not ready.
        let folder = ShareFiles.directory.appendingPathComponent("videos", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? FileManager.default.removeItem(at: folder.appendingPathComponent("clip.mp4"))
        try await Self.writeClip(to: folder.appendingPathComponent("clip.mp4"), width: 64, height: 48)
        let video = SavedVideo(id: "video", fileName: "clip.mp4", filePath: "videos/clip.mp4", byteCount: 4)
        model.items = [ShareItem(kind: .video, name: "clip.mp4",
            piece: .init(piece: "attachment_upload", mediaType: "video/mp4", fileName: "clip.mp4", localVideo: video))]
        model.message = "Look at this"
        // The home moves before it accepts the bytes. The reservation survives at the new home.
        ShareRequestStub.breakTransfer = true
        await model.send()
        guard case .failed = model.phase else { return XCTFail("A broken transfer must wait for Try Again") }
        XCTAssertTrue(ShareRequestStub.sends.isEmpty)
        XCTAssertEqual(ShareRequestStub.reservations, 1)
        // The server records the first send, but its reply is lost.
        ShareRequestStub.nextSendFailure = .timedOut
        await model.send()
        guard case .failed = model.phase else { return XCTFail("A lost reply must show a failure") }
        await model.send()
        XCTAssertTrue(finished)
        XCTAssertEqual(ShareRequestStub.sends.count, 2)
        XCTAssertEqual(ShareRequestStub.sends[0], ShareRequestStub.sends[1], "Try Again must send the same body")
        XCTAssertEqual(ShareRequestStub.reservations, 1, "Try Again must not upload the video again")
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: ShareRequestStub.sends[0]) as? [String: Any])
        let clip = try XCTUnwrap((sent["content"] as? [[String: Any]])?.first { $0["upload_id"] != nil })
        XCTAssertEqual([clip["width"] as? Int, clip["height"] as? Int], [64, 48], "The chat keeps the video's place before it loads")
    }

    /// One black frame.
    private nonisolated static func writeClip(to url: URL, width: Int, height: Int) async throws {
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height])
        let frames = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
        writer.add(input)
        XCTAssertTrue(writer.startWriting())
        writer.startSession(atSourceTime: .zero)
        var frame: CVPixelBuffer?
        CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, nil, &frame)
        XCTAssertTrue(frames.append(try XCTUnwrap(frame), withPresentationTime: .zero))
        input.markAsFinished()
        await writer.finishWriting()
        XCTAssertEqual(writer.status, .completed)
    }

    /// Risk: "Not sent" after a lost reply makes the person send the message a second time.
    /// A bad certificate must not look like a home that is away.
    func testAFailureSaysIfTheMessageCanBeThere() async throws {
        let (model, session) = await model { XCTFail("Nothing was delivered") }
        defer { session.invalidateAndCancel() }
        func words(after failure: URLError.Code) async -> String? {
            ShareRequestStub.nextSendFailure = failure
            await model.send()
            guard case .failed(let text) = model.phase else { return nil }
            return text
        }
        model.message = "Look at this"
        let away = await words(after: .notConnectedToInternet)
        XCTAssertEqual(away, "Not sent. Your home could not be reached.")
        let refused = await words(after: .serverCertificateUntrusted)
        XCTAssertEqual(refused, "Not sent. " + URLError(.serverCertificateUntrusted).localizedDescription)
        let lost = await words(after: .timedOut)
        XCTAssertEqual(lost, "Delivery unconfirmed.")
        let awayAgain = await words(after: .notConnectedToInternet)
        XCTAssertEqual(awayAgain, "Delivery unconfirmed.", "No network now does not unsend the first try")
        model.message = "Look at this instead"
        let new = await words(after: .notConnectedToInternet)
        XCTAssertEqual(new, "Not sent. Your home could not be reached.", "New text is a new message")

        // The check before the send gets no answer, so the message did not leave.
        let guarded = ShareModel(client: ShareClient(baseURL: URL(string: "https://share-test.example")!, session: session,
                                                     homeCompatibility: HomeCompatibility(minimum: 2)),
                                 saved: .memory()) { XCTFail("Nothing was delivered") }
        await guarded.load([])
        guarded.message = "Look at this"
        let sends = ShareRequestStub.sends.count
        ShareRequestStub.loseCheck = true
        await guarded.send()
        guard case .failed(let unchecked) = guarded.phase else { return XCTFail("A lost check must show a failure") }
        XCTAssertEqual(unchecked, "Not sent. Your home could not be reached.")
        XCTAssertEqual(ShareRequestStub.sends.count, sends)

        // A lost upload never carried the message.
        let video = SavedVideo(id: "video", fileName: "clip.mp4", filePath: "videos/clip.mp4", byteCount: 4)
        model.items = [ShareItem(kind: .video, name: "clip.mp4",
            piece: .init(piece: "attachment_upload", mediaType: "video/mp4", fileName: "clip.mp4", localVideo: video))]
        model.message = "With a clip"
        ShareRequestStub.loseUploads = true
        let upload = await words(after: .badURL)
        XCTAssertEqual(upload, "Not sent. Your home could not be reached.")
    }

    func testNewTextAfterAFailureIsANewMessage() async throws {
        var finished = false
        let (model, session) = await model { finished = true }
        defer { session.invalidateAndCancel() }
        model.message = "Look at this"
        ShareRequestStub.nextSendFailure = .timedOut
        await model.send()
        model.message = "Look at this instead"
        await model.send()
        XCTAssertTrue(finished)
        XCTAssertEqual(ShareRequestStub.sends.count, 2)
        XCTAssertNotEqual(try identity(ShareRequestStub.sends[0]), try identity(ShareRequestStub.sends[1]))
    }
}

private extension SavedShareManagers {
    /// Host tests keep the list in memory, never in the Mac's own keychain.
    static func memory() -> SavedShareManagers {
        final class Box: @unchecked Sendable { var data: Data? }
        let box = Box()
        return SavedShareManagers(read: { box.data }, store: { box.data = $0 })
    }
}

private final class ShareRequestStub: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var sends: [Data] = []
    nonisolated(unsafe) static var nextSendFailure: URLError.Code?
    nonisolated(unsafe) static var breakTransfer = false
    nonisolated(unsafe) static var loseUploads = false
    nonisolated(unsafe) static var loseCheck = false
    nonisolated(unsafe) static var reservations = 0
    nonisolated(unsafe) static var active: [ShareManager] = []
    static func reset() { breakTransfer = false; active = []; sends = []; nextSendFailure = nil; loseUploads = false; loseCheck = false; reservations = 0 }

    private static func upload(_ id: String, state: String) -> Data {
        Data("""
        {"upload_id":"\(id)","destination":{"kind":"chief","id":"chief","expected_conversation_id":null},"filename":"clip.mp4",
         "byte_count":4,"received_bytes":4,"state":"\(state)","media_type":"video/mp4","expires_at":4102444800,"error":null}
        """.utf8)
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "share-test.example" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let path = request.url?.path ?? ""
        let body: Data
        if path == "/api/meta", Self.loseCheck {
            client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
            return
        }
        if path == "/api/chief/conversation/send" {
            Self.sends.append(Self.body(of: request))
            if let failure = Self.nextSendFailure {
                Self.nextSendFailure = nil
                client?.urlProtocol(self, didFailWithError: URLError(failure))
                return
            }
            body = Data(#"{"conversation_id":"conv_share","fate":"accepted"}"#.utf8)
        } else if path == "/api/conversation/video-uploads", Self.loseUploads {
            client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
            return
        } else if path == "/api/conversation/video-uploads" {
            Self.reservations += 1
            body = Self.upload("upload_\(Self.reservations)", state: "reserved")
        } else if path.hasSuffix("/bytes"), Self.breakTransfer {
            Self.breakTransfer = false
            client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
            return
        } else if path.hasSuffix("/bytes") {
            body = Self.upload(path.split(separator: "/")[3].description, state: "ready")
        } else if path.hasPrefix("/api/conversation/video-uploads/") {
            // The server linked the upload to the message it recorded.
            body = Self.upload(path.split(separator: "/")[3].description, state: Self.sends.isEmpty ? "reserved" : "linked")
        } else {
            body = try! JSONEncoder().encode(["managers": Self.active])
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!,
                            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}

    private static func body(of request: URLRequest) -> Data {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open(); defer { stream.close() }
        var data = Data(); var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; data.append(buffer, count: count) }
        return data
    }
}
