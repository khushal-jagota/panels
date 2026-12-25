import Foundation
import os
import Security

private let pushLog = Logger(subsystem: "com.khushaljagota.panels", category: "Push")

/// Makes, renews and deletes the pass of each home. Each change is saved before it is sent, so a
/// lost answer or the end of the app cannot hide a right that a home still has.
@MainActor final class PushPassKeeper {
    private let storage: PushPassStorage
    private let defaults: UserDefaults
    private let service: PushService
    private var sending: Task<Void, Never>?
    private var waitUntil = Date.distantPast

    init(storage: PushPassStorage = .shared, defaults: UserDefaults = .standard, session: URLSession = .shared) {
        self.storage = storage
        self.defaults = defaults
        service = PushService(session: session)
    }

    private func isFor(_ home: URL, _ pass: PushPass) -> Bool {
        LocalStore.origin(SettingsServerAddress.latest(pass.home, in: defaults)) == LocalStore.origin(SettingsServerAddress.latest(home, in: defaults))
    }

    // MARK: Renew

    /// The service has these addresses when this returns. `home` can then get them.
    func renew(for home: URL, appleToken: String) async throws -> PushPass {
        try await send(home) { $0.alert = try Self.address($0.alert, for: appleToken) }
    }

    /// ActivityKit gives its tokens some time after a start. A missing token keeps the address, and
    /// only a card that is gone loses it.
    func renewCards(for home: URL, _ tokens: LiveActivityTokens) async throws -> PushPass {
        func change(_ pass: inout PushPass) throws {
            if let token = tokens.pushToStart { pass.cardStart = try Self.address(pass.cardStart, for: token) }
            if tokens.selectedActivityID == nil { pass.cardUpdate = nil }
            else if let token = tokens.updateToken { pass.cardUpdate = try Self.address(pass.cardUpdate, for: token) }
        }
        if let pass = try storage.read().passes.first(where: { isFor(home, $0) }), pass.saved {
            var next = pass
            try change(&next)
            if next == pass { return pass }
        }
        return try await send(home, change)
    }

    private func send(_ home: URL, _ change: (inout PushPass) throws -> Void) async throws -> PushPass {
        guard Date.now >= waitUntil else { throw PushService.Unavailable() }
        var pass = try storage.read().passes.first { isFor(home, $0) } ?? Self.make(for: home)
        try change(&pass)
        var known = 0
        // An address that the service refuses as old or closed gets a new number or a new pass.
        for _ in 0..<3 {
            pass.revision = max(pass.revision, known) + 1
            pass.saved = false
            try save(pass)
            let answer = await service.put(pass)
            // The person can turn notifications off, or change something else, during the request.
            guard let current = try storage.read().passes.first(where: { $0.id == pass.id }) else { throw CancellationError() }
            let sent = pass
            pass = current
            switch answer {
            case .saved:
                guard current.revision == sent.revision else { return sent }
                pass.saved = true
                try save(pass)
                return pass
            case .oldRevision(let revision):
                known = revision
            case .closed, .wrongKey:
                let new = try Self.make(for: home)
                pass = PushPass(id: new.id, phoneKey: new.phoneKey, messageKey: new.messageKey, home: home,
                                alert: try current.alert.map { try Self.address(nil, for: $0.token) },
                                cardStart: try current.cardStart.map { try Self.address(nil, for: $0.token) },
                                cardUpdate: try current.cardUpdate.map { try Self.address(nil, for: $0.token) })
                known = 0
            case .unavailable(let seconds):
                wait(seconds)
                throw PushService.Unavailable()
            case .refused, .deleted:
                pushLog.error("The push service refused a pass.")
                throw PushService.Unavailable()
            }
        }
        throw PushService.Unavailable()
    }

    private func save(_ pass: PushPass) throws {
        var all = try storage.read()
        all.passes.removeAll { isFor(pass.home, $0) }
        all.passes.append(pass)
        try storage.write(all)
    }

    private func wait(_ seconds: Double?) {
        if let seconds { waitUntil = max(waitUntil, .now.addingTimeInterval(seconds)) }
    }

    // MARK: Delete

    /// Puts passes on the delete list. `sendDeletes` tells the service. It returns the homes that lose a pass.
    @discardableResult func retire(where leaves: (URL) -> Bool) throws -> [URL] {
        var all = try storage.read()
        let left = all.passes.filter { leaves(SettingsServerAddress.latest($0.home, in: defaults)) }
        guard !left.isEmpty else { return [] }
        all.passes.removeAll { left.contains($0) }
        all.deletes += left.map { PushPassDelete(id: $0.id, phoneKey: $0.phoneKey) }
        try storage.write(all)
        return left.map(\.home)
    }

    func waitsForDelete(_ passID: String) -> Bool {
        ((try? storage.read()) ?? PushPasses()).deletes.contains { $0.id == passID }
    }

    /// Each entry stays until the service answers.
    func sendDeletes() async {
        while let sending { await sending.value }
        guard Date.now >= waitUntil, let deletes = try? storage.read().deletes, !deletes.isEmpty else { return }
        let task = Task {
            defer { sending = nil }
            for entry in deletes {
                switch await service.delete(entry) {
                case .deleted, .wrongKey:
                    guard var all = try? storage.read() else { return }
                    all.deletes.removeAll { $0 == entry }
                    try? storage.write(all)
                case .unavailable(let seconds):
                    wait(seconds)
                    return
                default:
                    pushLog.error("The push service refused the delete of a pass.")
                }
            }
        }
        sending = task
        await task.value
    }

    // MARK: Secrets

    nonisolated private static func make(for home: URL) throws -> PushPass {
        PushPass(id: try secret(16), phoneKey: try secret(32), messageKey: try secret(32), home: home)
    }

    /// A new Apple token always gets a new address. The order rules of the home depend on it.
    nonisolated private static func address(_ current: PushAddress?, for token: String) throws -> PushAddress {
        if let current, current.token == token { return current }
        return PushAddress(address: try secret(32), token: token)
    }

    nonisolated private static func secret(_ count: Int) throws -> String {
        var bytes = [UInt8](repeating: 0, count: count)
        guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess else { throw CocoaError(.featureUnsupported) }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }
}
