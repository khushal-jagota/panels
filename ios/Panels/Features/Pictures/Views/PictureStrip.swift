import SwiftUI
import UIKit

extension EnvironmentValues {
    /// The pictures of the text or card around this view.
    @Entry var pictureSet: PictureSet? = nil
    /// A place that is not in view yet holds back its pictures.
    @Entry var picturesWait = false
}

/// The pictures and films of one text, in one row that scrolls sideways. One alone does not scroll.
/// `web/src/components/PictureStrip.svelte` draws the same.
struct PictureStrip: View {
    struct Place: Equatable {
        /// How far the row runs over the sides of the text.
        var bleed: CGFloat = 0
        /// The User's own message stands at the right.
        var trailing = false
        /// Rows below each other, and nothing scrolls.
        var wraps = false
        var radius: CGFloat = 10
        /// The phone keeps a copy of these files, so they show without a connection.
        var keepsCopies = false
        var label = ""

        static let proposal = Self(keepsCopies: true)
    }

    let pictures: [StripPicture]
    let set: PictureSet
    var place = Place()
    var refused = false
    var preparing = false
    @State private var column: CGFloat
    @State private var isNear = false
    @State private var inView: Range<Int>?
    @Environment(\.conversationRowViewport) private var row
    @Environment(\.picturesWait) private var waits

    /// The last width of each kind of place. Its next strip has its height before the first measure.
    private static var columns: [CGFloat: CGFloat] = [:]

    init(_ pictures: [StripPicture], in set: PictureSet, place: Place = Place(), refused: Bool = false, preparing: Bool = false) {
        self.pictures = pictures; self.set = set; self.place = place; self.refused = refused; self.preparing = preparing
        _column = State(initialValue: Self.columns[place.bleed] ?? 350)
    }

    var body: some View {
        let shown = set.shown(pictures)
        let boxes = place.wraps ? shown.map { PictureBox($0.size, column: column) }
            : PictureBox.strip(shown.map(\.size), column: column, clip: column + place.bleed)
        let height = boxes.map(\.height).max() ?? 0
        let _ = row?.strip(set, takes: height)
        let groups = PictureGroup.groups(shown)
        Group {
            if groups.contains(where: { $0.comparison }) {
                VStack(alignment: .leading, spacing: 14) {
                    ForEach(groups) { group in
                        if group.comparison {
                            let before = shown[group.id], after = shown[group.id + 1]
                            PictureComparison(before: before, after: after, set: set, column: column, loads: isNear && !waits)
                                .id([before.key, after.key])
                        } else {
                            PictureStrip(Array(shown[group.range]), in: set, place: place, refused: refused, preparing: preparing)
                        }
                    }
                }
                // Measure the proposed width even when the previous column was wider.
                .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            } else if place.wraps {
                PictureRows { ForEach(shown.indices, id: \.self) { figure(shown[$0], boxes[$0], loads: isNear) } }
            } else if shown.count == 1 { figure(shown[0], boxes[0], loads: isNear) }
            else { scrolling(shown, boxes) }
        }
        .frame(maxWidth: .infinity, alignment: place.trailing ? .trailing : .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
            guard width > 0 else { return }
            Self.columns[place.bleed] = width
            if width != column { column = width }
        }
        // A quarter of a screen before the strip shows, so that a slow scroll finds it ready.
        .background { FocusSlice(margin: 0.25) { Color.clear.onAppear { isNear = true }.onDisappear { isNear = false } } }
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(ConversationRowViewport.space)).minY } action: { row?.strip(set, startsAt: $0) }
        // The chat keeps the place of its reader itself.
        .background { if row == nil { PictureReadingPlace(height: height) } }
    }

    private func scrolling(_ shown: [StripPicture], _ boxes: [PictureBox]) -> some View {
        let clip = column + place.bleed
        let loads = inView ?? PictureBox.loads(boxes, from: 0, clip: clip)
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .top, spacing: PictureBox.gap) {
                ForEach(shown.indices, id: \.self) { figure(shown[$0], boxes[$0], loads: isNear && loads.contains($0)) }
            }
            .scrollTargetLayout()
            .frame(minWidth: column, alignment: place.trailing ? .trailing : .leading)
        }
        .contentMargins(.horizontal, place.bleed, for: .scrollContent)
        .scrollTargetBehavior(.viewAligned)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .onScrollGeometryChange(for: Range<Int>.self) { PictureBox.loads(boxes, from: $0.visibleRect.minX, clip: $0.visibleRect.width) }
            action: { _, range in inView = range }
        .modifier(ReviewStrip())
        .padding(.horizontal, -place.bleed)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(shown.count) pictures")
    }

    private func figure(_ picture: StripPicture, _ box: PictureBox, loads: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            PictureTile(picture: picture, box: box, loads: loads && !waits, set: set, place: place, preparing: preparing)
                .modifier(RefusedMedia(refused: refused, picture: true, radius: place.radius))
            if !picture.caption.isEmpty { PictureCaption(picture.caption).frame(width: box.width, alignment: .leading) }
        }
    }
}

