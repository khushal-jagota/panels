import SwiftUI
import UIKit

/// A separate scene window covers sheets as well as the navigation stack, without
/// dismissing either. The app's stream and durable outbox remain mounted beneath it.
@MainActor struct ServerConnectionCoverPresenter: UIViewRepresentable {
    let store: AppStore
    let savedWork: ReviewSavedWork
    let updateRequired: Bool
    let update: PanelsUpdateCover?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var shown: Bool { updateRequired || update != nil || store.homeCompatibility.requiresUpdate || store.serverConnection.isCovered }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WindowAnchor {
        let anchor = WindowAnchor()
        anchor.isUserInteractionEnabled = false
        anchor.onWindowChange = { [weak coordinator = context.coordinator] window in
            coordinator?.attach(to: window)
        }
        return anchor
    }

    func updateUIView(_ view: WindowAnchor, context: Context) {
        context.coordinator.update(store: store, savedWork: savedWork, updateRequired: updateRequired, update: update,
                                   reduceMotion: reduceMotion, shown: shown)
        context.coordinator.attach(to: view.window)
    }

    static func dismantleUIView(_ view: WindowAnchor, coordinator: Coordinator) {
        view.onWindowChange = nil
        coordinator.hide()
    }

    final class WindowAnchor: UIView {
        var onWindowChange: ((UIWindow?) -> Void)?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            onWindowChange?(window)
        }
    }

    @MainActor final class Coordinator {
        private weak var anchorWindow: UIWindow?
        private weak var previousKeyWindow: UIWindow?
        private var coverWindow: UIWindow?
        private var hosting: UIHostingController<ServerConnectionCoverRoot>?
        private var hiddenWindows: [(window: UIWindow, wasHidden: Bool)] = []
        private var store: AppStore?
        private var savedWork: ReviewSavedWork?
        private var updateRequired = false
        private var update: PanelsUpdateCover?
        private var reduceMotion = false
        private var shown = false
        private var fade: UIViewPropertyAnimator?

        func update(store: AppStore, savedWork: ReviewSavedWork, updateRequired: Bool, update: PanelsUpdateCover?, reduceMotion: Bool, shown: Bool) {
            let fadeOut = self.update != nil && !updateRequired && !reduceMotion
            self.store = store
            self.savedWork = savedWork
            self.updateRequired = updateRequired
            self.update = update
            self.reduceMotion = reduceMotion
            self.shown = shown
            if shown { presentIfNeeded() }
            else if fadeOut, let window = coverWindow { animate(window, to: 0) }
            else if fade == nil || reduceMotion || updateRequired { hide() }
        }

        func attach(to window: UIWindow?) {
            guard let window else { return }
            if anchorWindow !== window {
                hide()
                anchorWindow = window
            }
            if shown { presentIfNeeded() }
        }

        private func presentIfNeeded() {
            guard shown, let store, let savedWork, let scene = anchorWindow?.windowScene else {
                hide()
                return
            }
            let root = ServerConnectionCoverRoot(store: store, savedWork: savedWork, updateRequired: updateRequired, update: update)
            if let hosting {
                if let fade, let window = coverWindow {
                    if reduceMotion || updateRequired {
                        fade.stopAnimation(true)
                        self.fade = nil
                        window.alpha = 1
                    } else {
                        animate(window, to: 1)
                    }
                }
                hosting.rootView = root
                return
            }
            previousKeyWindow = scene.windows.first(where: \.isKeyWindow)
            // End editing before another window becomes key. Draft owners keep the text.
            anchorWindow?.endEditing(true)
            // A connect question above the cover stays reachable with VoiceOver.
            hiddenWindows = scene.windows.filter { $0.windowLevel < ConnectionWindowLevel.cover }.map { ($0, $0.accessibilityElementsHidden) }
            for (window, _) in hiddenWindows { window.accessibilityElementsHidden = true }
            let hosting = UIHostingController(rootView: root)
            hosting.view.accessibilityViewIsModal = true
            let window = UIWindow(windowScene: scene)
            window.windowLevel = ConnectionWindowLevel.cover
            window.rootViewController = hosting
            window.accessibilityViewIsModal = true
            self.hosting = hosting
            coverWindow = window
            let fadeIn = update != nil && !updateRequired && !reduceMotion
            if fadeIn { window.alpha = 0 }
            window.makeKeyAndVisible()
            if fadeIn { animate(window, to: 1) }
            UIAccessibility.post(notification: .screenChanged, argument: nil)
        }

        private func animate(_ window: UIWindow, to alpha: CGFloat) {
            if let fade {
                guard window.alpha != alpha else { return }
                fade.stopAnimation(false)
                fade.finishAnimation(at: .current)
            }
            let animator = PanelsTiming.colour.animator()
            fade = animator
            animator.addAnimations { window.alpha = alpha }
            animator.addCompletion { [weak self] position in
                guard position == .end, let self, self.coverWindow === window else { return }
                self.fade = nil
                if !self.shown { self.hide() }
            }
            animator.startAnimation()
        }

        func hide() {
            guard let window = coverWindow else { return }
            fade?.stopAnimation(true)
            fade = nil
            window.isHidden = true
            window.rootViewController = nil
            coverWindow = nil
            hosting = nil
            for (window, wasHidden) in hiddenWindows { window.accessibilityElementsHidden = wasHidden }
            hiddenWindows = []
            previousKeyWindow?.makeKey()
            previousKeyWindow = nil
            UIAccessibility.post(notification: .screenChanged, argument: nil)
        }
    }
}

