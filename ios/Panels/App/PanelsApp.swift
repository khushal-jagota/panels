import SwiftUI

@main struct PanelsApp: App {
    @AppStorage(PanelsAppearance.key) private var appearance = PanelsAppearance.system
    @UIApplicationDelegateAdaptor(PanelsNotificationDelegate.self) private var notificationDelegate
    @State private var notifications = NotificationController.shared
    // An erase that a kill interrupted finishes before anything reaches a home.
    @State private var store = DeviceErase.pending ? nil : AppStore.configuredBaseURL.map { AppStore(baseURL: $0) }
    @Environment(\.scenePhase) private var scenePhase
    @State private var dictation = DictationAwake()
    @State private var firstConnection = FirstConnection(resume: AppStore.configuredBaseURL == nil)
    /// The home removed this iPhone: nil, erasing, erased, or failed.
    @State private var removal: DeviceRemovalState? = DeviceErase.pending ? .erasing : nil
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
                // The home refused this iPhone. Any request or the live socket can learn it.
                .onReceive(NotificationCenter.default.publisher(for: DeviceRemoval.notification).receive(on: RunLoop.main)) { note in
                    // Only the saved home's refusal erases, not a late answer from a home this app left.
                    guard let home = note.object as? URL, DeviceRemoval.concernsSavedHome(home, saved: SettingsServerAddress.saved()) else { return }
                    removed()
                }
                .task { if removal == .erasing { await erase() } }
                .onOpenURL { url in
                    if let home = ConnectLink.homeAddress(from: url) { opened(home); return }
                    // The Lock Screen card and the Island link here. Open Review itself.
                    guard url == ReviewActivityAttributes.reviewURL,
                          let server = AppStore.configuredBaseURL.flatMap({ NotificationRouting.origin($0.absoluteString) }) else { return }
                    notifications.receivedTap(NotificationOpen(id: UUID(), serverURL: server, destination: .review(ticketID: nil)))
                }
        }
    }

    /// A connect link from the Camera or a code from the scanner. A new home asks first, with
    /// the home it would replace. Before any home is saved, Connect starts the first connection.
    @discardableResult private func opened(_ home: URL) -> Bool {
        ConnectRoute(saved: store?.baseURL, firstConnection: firstConnection, ask: ConnectQuestion.ask,
                     switchHome: { store?.configure(baseURL: $0) }).open(home)
    }

    @ViewBuilder private var home: some View {
        if let removal {
            DeviceRemovedView(state: removal, tryAgain: { Task { await erase() } }, startAgain: { self.removal = nil })
        } else if let store {
            AppShell().environment(store)
        } else {
            FirstConnectionView(connection: firstConnection, scanned: opened)
                .onChange(of: firstConnection.connectedHome) { _, home in
                    guard let home else { return }
                    SettingsServerAddress.save(home)
                    DeviceRemoval.startAgain()
                    store = AppStore(baseURL: home)
                }
        }
    }

    /// Once per removal: later refusals arrive while it erases, or after.
    private func removed() {
        guard removal == nil, store != nil else { return }
        removal = .erasing
        store?.retire()
        store = nil
        Task { await erase() }
    }

    private func erase() async {
        removal = .erasing
        removal = await DeviceErase.run() ? .erased : .failed
    }
}

enum DeviceRemovalState { case erasing, erased, failed }