private struct PictureComparison: View {
    let before: StripPicture
    let after: StripPicture
    let set: PictureSet
    let column: CGFloat
    let loads: Bool
    @State private var fraction: CGFloat = 0.5
    @State private var images: [SmallPicture] = []
    @State private var wait = FileWait()
    @Environment(AppStore.self) private var store
    @Environment(\.displayScale) private var scale

    var body: some View {
        Group {
            if images.count == 2 {
                comparison(images[0], images[1])
            } else {
                RoundedRectangle(cornerRadius: 10).fill(RegularStaffTheme.chip)
                    .frame(width: column, height: column * 0.625)
                    .fileWait($wait, place: loads ? wait.place : nil, name: "Comparison", quietInLoss: true) { wait.readAgain() }
            }
        }
        .task(id: loads ? wait.read : nil) {
            guard loads else { images = []; return }
            wait.start()
            do {
                async let first = read(before)
                async let second = read(after)
                let pair = try await [first, second]
                try Task.checkCancellation()
                images = pair
            } catch {
                if !Task.isCancelled { wait.fail(error) }
            }
        }
    }

    private func read(_ picture: StripPicture) async throws -> SmallPicture {
        let file = try await store.client.pictureFile(picture)
        let pixels = column * scale
        let image = await Task.detached(priority: .userInitiated) {
            SmallPicture.read(file.url, scale: 1, comparisonWidth: pixels)
        }.value
        guard let image else { throw APIError(status: 0, message: "This image could not be opened.") }
        return image
    }

