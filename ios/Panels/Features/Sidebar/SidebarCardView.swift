import SwiftUI

struct SidebarCardSlot: View {
    let openConnections: (ConnectionAccount?) -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let card = store.sidebarCards.visible
        VStack(spacing: 0) {
            if let card {
                ZStack(alignment: .topTrailing) {
                    content(card)
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("sidebar-card")
                    if card.canClose, card.phase != .done {
                        dismiss(card)
                    }
                }
                // The largest size at which every word still fits whole on the wall. Past it, the
                // card would also take the list's room on the smallest iPhone.
                .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                if !card.canClose, card.action != nil, let error = store.updateActions.error {
                    Text(error).font(.footnote).foregroundStyle(RegularStaffTheme.error)
                }
            }
        }
        .padding(.bottom, card == nil ? 0 : RegularStaffTheme.Web.Rail.gap)
        .clipped()
        .animation(reduceMotion ? nil : (card == nil ? RegularStaffTiming.state : RegularStaffTiming.move).animation, value: card)
    }

    private func dismiss(_ card: SidebarCard) -> some View {
        let slim = card.size == .slim
        return Button { store.sidebarCards.dismiss() } label: {
            Image(systemName: "xmark").font(.system(size: 12, weight: .semibold))
                .frame(width: 26, height: 26)
                .background(slim ? RegularStaffTheme.lift.opacity(0.09) : RegularStaffTheme.Web.SidebarCards.lightInk.opacity(0.85), in: Circle())
                .foregroundStyle(slim ? RegularStaffTheme.Web.secondary : RegularStaffTheme.Web.SidebarCards.dayInk)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Dismiss " + card.title)
    }

    @ViewBuilder private func content(_ card: SidebarCard) -> some View {
        if card.phase == .rest, case .perform(let step) = card.action {
            Button { step.run() } label: { SidebarCardView(card: card) }
        } else if card.action == .setUpMemory {
            Button { Haptics.play(.press); store.memory.setupIsOpen = true } label: { SidebarCardView(card: card) }
        } else if case .connections(let account) = card.action {
            Button { openConnections(account) } label: { SidebarCardView(card: card) }
        } else if card.phase == .rest, let status = store.updateStatus, card.action == .install {
            HomeInstallButton(store: store, status: status, identifier: "sidebar-card") { SidebarCardView(card: card) }
        } else if card.phase == .rest, let status = store.updateStatus,
                  card.action == .retryServer || card.action == .retryMachines {
            Button {
                store.runUpdate(card.action == .retryServer ? .retryServer : .retryMachines, status: status)
            } label: { SidebarCardView(card: card) }
            .disabled(!store.updateConnected || store.updateActions.busy(status))
        } else {
            SidebarCardView(card: card)
        }
    }
}

