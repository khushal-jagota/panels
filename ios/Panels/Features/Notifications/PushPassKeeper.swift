import Foundation
import os
import Security

private let pushLog = Logger(subsystem: "com.khushaljagota.panels", category: "Push")

/// Makes, renews and deletes the pass of each connection to a home. Each change is saved before it
/// is sent, so a lost answer or the end of the app cannot hide a right that a home still has.
@MainActor final class PushPassKeeper {
    private let storage: PushPassStorage
    private let service: PushService
    private var sending: Task<Void, Never>?
    private let now: @MainActor () -> Date
    /// Faults since the last good answer, and the earliest time at which the app tries by itself.
    private var faults = 0
    private var aloneAfter = Date.distantPast
    /// A wait of one delete holds back no other one, and neither does a wait of a pass.
    private var deleteAfter: [String: Date] = [:]
    /// The service refused the form of this request, so the same one would fail again. It is only in
    /// memory, so an update of the app can try again.
    private var refusedPass: (pass: PushPass, proof: String?, until: Date)?
    private var refusedProof: (token: String, until: Date)?
    private static let afterRefusal: Double = 86_400
    private var putting: [String] = []

    init(storage: PushPassStorage = .shared, session: URLSession = .shared, now: @escaping @MainActor () -> Date = { .now }) {
        self.storage = storage
        self.now = now
        service = PushService(session: session)
    }

    /// Apple must first bring the proof of this iPhone.
    struct WaitsForProof: Error {
        /// False when no alert is on its way.
        let asked: Bool
    }

    struct Refused: LocalizedError {
        var errorDescription: String? { "Our push service did not accept this request." }
    }

    // MARK: Renew

    /// The service limits the renewals of one day, so a pass without a change goes out once a day.
    private static let renewalPause: Double = 86_400

    /// The service has these addresses when this returns. The home can then get them. A start without
    /// a screen must not ask for a proof. `sent` is false when the last renewal still counts.
    func renew(for connection: UUID, appleToken: String, canAsk: Bool) async throws -> (pass: PushPass, sent: Bool) {
        if let pass = try storage.read().passes.first(where: { $0.connection == connection }), pass.saved, pass.alert?.token == appleToken,
           let renewedAt = pass.renewedAt, renewedAt <= now(), renewedAt.addingTimeInterval(Self.renewalPause) > now() { return (pass, false) }
        return (try await send(connection, canAsk: canAsk) { $0.alert = try Self.address($0.alert, for: appleToken) }, true)
    }

    /// The next `renew` of this pass goes to the service.
    func forgetRenewal(ofPass id: String) throws {
        var all = try storage.read()
        guard let index = all.passes.firstIndex(where: { $0.id == id }) else { return }
        all.passes[index].renewedAt = nil
        try storage.write(all)
    }

    /// ActivityKit gives its tokens some time after a start. A missing token keeps the address, and
    /// only a card that is gone loses it.
    func renewCards(ofPass id: String, _ tokens: LiveActivityTokens) async throws -> PushPass {
        let change: (inout PushPass) throws -> Void = { pass in
            if let token = tokens.pushToStart { pass.cardStart = try Self.address(pass.cardStart, for: token) }
            if tokens.selectedActivityID == nil { pass.cardUpdate = nil }
            else if let token = tokens.updateToken { pass.cardUpdate = try Self.address(pass.cardUpdate, for: token) }
        }
        guard let pass = try storage.read().passes.first(where: { $0.id == id }) else { throw CancellationError() }
        if pass.saved {
            var next = pass
            try change(&next)
            if next == pass { return pass }
        }
        return try await send(pass.connection, canAsk: false, change)
    }