private struct ServerConnectionCoverRoot: View {
    @AppStorage(PanelsAppearance.key) private var appearance = PanelsAppearance.system
    let store: AppStore
    let savedWork: ReviewSavedWork
    let updateRequired: Bool
    let update: PanelsUpdateCover?

    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                Group {
                    if updateRequired {
                        ContentUnavailableView {
                            Label {
                                MoreUnavailableText(text: NativeBuildGate.message)
                            } icon: { Image(systemName: "arrow.down.app") }
                        } description: {
                            MoreUnavailableText(text: "Your drafts and pending messages stay on this device.", secondary: true)
                        } actions: {
                            Link("Open TestFlight", destination: URL(string: "itms-beta://")!)
                                .buttonStyle(.borderedProminent).foregroundStyle(PanelsTheme.ink)
                        }
                        .accessibilityIdentifier("ios-update-required")
                    } else if let update {
                        NativeUpdateCover(store: store, update: update)
                    } else if store.homeCompatibility.requiresUpdate {
                        HomeCompatibilityCover(store: store)
                    } else {
                        TailscaleOffView(saved: savedWork.waiting.saved(.tailscale), continueOffline: store.serverConnection.continueOffline)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: geometry.size.height)
            }
            .background(PanelsTheme.surface.ignoresSafeArea())
        }
        .foregroundStyle(PanelsTheme.text)
        .tint(PanelsTheme.accent)
        .preferredColorScheme(appearance.scheme)
    }
}

private struct HomeCompatibilityCover: View {
    let store: AppStore
    @State private var editingAddress = false

    var body: some View {
        ContentUnavailableView {
            Label(HomeCompatibility.message, systemImage: "arrow.down.circle")
        } description: {
            MoreUnavailableText(text: "This iPhone app needs a newer server. Your drafts and pending messages stay on this device.", secondary: true)
        } actions: {
            VStack(spacing: 12) {
                if let status = store.updateStatus, status.isOffered, store.updateConnected {
                    if status.phoneIsBehind(Int(NativeBuildGate.build)) {
                        Link(status.copy.phone.testflight, destination: URL(string: "itms-beta://")!)
                            .buttonStyle(.borderedProminent).foregroundStyle(PanelsTheme.ink)
                    }
                    HomeInstallButton(store: store, status: status)
                        .buttonStyle(.borderedProminent).foregroundStyle(PanelsTheme.ink)
                } else {
                    Button("Check for an update") { Task { await store.pull() } }
                        .buttonStyle(.borderedProminent).foregroundStyle(PanelsTheme.ink)
                }
                if let error = store.updateActions.error ?? store.updateResource.error {
                    MoreUnavailableText(text: error, secondary: true)
                }
                Button("Change server address") { editingAddress = true }
                    .buttonStyle(.bordered)
            }
        }
        .accessibilityIdentifier("home-update-required")
        .sheet(isPresented: $editingAddress) {
            ServerAddressSheet(initialAddress: store.baseURL.absoluteString, save: store.changeTypedHome)
        }
    }
}

/// The one connection reason that covers the app: without Tailscale, nothing reaches the
/// home. The cover leaves by itself when the home answers again.
private struct TailscaleOffView: View {
    /// The decisions that wait for Tailscale, in words.
    let saved: String?
    let continueOffline: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label {
                MoreUnavailableText(text: "Tailscale is off")
            } icon: { Image(systemName: "network.slash") }
        } description: {
            MoreUnavailableText(text: "This iPhone reaches your Regular Staff through Tailscale. Turn it on to carry on.", secondary: true)
            if let saved {
                Text(saved).fontWeight(.medium).foregroundStyle(PanelsTheme.text).padding(.top, 12)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("tailscale-off.saved")
            }
        } actions: {
            VStack(spacing: 12) {
                Button(action: TailscaleApp.open) {
                    Text("Open Tailscale").frame(minHeight: 32)
                }
                .buttonStyle(.borderedProminent).foregroundStyle(PanelsTheme.ink)
                .accessibilityIdentifier("tailscale-off.open")
                Button("Continue offline", action: continueOffline)
                    .buttonStyle(.plain)
                    .foregroundStyle(PanelsTheme.muted)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("tailscale-off.offline")
            }
        }
    }
}

