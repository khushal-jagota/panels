import CoreGraphics
import Foundation

/// Paints full-color crew figures from the bundled Felt 2 artwork using the desktop's OKLab
/// lightness transforms (dark ink at 84 px; light paper at exact screen pixels with 2x unsharp
/// mask and bright-edge cap at 0.70). Shared bounded LRU cache across all sidebar cards.
final class CrewPainter: @unchecked Sendable {
    static let shared = CrewPainter()

    struct Key: Hashable, Sendable {
        let character: String
        let colour: String
        let eyes: String
        let dark: Bool
        let pixels: Int
    }

    private struct CutoutKey: Hashable {
        let character: String
        let colour: String
        let eyes: String
        let pixels: Int
    }

    private static let linearTable: [Double] = (0..<256).map { byte in
        let v = Double(byte) / 255.0
        return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
    }

    private static let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
    private static let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue

    private let lock = NSLock()
    private var cutouts: [CutoutKey: CGImage] = [:]
    private var cutoutOrder: [CutoutKey] = []
    private var pictures: [Key: CGImage] = [:]
    private var pictureOrder: [Key] = []
    private var inFlight: [Key: Task<CGImage?, Never>] = [:]
    private let felt: FeltPainter

    private let maxCutouts = CrewConfig.eyes.count
    private let maxPictures = 400

    init(felt: FeltPainter = .shared) {
        self.felt = felt
    }

    static func pixelSize(points: CGFloat, scale: CGFloat, dark: Bool) -> Int {
        dark ? 84 : max(1, Int((points * min(3, max(1, scale))).rounded()))
    }

    func cached(character: String, colour: String, eyes: String, dark: Bool, points: CGFloat, scale: CGFloat) -> CGImage? {
        let key = Key(
            character: character,
            colour: colour,
            eyes: eyes,
            dark: dark,
            pixels: Self.pixelSize(points: points, scale: scale, dark: dark)
        )
        return lock.withLock { pictures[key] }
    }

    func image(character: String, colour: String, eyes: String, dark: Bool, points: CGFloat, scale: CGFloat) throws -> CGImage {
        let pixels = Self.pixelSize(points: points, scale: scale, dark: dark)
        let key = Key(character: character, colour: colour, eyes: eyes, dark: dark, pixels: pixels)
        if let hit = lock.withLock({ touchPicture(key) }) {
            return hit
        }
        let rendered: CGImage = dark
            ? try renderOnDark(character: character, colour: colour, eyes: eyes)
            : try renderOnPaper(character: character, colour: colour, eyes: eyes, pixels: pixels)
        lock.withLock { storePicture(rendered, for: key) }
        return rendered
    }

    /// Loads a figure bitmap off the main thread, sharing one in-flight task per picture key.
    func loadImage(character: String, colour: String, eyes: String, dark: Bool, points: CGFloat, scale: CGFloat) async -> CGImage? {
        let pixels = Self.pixelSize(points: points, scale: scale, dark: dark)
        let key = Key(character: character, colour: colour, eyes: eyes, dark: dark, pixels: pixels)
        if let hit = lock.withLock({ touchPicture(key) }) {
            return hit
        }
        let task: Task<CGImage?, Never> = lock.withLock {
            if let existing = inFlight[key] { return existing }
            let created = Task.detached(priority: .utility) { [self] () -> CGImage? in
                defer { self.lock.withLock { _ = self.inFlight.removeValue(forKey: key) } }
                guard !Task.isCancelled else { return nil }
                return try? self.image(character: character, colour: colour, eyes: eyes, dark: dark, points: points, scale: scale)
            }
            inFlight[key] = created
            return created
        }
        return await task.value
    }

    /// Cancels any unfinished background figure painting when the sidebar closes.
    func cancelPending() {
        let tasks = lock.withLock { () -> [Task<CGImage?, Never>] in
            let current = Array(inFlight.values)
            inFlight.removeAll()
            return current
        }
        for task in tasks { task.cancel() }
    }

    // MARK: Cache helpers (call under lock)

    private func touchPicture(_ key: Key) -> CGImage? {
        guard let image = pictures[key] else { return nil }
        if let idx = pictureOrder.firstIndex(of: key) {
            pictureOrder.remove(at: idx)
            pictureOrder.append(key)
        }
        return image
    }

    private func storePicture(_ image: CGImage, for key: Key) {
        pictures[key] = image
        if let idx = pictureOrder.firstIndex(of: key) {
            pictureOrder.remove(at: idx)
        }
        pictureOrder.append(key)
        while pictureOrder.count > maxPictures {
            pictures.removeValue(forKey: pictureOrder.removeFirst())
        }
    }

