import Foundation
import Observation

/// The two ways that a Manager leaves the sidebar, each with its own question.
enum ManagerRetirement: String, Identifiable, Sendable {
    case archive, delete
    var id: String { rawValue }
}

/// What the question shows, from one round of reads.
struct ManagerRetirementFacts: Equatable, Sendable {
    struct Holder: Equatable, Identifiable, Sendable { let id: String; let title: String }
    let title: String
    let archived: Bool
    let open: Int
    let done: Int
    /// The active Managers that can take the Tickets.
    let others: [Holder]
    /// Open Tickets outside the Manager that lose their last blocker.
    let blocks: [String]
    /// The server's code for the Tickets and blocks of these numbers.
    let confirmation: String?
    /// The Tickets of a delete, for the pages that must leave when the answer is lost.
    var ticketIDs: [String] = []
    var total: Int { open + done }
}

/// Where the open Tickets of an archive go, or all Tickets of a delete.
enum ManagerTicketFate: Equatable, Sendable {
    /// `chief`, or a Manager's ID.
    case move(to: String)
    case delete(confirmation: String)
}

/// The words of the web's dialog.
enum ManagerRetirementWords {
    static let holderLeft = "The chosen Manager is no longer available."
    static let lostConnection = "Regular Staff lost the connection. Check the Manager before you try again."
    private static let namedBlocks = 3

    static func tickets(_ count: Int, _ kind: String = "") -> String {
        "\(count) \(kind.isEmpty ? "" : kind + " ")\(count == 1 ? "Ticket" : "Tickets")"
    }
    static func question(_ action: ManagerRetirement, _ facts: ManagerRetirementFacts) -> String {
        "\(action == .archive ? "Archive" : "Delete") “\(InlineMarkdown.label(facts.title))”?"
    }
    static func explanation(_ action: ManagerRetirement, _ facts: ManagerRetirementFacts) -> String {
        guard action == .archive else {
            return "This permanently deletes the Manager, its schedules, its page and its files. You can no longer open its chat."
        }
        let stays = facts.done == 0 ? "Its chat, page and files stay." : "Its chat, page, files and \(tickets(facts.done, "done")) stay."
        return "It stops and leaves the sidebar. \(stays) You can restore it from Settings."
    }
    static func count(_ facts: ManagerRetirementFacts) -> String {
        if facts.open > 0, facts.done > 0 { return "It has \(facts.open) open and \(facts.done) done Tickets." }
        return "It has \(facts.open > 0 ? tickets(facts.open, "open") : tickets(facts.done, "done"))."
    }
    static func workersGoOn(_ action: ManagerRetirement, _ facts: ManagerRetirementFacts) -> String {
        if action == .delete { return "Workers on open Tickets keep going." }
        return facts.open == 1 ? "Its Worker keeps going." : "Their Workers keep going."
    }
    static func ticketsGone(_ facts: ManagerRetirementFacts) -> String {
        (facts.open > 0 ? "This stops their Workers. " : "") + "The Tickets, their files and any unpushed work are gone for good."
    }
    static func unblocks(_ facts: ManagerRetirementFacts) -> String? {
        guard !facts.blocks.isEmpty else { return nil }
        let named = facts.blocks.prefix(namedBlocks).map { "“\(InlineMarkdown.label($0))”" }.joined(separator: ", ")
        let rest = facts.blocks.count - namedBlocks
        return "This removes a block on \(named)\(rest > 0 ? " and \(rest) more" : ""). Work can start if all other checks pass."
    }
    static func unknown(_ action: ManagerRetirement) -> (title: String, detail: String) {
        ("\(action == .archive ? "Archive" : "Deletion") status unknown",
         "The app did not get the result, and the server can still be at work. Check again to see if the Manager is \(action == .archive ? "archived" : "gone").")
    }
    static func archivedDay(_ archivedAt: Double, now: Date = .now, calendar: Calendar = .current, locale: Locale = .current) -> String {
        let date = Date(timeIntervalSince1970: archivedAt)
        var style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).day().month(.wide)
        if !calendar.isDate(date, equalTo: now, toGranularity: .year) { style = style.year() }
        return date.formatted(style)
    }
    static func archived(_ archivedAt: Double, done: Int, now: Date = .now, calendar: Calendar = .current, locale: Locale = .current) -> String {
        "Archived " + archivedDay(archivedAt, now: now, calendar: calendar, locale: locale) + (done == 0 ? "" : " · " + tickets(done, "done"))
    }
}

/// A Manager that this phone deleted, and the Tickets that went with it.
struct DeletedManager: Equatable, Sendable {
    let id: String
    let ticketIDs: [String]
}

