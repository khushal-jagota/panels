import SwiftUI

struct FocusWidth: Layout {
    var fraction = PanelsTheme.Focus.width

    /// A live page is made for the width of a screen, so its bubble takes the whole row.
    static func fraction(_ source: String) -> CGFloat { MessagePageLink.isIn(source) ? 1 : PanelsTheme.Focus.width }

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

/// A reply takes the last clock measurement once, even if the lazy stack later materializes the
/// same row again.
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

private struct FocusReveal: Shape {
    var start: CGSize
    var progress: CGFloat
    /// The shadow keeps the rounded corners when the reply is open.
    var rounded = false
    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }
    func path(in rect: CGRect) -> Path {
        // Once open, the background already draws the rounded corners. Keep
        // the padded content inside a rectangular clip instead of a tall mask.
        if progress == 1 && !rounded { return Path(rect) }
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
    var refused = false
    var clock = false
    var fraction = PanelsTheme.Focus.width
    @ViewBuilder var content: () -> Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: PanelsTheme.Focus.radius, style: .circular)
        FocusWidth(fraction: fraction) {
            content()
                .opacity(progress)
                .padding(.horizontal, PanelsTheme.Focus.bubbleInset).padding(.vertical, 9)
                .background(own ? PanelsTheme.Focus.bubbleOwn : PanelsTheme.Focus.bubble, in: shape)
                .overlay {
                    if refused { shape.strokeBorder(PanelsTheme.Focus.failureOutline, lineWidth: 1.5) }
                }
                .clipShape(FocusReveal(start: start, progress: progress))
                // Outside the clip, which would cut the shadow off.
                .background {
                    if !own {
                        FocusReveal(start: start, progress: progress, rounded: true)
                            .fill(PanelsTheme.Focus.bubble).focusBubbleShadow()
                    }
                }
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

extension View {
    /// The edge of an agent bubble in light mode. Dark mode has none.
    func focusBubbleShadow(_ shown: Bool = true) -> some View {
        shadow(color: shown ? PanelsTheme.Focus.shadowNear : .clear, radius: 1.5, y: 1)
            .shadow(color: shown ? PanelsTheme.Focus.shadowFar : .clear, radius: 7, y: 4)
    }
}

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
                    Text(name).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.Item.system).lineLimit(1)
                }
                if let ended = line.ended {
                    Text(ended).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.Item.system).fixedSize()
                }
            }
            .font(ConversationTypography.body).foregroundStyle(PanelsTheme.strong)
            .padding(.vertical, 9).padding(.leading, 12).padding(.trailing, 14)
            .contentShape(Rectangle())
        }
    }
}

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
