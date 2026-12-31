import Foundation
import Observation

struct BackendSignInRequests: Sendable {
    var install: @Sendable (_ machineID: String, _ installID: String) async throws -> BackendUpdate
    var start: @Sendable (_ machineID: String) async throws -> BackendSignIn
    var read: @Sendable (_ machineID: String) async throws -> BackendSignIn?
    var cancel: @Sendable (_ machineID: String, _ session: String) async throws -> BackendSignIn?
    var answer: @Sendable (_ machineID: String, _ session: String, _ text: String) async throws -> BackendSignIn?
    var signOut: @Sendable (_ machineID: String) async throws -> Void
    /// The home keeps the old login after a sign-out that got no answer.
    var login: @Sendable (_ machineID: String) async throws -> BackendCard.Login?
    var pause: @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }

    static func live(_ client: APIClient, row: BackendRow) -> Self {
        let key = row.backend, account = row.requestAccount, named = row.account
        return .init(install: { try await client.installBackend(key, machineID: $0, installID: $1) },
              start: { try await client.startBackendSignIn(key, account: account, machineID: $0) },
              read: { try await client.backendSignIn(key, account: account, machineID: $0) },
              cancel: { try await client.cancelBackendSignIn(key, account: account, machineID: $0, session: $1) },
              answer: { try await client.answerBackendSignIn(key, account: account, machineID: $0, session: $1, text: $2) },
              signOut: { try await client.signOutBackend(key, account: account, machineID: $0) },
              login: {
                  let card = try await client.backendCards(machineID: $0, refresh: true).first { $0.backendKey == key }
                  return (named.flatMap { account in card.map { $0.card(for: account) } } ?? card)?.login
              })
    }
}

@MainActor @Observable final class BackendSignInRun {
    enum Status: Equatable { case queued, installing, signingOut, signingIn, done, failed }
    struct Step: Identifiable, Equatable {
        let id: String
        let name: String
        let installs: Bool
        var status = Status.queued
        var detail: String?
        var installFailed = false
    }
    private(set) var steps: [Step]
    private(set) var current: Int?
    private(set) var signIn: BackendSignIn?
    private(set) var busy = false
    private(set) var error: String?
    private(set) var finished = false

    private let backend: String
    private let action: BackendSignInAction
    private let requests: BackendSignInRequests
    private let reload: (String) async -> Void
    private var left = false
    /// A change by the person is newer than a read that was on its way.
    private var generation = 0

    init(backend: String, action: BackendSignInAction, machines: [BackendMachine], requests: BackendSignInRequests, reload: @escaping (String) async -> Void) {
        self.backend = backend; self.action = action; self.requests = requests; self.reload = reload
        steps = machines.map { Step(id: $0.machineID, name: $0.name, installs: action == .signIn && !$0.card.installed) }
    }

    func run() async {
        for index in steps.indices {
            if left { return }
            await runStep(index)
        }
        if !left { finished = true }
    }

    private func runStep(_ index: Int) async {
        let machine = steps[index].id
        if steps[index].installs {
            steps[index].status = .installing
            do { try await install(on: machine) } catch {
                steps[index].status = .failed; steps[index].installFailed = true
                steps[index].detail = "Not installed. " + ServerActionFailure.message(error)
                return await reload(machine)
            }
            if left { return await reload(machine) }
        }
        if action != .signIn {
            steps[index].status = .signingOut
            do { try await requests.signOut(machine) } catch {
                if !(await goesOn(after: error, on: machine)) {
                    let reason = ServerActionFailure.message(error)
                    let lost = [ServerActionFailure.notDone, ServerActionFailure.notConfirmed].contains(reason)
                    steps[index].status = .failed; steps[index].detail = lost ? reason : "Not signed out. " + reason
                    return await reload(machine)
                }
            }
            if action == .signOut { steps[index].status = .done; steps[index].detail = "Signed out." }
            if action == .signOut || left { return await reload(machine) }
        }
        steps[index].status = .signingIn
        current = index
        let result = await signIn(on: machine)
        signIn = nil; error = nil; busy = false; current = nil
        if let result, !left { steps[index].status = result.done ? .done : .failed; steps[index].detail = result.detail }
        await reload(machine)
    }

    private struct InstallEnded: LocalizedError { let errorDescription: String? }

    /// The machine owns the install, so it goes on without this phone. A lost answer only repeats
    /// the question, with the same number.
    private func install(on machine: String) async throws {
        let id = UUID().uuidString.lowercased()
        var first = true, unanswered: TimeInterval = 0
        while !left {
            let asked = Date.now
            var answer: BackendUpdate?
            do { answer = try await requests.install(machine, id) } catch {
                // A 503 to the first question says that the machine never got it.
                if let refusal = error as? APIError, !refusal.homeDidNotAnswer, (400..<500).contains(refusal.status) || (first && refusal.status == 503) { throw error }
            }
            first = false
            if let answer, answer.outcome != "queued" {
                if ["failed", "cancelled"].contains(answer.outcome) { throw InstallEnded(errorDescription: answer.detail) }
                return
            }
            if left { return }
            await requests.pause(.seconds(3))
            // A phone that slept says nothing about the machine, so one turn counts at most its own limit.
            unanswered = answer == nil ? unanswered + min(Date.now.timeIntervalSince(asked), 103) : 0
            if unanswered >= 600 {
                throw InstallEnded(errorDescription: "This machine has not answered for ten minutes. The install can still finish. Look here again later.")
            }
        }
    }

