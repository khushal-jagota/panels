import SwiftUI

struct RingSpinner: View {
    enum Size {
        case ticket, item, focus, compact, small, regular
        var diameter: CGFloat {
            switch self {
            case .ticket: 10
            case .item: PanelsTheme.Item.ring
            case .focus: 13
            case .compact: PanelsTheme.Spinner.compact
            case .small: PanelsTheme.Spinner.small
            case .regular: PanelsTheme.Spinner.regular
            }
        }
    }

    private let label: String?
    let size: Size
    let color: Color
    let still: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(_ label: String? = nil, size: Size = .regular, color: Color = PanelsTheme.accent, still: Bool = false) {
        self.label = label
        self.size = size
        self.color = color
        self.still = still
    }

    var body: some View {
        VStack(spacing: PanelsTheme.Space.sm) {
            RingSpinnerRepresentable(ticket: size == .ticket, focus: size == .focus, color: color, reduceMotion: reduceMotion || still)
                .frame(width: size.diameter, height: size.diameter)
            if let label { Text(label).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label ?? "Loading")
    }
}

private struct RingSpinnerRepresentable: UIViewRepresentable {
    let ticket: Bool
    let focus: Bool
    let color: Color
    let reduceMotion: Bool

    func makeUIView(context: Context) -> RingSpinnerUIView { RingSpinnerUIView(ticket: ticket, focus: focus) }
    func updateUIView(_ view: RingSpinnerUIView, context: Context) {
        view.tintColor = UIColor(color)
        view.reduceMotion = reduceMotion
    }
}

final class RingSpinnerUIView: UIView {
    private let track = CAShapeLayer()
    private let arc = CAShapeLayer()
    var reduceMotion = false { didSet { updateAnimation() } }

    private let ticket: Bool
    private let focus: Bool
    init(ticket: Bool = false, focus: Bool = false, frame: CGRect = .zero) {
        self.ticket = ticket
        self.focus = focus
        super.init(frame: frame)
        isUserInteractionEnabled = false
        for shape in [track, arc] {
            shape.fillColor = UIColor.clear.cgColor
            shape.lineWidth = ticket ? 1.5 : PanelsTheme.Spinner.stroke
            layer.addSublayer(shape)
        }
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: RingSpinnerUIView, _) in
            view.updateColors()
        }
        updateColors()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func layoutSubviews() {
        super.layoutSubviews()
        let center = CGPoint(x: bounds.midX, y: bounds.midY)
        let radius = max(0, (min(bounds.width, bounds.height) - arc.lineWidth) / 2)
        track.path = UIBezierPath(arcCenter: center, radius: radius, startAngle: 0, endAngle: .pi * 2, clockwise: true).cgPath
        arc.path = UIBezierPath(arcCenter: center, radius: radius, startAngle: -.pi * 0.75, endAngle: ticket ? .pi * 0.25 : -.pi * 0.25, clockwise: true).cgPath
    }

    override func tintColorDidChange() { super.tintColorDidChange(); updateColors() }
    override func didMoveToWindow() { super.didMoveToWindow(); updateAnimation() }

    private func updateColors() {
        let color = tintColor.resolvedColor(with: traitCollection)
        if focus {
            track.strokeColor = UIColor(PanelsTheme.Focus.spinnerTrack).resolvedColor(with: traitCollection).cgColor
        } else {
            track.strokeColor = ticket ? UIColor(PanelsTheme.Web.border).resolvedColor(with: traitCollection).cgColor
                : color.withAlphaComponent(PanelsTheme.Spinner.trackOpacity).cgColor
        }
        arc.strokeColor = color.cgColor
    }

    private func updateAnimation() {
        if reduceMotion || window == nil {
            layer.removeAnimation(forKey: "panels-ring-spin")
        } else if layer.animation(forKey: "panels-ring-spin") == nil {
            let spin = CABasicAnimation(keyPath: "transform.rotation.z")
            spin.fromValue = 0
            spin.toValue = Double.pi * 2
            spin.duration = PanelsTheme.Motion.loopSpin
            spin.repeatCount = .infinity
            spin.timingFunction = CAMediaTimingFunction(name: .linear)
            spin.timeOffset = CACurrentMediaTime().truncatingRemainder(dividingBy: spin.duration)
            layer.add(spin, forKey: "panels-ring-spin")
        }
    }
}
