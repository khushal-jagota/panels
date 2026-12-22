import CoreTransferable
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Photos owns the received URL only during this import. Keep a private copy for preparation.
private struct PickedVideo: Transferable, Sendable {
    let url: URL
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { received in
            let source = received.file
            let destination = FileManager.default.temporaryDirectory
                .appendingPathComponent(UUID().uuidString).appendingPathExtension(source.pathExtension)
            try await Task.detached(priority: .userInitiated) {
                try FileManager.default.copyItem(at: source, to: destination)
            }.value
            return PickedVideo(url: destination)
        }
    }
}

/// The menu and system pickers share the draft that owns the trigger.
struct AttachmentMenu<Trigger: View>: View {
    let model: ConversationModel
    var multiple = false
    var command: (() -> Void)? = nil
    @ViewBuilder let trigger: () -> Trigger

    @Environment(\.screenTextEntry) private var textEntry
    @State private var pickerDraft: ConversationModel?
    @State private var importFile = false
    @State private var pickPicture = false
    @State private var pictures: [PhotosPickerItem] = []
    @State private var camera = false
    @Environment(\.scenePhase) private var scenePhase
    @State private var cameraAvailable = false

    var body: some View {
        Menu {
            Button("Photos", systemImage: "photo.on.rectangle") {
                textEntry?.endEditing()
                pickerDraft = model
                pickPicture = true
            }
            if cameraAvailable {
                Button("Camera", systemImage: "camera") {
                    textEntry?.endEditing()
                    pickerDraft = model
                    camera = true
                }
            }
            Button("Files", systemImage: "folder") {
                textEntry?.endEditing()
                pickerDraft = model
                importFile = true
            }
            if let command {
                Divider()
                Button("Command", systemImage: "slash.circle", action: command)
            }
        } label: {
            trigger()
        }
        .menuOrder(.fixed)
        // A hardware query can block a scroll when the transcript refreshes.
        // Check on entry and when the app returns from Settings.
        .onChange(of: scenePhase, initial: true) { _, phase in
            if phase == .active { cameraAvailable = UIImagePickerController.isSourceTypeAvailable(.camera) }
        }
        .photosPicker(isPresented: $pickPicture, selection: $pictures, maxSelectionCount: multiple ? nil : 1, selectionBehavior: multiple ? .ordered : .default, matching: .any(of: [.images, .videos]), preferredItemEncoding: .current)
        .onChange(of: pictures) { _, items in
            guard !items.isEmpty, let model = pickerDraft else { return }
            pictures = []
            attaching(to: model) {
                for (index, selected) in items.enumerated() {
                    if let type = selected.supportedContentTypes.first(where: { $0.conforms(to: .movie) }) {
                        await model.attachVideo(fileName: "Video." + (type.preferredFilenameExtension ?? "mov"), load: {
                            guard let video = try await selected.loadTransferable(type: PickedVideo.self) else {
                                throw APIError(status: 0, message: "This video could not be read. Try another video.")
                            }
                            return video.url
                        }, release: { try? FileManager.default.removeItem(at: $0) })
                    } else {
                        let type = selected.supportedContentTypes.first(where: { $0.conforms(to: .image) }) ?? .jpeg
                        let name = items.count == 1 ? "Picture" : "Picture \(index + 1)"
                        await model.attachPhoto(fileName: name + "." + (type.preferredFilenameExtension ?? "jpg"), type: type) {
                            try await selected.loadTransferable(type: Data.self)
                        }
                    }
                }
            }
        }
        .sheet(isPresented: $camera) {
            ConversationCamera { capture in
                guard let model = pickerDraft else { return }
                camera = false
                switch capture {
                case .photo(let image):
                    attaching(to: model) { await model.attachPhoto(fileName: "Photo.jpg") { image.jpegData(compressionQuality: 0.85) } }
                case .video(let url):
                    attaching(to: model) { await model.attachVideo(fileName: url.lastPathComponent, load: { url },
                                                  release: { try? FileManager.default.removeItem(at: $0) }) }
                case .failure(let message):
                    attaching(to: model) {
                        await model.attachVideo(fileName: "Video.mov", load: {
                            throw NSError(domain: "VideoAttachment", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
                        })
                    }
                case nil: break
                }
            }.ignoresSafeArea()
        }
        .fileImporter(isPresented: $importFile, allowedContentTypes: [.data], allowsMultipleSelection: multiple) { result in
            guard let model = pickerDraft else { return }
            do {
                let urls = try result.get()
                attaching(to: model) {
                    for url in urls {
                        let access = url.startAccessingSecurityScopedResource()
                        defer { if access { url.stopAccessingSecurityScopedResource() } }
                        let type = UTType(filenameExtension: url.pathExtension)
                        if type?.conforms(to: .movie) == true || ["mp4", "mov", "webm", "m4v"].contains(url.pathExtension.lowercased()) {
                            await model.attachVideo(fileName: url.lastPathComponent, load: { url })
                        } else {
                            await model.attachFile(url, type: type)
                        }
                    }
                }
            } catch { model.error = error.localizedDescription; Haptics.play(.error) }
        }
    }

    /// A picker failure can appear on a tile instead of the error line.
    private func attaching(to model: ConversationModel, _ work: @escaping @MainActor () async -> Void) {
        let shown = model.error
        let failures = model.attachments.filter { $0.preparationError != nil }.count
        Task {
            if multiple { model.importsInFlight += 1 }
            defer { if multiple { model.importsInFlight -= 1 } }
            await work()
            if model.attachments.filter({ $0.preparationError != nil }).count > failures { Haptics.play(.error) }
            else { Haptics.playError(shown: shown, now: model.error) }
        }
    }
}
