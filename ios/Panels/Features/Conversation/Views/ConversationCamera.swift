import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct ConversationCamera: UIViewControllerRepresentable {
    enum Capture { case photo(UIImage), video(URL), failure(String) }
    let completed: (Capture?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(completed: completed) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera; picker.delegate = context.coordinator
        picker.mediaTypes = [UTType.image.identifier, UTType.movie.identifier]
        picker.videoQuality = .typeHigh
        return picker
    }
    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}
    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let completed: (Capture?) -> Void
        init(completed: @escaping (Capture?) -> Void) { self.completed = completed }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { completed(nil) }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let video = info[.mediaURL] as? URL {
                // Keep the picker open until its movie has a private copy.
                let destination = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                    .appendingPathExtension(video.pathExtension)
                Task {
                    do {
                        try await Task.detached(priority: .userInitiated) {
                            try FileManager.default.copyItem(at: video, to: destination)
                        }.value
                        completed(.video(destination))
                    } catch { completed(.failure(error.localizedDescription)) }
                }
            } else if let image = info[.originalImage] as? UIImage { completed(.photo(image)) }
            else { completed(nil) }
        }
    }
}
