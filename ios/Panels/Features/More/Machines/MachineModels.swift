import Foundation

/// The icons and colors that a machine can have, as `server/machines/contracts.ts` lists them.
enum MachineLook {
    static let icons = ["server", "laptop", "desktop", "cloud"]
    static let colors: [(name: String, hex: UInt32)] = [
        ("jade", 0x83b7a7), ("orchid", 0xbd99bf), ("sand", 0xb8ad97), ("cyan", 0x6fc9d0),
        ("rose", 0xd393aa), ("plum", 0xa784d4), ("lime", 0xb9c77c), ("stone", 0xc6c6c6),
    ]
    static func label(icon: String) -> String { icon == "cloud" ? "Cloud machine" : icon.capitalized }
}

struct ServerMove: Codable, Sendable, Equatable {
    let targetMachineId: String
    let serverUrl: String
    let phase: String
    let failure: String?
    var note: String? = nil

    var active: Bool { ["preparing", "copying", "paused", "committing"].contains(phase) }
    var text: String {
        switch phase {
        case "preparing": "Getting the server package"
        case "copying": "Copying the server's state"
        case "paused": "Paused: checking the new server"
        case "committing": "Switching"
        case "moved": "Moved to \(serverUrl)" + (note.map { ". " + $0 } ?? "")
        case "failed": "The move failed: \(failure ?? "no reason was given.")"
        default: phase
        }
    }
}
struct ServerMoveAnswer: Codable, Sendable { let move: ServerMove? }
struct WorkMoveTarget: Codable, Sendable { let moveEverythingMachineId: String? }

enum MachineResources {
    static let serverMove = ResourceRegistration<ServerMoveAnswer>(key: "/api/server-move", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
    static let workMoves = ResourceRegistration<WorkMoveTarget>(key: "/api/work-moves", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
}

/// Each item has the conditions of its button on the web.
enum MachineAction: Equatable, CaseIterable {
    case edit, moveServer, moveEverything, moveBoss

    static func offered(_ machine: MachineCatalog.Machine, serverMove: ServerMove?, moveEverythingID: String?) -> [MachineAction] {
        allCases.filter { action in
            switch action {
            case .edit: true
            case .moveServer: machine.isHome != true && machine.available == true && serverMove?.active != true
            case .moveEverything, .moveBoss: moveEverythingID == machine.machineId
            }
        }
    }
    var title: String {
        switch self {
        case .edit: "Edit"
        case .moveServer: "Move the server here"
        case .moveEverything: "Move everything"
        case .moveBoss: "Move the Boss here"
        }
    }
}

extension MachineCatalog.Machine {
    var isAway: Bool { available == false }
    var workLine: String {
        let running = runningWorkers.map { "\($0) \($0 == 1 ? "Worker" : "Workers") running" } ?? "Running unknown"
        guard isAway, let waitingTickets else { return running }
        return running + ", \(waitingTickets) \(waitingTickets == 1 ? "Worker waits" : "Workers waiting")"
    }
    /// The same words as `web/src/lib/machines/logic/worksAlone.ts`.
    var worksAloneLine: String? {
        guard let worksAlone else { return nil }
        let moment = { (milliseconds: Double) in
            Date(timeIntervalSince1970: milliseconds / 1000)
                .formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated).hour().minute())
        }
        return "Away since \(moment(worksAlone.sinceMs)). It can work with a copy of your connections until \(moment(worksAlone.untilMs))."
    }
}

/// What a machine's row says under its line, from `web/src/components/machines/MachineStatus.svelte`.
struct MachineNotice: Equatable {
    let text: String
    let needsAttention: Bool

    static func all(_ health: ExecutorHealth?, name: String, now: Date = .now) -> [MachineNotice] {
        guard let health else { return [] }
        var notices: [MachineNotice] = []
        if let update = health.update {
            let words = ["waiting": "waits to update", "downloading": "downloads the update", "ready_to_restart": "is ready to update",
                         "current": "is current", "failed": "update failed", "reverted": "returned to its previous version",
                         "unavailable": "needs a manual update"][update.phase] ?? update.phase
            let text = ["\(name) \(words).", "Target \(update.targetRevision.prefix(12)).", update.detail].compactMap { $0 }.joined(separator: " ")
            notices.append(.init(text: text, needsAttention: ["failed", "reverted", "unavailable"].contains(update.phase)))
        }
        if health.presence == "refused", let refusal = health.refusal {
            var text = "\(name) \(refusal.reason)."
            if let peer = refusal.peerIdentity { text += " \(name): \(peer.text)." }
            text += " Server: \(refusal.serverIdentity.text). Last refusal: \(time(refusal.refusedAtMs, now: now)). \(name) is not connected."
            notices.append(.init(text: text, needsAttention: true))
        } else if let presence = presence(health, name: name, now: now) {
            notices.append(.init(text: presence, needsAttention: false))
        }
        return notices
    }

    private static func presence(_ health: ExecutorHealth, name: String, now: Date) -> String? {
        let since = health.sinceMs.map { " since " + time($0, now: now) } ?? ""
        switch health.presence {
        case "asleep": return "Asleep" + since
        case "not_heard_from": return "Not heard from" + since
        case "never": return "\(name) has not connected yet."
        default: return nil
        }
    }
    private static func time(_ ms: Double, now: Date) -> String { AgeText.moment(Date(timeIntervalSince1970: ms / 1000), now: now) }
}

extension APIClient {
    func editMachine(_ id: String, name: String, icon: String, color: String) async throws {
        struct Body: Encodable { let name: String; let icon: String; let color: String }
        _ = try await reviewWrite("/api/machines/" + id, method: "PATCH", body: Body(name: name, icon: icon, color: color))
    }
    /// The home answers when it accepts the move, and then runs it on its own.
    func moveServer(to machineID: String, address: String, port: Int) async throws {
        struct Body: Encodable { let serverUrl: String; let port: Int }
        _ = try await reviewWrite("/api/machines/\(machineID)/move", body: Body(serverUrl: address, port: port))
    }
}