    private func send(_ connection: UUID, canAsk: Bool, _ change: (inout PushPass) throws -> Void) async throws -> PushPass {
        let all = try storage.read()
        if let wait = all.passWait, wait.left(at: now()) > 0 { throw PushService.Unavailable() }
        var pass = try all.passes.first { $0.connection == connection } ?? Self.make(for: connection)
        try change(&pass)
        var known = 0
        // An address that the service refuses as old or closed gets a new number or a new pass.
        for _ in 0..<3 {
            let token = pass.alert?.token
            let proof = try storage.read().proof.flatMap { $0.token == token ? $0.value : nil }
            if pass.takenToken != token, proof == nil {
                throw WaitsForProof(asked: canAsk ? try await askForProof(token) : false)
            }
            if let refusedPass, refusedPass.until > now(), refusedPass.proof == proof, Self.sameContent(refusedPass.pass, pass) {
                throw Refused()
            }
            // The service refuses a pass that it does not know if the revision is above 1.
            let isNew = pass.takenToken == nil && pass.revision <= 1 && known == 0
            pass.revision = isNew ? 1 : max(pass.revision, known) + 1
            pass.saved = false
            try save(pass)
            putting.append(pass.id)
            let answer = await service.put(pass, proof: proof)
            putting.remove(at: putting.firstIndex(of: pass.id)!)
            // The person can turn notifications off, or change something else, during the request.
            guard let current = try storage.read().passes.first(where: { $0.id == pass.id }) else {
                // The service can take this request after the delete.
                Task { await sendDeletes() }
                throw CancellationError()
            }
            let sent = pass
            pass = current
            switch answer {
            case .saved:
                guard current == sent else { return sent }
                pass.saved = true
                pass.takenToken = token
                pass.renewedAt = now()
                forgetFaults()
                try save(pass)
                return pass
            case .oldRevision(let revision):
                known = revision
            case .closed, .wrongKey:
                let new = try Self.make(for: connection)
                pass = PushPass(id: new.id, phoneKey: new.phoneKey, messageKey: new.messageKey, connection: connection,
                                alert: try current.alert.map { try Self.address(nil, for: $0.token) },
                                cardStart: try current.cardStart.map { try Self.address(nil, for: $0.token) },
                                cardUpdate: try current.cardUpdate.map { try Self.address(nil, for: $0.token) })
                known = 0
            case .proofNeeded:
                try dropProof(proof)
                throw WaitsForProof(asked: canAsk ? try await askForProof(token) : false)
            case .unavailable(let seconds):
                countFault(seconds)
                if let seconds {
                    var all = try storage.read()
                    if seconds > all.passWait?.left(at: now()) ?? 0 {
                        all.passWait = PushWait(since: now(), seconds: seconds)
                        try storage.write(all)
                    }
                }
                throw PushService.Unavailable()
            case .refused, .deleted, .asked:
                pushLog.error("The push service refused a pass.")
                refusedPass = (sent, proof, now().addingTimeInterval(Self.afterRefusal))
                throw Refused()
            }
        }
        countFault()
        throw PushService.Unavailable()
    }

    private static func sameContent(_ pass: PushPass, _ other: PushPass) -> Bool {
        pass.id == other.id && pass.alert == other.alert && pass.cardStart == other.cardStart && pass.cardUpdate == other.cardUpdate
    }

    private func save(_ pass: PushPass) throws {
        var all = try storage.read()
        all.passes.removeAll { $0.connection == pass.connection }
        all.passes.append(pass)
        try storage.write(all)
    }

    // MARK: Wait

    /// The service can state a wait. Without one the app waits a minute, and each further fault
    /// doubles the wait up to an hour.
    func countFault(_ stated: Double? = nil) {
        faults += 1
        let doubles = stated == nil ? faults - 1 : faults - 2
        let own = doubles < 0 ? 0 : min(60 * pow(2, Double(doubles)), 3_600)
        aloneAfter = now().addingTimeInterval(max(own, stated ?? 0))
    }

    private func forgetFaults() {
        faults = 0
        aloneAfter = .distantPast
    }

    /// Seconds until the app can try again by itself with this Apple token.
    func waitLeft(for token: String) -> Double {
        let all = (try? storage.read()) ?? PushPasses(), now = now()
        var waits = [aloneAfter.timeIntervalSince(now), all.passWait?.left(at: now) ?? 0]
        if let proof = all.proof, proof.token == token, proof.value == nil {
            waits.append(proof.left(at: now))
            if let refusedProof, refusedProof.token == token { waits.append(refusedProof.until.timeIntervalSince(now)) }
        }
        return max(0, waits.max() ?? 0)
    }