/// The archived Managers, the last archived first.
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

    /// Reads the Manager and nothing else. It does not wait for an archive or a delete that runs.
    func readManager(_ id: String) async -> ManagerRead {
        do { return .exists(archived: try await ownManager(id).archivedAt != nil) }
        catch let refusal as ManagerRefusal { return refusal.code == "not_found" ? .gone : .refused(refusal.message) }
        catch { return .noAnswer }
    }

    func readManagerRetirement(_ id: String, _ action: ManagerRetirement) async -> ManagerRetirementRead {
        struct Manager: Decodable { let id: String; let title: String; let settled: Bool? }
        struct List: Decodable { let managers: [Manager] }
        struct Block: Decodable { let title: String }
        struct Preview: Decodable { let title: String; let open: Int; let done: Int; let blocks: [Block]; let confirmation: String }
        do {
            let own = try await ownManager(id)
            async let list: List = managerAnswer(Self.managerList, query: [.init(name: "detail", value: "full")])
            async let ticketIDs = action == .delete ? managerTicketIDs(id) : []
            // A delete shows only what its confirmation covers, all from one read.
            var preview: Preview?
            if action == .delete { preview = try await managerAnswer("\(Self.managerList)/\(id)/deletion", timeout: RequestLimits.ticketMaintenance) }
            let done = own.ticketNeeds["done"] ?? 0
            let others = try await list.managers.filter { $0.id != id && $0.settled != true }
            return .facts(ManagerRetirementFacts(
                title: preview?.title ?? own.title, archived: own.archivedAt != nil,
                open: preview?.open ?? own.ticketNeeds.values.reduce(0, +) - done, done: preview?.done ?? done,
                others: others.map { .init(id: $0.id, title: $0.title) },
                blocks: preview?.blocks.map(\.title) ?? [], confirmation: preview?.confirmation, ticketIDs: await ticketIDs))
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

    func archiveManager(_ id: String, ticketsTo holder: String) async throws {
        struct Done: Decodable {}
        let _: Done = try await managerAnswer("\(Self.managerList)/\(id)/archive", method: "POST",
                                              body: JSONEncoder().encode(["tickets_to": holder]), timeout: RequestLimits.transfer)
    }

    /// The IDs of the Tickets that went with it.
    func deleteManager(_ id: String, tickets fate: ManagerTicketFate) async throws -> [String] {
        struct Receipt: Decodable { let deletedTicketIds: [String] }
        let query: [URLQueryItem] = switch fate {
        case .move(let holder): [.init(name: "tickets_to", value: holder)]
        case .delete(let confirmation): [.init(name: "delete_tickets", value: "true"), .init(name: "confirmation", value: confirmation)]
        }
        let receipt: Receipt = try await managerAnswer("\(Self.managerList)/\(id)", query: query, method: "DELETE", timeout: RequestLimits.transfer)
        return receipt.deletedTicketIds
    }

    /// Nil when the Manager is back. A lost answer is checked with a read before it counts as a failure.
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

/// One archive or delete, from the first read to its proof. It sends one request for each press,
/// and it never says that a request failed without an answer of the server.
@MainActor @Observable final class ManagerRetirementModel {
    enum Phase: Equatable {
        /// The first read. `unavailable` is its failure.
        case reading, unavailable(String), gone
        case question, working, checking, unknown
        case finished(Outcome)
    }
    struct Outcome: Equatable { let deleted: Bool; var ticketIDs: [String] = [] }

    let action: ManagerRetirement
    let managerID: String
    private(set) var phase: Phase = .reading
    private(set) var facts: ManagerRetirementFacts?
    /// The server's reason for the last refusal.
    private(set) var refusal: String?
    /// Whether a delete takes the Tickets with it.
    var deletesTickets = false
    private(set) var holder = "chief"
    private let client: APIClient
    private let pause: @Sendable () async -> Void
    private let finish: @MainActor (Outcome) -> Void
    private static let checks = 6

    init(_ action: ManagerRetirement, managerID: String, client: APIClient,
         pause: @escaping @Sendable () async -> Void = { try? await Task.sleep(for: .seconds(3)) },
         finish: @escaping @MainActor (Outcome) -> Void = { _ in }) {
        self.action = action; self.managerID = managerID; self.client = client; self.pause = pause; self.finish = finish
    }

    /// A choice of who takes the Tickets also chooses to move them.
    func move(to holder: String) { self.holder = holder; deletesTickets = false }

    var busy: Bool { phase == .working || phase == .checking }
    var removesTickets: Bool { action == .delete && deletesTickets && (facts?.total ?? 0) > 0 }
    var progress: String {
        if phase == .checking { return "Checking…" }
        if action == .archive { return "Stopping Manager…" }
        return removesTickets ? "Stopping Workers and deleting…" : "Deleting Manager…"
    }
    var confirmTitle: String {
        if action == .archive { return "Archive" }
        return removesTickets ? "Delete Manager and \(ManagerRetirementWords.tickets(facts?.total ?? 0))" : "Delete"
    }

    func open() async {
        guard phase == .reading else { return }
        switch await client.readManagerRetirement(managerID, action) {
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
            if action == .archive {
                try await client.archiveManager(managerID, ticketsTo: holder)
                end(Outcome(deleted: false))
            } else {
                let fate: ManagerTicketFate = removesTickets ? .delete(confirmation: facts.confirmation ?? "") : .move(to: holder)
                end(Outcome(deleted: true, ticketIDs: try await client.deleteManager(managerID, tickets: fate)))
            }
        } catch let refused as ManagerRefusal { await afterRefusal(refused.message) }
        catch { await check(times: Self.checks) }
    }

    /// The page can be gone by now, so the outcome goes to its owner and not to a view.
    private func end(_ outcome: Outcome) { phase = .finished(outcome); finish(outcome) }

    /// Another delete finished before this question. Its pages leave with the sheet that says so.
    func left() {
        if phase == .gone { finish(Outcome(deleted: true)) }
    }

    /// A read found no Manager. One write removes it with its Tickets, so one missing Ticket proves that all went.
    private func endAsGone() async {
        let tickets = facts?.ticketIDs ?? []
        var gone = false
        if let first = tickets.first { gone = await client.ticketIsGone(first) }
        end(Outcome(deleted: true, ticketIDs: gone ? tickets : []))
    }

    func checkAgain() async {
        guard phase == .unknown else { return }
        await check(times: 1)
    }

    /// The numbers can be old, and another device can have finished the same work.
    private func afterRefusal(_ message: String) async {
        switch await client.readManagerRetirement(managerID, action) {
        case .gone: await endAsGone()
        case .facts(let facts) where action == .archive && facts.archived: end(Outcome(deleted: false))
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
            case .exists(archived: true) where action == .archive: end(Outcome(deleted: false)); return
            case .exists, .refused, .noAnswer: continue
            }
        }
        phase = .unknown
    }
}
