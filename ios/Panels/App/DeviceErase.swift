import ActivityKit
import Intents
import SwiftUI
import WebKit

/// The home removed this iPhone. It forgets the home's address, erases its saved copy and
/// outbox, drops its notification token and returns to first launch. See `DeviceErasePlan`
/// for the order and for what an interrupted erase does at the next launch.
@MainActor enum DeviceErase {
    private static var running: Task<Bool, Never>?

    static var pending: Bool { plan.pending }

    /// Refuse new saves from the start of an erase, and accept them again at Start again.
    static func keepsWrites(_ keeps: Bool) {
        guard keeps else { return LocalStore.shared.refuseWrites() }
        LocalStore.shared.acceptWrites()
        Task { await ArtifactCopies.shared.acceptSaves() }
    }

    /// One erase at a time. A second call waits for the one already running.
    static func run() async -> Bool {
        // Screens that leave during the erase must not save anything new. Start again reopens.
        LocalStore.shared.refuseWrites()
        if let running { return await running.value }
        let task = Task { await plan.run() }
        running = task
        defer { running = nil }
        return await task.value
    }

    private static var plan: DeviceErasePlan { DeviceErasePlan(marker: DeviceErasePlan.defaultMarker, steps: steps()) }

    /// Tests run these same steps against a store, copies and settings of their own.
    static func steps(store: LocalStore = .shared, directory: URL = LocalStore.directory, copies: ArtifactCopies = .shared,
                      defaults: UserDefaults = .standard, domain: String? = Bundle.main.bundleIdentifier,
                      temporary: URL = FileManager.default.temporaryDirectory) -> [DeviceErasePlan.Step] { [
        .init(name: "address and id") {
            // First, so that no registration makes a new ID after this step.
            NotificationController.shared.forgetHomes()
            // Every forget runs, so a refused one never keeps the others; the first failure fails the step.
            SettingsServerAddress.forget(in: defaults)
            let address = Result { try SharedServerAddress.forget() }
            let id = Result { try NativeClientIdentity.forget() }
            let managers = Result { try ShareSuggestion.forgetSaved() }
            try address.get(); try id.get(); try managers.get()
        },
        .init(name: "saved copy and outbox") {
            // A cached read already queued lands before the erase, not after it.
            await store.flushCache()
            if store.isOpen { try store.eraseAll() }
            // A store that never opened holds nothing open; its files go from disk.
            else if FileManager.default.fileExists(atPath: directory.path) {
                try FileManager.default.removeItem(at: directory)
            }
            try await copies.eraseAll()
            try await ScenePictures.shared.eraseAll()
        },
        .init(name: "notifications") {
            NotificationController.shared.forget()
            for activity in Activity<ReviewActivityAttributes>.activities {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
            // Not awaited: on a fresh simulator this call can fail to return, and the badge
            // must not hold up the erase.
            UNUserNotificationCenter.current().setBadgeCount(0, withCompletionHandler: nil)
        },
        .init(name: "settings and web data") {
            if let domain { defaults.removePersistentDomain(forName: domain) }
            try? await INInteraction.deleteAll()
            URLCache.shared.removeAllCachedResponses()
            HTTPCookieStorage.shared.removeCookies(since: .distantPast)
            await WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
            for file in (try? FileManager.default.contentsOfDirectory(at: temporary, includingPropertiesForKeys: nil)) ?? [] {
                try? FileManager.default.removeItem(at: file)
            }
        },
    ] }
}

/// What a removed iPhone shows while it erases itself, and after.
struct DeviceRemovedView: View {
    let state: DeviceRemovalState
    let tryAgain: () -> Void
    let startAgain: () -> Void

    private var detail: String {
        switch state {
        case .erasing: "Erasing what it kept…"
        case .erased: "It erased what it kept. It can no longer see or send anything."
        case .failed: "It could not finish erasing. It will try again when it next opens."
        }
    }

    var body: some View {
        VStack(spacing: 16) {
            Spacer()
            Image(systemName: "iphone.slash")
                .font(.system(size: 44, weight: .regular))
                .quietOnPaper().foregroundStyle(.secondary)
            Text("This iPhone was removed from your Regular Staff")
                .font(.title3.weight(.semibold))
                .multilineTextAlignment(.center)
            Text(detail)
                .font(.body)
                .quietOnPaper().foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            Spacer()
            if state == .failed {
                Button("Try again", action: tryAgain).buttonStyle(.borderedProminent).controlSize(.large)
            } else {
                Button("Start again", action: startAgain)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(state == .erasing)
            }
        }
        .padding(32)
        .scrollsWhenTall()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(PanelsTheme.surface)
        .accessibilityIdentifier("device-removed")
    }
}