    /// A sign-out that got no answer can still happen, so the login on the machine decides.
    private func goesOn(after error: any Error, on machine: String) async -> Bool {
        guard ServerActionFailure.mayBeDone(error) else { return false }
        var login: BackendCard.Login?
        for wait in [0, 5, 10] where !left {
            if wait > 0 { await requests.pause(.seconds(wait)) }
            login = (try? await requests.login(machine)) ?? login
            if login == .out { return true }
        }
        // A new sign-in replaces a login that nobody can read. One that still stands stays.
        if case .in = login { return false }
        return action == .switchAccount
    }

    private func signIn(on machine: String) async -> (done: Bool, detail: String)? {
        do { signIn = try await start(on: machine) } catch { return (false, ServerActionFailure.message(error)) }
        while !left, let shown = signIn, shown.isPending {
            let began = generation
            for _ in 0..<8 where !left && (busy || began == generation) { await requests.pause(.milliseconds(250)) }
            guard !left, !busy, signIn?.isPending == true else { continue }
            let asked = generation
            do {
                let read = try await requests.read(machine)
                guard !left, asked == generation else { continue }
                // The home restarted without it. An old code must not stay on the screen.
                signIn = read ?? .init(sessionId: shown.sessionId, state: "ended", accountLabel: nil)
            } catch { continue }
        }
        guard !left, let signIn else { return nil }
        return (signIn.state == "confirmed", signIn.outcome)
    }

    func cancel() { change { try await $0.cancel($1, $2) } }

    func submit(_ text: String) {
        guard signIn?.state == "awaiting_return_url" else { return }
        change { try await $0.answer($1, $2, text) }
    }

    private func change(_ send: @escaping @Sendable (BackendSignInRequests, String, String) async throws -> BackendSignIn?) {
        guard !busy, let current, let shown = signIn, shown.isPending else { return }
        busy = true; error = nil; generation += 1
        let machine = steps[current].id, requests = requests
        Task {
            do {
                let answer = try await send(requests, machine, shown.sessionId)
                if !left, signIn?.sessionId == shown.sessionId { signIn = answer ?? .init(sessionId: shown.sessionId, state: "ended", accountLabel: nil) }
            } catch { if !left { self.error = ServerActionFailure.message(error) } }
            generation += 1; busy = false
        }
    }

    /// The sign-in page in the browser does not close the sheet, so approving there cancels nothing.
    func leave() {
        guard !left else { return }
        left = true
        if let installing = steps.first(where: { $0.status == .installing }) { Task { await reload(installing.id) } }
        guard let current, let signIn, signIn.isPending else { return }
        let machine = steps[current].id
        self.signIn = nil
        Task { try? await inTurn(machine) { await self.cancelUnseen(machine, signIn.sessionId) } }
    }

    /// The home answers a start with the sign-in that already runs there, and another device can
    /// show that one. So this reads first, and a late answer cancels only a sign-in that is new.
    private func start(on machine: String) async throws -> BackendSignIn {
        try await inTurn(machine) { [self] in
            var before: String?, known = true
            do { before = try await requests.read(machine)?.sessionId } catch { known = false }
            if let lost = Self.lostStarts[turnKey(machine)], lost.until > .now { before = lost.before; known = true }
            if left { throw CancellationError() }
            let sent = Date.now, answer: BackendSignIn
            do { answer = try await requests.start(machine) } catch {
                if known, ServerActionFailure.mayBeDone(error) { cancelLostStart(machine, .init(before: before, until: min(Date.now + 70, sent + 130))) }
                throw error
            }
            Self.lostStarts[turnKey(machine)] = nil
            if left, known, before != answer.sessionId, answer.isPending { await cancelUnseen(machine, answer.sessionId) }
            return answer
        }
    }

    private struct LostStart {
        let id = UUID()
        let before: String?
        /// A locked phone holds the waits. A sign-in that is found after this time can be from another device.
        let until: Date
    }
    private static var lostStarts: [String: LostStart] = [:]

    /// A start that got no answer can still open a sign-in, which nothing shows. The next start
    /// that answers ends the search, because its sheet shows that sign-in.
    private func cancelLostStart(_ machine: String, _ lost: LostStart) {
        let key = turnKey(machine)
        Self.lostStarts[key] = lost
        Task {
            for wait in [2, 10, 20, 30] {
                await requests.pause(.seconds(wait))
                let done = try? await inTurn(machine) { [self] in
                    guard Self.lostStarts[key]?.id == lost.id, lost.until > .now else { return true }
                    guard let found = try? await requests.read(machine), found.sessionId != lost.before else { return false }
                    if found.isPending { await cancelUnseen(machine, found.sessionId) }
                    return true
                }
                if done == true { break }
            }
            if Self.lostStarts[key]?.id == lost.id { Self.lostStarts[key] = nil }
        }
    }

    /// Tries again when the cancel is lost. The home ends a sign-in by itself if none arrives.
    private func cancelUnseen(_ machine: String, _ session: String) async {
        for wait in [0, 2, 10, 20] {
            if wait > 0 { await requests.pause(.seconds(wait)) }
            do { _ = try await requests.cancel(machine, session); return }
            catch let error as APIError where (400..<500).contains(error.status) { return }
            catch { continue }
        }
    }

    private func turnKey(_ machine: String) -> String { machine + "|" + backend }

    /// One start or late cancel at a time for a backend on a machine, across sheets. The late
    /// cancel of an old sheet cannot end the sign-in of a new one.
    private static var turns: [String: Task<Void, Never>] = [:]
    private func inTurn<Value: Sendable>(_ machine: String, _ work: @escaping @MainActor () async throws -> Value) async throws -> Value {
        let key = turnKey(machine), before = Self.turns[key]
        let turn = Task { @MainActor in await before?.value; return try await work() }
        Self.turns[key] = Task { _ = try? await turn.value }
        return try await turn.value
    }
}
