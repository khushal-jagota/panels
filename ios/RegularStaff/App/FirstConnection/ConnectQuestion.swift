import UIKit

/// The "can't reach" cover is its own window, so a question about a connect link needs a window
/// above it, whichever window is key.
enum ConnectionWindowLevel {
    static let cover = UIWindow.Level.alert + 1
    static let question = cover + 1

    /// While a keyboard shows, iOS keeps its own text window above the app, and typing is lost
    /// there.
    @MainActor static func keyboardWindow(in windows: [UIWindow]) -> UIWindow? {
        let shown = windows.filter { !$0.isHidden }
        return shown.first { $0.windowLevel == cover } ?? shown.first { $0.windowLevel == .normal }
    }
}

@MainActor enum ConnectQuestion {
    private static var window: UIWindow?

    static func ask(home: URL, replacing current: URL?, connect: @escaping () -> Void) -> Bool {
        let host = HomeCheck.name(home)
        var message = current.map { "This iPhone will use the Regular Staff at \(host) instead of \(HomeCheck.name($0))." }
            ?? "This iPhone will use the Regular Staff at \(host)."
        if let current, let waiting = waiting(for: current) {
            // A scanned link has no proof of its own. Only a previously verified address can match here.
            let known = SettingsServerAddress.selection()
            if known?.location == nil || known?.address != current || SettingsServerAddress.latest(home) != current {
                message += "\n\n" + waiting
            }
        }
        let alert = QuestionAlert(title: "Connect to \(host)?", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Connect", style: .default) { _ in connect() })
        return show(alert)
    }

    private static func waiting(for home: URL) -> String? {
        let count = Outbox.shared.waitingMessages(LocalStore.server(home))
        let name = ServerConnectionBanner.serverName(home)
        return switch count {
        case 0: nil
        case 1: "1 message waits for \(name). It sends when you go back to it."
        default: "\(count) messages wait for \(name). They send when you go back to it."
        }
    }

    static func change(_ store: AppStore, to home: URL, move: AppStore.MoveQuestion? = nil) async {
        let current = store.baseURL
        let change = Task { await store.changeHome(to: home, move: move) }
        let wait = QuestionAlert(title: "Connecting to \(HomeCheck.name(home))", message: nil, preferredStyle: .alert)
        wait.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in change.cancel() })
        let slow = Task {
            try? await Task.sleep(for: .milliseconds(400))
            await showWhenFree(wait)
        }
        let result = await change.value
        slow.cancel()
        await slow.value
        // UIKit ignores a dismissal while the alert still arrives.
        while wait.isBeingPresented { try? await Task.sleep(for: .milliseconds(50)) }
        if wait.presentingViewController != nil { wait.dismiss(animated: true) }
        if case .kept(let problem) = result {
            await tell("Could not connect to \(HomeCheck.name(home))", problem.text(for: home) + " This iPhone still uses \(HomeCheck.name(current)).")
        }
    }

    static func tell(_ title: String, _ message: String) async {
        let alert = QuestionAlert(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        await showWhenFree(alert)
    }

    static func confirm(_ title: String, _ message: String, button: String, style: UIAlertAction.Style = .default) async -> Bool {
        let alert = QuestionAlert(title: title, message: message, preferredStyle: .alert)
        let (answers, answer) = AsyncStream.makeStream(of: Bool.self)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in answer.yield(false) })
        alert.addAction(UIAlertAction(title: button, style: style) { _ in answer.yield(true) })
        await showWhenFree(alert)
        // The scene can take the alert away without a tap.
        let left = Task {
            repeat { try? await Task.sleep(for: .seconds(1)) } while !Task.isCancelled && alert.presentingViewController != nil
            // A tap also dismisses the alert, just before its own answer.
            try? await Task.sleep(for: .seconds(1))
            answer.yield(false)
        }
        defer { left.cancel() }
        for await chosen in answers { return chosen }
        return false
    }

    private static func showWhenFree(_ alert: QuestionAlert) async {
        while !Task.isCancelled {
            if show(alert) { return }
            try? await Task.sleep(for: .milliseconds(200))
        }
    }

    private static func show(_ alert: QuestionAlert) -> Bool {
        // A question that left without a button tap no longer holds the slot.
        if let window, window.rootViewController?.presentedViewController == nil { close() }
        guard window == nil,
              let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive })
                ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return false }
        alert.gone = close
        let shown = UIWindow(windowScene: scene)
        shown.windowLevel = ConnectionWindowLevel.question
        shown.rootViewController = UIViewController()
        shown.makeKeyAndVisible()
        window = shown
        shown.rootViewController?.present(alert, animated: true)
        return true
    }

    private static func close() {
        guard let shown = window else { return }
        window = nil
        shown.isHidden = true
        ConnectionWindowLevel.keyboardWindow(in: shown.windowScene?.windows ?? [])?.makeKey()
    }
}

private final class QuestionAlert: UIAlertController {
    var gone: (() -> Void)?
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        gone?(); gone = nil
    }
}
