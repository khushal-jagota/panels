import AVKit
import SwiftUI

/// Gives the pictures of a text or card to the views in it, and opens the one that a person presses.
struct OpensPictures: ViewModifier {
    let set: PictureSet
    let pictures: [StripPicture]

    func body(content: Content) -> some View {
        content
            .environment(\.pictureSet, set)
            .onChange(of: pictures, initial: true) { _, pictures in set.show(pictures) }
            .fullScreenCover(isPresented: Binding(get: { set.opened != nil }, set: { if !$0 { set.opened = nil } })) {
                PictureViewer(pictures: set.shown, first: set.opened ?? 0)
            }
    }
}

/// One picture on the whole screen. A swipe goes to the next one of the same message or proposal.
struct PictureViewer: View {
    let pictures: [StripPicture]
    @State private var at: Int?
    @State private var files: [Int: ConversationMediaFile] = [:]
    @Environment(\.dismiss) private var dismiss

    init(pictures: [StripPicture], first: Int) {
        self.pictures = pictures
        _at = State(initialValue: first)
    }

    var body: some View {
        let current = min(at ?? 0, max(pictures.count - 1, 0))
        NavigationStack {
            ScrollView(.horizontal, showsIndicators: false) {
                // Not lazy, because the next page loads before it shows. A page that loads nothing is empty.
                HStack(spacing: 0) {
                    ForEach(pictures.indices, id: \.self) { index in
                        PicturePage(picture: pictures[index], isOpen: index == current, loads: index == current || index == current + 1) { files[index] = $0 }
                            .containerRelativeFrame([.horizontal, .vertical])
                            .accessibilityHidden(index != current)
                    }
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: $at)
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .modifier(ServerConnectionBannerInset())
            .background(Color(white: 0.043))
            .navigationTitle(pictures.indices.contains(current) ? InlineMarkdown.label(pictures[current].name) : "").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if pictures.count > 1 {
                    ToolbarItem(placement: .topBarLeading) {
                        Text("\(current + 1) of \(pictures.count)").monospacedDigit().foregroundStyle(PanelsTheme.muted)
                            .accessibilityIdentifier("picture-viewer-place")
                    }
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if let file = files[current] { ShareLink(item: file.url) }
                    Button("Done") { dismiss() }.accessibilityIdentifier("conversation-media-close")
                }
            }
        }
        .accessibilityIdentifier("picture-viewer")
    }
}

/// It holds the original only while it is open or the next one.
private struct PicturePage: View {
    let picture: StripPicture
    let isOpen: Bool
    let loads: Bool
    let arrived: (ConversationMediaFile?) -> Void
    @State private var file: ConversationMediaFile?
    @State private var image: UIImage?
    @State private var player: AVPlayer?
    @State private var wait = FileWait()
    @Environment(AppStore.self) private var store

    var body: some View {
        Group {
            if let image { ArtifactImageView(image: image, opensWide: true).accessibilityLabel(picture.name).accessibilityIdentifier("picture-large") }
            else if let player { VideoPlayer(player: player) }
            else { Color.clear }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .fileWait($wait, place: loads && image == nil && player == nil ? wait.place : nil, name: picture.name) { wait.readAgain() }
        .task(id: loads ? wait.read : nil) { await load() }
        .onChange(of: isOpen) { _, open in if open { player?.play() } else { player?.pause() } }
        .onDisappear { player?.pause() }
    }

    private func load() async {
        guard loads else { file = nil; image = nil; player = nil; arrived(nil); return }
        guard image == nil, player == nil else { return }
        if case .sending(let piece) = picture.source {
            image = await Task.detached(priority: .userInitiated) { piece.photoData.flatMap(UIImage.init(data:)) }.value
            return
        }
        wait.start()
        do {
            let found = try await store.client.pictureFile(picture, arriving: { [number = wait.load] in wait.answer(load: number) })
            try Task.checkCancellation()
            if picture.isFilm {
                let asset = AVURLAsset(url: found.url)
                guard try await asset.load(.isPlayable) else { throw APIError(status: 0, message: "This video could not be opened.") }
                try Task.checkCancellation()
                player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
                if isOpen { player?.play() }
            } else {
                let read = await Task.detached(priority: .userInitiated) { UIImage(contentsOfFile: found.url.path) }.value
                try Task.checkCancellation()
                guard let read else { throw APIError(status: 0, message: "This image could not be opened.") }
                image = read
            }
            file = found
            arrived(found)
        } catch { if !Task.isCancelled { wait.fail(error) } }
    }
}
