import SwiftUI

@main struct PanelsApp: App {
    @AppStorage(PanelsAppearance.key) private var appearance = PanelsAppearance.system
    @UIApplicationDelegateAdaptor(PanelsNotificationDelegate.self) private var notificationDelegate
    @State private var notifications = NotificationController.shared
    @State private var store = AppStore.configuredBaseURL.map { AppStore(baseURL: $0) }
    @Environment(\.scenePhase) private var scenePhase
    @State private var dictation = DictationAwake()
    @State private var firstConnection = FirstConnection()
    /// Conversation composers read whether the keyboard is up from their first frame.
    init() { _ = ConversationKeyboard.shared }
    var body: some Scene {
        WindowGroup {
            Group {
#if DEBUG
                if let store, ProcessInfo.processInfo.arguments.contains("--conversation-smoke") {
                    if ProcessInfo.processInfo.arguments.contains("--conversation-detail-pages") {
                        ConversationDetailSmokeView().environment(store)
                    } else {
                        ConversationSmokeView().environment(store)
                    }
                } else {
                    home
                }
#else
                home
#endif
            }
                .environment(notifications)
                .preferredColorScheme(appearance.scheme)
                .onChange(of: appearance, initial: true) { _, choice in choice.publish() }
                .tint(PanelsTheme.accent)
                .onChange(of: scenePhase, initial: true) { _, phase in KeepAwake.shared.foreground = phase == .active }
                // The share sheet reads the home address that this app last used.
                .onChange(of: store?.baseURL, initial: true) { _, url in if let url { SharedServerAddress.publish(url) } }
                .onOpenURL { url in
                    if let home = ConnectLink.homeAddress(from: url) { opened(home); return }
                    // The Lock Screen card and the Island link here. Open Review itself.
                    guard url == ReviewActivityAttributes.reviewURL,
                          let server = AppStore.configuredBaseURL.flatMap({ NotificationRouting.origin($0.absoluteString) }) else { return }
                    notifications.receivedTap(NotificationOpen(id: UUID(), serverURL: server, destination: .review(ticketID: nil)))
                }
        }
    }

    /// A connect link from the Camera. Before any home, it starts the first connection.
    /// A link for another home asks first.
    private func opened(_ home: URL) {
        guard let store else { return firstConnection.connect(to: home) }
        guard NotificationRouting.origin(store.baseURL.absoluteString) != NotificationRouting.origin(home.absoluteString) else { return }
        let alert = UIAlertController(
            title: "Switch to another Regular Staff?",
            message: "This iPhone will use the Regular Staff at \(home.host() ?? home.absoluteString) instead of \(store.baseURL.host() ?? "the current one").",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Switch", style: .default) { _ in store.configure(baseURL: home) })
        // The "can't reach" cover is its own window above the app, and a sheet can be open,
        // so ask from the top of the key window.
        let key = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows).first(where: \.isKeyWindow)
        var top = key?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        top?.present(alert, animated: true)
    }

    @ViewBuilder private var home: some View {
        if let store {
            AppShell().environment(store)
        } else {
            FirstConnectionView(connection: firstConnection)
                .onChange(of: firstConnection.connectedHome) { _, home in
                    guard let home else { return }
                    SettingsServerAddress.save(home)
                    store = AppStore(baseURL: home)
                }
        }
    }
}
