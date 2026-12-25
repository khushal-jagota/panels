import Foundation
import Observation

struct ManagerRetirementFacts: Equatable, Sendable {
    struct Holder: Equatable, Identifiable, Sendable { let id: String; let title: String }
    let title: String
    let open: Int
    let done: Int
    let others: [Holder]
    let blocks: [String]
    let confirmation: String?
    var ticketIDs: [String] = []
    var total: Int { open + done }
}

enum ManagerTicketFate: Equatable, Sendable {
    case move(to: String)
    case delete(confirmation: String)
}

enum ManagerRetirementWords {
    static let holderLeft = "The chosen Manager is no longer available."
    static let lostConnection = "Regular Staff lost the connection. Check the Manager before you try again."
    private static let namedBlocks = 3

    static func tickets(_ count: Int, _ kind: String = "") -> String {
        "\(count) \(kind.isEmpty ? "" : kind + " ")\(count == 1 ? "task" : "tasks")"
    }
    static func question(_ facts: ManagerRetirementFacts) -> String {
        "Delete “\(InlineMarkdown.label(facts.title))”?"
    }
    static let explanation = "This permanently deletes the Manager, its schedules, its page and its files. You can no longer open its chat."
    static func count(_ facts: ManagerRetirementFacts) -> String {
        if facts.open > 0, facts.done > 0 { return "It has \(facts.open) unfinished and \(facts.done) done tasks." }
        return "It has \(facts.open > 0 ? tickets(facts.open, "unfinished") : tickets(facts.done, "done"))."
    }
    static let workersGoOn = "Unfinished tasks keep going."
    static func ticketsGone(_ facts: ManagerRetirementFacts) -> String {
        let one = facts.total == 1
        return "This \(facts.open > 0 ? "stops and deletes" : "deletes") the \(one ? "task" : "tasks"). \(one ? "Its" : "Their") files and any unpushed work are gone for good."
    }
    static func unblocks(_ facts: ManagerRetirementFacts) -> String? {
        guard !facts.blocks.isEmpty else { return nil }
        let named = facts.blocks.prefix(namedBlocks).map { "“\(InlineMarkdown.label($0))”" }.joined(separator: ", ")
        let rest = facts.blocks.count - namedBlocks
        return "This removes a block on \(named)\(rest > 0 ? " and \(rest) more" : ""). Work can start if all other checks pass."
    }
    static let unknown = (title: "Deletion status unknown",
                          detail: "The app did not get the result, and the server can still be at work. Check again to see if the Manager is gone.")
    static func archivedDay(_ archivedAt: Double, now: Date = .now, calendar: Calendar = .current, locale: Locale = .current) -> String {
        let date = Date(timeIntervalSince1970: archivedAt)
        var style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).day().month(.wide)
        if !calendar.isDate(date, equalTo: now, toGranularity: .year) { style = style.year() }
        return date.formatted(style)
    }
    static func archived(_ archivedAt: Double, done: Int, now: Date = .now, calendar: Calendar = .current, locale: Locale = .current) -> String {
        "Archived " + archivedDay(archivedAt, now: now, calendar: calendar, locale: locale) + (done == 0 ? "" : ", " + tickets(done, "done"))
    }
}

struct DeletedManager: Equatable, Sendable {
    let id: String
    let ticketIDs: [String]
}

struct ArchivedManagers: Decodable, Sendable {
    struct Row: Decodable, Identifiable, Sendable {
        let id: String
        let title: String
        let archivedAt: Double?
        let ticketNeeds: [String: Int]?
        var done: Int { ticketNeeds?["done"] ?? 0 }
    }
    let managers: [Row]
}
extension ManagerResources {
    static let archived = ResourceRegistration<ArchivedManagers>(key: "/api/managers?detail=full&archived=true", versioned: false,
                                                                 signalRefreshInterval: ResourceLimits.fallbackSeconds)
}

