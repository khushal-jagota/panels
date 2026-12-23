import SwiftUI
import UIKit

/// A backend's mark in a 16-point frame: the bundled mark, the driver's PNG icon, or its
/// initials. With no backend at all the frame stays clear, so nothing moves.
struct ConversationBackendMark: View {
    let backend: String?
    @Environment(AppStore.self) private var store
    @State private var picture: UIImage?
    @State private var pictureURL: URL?
    @State private var failedURL: URL?
    private var mark: DriverMark? {
        backend.map { key in DriverMark.resolve(key: key, catalog: store.drivers, bundled: { UIImage(named: $0) != nil }, server: store.baseURL) }
    }
    var body: some View {
        let mark = self.mark
        Group {
            switch mark {
            case .bundled(let name)?:
                // The asset's own rendering intent decides tinting.
                Image(name).resizable().scaledToFit()
            case .remote(let url, let template)?:
                if pictureURL == url, let picture {
                    // The rendering mode rides on the UIImage itself: a segmented Picker turns
                    // each segment into a UIImage and drops SwiftUI's .renderingMode, which
                    // would tint a full-colour picture as a template.
                    Image(uiImage: picture.withRenderingMode(template ? .alwaysTemplate : .alwaysOriginal))
                        .renderingMode(template ? .template : .original).resizable().scaledToFit()
                } else if failedURL == url {
                    initials(DriverMark.initials(backend ?? ""))
                } else { Color.clear }
            case .initials(let text)?: initials(text)
            case nil: Color.clear
            }
        }
        .frame(width: 16, height: 16)
        .accessibilityLabel(backend.map { store.backendLabel($0) } ?? "")
        .accessibilityHidden(backend == nil)
        .task(id: mark) {
            guard case .remote(let url, _)? = mark, pictureURL != url else { return }
            if let cached = DriverIconCache.pictures[url] { picture = cached; pictureURL = url; return }
            do {
                let data = try await store.client.driverIcon(url)
                guard let image = UIImage(data: data) else { throw URLError(.cannotDecodeContentData) }
                DriverIconCache.pictures[url] = image
                picture = image; pictureURL = url
            } catch {
                if !Task.isCancelled { failedURL = url }
            }
        }
    }
    private func initials(_ text: String) -> some View {
        RoundedRectangle(cornerRadius: PanelsTheme.Radius.sm).fill(PanelsTheme.recessed)
            .overlay(Text(text).font(.caption2).lineLimit(1).minimumScaleFactor(0.5))
    }
}

/// Driver icons fetched this session, keyed by their versioned URL.
@MainActor enum DriverIconCache {
    static var pictures: [URL: UIImage] = [:]
}

struct ConversationModelSheet: View {
    @Bindable var model: ConversationModel
    let owner: ConversationOwner
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(owner, machineID: model.presentedMachineId) }
    @State private var read = ModelListRead()
    @State private var picks = ModelChoice()
    private var locked: Bool { model.conversationID != nil }

    private func start(_ backends: [TicketBackend]) -> ModelChoice {
        let current = DriverCatalog.composerBackend(model.backendKey, in: store.drivers)
        // A chosen agent stays. Without one, the sheet starts on an agent that can be picked.
        let card = locked ? nil : backends.first { $0.id == current && (model.backendKey != nil || $0.selectable) }
            ?? backends.first(where: \.selectable)
        let backend = locked ? model.backendKey ?? "" : card?.id ?? ""
        let sameBackend = backend == model.backendKey
        return ModelChoice(backend: backend, model: (sameBackend ? model.selectedModel : nil) ?? "",
                           effort: (sameBackend ? model.reasoningEffort : nil) ?? card?.defaultReasoningEffort ?? "")
    }
    var body: some View {
        NavigationStack {
            Form {
                ModelChoiceSections(catalog: catalog, read: read, picks: $picks, saved: model.backendKey, locked: locked,
                                    canUse: !locked || picks.backend == model.backendKey) { card in
                    model.choose(picks, on: card)
                    Haptics.play(.success); dismiss()
                }
            }.panelsScreen().modifier(ServerConnectionBannerInset()).navigationTitle("Model").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
                .modifier(ModelListLoading(catalog: catalog, read: $read, picks: $picks, saved: model.backendKey, start: start))
        }.presentationDragIndicator(.visible)
    }
}
