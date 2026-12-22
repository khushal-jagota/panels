import XCTest
@testable import Panels

final class VideoPreparationTests: XCTestCase {
    func testFirstMessageUploadIncludesExplicitNullConversation() throws {
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        let data = try encoder.encode(UploadDestination(kind: "chief", id: "chief", expectedConversationId: nil))
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertTrue(body["expected_conversation_id"] is NSNull)
    }

    private func directory() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        return url
    }

    /// Risk: a build with another name for the file reads an old draft without its files, and gives no error.
    func testADraftOfAnOlderBuildKeepsItsFile() throws {
        let saved = Data(#"[{"piece":"attachment_upload","localVideo":{"id":"a","fileName":"clip.mov","filePath":"videos/a.mov","byteCount":3}}]"#.utf8)
        let piece = try XCTUnwrap(JSONDecoder().decode([ConversationSend.Piece].self, from: saved).first)
        XCTAssertEqual(piece.savedFile, SavedFile(id: "a", fileName: "clip.mov", filePath: "videos/a.mov", byteCount: 3))
    }

    func testAFileAtTheLargestSizeIsTakenAndOneByteMoreIsNot() throws {
        let root = try directory()
        let source = root.appendingPathComponent("large.bin")
        FileManager.default.createFile(atPath: source.path, contents: nil)
        // The file is empty, so it takes almost no disk space.
        func resize(_ size: Int64) throws {
            let handle = try FileHandle(forWritingTo: source)
            try handle.truncate(atOffset: UInt64(size))
            try handle.close()
        }
        try resize(FileAttachments.maximumBytes)
        let piece = try FileAttachments.piece(source, type: nil, in: root)
        XCTAssertEqual(piece.savedFile?.byteCount, 250 * 1024 * 1024)
        try resize(FileAttachments.maximumBytes + 1)
        // A file provider does not always know the size before the copy.
        for size in [{ (_: URL) -> Int? in nil }, { (_: URL) -> Int? in Int(FileAttachments.maximumBytes) + 1 }] {
            XCTAssertThrowsError(try FileAttachments.piece(source, type: nil, in: root, fileSize: size)) {
                XCTAssertEqual($0.localizedDescription, FileAttachments.tooLarge)
            }
        }
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: FileAttachments.folder(in: root).path).count, 1)
    }

    /// Risk: the upload address refuses a name that a message took before.
    func testANameThatTheHomeRefusesIsCleaned() {
        XCTAssertEqual(FileAttachments.plainName("Plan 2.pdf"), "Plan 2.pdf")
        XCTAssertEqual(FileAttachments.plainName(" a/b\\c\u{1}.txt "), "a_b_c_.txt")
        for name in ["", " ", ".", ".."] { XCTAssertEqual(FileAttachments.plainName(name), "File") }
        let long = FileAttachments.plainName(String(repeating: "é", count: 300) + ".pdf")
        XCTAssertEqual(long, String(repeating: "é", count: 251) + ".pdf")
    }

    func testAFullPhoneSaysWhatToDoAndLeavesNoPart() throws {
        let root = try directory()
        XCTAssertThrowsError(try FileAttachments.piece(root.appendingPathComponent("a.txt"), type: .plainText, in: root, fileSize: { _ in 1 }) { _, copy in
            try Data([1]).write(to: copy)
            throw CocoaError(.fileWriteUnknown, userInfo: [NSUnderlyingErrorKey: POSIXError(.ENOSPC)])
        }) { XCTAssertEqual($0.localizedDescription, FileAttachments.phoneIsFull) }
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: FileAttachments.folder(in: root).path), [])
    }

    func testAFullPhoneKeepsTheFileThatAnotherOldSaveNames() throws {
        let root = try directory()
        let old = [ConversationSend.Piece(piece: "file", data: Data("abc".utf8).base64EncodedString(), fileName: "note.txt")]
        let draft = try FileAttachments.moveInlineBytes(old, in: root)
        let folder = FileAttachments.folder(in: root).path
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: folder)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: folder) }
        XCTAssertEqual(try FileAttachments.moveInlineBytes(old, in: root), draft)
        XCTAssertEqual(try Data(contentsOf: XCTUnwrap(draft.first?.savedFile).fileURL(in: root)), Data("abc".utf8))
    }

    func testOriginalAtLimitCopiesBeforeProviderFileDisappearsWithoutExport() async throws {
        let root = try directory()
        let source = root.appendingPathComponent("provider.mov")
        let bytes = Data(repeating: 7, count: 32)
        try bytes.write(to: source)
        let saved = try await VideoAttachments.prepareFile(source, fileName: "clip.mov",
            directory: root.appendingPathComponent("saved"), maximumBytes: 32, progress: { _ in }) { _, _, _ in
                XCTFail("An original at the limit must not export")
            }
        try FileManager.default.removeItem(at: source)
        XCTAssertEqual(try Data(contentsOf: saved.fileURL(in: root)), bytes)
        XCTAssertEqual(saved.fileName, "clip.mov")
        XCTAssertNil(saved.preparationError)
    }

    func testSavedFileResolvesAfterContainerRootMoves() async throws {
        let before = try directory()
        let source = before.appendingPathComponent("provider.mov")
        let bytes = Data("queued across update".utf8)
        try bytes.write(to: source)
        let saved = try await VideoAttachments.prepareFile(source, fileName: "clip.mov",
            directory: before.appendingPathComponent("videos"), progress: { _ in }) { _, _, _ in
                XCTFail("Small clip must not export")
            }
        let persisted = try JSONEncoder().encode(saved)
        let after = before.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
        try FileManager.default.moveItem(at: before, to: after)
        defer { try? FileManager.default.removeItem(at: after) }
        let restored = try JSONDecoder().decode(SavedFile.self, from: persisted)
        XCTAssertTrue(restored.filePath.hasPrefix("videos/"))
        XCTAssertEqual(try Data(contentsOf: restored.fileURL(in: after)), bytes)
    }

    func testOversizeExportReplacesOriginalOnlyAfterValidOutput() async throws {
        let root = try directory()
        let source = root.appendingPathComponent("provider.mov")
        try Data(repeating: 7, count: 33).write(to: source)
        let saved = try await VideoAttachments.prepareFile(source, fileName: "clip.mov",
            directory: root.appendingPathComponent("saved"), maximumBytes: 32, progress: { _ in }) { input, output, progress in
                XCTAssertTrue(FileManager.default.fileExists(atPath: input.path))
                try Data(repeating: 1, count: 16).write(to: output)
                progress(1)
            }
        XCTAssertEqual(saved.byteCount, 16)
        XCTAssertEqual(saved.fileName, "clip.mp4")
        XCTAssertNil(saved.preparationError)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: saved.fileURL(in: root).deletingLastPathComponent().path).count, 1)
    }

    func testUnusableExportRetainsFailedAttachmentAndOriginal() async throws {
        let root = try directory()
        let source = root.appendingPathComponent("provider.mov")
        try Data(repeating: 7, count: 33).write(to: source)
        let saved = try await VideoAttachments.prepareFile(source, fileName: "clip.mov",
            directory: root.appendingPathComponent("saved"), maximumBytes: 32, progress: { _ in }) { _, output, _ in
                try Data(repeating: 1, count: 33).write(to: output)
            }
        XCTAssertNotNil(saved.preparationError)
        XCTAssertTrue(FileManager.default.fileExists(atPath: saved.fileURL(in: root).path))
        XCTAssertEqual(saved.byteCount, 33)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: saved.fileURL(in: root).deletingLastPathComponent().path).count, 1)
    }
}
