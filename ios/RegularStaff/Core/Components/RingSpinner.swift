import SwiftUI

struct RingSpinner: View {
    enum Size {
        case ticket, item, focus, compact, small, regular
        var diameter: CGFloat {
            switch self {
            case .ticket: 10
            case .item: RegularStaffTheme.Item.ring
            case .focus: 13
            case .compact: RegularStaffTheme.Spinner.compact
            case .small: RegularStaffTheme.Spinner.small
            case .regular: RegularStaffTheme.Spinner.regular
            }
        }
    }

    private let label: String?
    let size: Size
    let color: Color
    let still: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(_ label: String? = nil, size: Size = .regular, color: Color = RegularStaffTheme.accent, still: Bool = false) {
        self.label = label
        self.size = size
        self.color = color
        self.still = still
    }

    var body: some View {
        VStack(spacing: RegularStaffTheme.Space.sm) {
            RingSpinnerRepresentable(ticket: size == .ticket, focus: size == .focus, color: color, reduceMotion: reduceMotion || still)
                .frame(width: size.diameter, height: size.diameter)
            if let label { Text(label).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted) }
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
            shape.lineWidth = ticket ? 1.5 : RegularStaffTheme.Spinner.stroke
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
            track.strokeColor = UIColor(RegularStaffTheme.Focus.spinnerTrack).resolvedColor(with: traitCollection).cgColor
        } else {
            track.strokeColor = ticket ? UIColor(RegularStaffTheme.Web.border).resolvedColor(with: traitCollection).cgColor
                : color.withAlphaComponent(RegularStaffTheme.Spinner.trackOpacity).cgColor
        }
        arc.strokeColor = color.cgColor
    }

    private func updateAnimation() {
        if reduceMotion || window == nil {
            layer.removeAnimation(forKey: "regular-staff-ring-spin")
        } else if layer.animation(forKey: "regular-staff-ring-spin") == nil {
            let spin = CABasicAnimation(keyPath: "transform.rotation.z")
            spin.fromValue = 0
            spin.toValue = Double.pi * 2
            spin.duration = RegularStaffTheme.Motion.loopSpin
            spin.repeatCount = .infinity
            spin.timingFunction = CAMediaTimingFunction(name: .linear)
            spin.timeOffset = CACurrentMediaTime().truncatingRemainder(dividingBy: spin.duration)
            layer.add(spin, forKey: "regular-staff-ring-spin")
        }
    }
}
