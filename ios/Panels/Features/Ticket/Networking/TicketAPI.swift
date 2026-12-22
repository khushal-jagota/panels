import Foundation

extension APIClient {
    func ticketWorkerType(_ workerType: String?) async throws -> TicketWorkerType {
        guard let workerType else { throw APIError(status: 0, message: "This ticket has no saved workflow.") }
        let response: TicketWorkerTypes = try await get("/api/worker-types/\(workerType)/manifest")
        guard let manifest = response.workerTypes.first(where: { $0.workerType == workerType }) else {
            throw APIError(status: 0, message: "This Worker type is unavailable.")
        }
        return manifest
    }

    func setTicketBacklogged(_ ticket: TicketDetail, backlogged: Bool) async throws {
        struct Body: Encodable { let expected_record_sha256: String }
        _ = try await ticketWrite("/api/tickets/\(ticket.id)/\(backlogged ? "backlog" : "resume")",
                                  method: "POST", body: Body(expected_record_sha256: ticket.recordSha256))
    }

    func setReviewer(_ ticket: TicketDetail, stage: String, reviewer: Principal?, note: String? = nil) async throws {
        guard let plan = ticket.stageReviewers, plan.keys.contains(stage) else {
            throw APIError(status: 0, message: "Refresh the Ticket to load its review plan.")
        }
        struct Body: Encodable {
            let stage_reviewers: [String: Principal?]
            let expected_stage_reviewers: [String: Principal?]
            let review_note: String?
        }
        _ = try await ticketWrite("/api/tickets/\(ticket.id)", method: "PATCH",
                                  body: Body(stage_reviewers: [stage: reviewer], expected_stage_reviewers: plan, review_note: note))
    }

    func editResult(_ ticketID: String, field: String, value: String, replacing original: String) async throws {
        let change = ["field_values": [field: value], "replaced_field_values": [field: original]]
        _ = try await ticketWrite("/api/tickets/\(ticketID)", method: "PATCH", body: change)
    }

    func requestTicketRecap(_ id: String) async throws -> TicketRecapDelivery {
        struct Body: Encodable { let target: Principal }
        let data = try await ticketWrite("/api/recap-requests", method: "POST",
                                         body: Body(target: Principal(kind: "ticket", id: id)))
        return try Self.decoder().decode(TicketRecapDelivery.self, from: data)
    }

    func setTicketWorkerConfiguration(_ id: String, backend: String, model: String?, effort: String?) async throws {
        // Explicit null resets a previous override to the backend default.
        var body: [String: String?] = ["employee_backend": backend]
        body["employee_launch_model"] = .some(model)
        body["employee_launch_reasoning_effort"] = .some(effort)
        _ = try await ticketWrite("/api/tickets/\(id)/employee-configuration", method: "PUT", body: body)
    }

    /// `rerun` names a command, so a late press cannot restart the Worker of the next stage.
    func restartWorker(_ id: String, rerun: Bool = false) async throws {
        _ = try await ticketWrite("/api/tickets/\(id)/restart-worker", method: "POST", body: rerun ? ["rerun_command": true] : [:])
    }

    func removeBlocker(_ blockerID: String, from ticketID: String) async throws {
        var request = try self.request(try url("/api/collections/blockers/\(ticketID)/\(blockerID)"))
        request.httpMethod = "DELETE"
        request.timeoutInterval = RequestLimits.standard
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
    }

    /// Nil sends an explicit null, which selects the Project default.
    func setStartingBranch(_ ticketID: String, branch: String?) async throws {
        _ = try await ticketWrite("/api/tickets/\(ticketID)", method: "PATCH", body: ["starting_branch": branch])
    }

    /// Returns the sentence that the web shows. The check asks the Worker's machine, so it can be slow.
    func recheckWorkerCleanup(_ ticketID: String) async throws -> String {
        struct Cleanup: Decodable { let complete: Bool; let reason: String }
        let data = try await ticketWrite("/api/tickets/\(ticketID)/recheck-worker-cleanup", method: "POST",
                                         body: [String: String](), timeout: RequestLimits.ticketMaintenance)
        let cleanup = try Self.decoder().decode(Cleanup.self, from: data)
        return "Worker cleanup \(cleanup.complete ? "complete" : "not proven"). \(cleanup.reason)"
    }