/// One card: a felt scene with its words on the empty wall, or a slim card with a tile.
struct SidebarCardView: View {
    private typealias Look = RegularStaffTheme.Web.SidebarCards
    let card: SidebarCard
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .headline) private var titleSize: CGFloat = 19
    @ScaledMetric(relativeTo: .footnote) private var lineSize: CGFloat = 13
    @State private var entered = false
    private var large: Bool { card.size == .large }
    private var slim: Bool { card.size == .slim }
    private var done: Bool { card.phase == .done }
    /// Larger text makes the card taller, so most words sit above the scene and can run wider.
    private var words: CGFloat { typeSize.isAccessibilitySize ? 176 : Look.words }
    private var night: Bool { card.kind == .problem }
    private var ink: Color { slim ? RegularStaffTheme.strong : night ? Look.lightInk : Look.dayInk }

    var body: some View {
        Group {
            if slim { slimCard } else { sceneCard }
        }
        .clipShape(.rect(cornerRadius: Look.radius))
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .onAppear { entered = true }
    }

    private var slimCard: some View {
        HStack(spacing: 12) {
            if let image {
                Image(uiImage: image).resizable().scaledToFill().accessibilityHidden(true)
                    .frame(width: 62, height: 62).clipShape(.rect(cornerRadius: 10))
                    .opacity(done ? 0.4 : 1)
            }
            VStack(alignment: .leading, spacing: 4) {
                title
                if done { line } else { action }
            }
        }
        .padding(.vertical, 8).padding(.leading, card.picture == nil ? 14 : 8)
        .padding(.trailing, card.isStep ? 36 : 8)
        .frame(maxWidth: .infinity, minHeight: 80, alignment: .leading)
        .background(RegularStaffTheme.Web.rail)
        .foregroundStyle(ink)
    }

    private var sceneCard: some View {
        let height: CGFloat = large ? 196 : 164
        return SidebarCardWords(minHeight: height - 28) {
            VStack(alignment: .leading, spacing: 5) {
                title
                line
            }
            .frame(width: words, alignment: .leading)
            action
        }
        .padding(.vertical, 14).padding(.leading, 16).padding(.trailing, 14)
        .background {
            if let image {
                SidebarCardScene(image: image, cardHeight: height, shift: card.picture == "update" ? 44 : 0)
                    .id(card.picture).transition(.opacity)
            }
        }
        .background(night ? Look.nightWall : Look.dayWall)
        .foregroundStyle(ink)
        .overlay(alignment: .bottom) {
            if card.kind == .version, case .running = card.phase { track }
        }
    }

    private var image: UIImage? { card.pictureFile.flatMap(UIImage.init(contentsOfFile:)) }

    private var title: some View {
        let size = titleSize * (slim ? 15 : large ? 21 : 19) / 19
        // The name stays on one line until the text is too large for it.
        let name = typeSize.isAccessibilitySize ? card.title
            : card.title.replacingOccurrences(of: "Regular Staff", with: "Regular\u{00a0}Staff")
        return Text(name)
            .font(.system(size: size, weight: .semibold).leading(.tight))
            .tracking(size * (slim ? -0.015 : -0.035))
            .lineLimit(typeSize.isAccessibilitySize ? 5 : large ? 4 : 2).minimumScaleFactor(0.75)
    }

    @ViewBuilder private var line: some View {
        if let line = card.line {
            Text(line).font(.system(size: lineSize - (slim ? 1 : 0)))
                .lineLimit(typeSize.isAccessibilitySize ? 5 : 3).minimumScaleFactor(0.8)
                .foregroundStyle(slim ? RegularStaffTheme.Web.secondary : night ? Look.nightSoftInk : Look.daySoftInk)
        }
    }

    private var action: some View {
        Group {
            switch card.phase {
            case .done:
                HStack(spacing: 6) {
                    Image(systemName: "checkmark").foregroundStyle(Look.tick).accessibilityHidden(true)
                    Text("Done")
                }
            case .running(let progress):
                HStack(spacing: 6) {
                    if reduceMotion { Image(systemName: "hourglass") }
                    else { ProgressView().controlSize(.small).tint(slim ? RegularStaffTheme.Web.secondary : ink) }
                    Text(progress).lineLimit(2)
                }
                .frame(maxWidth: slim ? nil : words, alignment: .leading)
            case .rest:
                if let text = card.pill {
                    HStack(spacing: 6) {
                        Text(text).lineLimit(1)
                        Image(systemName: card.kind == .problem && card.stops.isEmpty ? "arrow.triangle.2.circlepath" : "arrow.right")
                            .accessibilityHidden(true)
                    }
                    .padding(.horizontal, slim ? 0 : 13).padding(.vertical, slim ? 0 : 6)
                    .frame(minHeight: slim ? 0 : 28)
                    .background(slim ? Color.clear : card.kind == .problem ? Look.problem : Look.dayInk, in: Capsule())
                    .foregroundStyle(slim ? RegularStaffTheme.Web.secondary : card.kind == .problem ? Look.problemInk : Look.lightInk)
                }
            }
        }
        .font(.system(size: lineSize - (slim ? 0.5 : 0), weight: slim ? .semibold : .medium))
        .foregroundStyle(slim ? RegularStaffTheme.Web.secondary : ink)
        .minimumScaleFactor(0.75)
    }

    private var track: some View {
        GeometryReader { proxy in
            Rectangle().fill(ink).frame(width: proxy.size.width * 0.4)
                .offset(x: proxy.size.width * (reduceMotion ? 0.3 : entered ? 0.6 : 0))
                .animation(reduceMotion ? nil : .easeInOut(duration: 1).repeatForever(), value: entered)
        }
        .frame(height: 3).background(.white.opacity(0.18))
    }
}

/// The words at the top and the action at the bottom. The card keeps its own height until larger
/// text needs more, whatever height the sidebar offers.
private struct SidebarCardWords: Layout {
    let minHeight: CGFloat
    private let gap: CGFloat = 10

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.replacingUnspecifiedDimensions().width
        let heights = subviews.map { $0.sizeThatFits(ProposedViewSize(width: width, height: nil)).height }
        let content = heights.reduce(0, +) + gap * CGFloat(max(0, heights.count - 1))
        return CGSize(width: width, height: max(minHeight, content))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let offer = ProposedViewSize(width: bounds.width, height: nil)
        subviews.first?.place(at: bounds.origin, anchor: .topLeading, proposal: offer)
        if subviews.count > 1 {
            subviews[subviews.count - 1].place(at: CGPoint(x: bounds.minX, y: bounds.maxY), anchor: .bottomLeading, proposal: offer)
        }
    }
}

/// The felt scene at the card's right. It keeps its size when larger text makes the card taller or
/// a larger iPhone makes it wider. There, and where the scene moves right, its edge fades into the wall.
private struct SidebarCardScene: View {
    let image: UIImage
    let cardHeight: CGFloat
    let shift: CGFloat

    var body: some View {
        GeometryReader { proxy in
            let width = min(proxy.size.width, RegularStaffTheme.Web.SidebarCards.sceneWidth)
            let height = max(width * 2 / 3, cardHeight)
            let left: Color = shift > 0 || proxy.size.width > width ? .clear : .black
            let top: Color = proxy.size.height > height ? .clear : .black
            Image(uiImage: image).resizable().scaledToFill()
                .frame(width: width, height: height, alignment: .trailing)
                .mask(LinearGradient(stops: [.init(color: left, location: 0), .init(color: .black, location: 0.35)],
                                     startPoint: .leading, endPoint: .trailing))
                .mask(LinearGradient(stops: [.init(color: top, location: 0), .init(color: .black, location: 0.25)],
                                     startPoint: .top, endPoint: .bottom))
                .frame(width: proxy.size.width, height: proxy.size.height, alignment: .bottomTrailing)
                // The scene hangs a fifth of its spare height below the card, as on the web.
                .offset(x: shift, y: max(0, (height - proxy.size.height) * 0.2))
        }
        .accessibilityHidden(true)
    }
}
