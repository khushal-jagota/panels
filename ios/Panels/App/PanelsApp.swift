import SwiftUI

@main struct PanelsApp: App {
    @UIApplicationDelegateAdaptor(PanelsNotificationDelegate.self) private var notificationDelegate
    @State private var start = OpenedApp.start
    @Environment(\.scenePhase) private var scenePhase
    @State private var dictation = DictationAwake()
    /// Conversation composers read whether the keyboard is up from their first frame.
    init() { _ = ConversationKeyboard.shared; ConnectionTestHooks.start() }
    var body: some Scene {
        WindowGroup {
            Group {
                if let app = start.opened {
                    OpenedAppView(app: app)
                } else {
                    // iOS can draw the app before the first unlock. Nothing saved is readable then.
                    PanelsTheme.surface.ignoresSafeArea()
                        // The tap on a link that unlocked the phone can arrive before the app opens.
                        .onOpenURL { url in start.whenOpen { $0.heldLink = url } }
                }
            }
            .onChange(of: scenePhase, initial: true) { _, phase in
                KeepAwake.shared.foreground = phase == .active
                // An app in use never waits, also when the store stays refused.
                start.openIfReadable(unlocked: phase == .active || UIApplication.shared.isProtectedDataAvailable)
            }
        }
    }
}

/// What the app makes from its saved data: the open home's store, the entry that picks the
/// screen, and the notifications. `start` makes it once, when iOS lets the app read that data.
@MainActor @Observable final class OpenedApp {
    static let start = AppStart(canRead: { SavedDataAccess.canRead([LocalStore.file, SavedDataAccess.settingsFile]) },
                                restoreSettings: { SavedDataAccess.restoreSettings() },
                                open: { OpenedApp() })

    let notifications = NotificationController.shared
    // An erase that a kill interrupted finishes before anything reaches a home.
    var store: AppStore?
    var opening = !DeviceErase.pending && AppStore.configuredBaseURL != nil

    func openSavedHome() async {
        guard opening, let url = AppStore.configuredBaseURL else { return }
        var address = url
        if let saved = SettingsServerAddress.selection(), saved.address == url, saved.location != nil {
            do { address = try await SettingsServerAddress.resolve(saved) }
            catch is CancellationError {
                guard !Task.isCancelled, let selected = SettingsServerAddress.saved() else { return }
                address = selected
            }
            catch let error as URLError where ServerConnectionFailure(error) != nil {
                // Offline display belongs to the saved home. Writes still require a fresh proof.
            } catch {
                // A different home at this address must never see the previous home's display.
                opening = false
                return
            }
        }
        guard !Task.isCancelled, entry.removal == nil else { return }
        store = AppStore(baseURL: address)
        opening = false
    }
    /// The first connection, the open home, or the removed screen.
    let entry = AppEntry(home: AppStore.configuredBaseURL, erasePending: DeviceErase.pending, effects: .init(
        saved: { SettingsServerAddress.saved() },
        save: { SettingsServerAddress.save($0) },
        erase: { await DeviceErase.run() },
        keepsWrites: { DeviceErase.keepsWrites($0) },
        firstConnection: { FirstConnection(resume: $0) }))
    /// A link that arrived while the app waited for the first unlock.
    var heldLink: URL?
}

private struct OpenedAppView: View {
    let app: OpenedApp
    @AppStorage(PanelsAppearance.key) private var appearance = PanelsAppearance.system
    private var notifications: NotificationController { app.notifications }
    private var entry: AppEntry { app.entry }
    private var store: AppStore? {
        get { app.store }
        nonmutating set { app.store = newValue }
    }

    var body: some View {
        Group {
#if DEBUG
            if let store, ProcessInfo.processInfo.arguments.contains("--conversation-smoke") {
                ConversationSmokeView().environment(store)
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
            // The share sheet reads the home address that this app last used.
            .onChange(of: store?.baseURL, initial: true) { _, url in
                if let url, let saved = SettingsServerAddress.selection(), saved.address == url {
                    try? SharedServerAddress.publish(saved)
                    entry.switched(to: url)
                }
            }
            .task(id: notifications.leftHomeStillNotifies) {
                guard let left = notifications.leftHomeStillNotifies else { return }
                await ConnectQuestion.tell("Notifications from \(HomeCheck.name(left)) can still arrive",
                    "\(HomeCheck.name(left)) did not answer, so this iPhone could not stop its notifications. It tries again each time you open the app. If \(HomeCheck.name(left)) is an old address of the Regular Staff that you use now, there is nothing to do.")
                if !Task.isCancelled { notifications.toldAboutLeftHome() }
            }
            // The home refused this iPhone. Any request or the live socket can learn it.
            .onReceive(NotificationCenter.default.publisher(for: DeviceRemoval.notification).receive(on: RunLoop.main)) { note in
                // Only the saved home's refusal erases, not a late answer from a home this app left.
                guard let home = note.object as? URL, entry.refused(by: home) else { return }
                store?.retire()
                store = nil
            }
            // An erase that a kill interrupted runs again before anything else.
            .task { if entry.removal == .erasing { await entry.erase() } }
            .task { await app.openSavedHome() }
            .task(id: store?.baseURL) {
                // An upgrade has no saved identity. Keep its offline display and never follow a hint alone.
                guard let saved = SettingsServerAddress.selection(), saved.location == nil,
                      saved.address == store?.baseURL, saved.address.scheme == "https",
                      let answer = try? await HomeLocation.ask(saved.address),
                      !Task.isCancelled, saved == SettingsServerAddress.selection() else { return }
                switch answer {
                case .active(let proof): try? SettingsServerAddress.confirm(proof, replacing: saved)
                case .moved(_, let next): opened(next)
                }
            }
            .onOpenURL { url in
                if app.opening { app.heldLink = url } else { followLink(url) }
            }
            .onChange(of: app.opening ? nil : app.heldLink, initial: true) { _, url in
                guard let url else { return }
                app.heldLink = nil
                followLink(url)
            }
    }

    private func followLink(_ url: URL) {
        // The removed screen takes no link until the person chooses Start again.
        guard entry.acceptsLinks else { return }
        if let home = ConnectLink.homeAddress(from: url) { opened(home); return }
        // The Lock Screen card and the Island link here. Open Review itself.
        guard url == ReviewActivityAttributes.reviewURL,
              let server = AppStore.configuredBaseURL.flatMap({ NotificationRouting.origin($0.absoluteString) }) else { return }
        notifications.receivedTap(NotificationOpen(id: UUID(), serverURL: server, destination: .review(ticketID: nil)))
    }

    /// A connect link from the Camera or a code from the scanner. A new home asks first, with
    /// the home it would replace. Before any home is saved, Connect starts the first connection.
    @discardableResult private func opened(_ home: URL) -> Bool {
        ConnectRoute(saved: { store?.baseURL }, firstConnection: entry.firstConnection,
                     ask: { home, current, connect in
                         // The home can remove this iPhone while the question is open.
                         ConnectQuestion.ask(home: home, replacing: current) { if entry.acceptsLinks { connect() } }
                     },
                     switchHome: { home in
                         guard let store else { return }
                         Task { await ConnectQuestion.change(store, to: home) }
                     }).open(home)
    }

    @ViewBuilder private var home: some View {
        if let removal = entry.removal {
            DeviceRemovedView(state: removal, tryAgain: { Task { await entry.erase() } }, startAgain: { entry.startAgain() })
        } else if app.opening {
            PanelsTheme.surface.ignoresSafeArea()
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