/// The home's own failure body. A proxy that answers in its place sends none.
private struct ManagerFailure: Decodable {
    struct Reason: Decodable { let code: String; let message: String }
    let error: Reason
}

/// The server answered and said no. Any other failure is a lost answer, which proves nothing.
struct ManagerRefusal: LocalizedError, Equatable {
    var code: String? = nil
    let message: String
    var errorDescription: String? { message }
}

extension APIClient {
    enum ManagerRead: Equatable { case exists(archived: Bool), gone, refused(String), noAnswer }
    enum ManagerRetirementRead: Equatable { case facts(ManagerRetirementFacts), gone, refused(String), noAnswer }
    private static let managerList = "/api/managers"
    private struct OwnManager: Decodable { let title: String; let archivedAt: Double?; let ticketNeeds: [String: Int] }

    /// It does not wait for an archive or a delete that runs.
    func readManager(_ id: String) async -> ManagerRead {
        do { return .exists(archived: try await ownManager(id).archivedAt != nil) }
        catch let refusal as ManagerRefusal { return refusal.code == "not_found" ? .gone : .refused(refusal.message) }
        catch { return .noAnswer }
    }

    func readManagerRetirement(_ id: String) async -> ManagerRetirementRead {
        struct Manager: Decodable { let id: String; let title: String; let settled: Bool? }
        struct List: Decodable { let managers: [Manager] }
        struct Block: Decodable { let title: String }
        struct Preview: Decodable { let title: String; let open: Int; let done: Int; let blocks: [Block]; let confirmation: String }
        do {
            _ = try await ownManager(id)
            async let list: List = managerAnswer(Self.managerList, query: [.init(name: "detail", value: "full")])
            async let ticketIDs = managerTicketIDs(id)
            // A delete shows only what its confirmation covers, all from one read.
            let preview: Preview = try await managerAnswer("\(Self.managerList)/\(id)/deletion", timeout: RequestLimits.ticketMaintenance)
            let others = try await list.managers.filter { $0.id != id && $0.settled != true }
            return .facts(ManagerRetirementFacts(
                title: preview.title, open: preview.open, done: preview.done,
                others: others.map { .init(id: $0.id, title: $0.title) },
                blocks: preview.blocks.map(\.title), confirmation: preview.confirmation, ticketIDs: await ticketIDs))
        } catch let refusal as ManagerRefusal {
            // The preview waits for a delete that runs, and then finds no Manager.
            return refusal.code == "not_found" ? .gone : .refused(refusal.message)
        } catch { return .noAnswer }
    }

    private func managerTicketIDs(_ id: String) async -> [String] {
        struct Page: Decodable { struct Ticket: Decodable { let id: String }; let tickets: [Ticket] }
        let page: Page? = try? await managerAnswer("\(Self.managerList)/\(id)/workspace")
        return page?.tickets.map(\.id) ?? []
    }

    func ticketIsGone(_ id: String) async -> Bool {
        struct Found: Decodable {}
        do { let _: Found = try await managerAnswer("/api/tickets", query: [.init(name: "detail", value: "full"), .init(name: "id", value: id)], timeout: RequestLimits.short) }
        catch let refusal as ManagerRefusal { return refusal.code == "not_found" }
        catch {}
        return false
    }

    /// One press, and the unfinished Workers go to The Boss. The answer is nil when the Manager is
    /// archived or gone. A lost answer proves nothing, and the server can still be stopping the
    /// Manager, so the app looks several times before it reports a failure.
    func archiveManager(_ id: String, pause: @Sendable () async -> Void = { try? await Task.sleep(for: .seconds(3)) }) async -> String? {
        struct Done: Decodable {}
        let failure: String
        var looks = 6
        do {
            let _: Done = try await managerAnswer("\(Self.managerList)/\(id)/archive", method: "POST",
                                                  body: JSONEncoder().encode(["tickets_to": "chief"]), timeout: RequestLimits.transfer)
            return nil
        } catch let refusal as ManagerRefusal { failure = refusal.message; looks = 1 }
        catch { failure = ManagerRetirementWords.lostConnection }
        for look in 0..<looks {
            if look > 0 { await pause() }
            switch await readManager(id) {
            case .exists(archived: true), .gone: return nil
            case .exists, .refused, .noAnswer: continue
            }
        }
        return failure
    }

