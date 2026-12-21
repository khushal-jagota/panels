import ActivityKit
import Intents
import SwiftUI
import WebKit

/// The home removed this iPhone. It forgets the home's address, erases its saved copy and
/// outbox, drops its notification token and returns to first launch.
@MainActor enum DeviceErase {
    static func run() async {
        NotificationController.shared.forget()
        for activity in Activity<ReviewActivityAttributes>.activities {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        try? await UNUserNotificationCenter.current().setBadgeCount(0)
        try? LocalStore.shared.eraseAll()
        await ArtifactCopies.shared.eraseAll()
        if let domain = Bundle.main.bundleIdentifier { UserDefaults.standard.removePersistentDomain(forName: domain) }
        SharedServerAddress.forget()
        NativeClientIdentity.forget()
        try? await INInteraction.deleteAll()
        URLCache.shared.removeAllCachedResponses()
        HTTPCookieStorage.shared.removeCookies(since: .distantPast)
        await WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        let temporary = FileManager.default.temporaryDirectory
        for file in (try? FileManager.default.contentsOfDirectory(at: temporary, includingPropertiesForKeys: nil)) ?? [] {
            try? FileManager.default.removeItem(at: file)
        }
    }
}

/// What a removed iPhone shows once it has erased itself.
struct DeviceRemovedView: View {
    let erasing: Bool
    let startAgain: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            Spacer()
            Image(systemName: "iphone.slash")
                .font(.system(size: 44, weight: .regular))
                .foregroundStyle(.secondary)
            Text("This iPhone was removed from your Regular Staff")
                .font(.title3.weight(.semibold))
                .multilineTextAlignment(.center)
            Text(erasing ? "Erasing what it kept…" : "It erased what it kept. It can no longer see or send anything.")
                .font(.body)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            Spacer()
            Button("Start again", action: startAgain)
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(erasing)
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(PanelsTheme.surface)
        .accessibilityIdentifier("device-removed")
    }
}
