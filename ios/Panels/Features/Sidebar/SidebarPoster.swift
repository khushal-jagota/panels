import SwiftUI

struct SidebarCardSlot: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let card = store.sidebarCards.visible
        VStack(spacing: 0) {
            if let card {
                ZStack(alignment: .topTrailing) {
                    content(card)
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("sidebar-poster")
                    if card.isStep {
                        Button { store.sidebarCards.dismiss() } label: {
                            Image(systemName: "xmark").font(.system(size: 12, weight: .semibold))
                                .frame(width: 26, height: 26)
                                .background(.black.opacity(0.3), in: Circle())
                                .foregroundStyle(.white)
                                .frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Dismiss " + card.title)
                    }
                }
                if !card.isStep, card.action != nil, let error = store.updateActions.error {
                    Text(error).font(.footnote).foregroundStyle(PanelsTheme.error)
                }
            }
        }
        .padding(.bottom, card == nil ? 0 : PanelsTheme.Web.Rail.gap)
        .clipped()
        .animation(reduceMotion ? nil : (card == nil ? PanelsTiming.state : PanelsTiming.move).animation, value: card)
    }

    @ViewBuilder private func content(_ card: SidebarCard) -> some View {
        if card.phase == .rest, case .perform(let step) = card.action {
            Button { step.run() } label: { SidebarPoster(card: card) }
        } else if card.phase == .rest, let status = store.updateStatus, card.action == .install {
            HomeInstallButton(store: store, status: status, identifier: "sidebar-poster") { SidebarPoster(card: card) }
        } else if card.phase == .rest, let status = store.updateStatus,
                  card.action == .retryServer || card.action == .retryMachines {
            Button {
                store.runUpdate(card.action == .retryServer ? .retryServer : .retryMachines, status: status)
            } label: { SidebarPoster(card: card) }
            .disabled(!store.updateConnected || store.updateActions.busy(status))
        } else {
            SidebarPoster(card: card)
        }
    }
}

struct SidebarPoster: View {
    private typealias Poster = PanelsTheme.Web.Poster
    let card: SidebarCard
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .headline) private var titleSize: CGFloat = 19
    @ScaledMetric(relativeTo: .footnote) private var lineSize: CGFloat = 13
    @State private var entered = false
    private var large: Bool { card.size == .large }
    private var slim: Bool { card.size == .slim }
    private var done: Bool { card.phase == .done }

    var body: some View {
        Group {
            if slim {
                HStack(spacing: 12) {
                    if card.picture != nil {
                        picture.frame(width: 62, height: 62).clipShape(.rect(cornerRadius: 10))
                            .opacity(done ? 0.45 : 1)
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        copy
                        pill.foregroundStyle(PanelsTheme.Web.secondary)
                    }
                }
                .padding(.leading, 8).padding(.trailing, card.isStep ? 36 : 8)
                .frame(maxWidth: .infinity, minHeight: 80, alignment: .leading)
                .background(PanelsTheme.Web.rail)
                .foregroundStyle(PanelsTheme.strong)
            } else {
                VStack(alignment: .leading, spacing: 10) {
                    copy
                    Spacer(minLength: 0)
                    pill
                }
                .frame(width: large ? 180 : 146, alignment: .leading)
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .frame(height: large ? 196 : 164)
                .background { artwork }
                .background(Poster.background(card))
                .foregroundStyle(.white)
                .overlay(alignment: .bottom) {
                    if card.kind == .version, case .running = card.phase {
                        GeometryReader { proxy in
                            Rectangle().fill(Poster.track).frame(width: proxy.size.width * 0.4)
                                .offset(x: proxy.size.width * (reduceMotion ? 0.3 : entered ? 0.6 : 0))
                                .animation(reduceMotion ? nil : .easeInOut(duration: 1).repeatForever(), value: entered)
                        }
                        .frame(height: 3).background(.white.opacity(0.18))
                    }
                }
            }
        }
        .clipShape(.rect(cornerRadius: Poster.radius))
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .onAppear { entered = true }
    }

    private var copy: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(card.title.replacingOccurrences(of: "Regular Staff", with: "Regular\u{00a0}Staff"))
                .font(.system(size: titleSize * (slim ? 15 : large ? 21 : 19) / 19, weight: .semibold))
                .lineLimit(large ? 4 : 2).minimumScaleFactor(0.75)
            if !slim, let line = card.line {
                Text(line).font(.system(size: lineSize)).lineLimit(3).minimumScaleFactor(0.8).opacity(0.62)
            }
        }
    }

    @ViewBuilder private var pill: some View {
        Group {
            switch card.phase {
            case .done: Label("Done", systemImage: "checkmark")
            case .running(let words):
                HStack(spacing: 6) {
                    if reduceMotion { Image(systemName: "hourglass") }
                    else { ProgressView().controlSize(.small).tint(slim ? PanelsTheme.Web.secondary : .white) }
                    Text(words)
                }
            case .rest:
                if let text = card.pill {
                    HStack(spacing: 6) {
                        Text(text)
                        Image(systemName: card.kind == .problem ? "arrow.clockwise" : "arrow.right")
                    }
                    .padding(.horizontal, slim ? 0 : 14)
                    .frame(minHeight: slim ? 0 : 30)
                    .background(slim ? Color.clear : card.kind == .problem ? Poster.problem : .white.opacity(0.12), in: Capsule())
                }
            }
        }
        .font(.system(size: lineSize + (slim ? -0.5 : 0.5), weight: .semibold))
        .lineLimit(2).minimumScaleFactor(0.75)
    }

    @ViewBuilder private var picture: some View {
        if let name = card.picture,
           let path = Bundle.main.path(forResource: name, ofType: "webp", inDirectory: "poster"),
           let image = UIImage(contentsOfFile: path) {
            Image(uiImage: image).resizable().scaledToFill().accessibilityHidden(true)
        }
    }

    @ViewBuilder private var artwork: some View {
        if done {
            Image(systemName: "checkmark").resizable().scaledToFit().foregroundStyle(Poster.check)
                .frame(width: 92, height: 92).padding(.trailing, 18).padding(.bottom, 16)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                .accessibilityHidden(true)
        } else {
            GeometryReader { proxy in
                picture
                    .frame(width: proxy.size.width - 34 + (large ? 44 : 0), height: proxy.size.height)
                    .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.45)],
                                         startPoint: .leading, endPoint: .trailing))
                    .offset(x: 34 + (entered || reduceMotion ? 0 : 24))
                    .animation(reduceMotion ? nil : PanelsTiming.move.animation, value: entered)
            }
        }
    }
}
