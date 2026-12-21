import Foundation
import Observation

/// First launch: scan the code, check that the home answers, and wait for Tailscale if it does not.
///
/// The address is saved only once the home answers, so the app never opens on a home it
/// cannot reach. A phone cannot tell "Tailscale is off" from "Tailscale is missing", so one
/// waiting step covers both.
@MainActor @Observable final class FirstConnection {
    enum Phase: Equatable {
        case scanning
        case connecting(URL)
        case waitingForTailscale(URL)
    }

    private(set) var phase: Phase = .scanning
    /// The home that answered. The app saves it and opens on it.
    private(set) var connectedHome: URL?
    private var attempt: Task<Void, Never>?
    private let answers: @Sendable (URL) async -> Bool
    private let retryInterval: Duration

    init(answers: @escaping @Sendable (URL) async -> Bool = FirstConnection.homeAnswers,
         retryInterval: Duration = .seconds(3)) {
        self.answers = answers
        self.retryInterval = retryInterval
    }

    func connect(to home: URL) {
        attempt?.cancel()
        phase = .connecting(home)
        attempt = Task { [weak self] in
            guard let self else { return }
            var first = true
            while !Task.isCancelled {
                if await answers(home) {
                    guard !Task.isCancelled else { return }
                    connectedHome = home
                    return
                }
                guard !Task.isCancelled else { return }
                if first { phase = .waitingForTailscale(home); first = false }
                try? await Task.sleep(for: retryInterval)
            }
        }
    }

    func scanAgain() {
        attempt?.cancel(); attempt = nil
        phase = .scanning
    }

    /// A Regular Staff home answers `/api/meta` before it checks who is calling.
    nonisolated static func homeAnswers(_ home: URL) async -> Bool {
        var request = URLRequest(url: home.appending(path: "api/meta"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              (try? JSONSerialization.jsonObject(with: data)) is [String: Any] else { return false }
        return true
    }
}