    func deleteManager(_ id: String, tickets fate: ManagerTicketFate) async throws -> [String] {
        struct Receipt: Decodable { let deletedTicketIds: [String] }
        let query: [URLQueryItem] = switch fate {
        case .move(let holder): [.init(name: "tickets_to", value: holder)]
        case .delete(let confirmation): [.init(name: "delete_tickets", value: "true"), .init(name: "confirmation", value: confirmation)]
        }
        let receipt: Receipt = try await managerAnswer("\(Self.managerList)/\(id)", query: query, method: "DELETE", timeout: RequestLimits.transfer)
        return receipt.deletedTicketIds
    }

    func restoreManager(_ id: String) async -> String? {
        struct Done: Decodable {}
        let failure: String
        do {
            let _: Done = try await managerAnswer("\(Self.managerList)/\(id)/restore", method: "POST")
            return nil
        } catch let refusal as ManagerRefusal { failure = refusal.message }
        catch { failure = ManagerRetirementWords.lostConnection }
        switch await readManager(id) {
        case .exists(archived: false): return nil
        case .exists, .gone, .refused, .noAnswer: return failure
        }
    }

    private func ownManager(_ id: String) async throws -> OwnManager {
        try await managerAnswer(Self.managerList, query: [.init(name: "detail", value: "full"), .init(name: "id", value: id)], timeout: RequestLimits.short)
    }

    /// Throws `ManagerRefusal` only for an answer of this server, or for a request that was never sent.
    private func managerAnswer<Answer: Decodable>(_ path: String, query: [URLQueryItem] = [], method: String = "GET",
                                                  body: Data? = nil, timeout: TimeInterval = RequestLimits.standard) async throws -> Answer {
        do {
            var request = try self.request(try url(path, query: query))
            request.httpMethod = method
            request.timeoutInterval = timeout
            if let body {
                request.httpBody = body
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            let (data, response) = try await self.data(for: request)
            do { try Self.validate(response, data: data) }
            catch {
                guard let failure = (try? Self.decoder().decode(ManagerFailure.self, from: data))?.error else { throw error }
                throw ManagerRefusal(code: failure.code, message: failure.message)
            }
            return try Self.decoder().decode(Answer.self, from: data)
        } catch let error as APIError where error.isUpdateRequired || error.status == 410 || error.status == 0 {
            throw ManagerRefusal(message: error.message)
        }
    }
}

/// An archive acts at the press. The Manager leaves the screen at once, and a failure brings it
/// back with the reason.
@MainActor @Observable final class ManagerArchives {
    private(set) var leaving: Set<String> = []
    private(set) var failures: [String: String] = [:]
    private var confirmed: Set<String> = []

    func archive(_ id: String, client: APIClient, pause: @escaping @Sendable () async -> Void = { try? await Task.sleep(for: .seconds(3)) },
                 archived: () async -> Void) async {
        guard !leaving.contains(id) else { return }
        failures[id] = nil; leaving.insert(id)
        if let failure = await client.archiveManager(id, pause: pause) {
            leaving.remove(id); failures[id] = failure
            return
        }
        confirmed.insert(id)
        await archived()
    }

    /// The lists can get the news after the answer, so a Manager stays hidden until they do.
    func forgetArchived(stillListed: Set<String>) {
        for id in confirmed.subtracting(stillListed) { forget(id) }
    }

    func forget(_ id: String) { confirmed.remove(id); leaving.remove(id); failures[id] = nil }
}

/// It sends one request for each press, and it never says that a request failed without an answer
/// of the server.
@MainActor @Observable final class ManagerRetirementModel {
    enum Phase: Equatable {
        case reading, unavailable(String), gone
        case question, working, checking, unknown
        case finished(ticketIDs: [String])
    }