    private func cutout(character: String, colour: String, eyes: String, pixels: Int) throws -> CGImage {
        let key = CutoutKey(character: character, colour: colour, eyes: eyes, pixels: pixels)
        if let hit = lock.withLock({ () -> CGImage? in
            guard let img = cutouts[key] else { return nil }
            if let idx = cutoutOrder.firstIndex(of: key) {
                cutoutOrder.remove(at: idx)
                cutoutOrder.append(key)
            }
            return img
        }) {
            return hit
        }
        let avatar = Avatar(character: character, eyes: eyes)
        let look = FeltPainter.Look(avatar, colour: colour, markStep: .lit)
        let rendered = try felt.crewCutout(look, pixels: pixels)
        lock.withLock {
            cutouts[key] = rendered
            if let idx = cutoutOrder.firstIndex(of: key) {
                cutoutOrder.remove(at: idx)
            }
            cutoutOrder.append(key)
            while cutoutOrder.count > maxCutouts {
                cutouts.removeValue(forKey: cutoutOrder.removeFirst())
            }
        }
        return rendered
    }

    // MARK: OKLab transforms

    @inline(__always)
    private static func gammaByte(_ value: Double) -> UInt8 {
        let v = max(0.0, value)
        let s = v <= 0.0031308 ? 12.92 * v : 1.055 * pow(v, 1.0 / 2.4) - 0.055
        return UInt8(max(0, min(255, Int((s * 255.0).rounded()))))
    }

    @inline(__always)
    private static func smooth(_ a: Double, _ b: Double, _ x: Double) -> Double {
        let t = max(0.0, min(1.0, (x - a) / (b - a)))
        return t * t * (3.0 - 2.0 * t)
    }

    @inline(__always)
    private static func rgbToOklab(_ rByte: UInt8, _ gByte: UInt8, _ bByte: UInt8) -> (Double, Double, Double) {
        let r = linearTable[Int(rByte)]
        let g = linearTable[Int(gByte)]
        let b = linearTable[Int(bByte)]
        let l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
        let m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
        let s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
        return (
            0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
        )
    }

    @inline(__always)
    private static func oklabToRgb(_ L: Double, _ a: Double, _ b: Double) -> (UInt8, UInt8, UInt8) {
        let l_ = L + 0.3963377774 * a + 0.2158037573 * b
        let m_ = L - 0.1055613458 * a - 0.0638541728 * b
        let s_ = L - 0.0894841775 * a - 1.2914855480 * b
        let l = l_ * l_ * l_
        let m = m_ * m_ * m_
        let s = s_ * s_ * s_
        return (
            gammaByte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
            gammaByte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
            gammaByte(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)
        )
    }

    /// Reads straight (unpremultiplied) RGBA bytes from `source` drawn at `size x size`.
    private static func readRGBA(_ source: CGImage, size: Int) -> [UInt8] {
        var bytes = [UInt8](repeating: 0, count: size * size * 4)
        bytes.withUnsafeMutableBytes { raw in
            guard let ctx = CGContext(
                data: raw.baseAddress,
                width: size,
                height: size,
                bitsPerComponent: 8,
                bytesPerRow: size * 4,
                space: colorSpace,
                bitmapInfo: bitmapInfo
            ) else { return }
            ctx.interpolationQuality = .high
            ctx.draw(source, in: CGRect(x: 0, y: 0, width: size, height: size))
        }
        // Unpremultiply so OKLab sees exact straight sRGB colors as Canvas 2D getImageData does.
        for i in stride(from: 0, to: bytes.count, by: 4) {
            let a = Int(bytes[i + 3])
            if a > 0 && a < 255 {
                bytes[i] = UInt8(min(255, (Int(bytes[i]) * 255 + a / 2) / a))
                bytes[i + 1] = UInt8(min(255, (Int(bytes[i + 1]) * 255 + a / 2) / a))
                bytes[i + 2] = UInt8(min(255, (Int(bytes[i + 2]) * 255 + a / 2) / a))
            }
        }
        return bytes
    }

    /// Creates a CGImage from straight (unpremultiplied) RGBA bytes.
    private static func makeImage(straightRGBA bytes: [UInt8], size: Int) -> CGImage {
        var premul = bytes
        for i in stride(from: 0, to: premul.count, by: 4) {
            let a = Int(premul[i + 3])
            if a == 0 {
                premul[i] = 0; premul[i + 1] = 0; premul[i + 2] = 0
            } else if a < 255 {
                premul[i] = UInt8((Int(premul[i]) * a + 127) / 255)
                premul[i + 1] = UInt8((Int(premul[i + 1]) * a + 127) / 255)
                premul[i + 2] = UInt8((Int(premul[i + 2]) * a + 127) / 255)
            }
        }
        let data = Data(premul)
        let provider = CGDataProvider(data: data as CFData)!
        return CGImage(
            width: size,
            height: size,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: size * 4,
            space: colorSpace,
            bitmapInfo: CGBitmapInfo(rawValue: bitmapInfo),
            provider: provider,
            decode: nil,
            shouldInterpolate: true,
            intent: .defaultIntent
        )!
    }

