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
                do { try FileManager.default.copyItem(at: source, to: destination) }
                catch { throw FileAttachments.explained(error) }
            }.value
            return PickedVideo(url: destination)
        }
    }
}

/// Which picker is open, and the draft where the User opened it.
struct AttachmentPicking {
    var draft: ConversationModel?
    var photos = false, camera = false, files = false
}

/// The menu only opens a picker. `AttachmentPickers` shows it, on a view that outlives this one.
struct AttachmentMenu<Trigger: View>: View {
    let model: ConversationModel
    @Binding var picking: AttachmentPicking
    var command: (() -> Void)? = nil
    @ViewBuilder let trigger: () -> Trigger

    @Environment(\.screenTextEntry) private var textEntry
    @Environment(\.scenePhase) private var scenePhase
    @State private var cameraAvailable = false

    var body: some View {
        Menu {
            if let off = model.filesOff { Section(off) { pickers }.disabled(true) } else { pickers }
            if let command {
                Divider()
                Button("Command", systemImage: "slash.circle", action: command)
            }
        } label: {
            trigger()
        }
        .menuOrder(.fixed)
        // A camera hardware query can block a scroll when the transcript refreshes, so check only
        // on entry and on return from Settings.
        .onChange(of: scenePhase, initial: true) { _, phase in
            if phase == .active { cameraAvailable = UIImagePickerController.isSourceTypeAvailable(.camera) }
        }
    }

    @ViewBuilder private var pickers: some View {
        Button("Photos", systemImage: "photo.on.rectangle") {
            textEntry?.endEditing()
            picking = AttachmentPicking(draft: model, photos: true)
        }
        if cameraAvailable {
            Button("Camera", systemImage: "camera") {
                textEntry?.endEditing()
                picking = AttachmentPicking(draft: model, camera: true)
            }
        }
        Button("Files", systemImage: "folder") {
            textEntry?.endEditing()
            picking = AttachmentPicking(draft: model, files: true)
        }
    }
}

/// The system pickers of one composer. A question that arrives moves the + button, and a picker
/// that hung on the button closed with it and lost the picture.
struct AttachmentPickers: ViewModifier {
    @Binding var picking: AttachmentPicking
    var multiple = false
    @State private var pictures: [PhotosPickerItem] = []

    func body(content: Content) -> some View {
        content
        // Only the picker with a single selection closes at the first tap.
        .photosPicker(isPresented: multiple ? $picking.photos : .constant(false), selection: $pictures, selectionBehavior: .ordered, matching: .any(of: [.images, .videos]), preferredItemEncoding: .current)
        .photosPicker(isPresented: multiple ? .constant(false) : $picking.photos, selection: Binding(get: { nil }, set: { pictures = $0.map { [$0] } ?? [] }), matching: .any(of: [.images, .videos]), preferredItemEncoding: .current)
        .onChange(of: pictures) { _, items in
            guard !items.isEmpty, let model = picking.draft else { return }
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
        .sheet(isPresented: $picking.camera) {
            ConversationCamera { capture in
                guard let model = picking.draft else { return }
                picking.camera = false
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
        .fileImporter(isPresented: $picking.files, allowedContentTypes: [.data], allowsMultipleSelection: multiple) { result in
            guard let model = picking.draft else { return }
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
            } catch { model.composerError = error.localizedDescription }
        }
    }

    /// A picker failure can appear on a tile. The box or note plays the haptic of its own line.
    private func attaching(to model: ConversationModel, _ work: @escaping @MainActor () async -> Void) {
        model.composerError = nil
        let failures = model.attachments.filter { $0.preparationError != nil }.count
        Task {
            if multiple { model.importsInFlight += 1 }
            defer { if multiple { model.importsInFlight -= 1 } }
            await work()
            if model.composerError == nil, model.attachments.filter({ $0.preparationError != nil }).count > failures { Haptics.play(.error) }
        }
    }
}
