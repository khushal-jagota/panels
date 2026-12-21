import UIKit

/// The windows that can sit above the app. The "can't reach" cover is its own window, so a
/// question about a connect link needs a window above it, whichever window is key.
enum ConnectionWindowLevel {
    static let cover = UIWindow.Level.alert + 1
    static let question = cover + 1
}

/// "Connect to <host>?", the one question before the app talks to a home it was not using.
///
/// It is shown in its own window above the cover, so it is never hidden behind it. One
/// question at a time: a second link while one is open is dropped, and the person can
/// scan or open it again.
@MainActor enum ConnectQuestion {
    private static var window: UIWindow?
    private static weak var previousKey: UIWindow?

    static func ask(home: URL, replacing current: URL?, connect: @escaping () -> Void) {
        guard window == nil,
              let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive })
                ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
        let host = home.host() ?? home.absoluteString
        let message = current.map { "This iPhone will use the Regular Staff at \(host) instead of \($0.host() ?? $0.absoluteString)." }
            ?? "This iPhone will use the Regular Staff at \(host)."
        let alert = UIAlertController(title: "Connect to \(host)?", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in close() })
        alert.addAction(UIAlertAction(title: "Connect", style: .default) { _ in close(); connect() })
        previousKey = scene.windows.first(where: \.isKeyWindow)
        let shown = UIWindow(windowScene: scene)
        shown.windowLevel = ConnectionWindowLevel.question
        shown.rootViewController = UIViewController()
        shown.makeKeyAndVisible()
        window = shown
        shown.rootViewController?.present(alert, animated: true)
    }

    private static func close() {
        window?.isHidden = true
        window = nil
        previousKey?.makeKey()
    }
}
