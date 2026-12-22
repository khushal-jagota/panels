import UIKit

/// The windows that can sit above the app. The "can't reach" cover is its own window, so a
/// question about a connect link needs a window above it, whichever window is key.
enum ConnectionWindowLevel {
    static let cover = UIWindow.Level.alert + 1
    static let question = cover + 1

    /// The app's window that takes the keyboard after a question: the cover when it is up, or
    /// else the app itself. While a keyboard shows, iOS keeps its own text window above the
    /// app, and typing is lost there.
    @MainActor static func keyboardWindow(in windows: [UIWindow]) -> UIWindow? {
        let shown = windows.filter { !$0.isHidden }
        return shown.first { $0.windowLevel == cover } ?? shown.first { $0.windowLevel == .normal }
    }
}

/// "Connect to <host>?", the one question before the app talks to a home it was not using.
///
/// It is shown in its own window above the cover, so it is never hidden behind it. One
/// question at a time: a second link while one is open is dropped, and the person can
/// scan or open it again.
@MainActor enum ConnectQuestion {
    private static var window: UIWindow?

    /// False when no question could be shown: one is already open, or no scene exists.
    static func ask(home: URL, replacing current: URL?, connect: @escaping () -> Void) -> Bool {
        // A question that left without a button tap no longer holds the slot.
        if let window, window.rootViewController?.presentedViewController == nil { close() }
        guard window == nil,
              let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive })
                ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return false }
        let host = home.host() ?? home.absoluteString
        let message = current.map { "This iPhone will use the Regular Staff at \(host) instead of \($0.host() ?? $0.absoluteString)." }
            ?? "This iPhone will use the Regular Staff at \(host)."
        let alert = QuestionAlert(title: "Connect to \(host)?", message: message, preferredStyle: .alert)
        alert.gone = close
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Connect", style: .default) { _ in connect() })
        let shown = UIWindow(windowScene: scene)
        shown.windowLevel = ConnectionWindowLevel.question
        shown.rootViewController = UIViewController()
        shown.makeKeyAndVisible()
        window = shown
        shown.rootViewController?.present(alert, animated: true)
        return true
    }

    /// Every way the alert leaves comes here, and typing carries on where it was.
    private static func close() {
        guard let shown = window else { return }
        window = nil
        shown.isHidden = true
        ConnectionWindowLevel.keyboardWindow(in: shown.windowScene?.windows ?? [])?.makeKey()
    }
}

/// Reports that it left, with or without a button tap.
private final class QuestionAlert: UIAlertController {
    var gone: (() -> Void)?
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        gone?(); gone = nil
    }
}