    private func comparison(_ first: SmallPicture, _ second: SmallPicture) -> some View {
        let width = max(first.size.width, second.size.width), height = max(first.size.height, second.size.height)
        let ratio = min(1, column / width, 520 / height)
        let w = width * ratio, h = height * ratio, x = fraction * w
        return VStack(alignment: .leading, spacing: 6) {
            ZStack(alignment: .topLeading) {
                layer(first, ratio: ratio, width: w, height: h)
                    .mask(alignment: .leading) { Rectangle().frame(width: x) }
                layer(second, ratio: ratio, width: w, height: h)
                    .mask(alignment: .trailing) { Rectangle().frame(width: w - x) }
                HStack {
                    tag("Before")
                    Spacer()
                    tag("After")
                }.padding(8)
                Rectangle().fill(.white).frame(width: 2, height: h)
                    .overlay {
                        Image(systemName: "arrow.left.and.right").font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(.black).frame(width: 34, height: 34).background(.white, in: Circle())
                    }
                    .shadow(color: .black.opacity(0.35), radius: 3).offset(x: x - 1)
            }
            .frame(width: w, height: h)
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(RegularStaffTheme.Web.border) }
            .contentShape(Rectangle())
            .modifier(ReviewStrip(always: true))
            .gesture(ComparisonPan { position in move(position / w) })
            .onTapGesture { point in set.open(point.x < x ? before : after) }
            .focusable()
            .onKeyPress(.leftArrow) { move(fraction - 0.05); return .handled }
            .onKeyPress(.rightArrow) { move(fraction + 0.05); return .handled }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Before and after")
            .accessibilityValue("\(Int((fraction * 100).rounded())) percent before")
            .accessibilityAdjustableAction { direction in move(fraction + (direction == .increment ? 0.05 : -0.05)) }
            .accessibilityAction(named: "Open before") { set.open(before) }
            .accessibilityAction(named: "Open after") { set.open(after) }
            if first.size != second.size {
                Text("Before \(dimensions(first))  ·  After \(dimensions(second))")
                    .font(.caption).foregroundStyle(RegularStaffTheme.Web.secondary)
            }
        }
    }

    private func layer(_ picture: SmallPicture, ratio: CGFloat, width: CGFloat, height: CGFloat) -> some View {
        Image(uiImage: picture.image).resizable()
            .frame(width: picture.size.width * ratio, height: picture.size.height * ratio)
            .frame(width: width, height: height, alignment: .topLeading)
            .background(RegularStaffTheme.chip)
    }

    private func tag(_ name: String) -> some View {
        Text(name).font(.caption.weight(.semibold)).foregroundStyle(.white)
            .padding(.horizontal, 9).padding(.vertical, 5).background(.black.opacity(0.72), in: Capsule())
    }

    private func dimensions(_ picture: SmallPicture) -> String { "\(Int(picture.size.width)) × \(Int(picture.size.height))" }
    private func move(_ value: CGFloat) { fraction = min(1, max(0, value)) }
}

private struct ComparisonPan: UIGestureRecognizerRepresentable {
    let move: (CGFloat) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }
    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        return pan
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        if recognizer.state == .began || recognizer.state == .changed || recognizer.state == .ended {
            move(context.converter.location(in: .local).x)
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view)
            return abs(velocity.x) > abs(velocity.y)
        }
    }
}