    let managerID: String
    private(set) var phase: Phase = .reading
    private(set) var facts: ManagerRetirementFacts?
    private(set) var refusal: String?
    var deletesTickets = false
    private(set) var holder = "chief"
    private let client: APIClient
    private let pause: @Sendable () async -> Void
    private let finish: @MainActor ([String]) -> Void
    private static let checks = 6

    init(managerID: String, client: APIClient,
         pause: @escaping @Sendable () async -> Void = { try? await Task.sleep(for: .seconds(3)) },
         finish: @escaping @MainActor ([String]) -> Void = { _ in }) {
        self.managerID = managerID; self.client = client; self.pause = pause; self.finish = finish
    }

    func move(to holder: String) { self.holder = holder; deletesTickets = false }

    var busy: Bool { phase == .working || phase == .checking }
    var removesTickets: Bool { deletesTickets && (facts?.total ?? 0) > 0 }
    var progress: String {
        if phase == .checking { return "Checking…" }
        guard removesTickets, let facts else { return "Deleting Manager…" }
        return "\(facts.open > 0 ? "Stopping and deleting" : "Deleting") \(facts.total == 1 ? "task" : "tasks")…"
    }
    var confirmTitle: String {
        return removesTickets ? "Delete Manager and \(ManagerRetirementWords.tickets(facts?.total ?? 0))" : "Delete"
    }

    func open() async {
        guard phase == .reading else { return }
        switch await client.readManagerRetirement(managerID) {
        case .facts(let facts): self.facts = facts; phase = .question
        case .gone: phase = .gone
        case .refused(let message): phase = .unavailable(message)
        case .noAnswer: phase = .unavailable(ManagerRetirementWords.lostConnection)
        }
    }

    func submit() async {
        guard phase == .question, let facts else { return }
        phase = .working; refusal = nil
        do {
            let fate: ManagerTicketFate = removesTickets ? .delete(confirmation: facts.confirmation ?? "") : .move(to: holder)
            end(try await client.deleteManager(managerID, tickets: fate))
        } catch let refused as ManagerRefusal { await afterRefusal(refused.message) }
        catch { await check(times: Self.checks) }
    }

    /// The page can be gone by now, so the outcome goes to its owner and not to a view.
    private func end(_ ticketIDs: [String]) { phase = .finished(ticketIDs: ticketIDs); finish(ticketIDs) }

    /// Another delete finished before this question. Its pages leave with the sheet that says so.
    func left() {
        if phase == .gone { finish([]) }
    }

    /// One write removes the Manager with its Tickets, so one missing Ticket proves that all
    /// went.
    private func endAsGone() async {
        let tickets = facts?.ticketIDs ?? []
        var gone = false
        if let first = tickets.first { gone = await client.ticketIsGone(first) }
        end(gone ? tickets : [])
    }

    func checkAgain() async {
        guard phase == .unknown else { return }
        await check(times: 1)
    }

    /// The numbers can be old, and another device can have finished the same work.
    private func afterRefusal(_ message: String) async {
        switch await client.readManagerRetirement(managerID) {
        case .gone: await endAsGone()
        case .facts(let facts):
            self.facts = facts
            refusal = message
            if holder != "chief", !facts.others.contains(where: { $0.id == holder }) {
                holder = "chief"
                if !removesTickets { refusal = ManagerRetirementWords.holderLeft }
            }
            phase = .question
        case .refused: refusal = message; phase = .question
        case .noAnswer: await check(times: Self.checks)
        }
    }

    /// Only reads. A Manager that is still there proves nothing, because the server can still be at work.
    private func check(times: Int) async {
        phase = .checking
        for attempt in 0..<times {
            if attempt > 0 { await pause() }
            switch await client.readManager(managerID) {
            case .gone: await endAsGone(); return
            case .exists, .refused, .noAnswer: continue
            }
        }
        phase = .unknown
    }
}