/// Each page carries the banner below its own navigation bar, so the bar's buttons stay usable.
/// Sheets carry it too, below their own bar. A screen shown before the app has a server has
/// no store, and no banner.
struct ServerConnectionBannerInset: ViewModifier {
    @Environment(AppStore.self) private var store: AppStore?
    @Environment(ReviewSavedWork.self) private var savedWork: ReviewSavedWork?
    func body(content: Content) -> some View {
        content.safeAreaInset(edge: .top, spacing: 0) {
            if let store { ServerConnectionBanner(connection: store.serverConnection, server: store.baseURL, waiting: savedWork?.waiting) }
        }
    }
}

/// Opens Tailscale when iOS reports a handler for its undocumented scheme, otherwise its
/// App Store page, which offers Open when the app is installed.
@MainActor enum TailscaleApp {
    static func open() {
        let app = URL(string: "tailscale://")!
        let store = URL(string: "https://apps.apple.com/app/tailscale/id1470499037")!
        UIApplication.shared.open(UIApplication.shared.canOpenURL(app) ? app : store)
    }
}

/// No network, Tailscale put aside, or a home that does not answer leaves the app usable:
/// a banner says why on every page. Saved work stays readable and the outbox sends when it can.
struct ServerConnectionBanner: View {
    let connection: ServerConnection
    let server: URL
    let waiting: WaitingDecisions?
    /// Set when only decisions wait. Otherwise the banner keeps its own words.
    private var decisions: String? {
        guard let waiting, !waiting.messagesWait else { return nil }
        return ConnectionWait(connection.banner).flatMap(waiting.goes)
    }

    /// The Tailscale machine name, the first part of its address, as the prototype names it.
    /// A numeric address stays whole.
    static func serverName(_ server: URL) -> String {
        guard let host = server.host, !host.isEmpty else { return "the server" }
        guard let first = host.split(separator: ".").first, first.contains(where: \.isLetter) else { return host }
        return String(first)
    }
    private var serverName: String { Self.serverName(server) }

    var body: some View {
        Group {
            switch connection.banner {
            case .offline:
                row("wifi.slash", "You’re offline. \(decisions ?? "Messages will send when you’re back.")", id: "connection-banner.offline")
            case .tailscaleOff:
                Button(action: TailscaleApp.open) {
                    row("network.slash", "Tailscale is off. \(decisions ?? "Messages will send when it’s back on.")", id: "connection-banner.tailscale")
                }
                .buttonStyle(.plain)
                .accessibilityHint("Opens Tailscale")
                .accessibilityIdentifier("connection-banner.tailscale")
            case .homeUnreachable:
                row("moon.zzz", "Can’t reach \(serverName). It may be asleep, or its internet is down. \(decisions ?? "Work waits until it’s back.")",
                    id: "connection-banner.unreachable") {
                    if connection.tellWhenBack {
                        Text("We’ll tell you when it’s back.").foregroundStyle(PanelsTheme.faint).fixedSize(horizontal: false, vertical: true)
                    } else {
                        Button { connection.tellWhenBack = true } label: {
                            Text("Tell me when it’s back").fixedSize(horizontal: false, vertical: true)
                        }
                            .buttonStyle(.bordered).foregroundStyle(PanelsTheme.strong)
                            .accessibilityIdentifier("connection-banner.tell-me")
                    }
                }
            case .liveStopped:
                row("arrow.triangle.2.circlepath", "Live updates do not arrive. What you see can be out of date. The app tries again.",
                    id: "connection-banner.live")
            case .backOnline:
                row("checkmark.circle", "Back online.", id: "connection-banner.back", good: true)
            case .homeBack:
                row("checkmark.circle", "\(serverName) is back.", id: "connection-banner.back", good: true)
            case nil:
                EmptyView()
            }
        }
        .animation(.default, value: connection.banner)
    }

    private func row(_ icon: String, _ text: String, id: String, good: Bool = false,
                     @ViewBuilder action: () -> some View = { EmptyView() }) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: icon).foregroundStyle(good ? PanelsTheme.success : PanelsTheme.muted)
            VStack(alignment: .leading, spacing: 8) {
                Text(text).foregroundStyle(PanelsTheme.strong).fixedSize(horizontal: false, vertical: true)
                action()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(.subheadline)
        // The banner sits above every page, so the largest sizes would push the page away.
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, 14).padding(.vertical, 12)
        .background(PanelsTheme.raised, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, 12).padding(.bottom, 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }
}
