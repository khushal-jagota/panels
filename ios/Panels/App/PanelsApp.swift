import SwiftUI

@main struct PanelsApp: App {
    @AppStorage(PanelsAppearance.key) private var appearance = PanelsAppearance.system
    @UIApplicationDelegateAdaptor(PanelsNotificationDelegate.self) private var notificationDelegate
    @State private var notifications = NotificationController.shared
    // An erase that a kill interrupted finishes before anything reaches a home.
    @State private var store = DeviceErase.pending ? nil : AppStore.configuredBaseURL.map { AppStore(baseURL: $0) }
    @Environment(\.scenePhase) private var scenePhase
    @State private var dictation = DictationAwake()
    /// The first connection, the open home, or the removed screen.
    @State private var entry = AppEntry(home: AppStore.configuredBaseURL, erasePending: DeviceErase.pending, effects: .init(
        saved: { SettingsServerAddress.saved() },
        save: { SettingsServerAddress.save($0) },
        erase: { await DeviceErase.run() },
        keepsWrites: { $0 ? LocalStore.shared.acceptWrites() : LocalStore.shared.refuseWrites() },
        firstConnection: { FirstConnection(resume: $0) }))
    /// Conversation composers read whether the keyboard is up from their first frame.
    init() { _ = ConversationKeyboard.shared; ConnectionTestHooks.start() }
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
                    guard let home = note.object as? URL, entry.refused(by: home) else { return }
                    store?.retire()
                    store = nil
                }
                // An erase that a kill interrupted runs again before anything else.
                .task { if entry.removal == .erasing { await entry.erase() } }
                .onOpenURL { url in
                    // The removed screen takes no link until the person chooses Start again.
                    guard entry.acceptsLinks else { return }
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
        ConnectRoute(saved: store?.baseURL, firstConnection: entry.firstConnection, ask: ConnectQuestion.ask,
                     switchHome: { store?.configure(baseURL: $0); entry.switched(to: $0) }).open(home)
    }

    @ViewBuilder private var home: some View {
        if let removal = entry.removal {
            DeviceRemovedView(state: removal, tryAgain: { Task { await entry.erase() } }, startAgain: { entry.startAgain() })
        } else if let store {
            AppShell().environment(store)
        } else {
            FirstConnectionView(connection: entry.firstConnection, scanned: opened)
                // A new first connection after Start again is a new view, with nothing left from before.
                .id(ObjectIdentifier(entry.firstConnection))
                .onChange(of: entry.firstConnection.connectedHome) { _, home in
                    guard let home else { return }
                    entry.connected(home)
                    store = AppStore(baseURL: home)
                }
        }
    }
}