private struct PictureCaption: View {
    let text: String
    @Environment(AppStore.self) private var store
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(TextLink.styled(InlineMarkdown.render(text, baseURL: store.baseURL))).tint(TextLink.ink).textSelection(.enabled)
            .regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize).foregroundStyle(RegularStaffTheme.Web.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// One picture or film. A press opens it.
struct PictureTile: View {
    let picture: StripPicture
    let box: PictureBox
    let loads: Bool
    let set: PictureSet
    var place = PictureStrip.Place()
    var preparing = false
    /// The picture fills a box of another shape.
    var isCover = false
    @State private var small: SmallPicture?
    @State private var wait = FileWait()
    /// This tile read the file of the home. Until then a failed read runs again after the next connection.
    @State private var isFresh = false
    @Environment(AppStore.self) private var store
    @Environment(\.displayScale) private var scale

    private var key: String { isCover ? picture.key + "|cover" : picture.key }
    private var name: String { picture.name.isEmpty ? place.label : InlineMarkdown.label(picture.name) }

    var body: some View {
        let shown = loads ? small ?? store.smallPictures[key] : nil
        ZStack(alignment: .top) {
            RoundedRectangle(cornerRadius: place.radius).fill(RegularStaffTheme.chip)
            if let shown {
                Image(uiImage: shown.image).resizable().scaledToFill()
                    .frame(width: box.width, height: box.height, alignment: .top)
            }
        }
        .frame(width: box.width, height: box.height)
        .overlay { if picture.isFilm, wait.place != .notServed { play } }
        .overlay(alignment: .bottomLeading) { if box.cut, !picture.isFilm { seeAll } }
        .clipShape(RoundedRectangle(cornerRadius: place.radius))
        .overlay { RoundedRectangle(cornerRadius: place.radius).strokeBorder(RegularStaffTheme.Web.border) }
        .contentShape(Rectangle())
        // A button can still fire when the finger ends inside a wide picture. A tap fails as soon as
        // the finger drags.
        .onTapGesture { set.open(picture) }
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton).accessibilityLabel("\(picture.isFilm ? "Play" : "Open") \(name)")
        .accessibilityAction { set.open(picture) }
        .accessibilityIdentifier(picture.isFilm ? "picture-film" : "picture")
        .accessibilityValue(shown == nil ? "" : "Loaded")
        .overlay(alignment: .bottom) {
            if preparing {
                Text("Preparing photo…").font(RegularStaffTheme.TypeScale.small).padding(.vertical, 3).padding(.horizontal, 6)
                    .background(RegularStaffTheme.surface, in: Capsule()).padding(6)
            }
        }
        .fileWait($wait, place: loads && shown == nil ? wait.place : nil, name: name, quietInLoss: true) { wait.readAgain() }
        .frame(width: box.width, height: box.height).clipped()
        .task(id: loads ? "\(store.baseURL)|\(picture.key)|\(isFresh ? 0 : wait.read)" : nil) { await load() }
    }

    private var play: some View {
        Image(systemName: "play.fill").foregroundStyle(.white).padding(14).background(.black.opacity(0.65), in: Circle()).allowsHitTesting(false)
    }
    private var seeAll: some View {
        Text("See all").font(.system(size: 12)).foregroundStyle(.white).padding(.horizontal, 8).padding(.vertical, 3)
            .background(.black.opacity(0.65), in: Capsule()).padding(8).allowsHitTesting(false)
    }

    /// A picture that left the view keeps no memory of its own. The cache has it for the way back.
    private func load() async {
        guard loads else { small = nil; return }
        let pictures = store.smallPictures, client = store.client, scale = scale, picture = picture, key = key, isCover = isCover
        if let kept = pictures[key] {
            show(kept)
            if isFresh || !checksCopy { return }
        } else {
            // A strip that only flies past asks for nothing.
            do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
        }
        wait.start()
        do {
            if case .sending(let piece) = picture.source {
                guard let own = await Self.own(piece, scale: scale) else { throw APIError(status: 0, message: "This image could not be opened.") }
                pictures.keep(own, key)
                show(own); isFresh = true
                return
            }
            if small == nil, case .stored(_, _, let sent?) = picture.source, let own = await Self.own(sent, scale: scale) { show(own) }
            if picture.isUnread, case .stored = picture.source, let link = ConversationFileLink(try client.pictureURL(picture), baseURL: client.baseURL, label: ""),
               let facts = try await link.metadata(client) {
                let size = StripPicture.size(facts.width, facts.height)
                set.learn(picture, .init(size: size, isFilm: facts.kind == "video"))
            }
            if checksCopy, case .folder(let target) = picture.source {
                try await loadArtifact(target, client: client, shown: nil, arriving: { [number = wait.load] in wait.answer(load: number) }) { document in
                    let file = document.localURL
                    let read = await Task.detached(priority: .userInitiated) { SmallPicture.read(file, scale: scale) }.value
                    try Task.checkCancellation()
                    guard let read else { throw APIError(status: 0, message: "This image could not be opened.") }
                    pictures.keep(read, key)
                    show(read)
                }
            } else {
                show(try await pictures.read(key) { try await client.smallPicture(picture, scale: scale, isCover: isCover) })
            }
            isFresh = true
        } catch {
            guard !Task.isCancelled else { return }
            // The home no longer has this file: its answer replaces the copy.
            if (error as? APIError)?.status == 404 { small = nil; pictures.forget(key) }
            wait.fail(error)
        }
    }

    /// The saved copy shows while the home checks its version.
    private var checksCopy: Bool { if case .folder = picture.source { place.keepsCopies && !picture.isFilm } else { false } }

    private func show(_ found: SmallPicture) {
        small = found
        set.learn(picture, .init(size: found.size, isFilm: picture.isFilm))
    }

    private static func own(_ piece: ConversationSend.Piece, scale: CGFloat) async -> SmallPicture? {
        await Task.detached(priority: .userInitiated) { piece.photoData.flatMap { SmallPicture.read($0, scale: scale) } }.value
    }
}

