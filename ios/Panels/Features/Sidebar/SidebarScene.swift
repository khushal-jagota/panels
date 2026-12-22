import CryptoKit
import JavaScriptCore
import SwiftUI

struct SidebarScene: View {
    let place: ScenePlace
    /// The card's own color, until its first picture is ready. A dark picture is
    /// translucent, so the color never stays under it.
    let ground: Color
    let print: StoryPrint?
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        let image = ScenePictures.shared.picture(place)?.image
        ZStack {
            PanelsTheme.Web.rail
            if let image {
                Image(decorative: image, scale: 1).resizable().transition(.opacity)
            } else {
                ground.transition(.opacity)
            }
        }
        // Only the first picture fades in. A replacement swaps at once.
        .animation(still ? nil : PanelsTiming.state.animation, value: image != nil)
        .task(id: print) {
            guard let print, print.width > 0, print.height > 0 else { return }
            await ScenePictures.shared.draw(print, for: place)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// One card in one appearance.
struct ScenePlace: Codable, Hashable, Sendable {
    let card: String
    let light: Bool
}

struct ScenePicture: Sendable {
    /// `StoryPrint.key` of the drawn print.
    let print: String
    /// Nil when the print could not be drawn, so the character does not wait for it.
    let image: CGImage?
}

/// The last picture of each card. A card reads it while it builds its first frame. The files
/// bring the pictures back after a new start.
@MainActor @Observable final class ScenePictures {
    static let shared = ScenePictures(files: SceneFiles(
        folder: URL.cachesDirectory.appendingPathComponent("SidebarPictures", isDirectory: true), stamp: StoryPainter.stamp))

    private var pictures: [ScenePlace: ScenePicture] = [:]
    @ObservationIgnored private var wanted: [ScenePlace: String] = [:]
    @ObservationIgnored private var loading: Task<Void, Never>?
    @ObservationIgnored private let files: SceneFiles

    init(files: SceneFiles) { self.files = files }

    /// After a change of appearance, the card's other picture stays until the new one is ready.
    func picture(_ place: ScenePlace) -> ScenePicture? {
        pictures[place] ?? pictures[ScenePlace(card: place.card, light: !place.light)]
    }

    /// Reads the files once.
    func load() async {
        if loading == nil {
            loading = Task {
                let stored = await files.read()
                pictures.merge(stored) { current, _ in current }
            }
        }
        await loading?.value
    }

    /// The last picture stays until the new one is drawn.
    func draw(_ print: StoryPrint, for place: ScenePlace) async {
        let key = print.key
        wanted[place] = key
        await load()
        guard wanted[place] == key, pictures[place]?.print != key else { return }
        let image = await StoryPainter.shared.image(print)
        // A newer request can finish first. A closed Sidebar still keeps its picture.
        guard wanted[place] == key else { return }
        guard let image else {
            if pictures[place] == nil { pictures[place] = ScenePicture(print: key, image: nil) }
            return
        }
        let picture = ScenePicture(print: key, image: image)
        pictures[place] = picture
        await files.write(picture, for: place)
    }

    /// Forgets the pictures of cards that left the Sidebar.
    func keep(_ cards: Set<String>) async {
        await load()
        pictures = pictures.filter { cards.contains($0.key.card) }
        wanted = wanted.filter { cards.contains($0.key.card) }
        await files.keep(cards)
    }

    func eraseAll() async throws {
        pictures = [:]
        wanted = [:]
        try await files.eraseAll()
    }
}

/// One file for each place, with the raw pixels, so nothing decodes while the Sidebar slides.
/// A new picture replaces the old file.
actor SceneFiles {
    private struct Stored: Codable {
        let stamp: String
        let place: ScenePlace
        let print: String
        let width, height, bytesPerRow: Int
        let pixels: Data
    }

    private let folder: URL
    private let makeStamp: @Sendable () -> String
    private lazy var stamp = makeStamp()

    /// `stamp` names the drawing code. A file with another stamp is thrown away.
    init(folder: URL, stamp: @autoclosure @escaping @Sendable () -> String) {
        self.folder = folder
        makeStamp = stamp
    }

    private func file(_ place: ScenePlace) -> URL {
        let card = place.card.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        return folder.appendingPathComponent(card + (place.light ? ".light" : ".dark"))
    }

    func read() -> [ScenePlace: ScenePicture] {
        var pictures: [ScenePlace: ScenePicture] = [:]
        for file in (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [] {
            guard let data = try? Data(contentsOf: file) else { continue }
            guard let stored = try? PropertyListDecoder().decode(Stored.self, from: data), stored.stamp == stamp,
                  let provider = CGDataProvider(data: stored.pixels as CFData),
                  let image = CGImage(width: stored.width, height: stored.height, bitsPerComponent: 8, bitsPerPixel: 32,
                                      bytesPerRow: stored.bytesPerRow, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                      bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                                      provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent) else {
                try? FileManager.default.removeItem(at: file)
                continue
            }
            pictures[stored.place] = ScenePicture(print: stored.print, image: image)
        }
        return pictures
    }

    /// The image must come from a premultiplied RGBA bitmap in sRGB, as `StoryPainter` makes it.
    func write(_ picture: ScenePicture, for place: ScenePlace) {
        guard let image = picture.image, let pixels = image.dataProvider?.data as Data? else { return }
        let encoder = PropertyListEncoder()
        encoder.outputFormat = .binary
        let stored = Stored(stamp: stamp, place: place, print: picture.print, width: image.width, height: image.height,
                            bytesPerRow: image.bytesPerRow, pixels: pixels)
        guard let data = try? encoder.encode(stored) else { return }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? data.write(to: file(place), options: .atomic)
    }

    func keep(_ cards: Set<String>) {
        let names = Set(cards.flatMap { card in
            [true, false].map { file(ScenePlace(card: card, light: $0)).lastPathComponent }
        })
        for file in (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        where !names.contains(file.lastPathComponent) {
            try? FileManager.default.removeItem(at: file)
        }
    }

    func eraseAll() throws {
        guard FileManager.default.fileExists(atPath: folder.path) else { return }
        try FileManager.default.removeItem(at: folder)
    }
}

/// Makes the Sidebar's pictures and characters ready while it is closed.
struct SidebarPictures: ViewModifier {
    @Environment(AppStore.self) private var store
    @Environment(\.displayScale) private var scale

    /// The Sidebar's cards, once the home's list is known.
    private var cards: Set<String>? {
        guard store.workspaceView?.window("rail_parents") != nil, store.workspaceView?.mode == "current" else { return nil }
        return Set(["chief"] + store.managers.map(\.id))
    }

    private var looks: [AvatarLook] {
        guard let avatars = store.resources.handle(AvatarResources.all).value else { return [] }
        let owners = [AvatarOwner.chief] + store.managers.map { AvatarOwner.manager($0.id) }
        return owners.compactMap { avatars.entry($0)?.look }
    }

    func body(content: Content) -> some View {
        content
            .task { await ScenePictures.shared.load() }
            .task(id: cards) {
                if let cards { await ScenePictures.shared.keep(cards) }
            }
            .task(id: looks) {
                let (looks, scale) = (looks, scale)
                await Task.detached(priority: .userInitiated) {
                    for look in looks {
                        // Beside the name, then above it. Every size over 80 points shares one painting.
                        for points: CGFloat in [104, 72] {
                            _ = try? FeltPainter.shared.image(FeltPainter.Look(look, markStep: .lit), points: points,
                                                              scale: scale, role: .mini)
                        }
                    }
                }.value
            }
    }
}

/// The light shades of an open card in web/src/components/WorkspaceRailCard.svelte.
struct SceneByDay: Equatable, Sendable {
    let sky, depth, dusk, ink, gleam, cream: String
    let strength = 0.8, grain = 0.10

    init(fill: String) {
        let parts = fill.dropFirst("oklch(".count).dropLast().split(separator: " ").compactMap { Double($0) }
        func shade(_ lightness: Double, _ share: Double, limit: Double = .infinity) -> String {
            "oklch(\(lightness) \(min(parts[1] * share, limit)) \(parts[2]))"
        }
        sky = shade(0.855, 0.46, limit: 0.088)
        depth = shade(0.66, 0.62)
        dusk = shade(0.76, 0.55)
        ink = shade(0.68, 0.70)
        gleam = shade(0.46, 0.90)
        cream = shade(0.97, 0.10)
    }
}

struct StoryPrint: Equatable, Sendable {
    let character: String
    let title: CGRect?
    let stacked: Bool
    let width, height: Int
    let scale: CGFloat
    let colours: [String]
    let day: SceneByDay?

    /// Every value that changes the pixels. `day` follows from the colours.
    var key: String {
        "\(day != nil):\(character):\(stacked):\(String(describing: title)):\(width)x\(height)@\(scale):\(colours)"
    }

    init?(character: String?, colours: [String], day: SceneByDay?, scale: CGFloat, card: CGSize,
         stacked: Bool, label: CGSize?, leading: CGFloat, lineHeight: CGFloat, direction: LayoutDirection) {
        guard let character, let label else { return nil }
        self.character = character
        self.colours = colours
        self.day = day
        self.scale = scale
        width = Int(card.width.rounded())
        height = Int(card.height.rounded())
        self.stacked = stacked

        // The inline label is centered vertically. A screen-resolved anchor also includes
        // pixel alignment during the slide, even when neither local size changes.
        let x = direction == .rightToLeft ? card.width - leading - label.width : leading
        let bounds = CGRect(origin: CGPoint(x: x, y: (card.height - label.height) / 2), size: label)
        title = !stacked && (label.height > lineHeight || bounds.maxX >= card.width - 80) ? bounds : nil
    }
}

/// Run only the bundled, DOM-free generator. Reuse one context off the main thread.
private actor StoryPainter {
    static let shared = StoryPainter()
    /// Raise this number when the Swift drawing code changes a picture.
    private static let drawing = 1
    private static let folder = Bundle.main.resourceURL!.appendingPathComponent("storybook")
    /// Names the shapes, the grain and the drawing code that make a stored picture.
    static var stamp: String {
        var hash = SHA256()
        for name in ["scene.js", "grain.png"] {
            hash.update(data: (try? Data(contentsOf: folder.appendingPathComponent(name))) ?? Data())
        }
        return "\(drawing)-" + hash.finalize().map { String(format: "%02x", $0) }.joined()
    }
    private let images = NSCache<NSString, CGImage>()
    private let generate: JSValue
    private let grain: CGImage

    init() {
        let source = try! String(contentsOf: Self.folder.appendingPathComponent("scene.js"), encoding: .utf8)
        // JavaScriptCore evaluates a script, not an ES module.
        let function = source.replacingOccurrences(of: "export default function scene", with: "function scene")
        generate = JSContext()!.evaluateScript(function + "\nscene")!
        grain = UIImage(contentsOfFile: Self.folder.appendingPathComponent("grain.png").path)!.cgImage!
        images.totalCostLimit = 24 * 1024 * 1024
    }

    // The horizontal and vertical gradients match the SVG mask. Cut their intersection
    // out of the illustration layer before it meets the background and grain.
    private func fadeIllustration(_ context: CGContext, behind title: CGRect) {
        func fade(from start: CGPoint, to end: CGPoint, edge: CGFloat) {
            let stops: [CGFloat] = [0, edge, 1 - edge, 1]
            let gradient = CGGradient(colorSpace: CGColorSpaceCreateDeviceGray(),
                                      colorComponents: [0, 0, 0, 1, 0, 1, 0, 0], locations: stops, count: 4)!
            context.drawLinearGradient(gradient, start: start, end: end,
                                       options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        }
        context.saveGState()
        context.setBlendMode(.destinationOut)
        context.setAlpha(0.76)
        context.beginTransparencyLayer(auxiliaryInfo: nil)
        fade(from: CGPoint(x: title.minX - 16, y: 0), to: CGPoint(x: title.maxX + 17, y: 0),
             edge: 15 / (title.width + 33))
        context.setBlendMode(.destinationIn)
        fade(from: CGPoint(x: 0, y: title.minY - 9), to: CGPoint(x: 0, y: title.maxY + 9),
             edge: 10 / (title.height + 18))
        context.endTransparencyLayer()
        context.restoreGState()
    }

    func image(_ print: StoryPrint) -> CGImage? {
        let key = print.key as NSString
        if let image = images.object(forKey: key) { return image }
        let scale = print.scale
        let size = CGSize(width: print.width, height: print.height)
        guard let svg = generate.call(withArguments: [print.width, print.height, print.character, print.stacked])?.toString(),
              let context = CGContext(data: nil, width: Int(size.width * scale), height: Int(size.height * scale),
                                      bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.translateBy(x: 0, y: size.height * scale)
        context.scaleBy(x: scale, y: -scale)
        let reader = StorySVG(context: context, colours: print.colours, day: print.day)
        context.setFillColor(reader.paint)
        context.fill(CGRect(origin: .zero, size: size))
        context.setAlpha(print.day?.strength ?? 0.9)
        context.beginTransparencyLayer(auxiliaryInfo: nil)
        let parser = XMLParser(data: Data(svg.utf8))
        parser.delegate = reader
        guard parser.parse() else { return nil }
        if let title = print.title { fadeIllustration(context, behind: title) }
        context.endTransparencyLayer()

        // The same 240-pixel tile covers 120 points, at the Richer opacity.
        context.setBlendMode(.softLight)
        context.setAlpha(print.day?.grain ?? 0.20)
        context.scaleBy(x: 1, y: -1)
        context.draw(grain, in: CGRect(x: 0, y: -120, width: 120, height: 120), byTiling: true)
        guard let image = context.makeImage() else { return nil }
        images.setObject(image, forKey: key, cost: image.bytesPerRow * image.height)
        return image
    }
}

/// Only the elements emitted by scene.js. The Richer palette follows WorkspaceRailCard.
private final class StorySVG: NSObject, XMLParserDelegate {
    let context: CGContext
    let paint: CGColor
    let palette: [String: CGColor]

    init(context: CGContext, colours: [String], day: SceneByDay?) {
        self.context = context
        if let day {
            func color(_ css: String) -> CGColor {
                let c = FeltPainter.sRGBBytes(css).map { $0 / 255 }
                return CGColor(srgbRed: c[0], green: c[1], blue: c[2], alpha: 1)
            }
            let dusk = color(day.dusk), gleam = color(day.gleam)
            paint = color(day.sky)
            palette = [
                "var(--depth)": color(day.depth), "var(--ink)": color(day.ink), "var(--cream)": color(day.cream),
                "var(--dusk)": dusk, "var(--shadow)": dusk, "var(--aqua)": dusk,
                "var(--gleam)": gleam, "var(--honey)": gleam, "var(--coral)": gleam,
            ]
        } else {
            let steps = colours.map(FeltPainter.sRGBBytes)
            func mix(_ step: Int, _ weight: Double, _ base: String) -> CGColor {
                let c = zip(steps[step], FeltPainter.sRGBBytes(base)).map { ($0 * weight + $1 * (1 - weight)) / 255 }
                return CGColor(red: c[0], green: c[1], blue: c[2], alpha: 1)
            }
            let mist = mix(4, 0.76, "#a7a7a7")
            let ink = mix(3, 0.65, "#626262")
            paint = mix(2, 1, "#000000").copy(alpha: 0.64)!
            palette = [
                "var(--depth)": mix(0, 0.64, "#0e0e0e"),
                "var(--dusk)": mix(0, 1, "#000000"),
                "var(--cream)": mix(4, 0.3, "#dadada"),
                "var(--shadow)": mix(0, 0, "#090909"),
                "var(--ink)": ink, "var(--aqua)": ink,
                "var(--gleam)": mist, "var(--honey)": mist, "var(--coral)": mist,
            ]
        }
        super.init()
        context.setLineCap(.round)
        context.setLineJoin(.round)
    }

    func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?,
                qualifiedName: String?, attributes a: [String: String]) {
        guard name != "svg" else { return }
        func number(_ key: String) -> CGFloat { CGFloat(Double(a[key]!)!) }
        context.saveGState()
        context.setAlpha(number("opacity"))
        if name == "g" {
            // The selected print holds the web animation at its endpoint.
            if a["class"] == "drift" { context.translateBy(x: -9, y: 2) }
            if let transform = a["transform"], !transform.isEmpty {
                let v = transform.split(whereSeparator: { "() ".contains($0) }).compactMap { Double($0) }
                context.translateBy(x: v[0], y: v[1])
                context.rotate(by: v[2] * .pi / 180)
                context.scaleBy(x: v[3], y: v[3])
            }
            context.beginTransparencyLayer(auxiliaryInfo: nil)
            return
        }
        if name == "path" {
            context.addPath(SVGPath.path(a["d"]!))
        } else {
            context.translateBy(x: number("cx"), y: number("cy"))
            if let transform = a["transform"] {
                let angle = transform.dropFirst("rotate(".count).prefix { $0 != " " }
                context.rotate(by: Double(angle)! * .pi / 180)
            }
            let rx = number(name == "circle" ? "r" : "rx"), ry = name == "circle" ? rx : number("ry")
            context.addEllipse(in: CGRect(x: -rx, y: -ry, width: rx * 2, height: ry * 2))
        }
        if let stroke = a["stroke"] {
            context.setLineWidth(number("stroke-width"))
            context.setStrokeColor(palette[stroke]!)
            context.strokePath()
        } else {
            context.setFillColor(palette[a["fill"]!]!)
            context.fillPath()
        }
        context.restoreGState()
    }

    func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
        if name == "g" {
            context.endTransparencyLayer()
            context.restoreGState()
        }
    }
}
