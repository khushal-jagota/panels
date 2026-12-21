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
                .padding(.horizontal, 13).padding(.vertical, 9)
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
            if progress == 0 { withAnimation(PanelsSpring.move.animation) { progress = 1 } }
        }
    }
}

/// Only Ticket, Subagent and Background task use the compact item shape.
struct FocusItemBubble: View {
    let line: ConversationItemLine

    var body: some View {
        FocusWidth(fraction: PanelsTheme.Focus.itemWidth) {
            HStack(spacing: 8) {
                ConversationItemIcon(mark: line.mark, size: 16)
                Text(line.label).layoutPriority(1)
                if let name = line.preview {
                    Text(name).font(.caption).foregroundStyle(PanelsTheme.Item.system).lineLimit(1)
                }
            }
            .font(.subheadline).foregroundStyle(PanelsTheme.strong)
            .padding(.vertical, 9).padding(.leading, 12).padding(.trailing, 14)
            .background(PanelsTheme.Focus.bubble, in: RoundedRectangle(cornerRadius: PanelsTheme.Focus.radius, style: .circular))
        }
    }
}

/// The scroll view sets the new bottom position at layout time. Compensate
/// on that same frame, then move the entire stack with a single spring.
/// The rows and their text always have their final layout.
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

struct FocusThreadMotion: ViewModifier {
    let following: Bool
    let first: String?
    @State private var height: CGFloat = 0
    @State private var anchor: String?

    func body(content: Content) -> some View {
        let enabled = following && first != nil && anchor == first
        content
            .modifier(FocusBottomAnchor(height: height, enabled: enabled))
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { next in
                withAnimation(enabled && height > 0 ? PanelsSpring.move.animation : nil) {
                    height = next
                    anchor = first
                }
            }
    }
}
