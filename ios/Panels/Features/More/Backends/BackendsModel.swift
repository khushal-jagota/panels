import Foundation
import Observation

struct BackendCardRequests: Sendable {
    var cards: @Sendable (_ machineID: String, _ refresh: Bool) async throws -> [BackendCard]
    var update: @Sendable (_ backend: String, _ machineID: String) async throws -> BackendUpdate
    var queued: @Sendable (_ backend: String, _ machineID: String, _ updateID: String, _ cancel: Bool) async throws -> BackendUpdate
    var pause: @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }

    static func live(_ client: APIClient) -> Self {
        .init(cards: { try await client.backendCards(machineID: $0, refresh: $1) },
              update: { try await client.updateBackend($0, machineID: $1) },
              queued: { try await client.queuedBackendUpdate($0, machineID: $1, updateID: $2, cancel: $3) })
    }
}

@MainActor @Observable final class BackendsModel {
    let machineID: String
    private(set) var cards: [String: [BackendCard]] = [:]
    private(set) var refreshing = false
    private(set) var checkError: String?
    private(set) var updating: Set<String> = []
    private(set) var results: [String: BackendUpdate] = [:]
    private(set) var queueErrors: [String: String] = [:]
    @ObservationIgnored var ended: @MainActor (BackendUpdate) -> Void = { _ in }
    @ObservationIgnored private var queues: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var requests: BackendCardRequests?
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private var readAgain = false

    init(machineID: String) { self.machineID = machineID }

    var own: [BackendCard]? { cards[machineID] }

    func open(_ requests: BackendCardRequests, others: [String]) async {
        self.requests = requests
        async let own: Void = refresh()
        await withTaskGroup(of: Void.self) { group in
            for id in others where id != machineID && cards[id] == nil { group.addTask { await self.reload(id) } }
        }
        await own
    }

    /// The read has its own task: a view that goes away or reconnects cancels only its wait.
    func refresh() async {
        guard let requests else { return }
        // A login or an update that ends during a read makes that read old.
        if let reading { readAgain = true; return await reading.value }
        refreshing = true
        let read = Task { await self.read(requests) }
        reading = read
        await read.value
    }

    private func read(_ requests: BackendCardRequests) async {
        repeat {
            readAgain = false
            do {
                for refresh in [false, true] {
                    show(try await requests.cards(machineID, refresh), on: machineID, refreshed: refresh)
                    if !readAgain { followQueued() }
                }
                while !readAgain, !Task.isCancelled, own?.contains(where: { card in
                    card.readiness?.models.loading == true || card.accounts?.contains { $0.readiness?.models.loading == true } == true
                }) == true {
                    await requests.pause(.seconds(1))
                    if !readAgain && !Task.isCancelled { show(try await requests.cards(machineID, false), on: machineID, refreshed: false) }
                }
                checkError = nil
            } catch {
                let slow = (error as? URLError)?.code == .timedOut
                checkError = slow ? "The selected machine did not answer." : ServerReadFailure.note(error)
            }
        } while readAgain
        reading = nil
        refreshing = false
    }

    private func show(_ read: [BackendCard], on id: String, refreshed: Bool) {
        let missing = (cards[id] ?? []).filter { !$0.installed }
        cards[id] = read.map { card in
            guard !card.installed, card.installFailure == nil, !refreshed else { return card }
            var card = card
            card.installFailure = missing.first { $0.backendKey == card.backendKey }?.installFailure
            return card
        }
        guard id == machineID else { return }
        for card in read where card.installed && missing.contains(where: { $0.backendKey == card.backendKey }) { dropFailure(card.backendKey) }
    }

    func dropFailure(_ key: String) {
        if results[key]?.outcome == "failed" { results[key] = nil }
    }

    private func followQueued() {
        for card in own ?? [] where !updating.contains(card.backendKey) {
            if let pending = card.pendingUpdate, pending.outcome == "queued" { follow(card.backendKey, pending) }
        }
    }

    func reload(_ id: String) async {
        if id == machineID { return await refresh() }
        if let read = try? await requests?.cards(id, false) { show(read, on: id, refreshed: false) }
    }

    func update(_ key: String) {
        guard let requests, updating.insert(key).inserted else { return }
        results[key] = nil
        Task {
            do {
                let result = try await requests.update(key, machineID)
                if result.outcome == "queued" { follow(key, result) } else { await finish(key, result) }
            } catch {
                // The app can go to the background while the machine updates. Then nobody knows the end.
                let lost = ServerActionFailure.mayBeDone(error)
                await finish(key, .init(outcome: lost ? "unknown" : "failed", detail: lost ? "Not confirmed. The version above is the newest reading." : ServerActionFailure.message(error)))
            }
        }
    }

    func cancelUpdate(_ key: String) {
        queues[key]?.cancel()
        queues[key] = Task { await checkQueue(key, cancel: true) }
    }

    private func follow(_ key: String, _ result: BackendUpdate) {
        guard let requests else { return }
        results[key] = result
        updating.insert(key)
        queues[key]?.cancel()
        queues[key] = Task { [weak self] in
            await requests.pause(.seconds(5))
            if !Task.isCancelled { await self?.checkQueue(key, cancel: false) }
        }
    }

    private func checkQueue(_ key: String, cancel: Bool) async {
        guard let requests, let current = results[key], current.outcome == "queued", let id = current.updateId else { return }
        do {
            let result = try await requests.queued(key, machineID, id, cancel)
            guard results[key] == current else { return }
            queueErrors[key] = nil
            if result.outcome == "queued" { follow(key, result) } else { await finish(key, result) }
        } catch {
            guard results[key] == current, !Task.isCancelled else { return }
            if !cancel, let refusal = error as? APIError, refusal.status == 409 {
                return await finish(key, .init(outcome: "failed", detail: refusal.message))
            }
            queueErrors[key] = cancel ? "Could not confirm cancellation. Checking again…" : "Could not read the queue. Checking again…"
            follow(key, current)
        }
    }

    private func finish(_ key: String, _ result: BackendUpdate) async {
        queues[key] = nil
        queueErrors[key] = nil
        results[key] = result
        // Before the read: after a lost answer the new card can name this update as queued.
        updating.remove(key)
        ended(result)
        // A failed command can still change the installation.
        if result.outcome != "cancelled" { await refresh() }
    }

    func close() {
        for (key, task) in queues { task.cancel(); updating.remove(key) }
        queues = [:]
    }
}
