import SwiftUI
import UIKit

struct ArtifactImageView: UIViewRepresentable {
    let image: UIImage
    /// A tall picture fills the width and scrolls.
    var opensWide = false
    func makeUIView(context: Context) -> ZoomImageScrollView { ZoomImageScrollView(image: image, opensWide: opensWide) }
    func updateUIView(_ view: ZoomImageScrollView, context: Context) {}
}

final class ZoomImageScrollView: UIScrollView, UIScrollViewDelegate {
    private let picture: UIImageView
    private var previousSize = CGSize.zero
    private static let longShape: CGFloat = 1.6
    private let opensWide: Bool
    init(image: UIImage, opensWide: Bool = false) {
        self.opensWide = opensWide
        picture = UIImageView(image: image)
        super.init(frame: .zero)
        backgroundColor = UIColor(white: 0.043, alpha: 1)
        delegate = self
        maximumZoomScale = 5
        minimumZoomScale = 1
        showsVerticalScrollIndicator = false; showsHorizontalScrollIndicator = false
        picture.contentMode = .scaleAspectFit
        picture.isAccessibilityElement = true
        picture.accessibilityLabel = "Artifact image"
        picture.accessibilityTraits = .image
        addSubview(picture)
        let tap = UITapGestureRecognizer(target: self, action: #selector(doubleTap(_:)))
        tap.numberOfTapsRequired = 2
        addGestureRecognizer(tap)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.size != previousSize {
            previousSize = bounds.size
            setZoomScale(1, animated: false)
            var size = bounds.size
            if opensWide, let own = picture.image?.size, own.height > own.width * Self.longShape { size.height = max(size.height, size.width * own.height / own.width) }
            picture.frame = CGRect(origin: .zero, size: size)
            contentSize = size
            contentOffset = .zero
        }
    }
    func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }
    @objc private func doubleTap(_ recognizer: UITapGestureRecognizer) {
        let animated = !UIAccessibility.isReduceMotionEnabled
        if zoomScale > 1 { setZoomScale(1, animated: animated) }
        else {
            let point = recognizer.location(in: picture)
            let size = CGSize(width: bounds.width / 2.5, height: bounds.height / 2.5)
            zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: animated)
        }
    }
}