    private static func downscale(_ source: CGImage, to size: Int) -> CGImage {
        let ctx = CGContext(
            data: nil,
            width: size,
            height: size,
            bitsPerComponent: 8,
            bytesPerRow: size * 4,
            space: colorSpace,
            bitmapInfo: bitmapInfo
        )!
        ctx.interpolationQuality = .high
        ctx.draw(source, in: CGRect(x: 0, y: 0, width: size, height: size))
        return ctx.makeImage()!
    }

    /// Dark mode: full-color figure at 84 px (desktop's lit OKLab lightness range 0.16...0.95).
    private func renderOnDark(character: String, colour: String, eyes: String) throws -> CGImage {
        let size = 84
        let source = try cutout(character: character, colour: colour, eyes: eyes, pixels: size)
        var d = Self.readRGBA(source, size: size)
        let (low, high) = CrewConfig.darkTone
        for i in stride(from: 0, to: d.count, by: 4) {
            if d[i + 3] == 0 { continue }
            let (L, a, b) = Self.rgbToOklab(d[i], d[i + 1], d[i + 2])
            let mapped = low + min(1.0, L) * (high - low)
            let (r, g, bl) = Self.oklabToRgb(mapped, a, b)
            d[i] = r; d[i + 1] = g; d[i + 2] = bl
        }
        return Self.makeImage(straightRGBA: d, size: size)
    }

    /// Light mode: exact screen pixels with 2x oversampling, 5x5 sharpening, and bright edges capped at 0.70.
    private func renderOnPaper(character: String, colour: String, eyes: String, pixels: Int) throws -> CGImage {
        let source = try cutout(character: character, colour: colour, eyes: eyes, pixels: 336)
        let wide = pixels * 2
        let area = wide * wide
        var d = Self.readRGBA(source, size: wide)
        var tones = [Double](repeating: 0, count: area)
        var asLab = [Double](repeating: 0, count: area)
        var bsLab = [Double](repeating: 0, count: area)
        var solid = [UInt8](repeating: 0, count: area)
        let (low, high) = CrewConfig.lightTone

        for i in 0..<area {
            let alpha = d[i * 4 + 3]
            if alpha == 0 { continue }
            if Double(alpha) / 255.0 >= 0.4 { solid[i] = 1 }
            let (L, a, b) = Self.rgbToOklab(d[i * 4], d[i * 4 + 1], d[i * 4 + 2])
            tones[i] = low + (high - low) * Self.smooth(0.08, 0.92, L)
            asLab[i] = a
            bsLab[i] = b
        }

        // 5x5 solid-neighbor sums, computed separably along rows then columns.
        var rowSums = [Double](repeating: 0, count: area)
        var rowSolids = [UInt8](repeating: 0, count: area)
        for y in 0..<wide {
            let rowStart = y * wide
            for x in 0..<wide {
                let left = max(0, x - 2)
                let right = min(wide - 1, x + 2)
                var sum = 0.0
                var count: UInt8 = 0
                for j in (rowStart + left)...(rowStart + right) {
                    if solid[j] != 0 {
                        sum += tones[j]
                        count += 1
                    }
                }
                rowSums[rowStart + x] = sum
                rowSolids[rowStart + x] = count
            }
        }

        for y in 0..<wide {
            let top = max(0, y - 2)
            let bottom = min(wide - 1, y + 2)
            let rowSpan = bottom - top + 1
            for x in 0..<wide {
                let i = y * wide + x
                let newAlpha = UInt8(max(0, min(255, Int((255.0 * Self.smooth(0.2, 0.8, Double(d[i * 4 + 3]) / 255.0)).rounded()))))
                d[i * 4 + 3] = newAlpha
                if newAlpha == 0 { continue }
                var sum = 0.0
                var near = 0
                for row in top...bottom {
                    let idx = row * wide + x
                    sum += rowSums[idx]
                    near += Int(rowSolids[idx])
                }
                let colSpan = min(wide - 1, x + 2) - max(0, x - 2) + 1
                let open = rowSpan * colSpan - near
                var tone = tones[i] + (near > 0 ? tones[i] - sum / Double(near) : 0.0) * 0.6
                if open > 3 { tone = min(tone, 0.70) }
                tone = max(0.24, min(0.96, tone))
                let (r, g, b) = Self.oklabToRgb(tone, asLab[i], bsLab[i])
                d[i * 4] = r; d[i * 4 + 1] = g; d[i * 4 + 2] = b
            }
        }

        let large = Self.makeImage(straightRGBA: d, size: wide)
        return Self.downscale(large, to: pixels)
    }
}
