import AVFoundation
import Network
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
        let video = SavedFile(id: "video", fileName: "clip.mp4", filePath: "videos/clip.mp4", byteCount: 4)
        var photo = try FileAttachments.piece(Data("photo".utf8), type: .png, fileName: "photo.png", in: ShareFiles.directory)
        photo.piece = "image"; photo.width = 40; photo.height = 20
        let file = try FileAttachments.piece(Data("file".utf8), type: .pdf, fileName: "note.pdf", in: ShareFiles.directory)
        model.items = [ShareItem(kind: .video, name: "clip.mp4",
            piece: .init(piece: "attachment_upload", mediaType: "video/mp4", fileName: "clip.mp4", savedFile: video)),
            ShareItem(kind: .photo, name: "photo.png", piece: photo), ShareItem(kind: .file, name: "note.pdf", piece: file)]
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
        XCTAssertEqual(ShareRequestStub.reservations, 3, "Try Again must not upload the files again")
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: ShareRequestStub.sends[0]) as? [String: Any])
        let files = try XCTUnwrap(sent["content"] as? [[String: Any]]).dropFirst()
        XCTAssertEqual(Array(files) as NSArray, [
            ["piece": "attachment_upload", "upload_id": "upload_1", "width": 64, "height": 48],
            ["piece": "attachment_upload", "upload_id": "upload_2", "width": 40, "height": 20],
            ["piece": "attachment_upload", "upload_id": "upload_3"]] as [[String: Any]] as NSArray,
            "The chat keeps the place of the video and the photo before they load")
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
        ShareRequestStub.loseCheck = false

        // A lost upload never carried the message.
        defer { ShareFiles.clear() }
        let file = ShareItem(kind: .file, name: "note.pdf",
            piece: try FileAttachments.piece(Data("file".utf8), type: .pdf, fileName: "note.pdf", in: ShareFiles.directory))
        model.items = [file]
        model.message = "With a file"
        ShareRequestStub.loseUploads = true
        let upload = await words(after: .badURL)
        XCTAssertEqual(upload, "Not sent. Your home could not be reached.")

        // An older home takes a message, and no file.
        ShareRequestStub.loseUploads = false
        ShareRequestStub.level = 1
        let (old, other) = await self.model { XCTFail("Nothing was delivered") }
        defer { other.invalidateAndCancel() }
        old.items = [file]
        await old.send()
        guard case .failed(let tooOld) = old.phase else { return XCTFail("An older home cannot take the file") }
        XCTAssertEqual(tooOld, "Not sent. " + HomeNeed.message)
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
    nonisolated(unsafe) static var level = 2
    nonisolated(unsafe) static var active: [ShareManager] = []
    static func reset() { level = 2; breakTransfer = false; active = []; sends = []; nextSendFailure = nil; loseUploads = false; loseCheck = false; reservations = 0 }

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
        if path == "/api/meta" {
            body = Data(#"{"ios_home_compatibility_level":\#(Self.level)}"#.utf8)
        } else if path == "/api/chief/conversation/send" {
            Self.sends.append(Self.body(of: request))
            if let failure = Self.nextSendFailure {
                Self.nextSendFailure = nil
                client?.urlProtocol(self, didFailWithError: URLError(failure))
                return
            }
            body = Data(#"{"conversation_id":"conv_share","fate":"accepted"}"#.utf8)
        } else if path == "/api/conversation/attachment-uploads", Self.loseUploads {
            client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
            return
        } else if path == "/api/conversation/attachment-uploads" {
            Self.reservations += 1
            body = Self.upload("upload_\(Self.reservations)", state: "reserved")
        } else if path.hasSuffix("/bytes"), Self.breakTransfer {
            Self.breakTransfer = false
            client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
            return
        } else if path.hasSuffix("/bytes") {
            body = Self.upload(path.split(separator: "/")[3].description, state: "ready")
        } else if path.hasPrefix("/api/conversation/attachment-uploads/") {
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

#if os(macOS)
/// Risk: the share sheet has little memory, and a file that it holds in memory ends it.
/// `ShareRequestStub` gives each body to the test in memory, so this uses a real connection.
@MainActor final class ShareMemoryTests: XCTestCase {
    private nonisolated static let mebibyte: Int64 = 1024 * 1024

    /// The peak of a process never goes down, so each size runs in a new process.
    func testMemoryDoesNotGrowWithTheFile() async throws {
        let environment = ProcessInfo.processInfo.environment
        if let address = environment["PANELS_SHARE_MEMORY_HOME"], let source = environment["PANELS_SHARE_MEMORY_FILE"] {
            return try await share(URL(fileURLWithPath: source), home: XCTUnwrap(URL(string: address)))
        }
        let home = try DiscardingHome()
        let address = try await home.start()
        defer { home.stop() }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        var peaks: [Int64] = []
        for size in [20 * Self.mebibyte, FileAttachments.maximumBytes] {
            let source = folder.appendingPathComponent("\(size).bin")
            FileManager.default.createFile(atPath: source.path, contents: nil)
            let handle = try FileHandle(forWritingTo: source)
            try handle.truncate(atOffset: UInt64(size))
            try handle.close()
            let process = Process()
            process.executableURL = Bundle.main.executableURL
            process.arguments = ["-XCTest", "\(String(reflecting: Self.self))/testMemoryDoesNotGrowWithTheFile", Bundle(for: Self.self).bundlePath]
            process.environment = environment.merging(["PANELS_SHARE_MEMORY_HOME": address.absoluteString, "PANELS_SHARE_MEMORY_FILE": source.path]) { $1 }
            try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
                process.terminationHandler = { _ in done.resume() }
                do { try process.run() } catch { process.terminationHandler = nil; done.resume(throwing: error) }
            }
            XCTAssertEqual(process.terminationStatus, 0)
            peaks.append(try XCTUnwrap(Int64(String(contentsOf: Self.result(source), encoding: .utf8))))
        }
        XCTAssertEqual(home.received, 270 * Self.mebibyte, "Each file arrived in full")
        XCTAssertLessThanOrEqual(peaks[1] - peaks[0], 10 * Self.mebibyte, "Peaks in bytes: \(peaks)")
    }

    private static func result(_ source: URL) -> URL { source.appendingPathExtension("peak") }

    private func share(_ source: URL, home: URL) async throws {
        let session = URLSession(configuration: .ephemeral)
        let root = source.deletingPathExtension()
        let piece = try FileAttachments.piece(source, type: .data, in: root)
        var uploads: [String: String] = [:]
        let sent = try await ShareClient(baseURL: home, session: session).uploadFiles([piece], in: root,
            destination: UploadDestination(kind: "chief", id: "chief", expectedConversationId: nil), uploads: &uploads)
        XCTAssertEqual(sent.map(\.uploadId), ["upload"])
        var usage = rusage_info_v4()
        let status = withUnsafeMutablePointer(to: &usage) {
            $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(getpid(), RUSAGE_INFO_V4, $0) }
        }
        XCTAssertEqual(status, 0)
        try Data(String(usage.ri_lifetime_max_phys_footprint).utf8).write(to: Self.result(source))
    }
}

/// A home on this machine that counts the bytes of each upload and keeps none.
private final class DiscardingHome: @unchecked Sendable {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "discarding-home")
    private var bytes: Int64 = 0
    var received: Int64 { queue.sync { bytes } }

    init() throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
    }
    func start() async throws -> URL {
        listener.newConnectionHandler = { [self] connection in
            connection.start(queue: queue)
            read(connection, head: Data())
        }
        let port: UInt16 = try await withCheckedThrowingContinuation { ready in
            listener.stateUpdateHandler = { [listener] state in
                switch state {
                case .ready: listener.stateUpdateHandler = nil; ready.resume(returning: listener.port!.rawValue)
                case .failed(let error): listener.stateUpdateHandler = nil; ready.resume(throwing: error)
                default: break
                }
            }
            listener.start(queue: queue)
        }
        return URL(string: "http://127.0.0.1:\(port)")!
    }
    func stop() { listener.cancel() }

    private func read(_ connection: NWConnection, head: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [self] data, _, _, error in
            guard error == nil, let data else { connection.cancel(); return }
            let head = head + data
            guard let end = head.range(of: Data("\r\n\r\n".utf8)) else { read(connection, head: head); return }
            let lines = String(decoding: head[..<end.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
            let length = lines.first { $0.lowercased().hasPrefix("content-length:") }.flatMap { Int64($0.dropFirst(15).trimmingCharacters(in: .whitespaces)) } ?? 0
            let body = Int64(head.distance(from: end.upperBound, to: head.endIndex))
            let upload = lines[0].hasPrefix("PUT ")
            if upload { bytes += body }
            discard(connection, left: length - body, line: lines[0], upload: upload)
        }
    }
    private func discard(_ connection: NWConnection, left: Int64, line: String, upload: Bool) {
        guard left > 0 else { answer(connection, line: line, state: upload ? "ready" : "reserved"); return }
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [self] data, _, _, error in
            guard error == nil, let data else { connection.cancel(); return }
            if upload { bytes += Int64(data.count) }
            discard(connection, left: left - Int64(data.count), line: line, upload: upload)
        }
    }
    private func answer(_ connection: NWConnection, line: String, state: String) {
        let body = line.contains(" /api/meta ") ? #"{"ios_home_compatibility_level":2}"# : """
        {"upload_id":"upload","destination":{"kind":"chief","id":"chief","expected_conversation_id":null},"filename":"large.bin",\
        "byte_count":1,"received_bytes":1,"state":"\(state)","media_type":null,"expires_at":4102444800,"error":null}
        """
        let answer = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n" + body
        connection.send(content: Data(answer.utf8), completion: .contentProcessed { _ in connection.cancel() })
    }
}
#endif
