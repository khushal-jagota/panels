import AVKit
import SwiftUI
import UIKit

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

/// The originals of the open picture and of the next one, which can have no page yet.
@MainActor private final class OriginalPictures {
    private var reads: [String: Task<ConversationMediaFile, Error>] = [:]
    private var reports: [String: DownloadArrival.Report] = [:]

    func read(_ picture: StripPicture, _ client: APIClient, again: Bool = false, arriving: DownloadArrival.Report? = nil) async throws -> ConversationMediaFile {
        let key = picture.key
        if let arriving { reports[key] = arriving }
        if again { reads.removeValue(forKey: key)?.cancel() }
        let read = reads[key] ?? Task { try await client.pictureFile(picture) { [weak self] in self?.reports[key]?() } }
        reads[key] = read
        do { return try await read.value } catch {
            if reads[key] == read { reads[key] = nil }
            throw error
        }
    }

    func keep(_ pictures: [StripPicture]) {
        for (key, read) in reads where !pictures.contains(where: { $0.key == key }) {
            read.cancel()
            reads[key] = nil; reports[key] = nil
        }
    }
}

/// One picture on the whole screen. A swipe goes to the next one of the same message or proposal.
struct PictureViewer: View {
    let pictures: [StripPicture]
    @State private var at: Int
    @State private var files: [Int: ConversationMediaFile] = [:]
    @State private var originals = OriginalPictures()
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    init(pictures: [StripPicture], first: Int) {
        self.pictures = pictures
        _at = State(initialValue: first)
    }

    var body: some View {
        let current = min(at, max(pictures.count - 1, 0))
        NavigationStack {
            PicturePager(count: pictures.count, at: $at) { index in
                PicturePage(picture: pictures[index], originals: originals, isOpen: index == current, loads: index == current || index == current + 1) { files[index] = $0 }
                    .accessibilityHidden(index != current)
                    .environment(store)
            }
            .modifier(ServerConnectionBannerInset())
            .background(Color(white: 0.043))
            .navigationTitle(pictures.indices.contains(current) ? InlineMarkdown.label(pictures[current].name) : "").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if pictures.count > 1 {
                    ToolbarItem(placement: .topBarLeading) {
                        Text("\(current + 1) of \(pictures.count)").monospacedDigit().foregroundStyle(RegularStaffTheme.muted).fixedSize().padding(.horizontal, 6)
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
        .preferredColorScheme(.dark)
        .task(id: current) {
            let near = pictures.indices.filter { $0 == current || $0 == current + 1 }.map { pictures[$0] }
            originals.keep(near)
            if near.count == 2, case let next = near[1], !next.isFilm { _ = try? await originals.read(next, store.client) }
        }
        .onDisappear { originals.keep([]) }
    }
}

/// The pages of SwiftUI open at the first picture, or stop between two when a picture arrives during a swipe.
private struct PicturePager<Page: View>: UIViewControllerRepresentable {
    let count: Int
    @Binding var at: Int
    @ViewBuilder let page: (Int) -> Page

    func makeCoordinator() -> Pages { Pages(self) }

    func makeUIViewController(context: Context) -> UIPageViewController {
        let pager = UIPageViewController(transitionStyle: .scroll, navigationOrientation: .horizontal)
        pager.delegate = context.coordinator
        if count > 1 { pager.dataSource = context.coordinator }
        if let first = context.coordinator.host(at) { pager.setViewControllers([first], direction: .forward, animated: false) }
        return pager
    }

    func updateUIViewController(_ pager: UIPageViewController, context: Context) { context.coordinator.show(self) }

    @MainActor final class Pages: NSObject, UIPageViewControllerDataSource, UIPageViewControllerDelegate {
        private var pager: PicturePager
        private var hosts: [Int: UIHostingController<Page>] = [:]
        init(_ pager: PicturePager) { self.pager = pager }

        func show(_ pager: PicturePager) {
            self.pager = pager
            for (index, host) in hosts where index < pager.count { host.rootView = pager.page(index) }
        }

        func host(_ index: Int) -> UIHostingController<Page>? {
            guard (0..<pager.count).contains(index) else { return nil }
            if let host = hosts[index] { return host }
            let host = UIHostingController(rootView: pager.page(index))
            host.view.backgroundColor = .clear
            host.view.tag = index
            hosts[index] = host
            return host
        }

        func pageViewController(_ controller: UIPageViewController, viewControllerBefore page: UIViewController) -> UIViewController? { host(page.view.tag - 1) }
        func pageViewController(_ controller: UIPageViewController, viewControllerAfter page: UIViewController) -> UIViewController? { host(page.view.tag + 1) }

        func pageViewController(_ controller: UIPageViewController, didFinishAnimating finished: Bool,
                                previousViewControllers: [UIViewController], transitionCompleted completed: Bool) {
            guard completed, let index = controller.viewControllers?.first?.view.tag else { return }
            hosts = hosts.filter { abs($0.key - index) <= 1 }
            pager.at = index
        }
    }
}

/// It holds the original only while it is open or the next one.
private struct PicturePage: View {
    let picture: StripPicture
    let originals: OriginalPictures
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
            let found = try await originals.read(picture, store.client, again: wait.read > 0) { [number = wait.load] in wait.answer(load: number) }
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