/// A picture that keeps its place in a text.
struct PlacedPicture: View {
    let picture: StripPicture
    let set: PictureSet
    var body: some View { PictureStrip([picture], in: set, place: .proposal) }
}

/// Holds the words still when a picture above the reader gets its size.
private struct PictureReadingPlace: UIViewRepresentable {
    let height: CGFloat
    func makeCoordinator() -> Shown { Shown(height) }
    func makeUIView(context: Context) -> ReadingPlaceView {
        let view = ReadingPlaceView()
        view.isUserInteractionEnabled = false
        return view
    }
    func updateUIView(_ view: ReadingPlaceView, context: Context) {
        let before = context.coordinator.height
        guard before != height else { return }
        context.coordinator.height = height
        view.noteReadingPlace(next: view.bounds.height + height - before)
    }
    final class Shown { var height: CGFloat; init(_ height: CGFloat) { self.height = height } }
}

/// Rows of pictures below each other.
private struct PictureRows: Layout {
    private func places(_ width: CGFloat, _ subviews: Subviews) -> (points: [CGPoint], size: CGSize) {
        var points: [CGPoint] = [], x: CGFloat = 0, y: CGFloat = 0, tallest: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width { x = 0; y += tallest + 16; tallest = 0 }
            points.append(CGPoint(x: x, y: y))
            x += size.width + PictureBox.gap
            tallest = max(tallest, size.height); widest = max(widest, x - PictureBox.gap)
        }
        return (points, CGSize(width: widest, height: y + tallest))
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { places(proposal.width ?? .infinity, subviews).size }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, point) in zip(subviews, places(bounds.width, subviews).points) {
            view.place(at: CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y), proposal: .unspecified)
        }
    }
}

/// The words, files and pictures of a message, with the strip under the words.
struct PicturedMessage<File: View>: View {
    let source: MessagePictures.Source
    let textSize: RegularStaffMarkdownTextSize
    var inChat = false
    var spacing: CGFloat = 8
    var bleed: CGFloat = 0
    var livePages: LiveMessagePages? = nil
    @ViewBuilder let file: (Int) -> File
    @State private var set = PictureSet()
    @State private var memo = PictureMemo<MessagePictures.Source, MessagePictures>()

    var body: some View {
        let held = memo.read(source, MessagePictures.init)
        VStack(alignment: .leading, spacing: spacing) {
            ForEach(Array(held.parts.enumerated()), id: \.offset) { _, part in
                switch part {
                case .words(let text): RegularStaffMarkdown(source: text, baseURL: source.baseURL, textSize: textSize, inChat: inChat, livePages: livePages)
                case .file(let index): file(index)
                }
            }
            if !held.pictures.isEmpty { PictureStrip(held.pictures, in: set, place: .init(bleed: bleed)) }
        }
        .modifier(OpensPictures(set: set, pictures: held.pictures))
    }
}

/// A Markdown text of a proposal, with its pictures and films in a strip under it.
struct TextWithPictures: View {
    let text: String
    let baseURL: URL
    var emphasizesFirstParagraph = false
    var bleed: CGFloat = 0
    @State private var set = PictureSet()
    @State private var memo = PictureMemo<MessagePictures.Source, MessagePictures>()

    var body: some View {
        let lifted = memo.read(.init(text: text, baseURL: baseURL), MessagePictures.init)
        VStack(alignment: .leading, spacing: 16) {
            if !lifted.words.isEmpty || lifted.pictures.isEmpty {
                RegularStaffMarkdown(source: lifted.words, baseURL: baseURL, emphasizesFirstParagraph: emphasizesFirstParagraph, inPlace: true)
            }
            if !lifted.pictures.isEmpty { PictureStrip(lifted.pictures, in: set, place: .init(bleed: bleed, keepsCopies: true)) }
        }
        .modifier(OpensPictures(set: set, pictures: lifted.pictures))
    }
}