    // MARK: Proof

    var waitsForProof: Bool { (try? storage.read().proof).map { $0.value == nil } ?? false }

    /// It takes only an answer to a question. The first value stays until the service refuses it.
    func take(proof value: String) {
        guard waitsForProof, var all = try? storage.read() else { return }
        all.proof?.value = value
        try? storage.write(all)
    }

    private func dropProof(_ value: String?) throws {
        var all = try storage.read()
        guard all.proof?.value == value else { return }
        all.proof?.value = nil
        try storage.write(all)
    }

    /// True when Apple can bring the proof soon.
    private func askForProof(_ token: String?) async throws -> Bool {
        guard let token else { return false }
        if let refusedProof, refusedProof.token == token, refusedProof.until > now() { return false }
        var all = try storage.read()
        if let last = all.proof, last.token == token, last.left(at: now()) > 0 { return last.asked.addingTimeInterval(60) > now() && last.wait == PushProof.usualWait }
        all.proof = PushProof(token: token, asked: now())
        try storage.write(all)
        switch await service.askForProof(token: token) {
        case .asked:
            forgetFaults()
            return true
        case .unavailable(let seconds):
            countFault(seconds)
            all = try storage.read()
            if all.proof?.token == token {
                all.proof?.wait = seconds ?? 0
                try storage.write(all)
            }
            if seconds == nil { throw PushService.Unavailable() }
        default:
            pushLog.error("The push service refused the question for a proof.")
            refusedProof = (token, now().addingTimeInterval(Self.afterRefusal))
        }
        return false
    }

    // MARK: Delete

    /// Puts passes on the delete list. `sendDeletes` tells the service. It returns the passes that
    /// end.
    @discardableResult func retire(where leaves: (_ connection: UUID) -> Bool) throws -> [PushPass] {
        var all = try storage.read()
        let left = all.passes.filter { leaves($0.connection) }
        guard !left.isEmpty else { return [] }
        all.passes.removeAll { left.contains($0) }
        all.deletes += left.map { PushPassDelete(id: $0.id, phoneKey: $0.phoneKey) }
        try storage.write(all)
        return left
    }

    func waitsForDelete(_ passID: String) -> Bool {
        ((try? storage.read()) ?? PushPasses()).deletes.contains { $0.id == passID }
    }

    /// True until the service deleted the pass, and while nobody can know.
    func canStillSend(_ passID: String) -> Bool {
        guard let all = try? storage.read() else { return true }
        return all.passes.contains { $0.id == passID } || all.deletes.contains { $0.id == passID }
    }

    /// Each entry stays until the service answers.
    func sendDeletes() async {
        while let sending { await sending.value }
        let time = now()
        guard let deletes = try? storage.read().deletes.filter({ (deleteAfter[$0.id] ?? .distantPast) <= time }), !deletes.isEmpty else { return }
        let task = Task {
            defer { sending = nil }
            for entry in deletes {
                // A pass that is still on its way can arrive after this delete, so the entry stays.
                let early = putting.contains(entry.id)
                switch await service.delete(entry) {
                case .deleted where early: break
                case .deleted, .wrongKey:
                    guard var all = try? storage.read() else { return }
                    all.deletes.removeAll { $0 == entry }
                    try? storage.write(all)
                case .unavailable(let seconds):
                    if let seconds { deleteAfter[entry.id] = now().addingTimeInterval(seconds) }
                default:
                    pushLog.error("The push service refused the delete of a pass.")
                    deleteAfter[entry.id] = now().addingTimeInterval(Self.afterRefusal)
                }
            }
        }
        sending = task
        await task.value
    }

    // MARK: Secrets

    nonisolated private static func make(for connection: UUID) throws -> PushPass {
        PushPass(id: try secret(16), phoneKey: try secret(32), messageKey: try secret(32), connection: connection)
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
