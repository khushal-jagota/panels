import SwiftUI

/// Limit the proposal before Markdown measures its lines. Short messages
/// keep their natural width, and wide tables get a bounded scroll view.
struct FocusWidth: Layout {
    var fraction = PanelsTheme.Focus.width

    private func limited(_ proposal: ProposedViewSize) -> ProposedViewSize {
        ProposedViewSize(width: proposal.width.map { $0 * fraction }, height: nil)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews[0].sizeThatFits(limited(proposal))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews[0].place(at: bounds.origin, proposal: limited(proposal))
    }
}

/// Keep the last clock measurement in this thread. A reply takes it once,
/// even if the lazy stack later materializes the same row again.
final class FocusClockSize {
    var turn: String?
    var size = CGSize.zero
}

struct FocusHandoff {
    let turn: String
    let clock: FocusClockSize
}

extension EnvironmentValues {
    @Entry var focusHandoff: FocusHandoff? = nil
}

/// Reveal the final layout from the clock's bottom left. Nothing rewraps.
private struct FocusReveal: Shape {
    var start: CGSize
    var progress: CGFloat
    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }
    func path(in rect: CGRect) -> Path {
        // Once open, the background already draws the rounded corners. Keep
        // the padded content inside a rectangular clip instead of a tall mask.
        if progress == 1 { return Path(rect) }
        let width = min(rect.width, start.width + (rect.width - start.width) * progress)
        let height = min(rect.height, start.height + (rect.height - start.height) * progress)
        return RoundedRectangle(cornerRadius: PanelsTheme.Focus.radius, style: .circular)
            .path(in: CGRect(x: rect.minX, y: rect.maxY - height, width: width, height: height))
    }
}

struct FocusBubble<Content: View>: View {
    @Environment(\.focusHandoff) private var handoff
    @State private var start = CGSize.zero
    @State private var progress: CGFloat = 1
    var own = false
    var failed = false
    var clock = false
    @ViewBuilder var content: () -> Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: PanelsTheme.Focus.radius, style: .circular)
        FocusWidth {
            content()
                .opacity(progress)
                .padding(.horizontal, PanelsTheme.Focus.bubbleInset).padding(.vertical, 9)
                .background(own ? PanelsTheme.Focus.bubbleOwn : PanelsTheme.Focus.bubble, in: shape)
                .overlay {
                    if failed { shape.strokeBorder(PanelsTheme.Item.failure, lineWidth: 1.5) }
                }
                .clipShape(FocusReveal(start: start, progress: progress))
                // The stack already accounts for the new height. Keep the
                // reveal against the old bottom edge while the stack moves.
                .modifier(FocusBottomAnchor(height: start.height, enabled: start.height > 0, factor: progress - 1))
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { size in
            guard clock, let handoff else { return }
            handoff.clock.turn = handoff.turn
            handoff.clock.size = size
        }
        .onAppear {
            guard !clock, let handoff, handoff.turn == handoff.clock.turn else { return }
            guard handoff.clock.size != .zero else { return }
            start = handoff.clock.size
            handoff.clock.size = .zero
            progress = 0
        }
        .task(id: start) {
            if progress == 0 { withAnimation(PanelsTiming.move.animation) { progress = 1 } }
        }
    }
}

/// Only Ticket, Subagent and Background task use the compact item shape.
struct FocusItemBubble: View {
    let line: ConversationItemLine
    var turning = true

    var body: some View {
        FocusWidth(fraction: PanelsTheme.Focus.itemWidth) {
            HStack(spacing: 8) {
                if line.status == .running { ConversationItemRing(turning: turning) }
                else { ConversationItemIcon(mark: line.mark, size: 16) }
                Text(line.displayLabel).layoutPriority(1)
                if let name = line.displayPreview {
                    Text(name).font(.caption).foregroundStyle(PanelsTheme.Item.system).lineLimit(1)
                }
                if let ended = line.ended {
                    Text(ended).font(.caption).foregroundStyle(PanelsTheme.Item.system).fixedSize()
                }
            }
            .font(.subheadline).foregroundStyle(PanelsTheme.strong)
            .padding(.vertical, 9).padding(.leading, 12).padding(.trailing, 14)
            .contentShape(Rectangle())
        }
    }
}

/// Keep the reply against the clock’s bottom edge during the reveal.
private struct FocusBottomAnchor: GeometryEffect {
    var height: CGFloat
    let enabled: Bool
    var factor: CGFloat = 1
    var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(height, factor) }
        set { height = newValue.first; factor = newValue.second }
    }

    func effectValue(size: CGSize) -> ProjectionTransform {
        let shift = enabled && height > 0 ? (size.height - height) * factor : 0
        return ProjectionTransform(CGAffineTransform(translationX: 0, y: shift))
    }
}

/// A row reports its own final height, including its gap. The stack's estimated
/// height never participates, even when an estimate changes with a real reply.
struct FocusMeasurements: PreferenceKey {
    static var defaultValue: FocusThreadFrame { .init() }
    static func reduce(value: inout FocusThreadFrame, nextValue: () -> FocusThreadFrame) {
        let next = nextValue()
        value.viewport = next.viewport ?? value.viewport
        value.overflows = value.overflows || next.overflows
        value.measured.merge(next.measured) { _, new in new }
    }
}

/// The layout moves straight to the new bottom. Offset it by the unplayed
/// part of the measured change, including any move still in progress.
private struct FocusShift: GeometryEffect {
    let enabled: Bool
    let target: CGFloat
    var animatableData: CGFloat
    func effectValue(size: CGSize) -> ProjectionTransform {
        ProjectionTransform(CGAffineTransform(translationX: 0, y: enabled ? target - animatableData : 0))
    }
}

struct FocusThreadMotion: ViewModifier {
    let following: Bool
    let ids: [String]
    let tap: FocusThreadFrame.Tap?
    @State private var previous = FocusThreadFrame()
    @State private var distance: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .background {
                if !ids.isEmpty {
                    GeometryReader { proxy in
                        let viewport = proxy.bounds(of: .scrollView)?.height
                        Color.clear.preference(key: FocusMeasurements.self, value: .init(
                            viewport: viewport, overflows: viewport.map { proxy.size.height > $0 } ?? false))
                    }
                }
            }
            .modifier(FocusShift(enabled: following, target: distance, animatableData: distance))
            .transformPreference(FocusMeasurements.self) {
                $0.ids = ids
                $0.tap = tap
            }
            .onPreferenceChange(FocusMeasurements.self) { frame in
                let shift = following ? frame.shift(from: previous) : 0
                previous = frame
                if shift != 0 {
                    withAnimation(PanelsTiming.move.animation) { distance += shift }
                }
            }
            .onDisappear { previous = .init() }
    }
}