    private func ticketWrite<Body: Encodable>(_ path: String, method: String, body: Body, timeout: TimeInterval = RequestLimits.standard) async throws -> Data {
        var request = try self.request(try url(path))
        request.httpMethod = method
        request.httpBody = try JSONEncoder().encode(body)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = timeout
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        return data
    }
}

/// Document reads use bounded server resources. Command preflights keep APIClient.ticket.
enum TicketResources {
    static func detail(_ id: String) -> ResourceRegistration<TicketRead> {
        ResourceRegistration(key: "/api/tickets/\(id)/workspace", discardOnFailure: {
            ($0 as? APIError)?.message.hasPrefix("Broken Ticket:") == true
        })
    }
    static func field(_ id: String, _ field: String) -> ResourceRegistration<TicketFieldBody> {
        ResourceRegistration(key: "/api/tickets/\(id)/workspace/fields/\(field)")
    }
    static func manifest(_ type: String) -> ResourceRegistration<TicketWorkerTypes> {
        ResourceRegistration(key: "/api/worker-types/\(type)/manifest")
    }
}

extension APIClient {
    enum DeletionRead { case initial, changed, check }

    func previewDeletion(_ id: String, reason: DeletionRead = .initial) async -> TicketDeletion {
        do {
            let request = try request(url("/api/tickets/\(id)/deletion"))
            let data = try await deletionResponse(request)
            let preview = try Self.decoder().decode(TicketDeletionPreview.self, from: data)
            if reason == .check {
                return .refused("The Ticket still exists. No second delete request was sent.")
            }
            return .confirm(preview, changed: reason == .changed)
        } catch {
            if (error as? DeletionFailure)?.missing(id) == true { return .deleted }
            if reason == .check { return .unknown }
            if let failure = error as? DeletionFailure { return .refused(failure.message) }
            if let error = error as? APIError, !error.homeDidNotAnswer { return .refused(error.message) }
            if reason == .changed {
                return .refused("Regular Staff could not check the changed Ticket. No second delete request was sent.")
            }
            return .refused("Check your connection and try again. No delete request was sent.")
        }
    }

    func deleteTicket(_ id: String, confirmed preview: TicketDeletionPreview) async -> TicketDeletion {
        struct Receipt: Decodable { let ok: Bool; let ticketId: String }
        var query = [URLQueryItem(name: "confirmation", value: preview.confirmation)]
        if preview.stopRequired { query.append(URLQueryItem(name: "force", value: "true")) }
        do {
            var request = try request(url("/api/tickets/\(id)", query: query))
            request.httpMethod = "DELETE"
            request.timeoutInterval = RequestLimits.ticketMaintenance
            let data = try await deletionResponse(request)
            let receipt = try Self.decoder().decode(Receipt.self, from: data)
            if receipt.ok && receipt.ticketId == id { return .deleted }
        } catch let failure as DeletionFailure {
            if failure.missing(id) { return .deleted }
            if failure.code == "already_running" || failure.code == "revision_conflict" {
                return await previewDeletion(id, reason: .changed)
            }
            return .refused(failure.message)
        } catch let error as APIError where error.isUpdateRequired {
            return .refused(error.message)
        } catch {
            // A lost response can hide a committed deletion. Only read from here.
        }
        return await previewDeletion(id, reason: .check)
    }

    private struct DeletionFailure: Decodable, Error {
        struct Detail: Decodable { let ticketId: String? }
        let code: String
        let message: String
        let detail: Detail?

        func missing(_ id: String) -> Bool { code == "not_found" && detail?.ticketId == id }
    }

    private func deletionResponse(_ request: URLRequest) async throws -> Data {
        struct Envelope: Decodable { let error: DeletionFailure }
        let (data, response) = try await data(for: request)
        do { try Self.validate(response, data: data) }
        catch {
            if let failure = try? Self.decoder().decode(Envelope.self, from: data) { throw failure.error }
            throw error
        }
        return data
    }
}
