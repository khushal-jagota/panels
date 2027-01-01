import Foundation

struct ReplyOutcome: Decodable, Sendable {
    let outcome: String
    let refusalReason: String?
    let reason: String?
    /// Home sends this iPhone a push of the refusal. An older home does not say.
    let refusalHasPush: Bool?
    var savedSessionMissing: Bool? = nil
}

extension APIClient: ConversationServing {
    func replyOutcome(owner: ConversationOwner, messageID: String) async throws -> ReplyOutcome? {
        struct Response: Decodable, Sendable { let outcome: ReplyOutcome? }
        let kind: String, id: String
        switch owner {
        case .chief: (kind, id) = ("chief", "chief")
        case .manager(let value): (kind, id) = ("manager", value)
        case .ticket(let value): (kind, id) = ("ticket", value)
        }
        let response: Response = try await get("/api/conversation/owner-sends/\(messageID)", query: [
            .init(name: "owner_kind", value: kind), .init(name: "owner_id", value: id)
        ])
        return response.outcome
    }

    func markConversationRead(_ id: String, through: Int) async throws -> Int {
        try await markConversationRead(id, through: through, finished: nil)
    }

    func markConversationRead(_ id: String, through: Int, finished: Int?) async throws -> Int {
        struct Body: Encodable { let throughSequence: Int; let finishedSequences: [Int]? }
        struct Response: Decodable { let ownerReadThroughSequence: Int }
        let data = try await reviewWrite("/api/conversation/conversations/\(id)/owner-read", body: Body(throughSequence: through, finishedSequences: finished.map { [$0] }))
        return try Self.decoder().decode(Response.self, from: data).ownerReadThroughSequence
    }

    func changeHeldPrompt(_ id: String, heldID: String, change: ConversationQueueChange) async throws -> ConversationHeldChange {
        let path = "/api/conversation/conversations/\(id)/held-prompts/\(heldID)" + (change == .discard ? "" : "/promote")
        var request = try self.request(try url(path))
        request.httpMethod = change == .discard ? "DELETE" : "POST"
        if change != .discard {
            request.httpBody = Data((change == .steer ? #"{"mode":"steer"}"# : #"{"mode":"send_now"}"#).utf8)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(ConversationHeldChange.self, from: data)
    }
    /// The message goes back to the box. A repeat with the same edit ID gives the same answer.
    func withdrawHeldPrompt(_ id: String, heldID: String, editID: String) async throws -> Bool {
        struct Answer: Decodable { let discarded: Bool }
        var url = URLComponents(url: try self.url("/api/conversation/conversations/\(id)/held-prompts/\(heldID)"), resolvingAgainstBaseURL: false)
        url?.queryItems = [.init(name: "for", value: "edit"), .init(name: "operation_id", value: editID)]
        guard let address = url?.url else { throw URLError(.badURL) }
        var request = try self.request(address)
        request.httpMethod = "DELETE"
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(Answer.self, from: data).discarded
    }
    func interruptConversation(_ id: String) async throws {
        var request = try self.request(try url("/api/conversation/conversations/\(id)/interrupt"))
        request.httpMethod = "POST"
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
    }
    func conversationConfiguration(_ owner: ConversationOwner, id: String?) async throws -> ConversationConfiguration {
        try await get(id.map { "/api/conversation/conversations/\($0)" } ?? owner.path + "/start-values")
    }
    func conversationSnapshot(_ id: String, lens: ConversationLens, transcript: Bool) async throws -> ConversationSnapshot {
        let (data, _) = try await responseData("/api/conversation/conversations/\(id)/view", query: [.init(name: "lens", value: lens.rawValue), .init(name: "transcript", value: String(transcript))])
        return try Self.decoder().decode(ConversationSnapshot.self, from: data)
    }
    func conversationReceipts(_ id: String, messageIDs: [String]) async throws -> [ConversationReceipt] {
        struct Receipts: Decodable, Sendable { let receipts: [ConversationReceipt] }
        let encoded = String(decoding: try JSONEncoder().encode(messageIDs), as: UTF8.self)
        let result: Receipts = try await get("/api/conversation/conversations/\(id)/view/receipts", query: [.init(name: "message_ids", value: encoded)])
        return result.receipts
    }
    func ownerSendOutcome(_ owner: ConversationOwner, messageID: String) async throws -> OwnerSendOutcome? {
        struct Response: Decodable { let outcome: OwnerSendOutcome? }
        let (kind, ownerID) = switch owner {
        case .chief: ("chief", "chief")
        case .manager(let id): ("manager", id)
        case .ticket(let id): ("ticket", id)
        }
        let (data, _) = try await responseData("/api/conversation/owner-sends/\(messageID)",
            query: [.init(name: "owner_kind", value: kind), .init(name: "owner_id", value: ownerID)])
        return try Self.decoder().decode(Response.self, from: data).outcome
    }
    func conversationPage(_ id: String, cursor: ConversationCursor) async throws -> ConversationPage {
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        let encoded = String(decoding: try encoder.encode(cursor), as: UTF8.self)
        return try await get("/api/conversation/conversations/\(id)/view/pages", query: [.init(name: "lens", value: cursor.lens), .init(name: "cursor", value: encoded), .init(name: "direction", value: "older")])
    }
    func conversationScope(_ id: String, lens: ConversationLens, scope: ConversationCursor.Scope) async throws -> ConversationPage {
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        let encoded = String(decoding: try encoder.encode(scope), as: UTF8.self)
        return try await get("/api/conversation/conversations/\(id)/view/pages", query: [.init(name: "lens", value: lens.rawValue), .init(name: "scope", value: encoded)])
    }
    func conversationToolDetail(_ id: String, sequence: Int) async throws -> String? {
        struct Detail: Decodable { let detail: String? }
        let result: Detail = try await get("/api/conversation/conversations/\(id)/events/\(sequence)/detail")
        guard (result.detail?.utf8.count ?? 0) <= ConversationRetention.oversizedBodyLimit else {
            throw APIError(status: 0, message: "Tool output is too large. Open it on the web.")
        }
        return result.detail
    }
    func conversationBody(_ id: String, reference: ConversationBodyReference) async throws -> ConversationBody {
        let text = try await conversationLiveText(id, reference: reference)
        return try Self.decoder().decode(ConversationBody.self, from: Data(text.utf8))
    }
    func conversationLiveText(_ id: String, reference: ConversationBodyReference, after start: String = "") async throws -> String {
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        let encoded = String(decoding: try encoder.encode(reference), as: UTF8.self)
        var text = start
        var offset = start.utf8.count
        repeat {
            let chunk: ConversationBodyChunk = try await get("/api/conversation/conversations/\(id)/view/body", query: [.init(name: "reference", value: encoded), .init(name: "offset", value: String(offset))])
            text += chunk.text
            guard let next = chunk.nextOffset else { break }
            guard next > offset, text.utf8.count < ConversationRetention.oversizedBodyLimit else { throw APIError(status: 0, message: "Message is too large. Open it on the web.") }
            offset = next
        } while true
        return text
    }
}

extension APIClient {
    // Live-output frames must not be dropped, because a missing change frame is a gap, and
    // cancelling the view task must end the subscription.
    func conversationTailParams(lens: ConversationLens, transcript: Bool, ranges: [ConversationRetainedRange], after: Int?) throws -> [String: String] {
        var params = ["lens": lens.rawValue, "transcript": String(transcript)]
        if let after { params["after"] = String(after) }
        if !ranges.isEmpty {
            let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
            params["ranges"] = String(decoding: try encoder.encode(ranges), as: UTF8.self)
        }
        return params
    }
    // A reconnect serializes every retained range, so keep that work off the scroll view's
    // executor.
    func conversationTail(_ id: String, lens: ConversationLens, transcript: Bool = true, ranges: [ConversationRetainedRange] = [], after: Int? = nil) async -> AsyncThrowingStream<ConversationTailFrame, Error> {
        let params: [String: String]
        do { params = try conversationTailParams(lens: lens, transcript: transcript, ranges: ranges, after: after) }
        catch { return AsyncThrowingStream { $0.finish(throwing: error) } }
        return liveEvents(kind: "conversation_view", conversationID: id, params: params) { try ConversationTailFrame($0) }
    }
}

extension APIClient {
    func answerAsk(_ answer: AskAnswer, operationID: String) async throws -> String {
        let path: String
        var body: [String: Any] = ["operation_id": operationID]
        switch answer.request {
        case .permission(let askID, let optionID):
            path = "permission-answers"; body["ask_id"] = askID; body["option_id"] = optionID
        case .userInput(let requestID):
            path = "user-input-answers"; body["request_id"] = requestID
            // Question IDs are sent exactly as the server named them.
            var answers: [String: Any] = [:]
            let encoder = JSONEncoder()
            encoder.keyEncodingStrategy = .convertToSnakeCase
            for question in answer.questions {
                var entry: [String: Any] = ["answers": question.answers]
                if let attachments = question.attachments, !attachments.isEmpty {
                    guard attachments.allSatisfy({ $0.savedFile == nil && $0.preparationError == nil }) else {
                        throw APIError(status: 0, message: "An attachment is not ready.")
                    }
                    // The answer route takes no size on a photo with its bytes inside. An older
                    // build saved such answers.
                    let wire = attachments.map { piece in
                        var piece = piece
                        if piece.uploadId == nil { piece.width = nil; piece.height = nil }
                        return piece
                    }
                    entry["attachments"] = try JSONSerialization.jsonObject(with: encoder.encode(wire))
                }
                answers[question.id] = entry
            }
            body["answers"] = answers
        case .connection: throw URLError(.unsupportedURL)
        case .decline(let requestID):
            path = "user-input-declines"; body["request_id"] = requestID
        }
        var request = try self.request(try url("/api/conversation/conversations/\(answer.conversationID)/\(path)"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = RequestLimits.standard
        request.httpBody = try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        struct Response: Decodable { let fate: String }
        return try Self.decoder().decode(Response.self, from: data).fate
    }
    func askAnswerReceipt(conversationID: String, operationID: String) async throws -> String? {
        struct Receipt: Decodable { let operationId: String; let fate: String }
        struct Response: Decodable { let receipt: Receipt? }
        let (data, _) = try await responseData("/api/conversation/conversations/\(conversationID)/answer-receipts/\(operationID)")
        let value = try Self.decoder().decode(Response.self, from: data)
        guard let receipt = value.receipt else { return nil }
        guard receipt.operationId == operationID else { throw APIError(status: 0, message: "The answer receipt names another answer.") }
        return receipt.fate
    }
}

extension APIClient: CredentialRequestServing {
    /// Only a save carries a body, and no error text repeats it.
    func credentialRequest(_ requestID: String, _ action: CredentialRequestAction, save: CredentialSave?) async throws -> ConversationBody {
        let id = requestID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(.init(charactersIn: "/"))) ?? requestID
        var request = try self.request(try url("/api/credentials/requests/\(id)/\(action.rawValue)"))
        request.httpMethod = "POST"
        request.timeoutInterval = RequestLimits.standard
        if let save {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try save.json()
        }
        let data: Data, response: URLResponse
        do { (data, response) = try await self.data(for: request) }
        catch let error as URLError where error.code == .timedOut {
            // No answer is not a refusal: the server can still save the value.
            throw CredentialRequestFailure(message: "The server did not answer in time. Check the conversation before another attempt.", stale: false)
        } catch {
            throw CredentialRequestFailure(message: "The server could not be reached.", stale: false)
        }
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            if (response as? HTTPURLResponse)?.statusCode == 426 { try Self.validate(response, data: data) }
            struct Envelope: Decodable { struct Detail: Decodable { let code: String? }; let error: Detail }
            let code = (try? JSONDecoder().decode(Envelope.self, from: data))?.error.code
            throw CredentialRequestFailure(
                message: action == .save ? "Could not save. Try again." : "The request could not be completed. Try again.",
                stale: (response as? HTTPURLResponse)?.statusCode == 409 && code == "stale_claim")
        }
        do { return try Self.decoder().decode(ConversationBody.self, from: data) }
        catch { throw CredentialRequestFailure(message: "The result could not be read. Check the conversation before another attempt.", stale: false) }
    }
}

struct ConversationCommand: Decodable, Sendable {
    let kind: String
    let displayText: String
    let insertionText: String
    let description: String
}

extension APIClient {
    func commands(_ id: String) async throws -> [ConversationCommand] {
        struct Catalog: Decodable { let composerCatalog: [ConversationCommand] }
        let result: Catalog = try await get("/api/conversation/conversations/\(id)/composer-catalog")
        return result.composerCatalog.filter { $0.kind == "command" }
            .sorted { $0.displayText.localizedStandardCompare($1.displayText) == .orderedAscending }
    }

    func resetConversation(_ owner: ConversationOwner) async throws -> String? {
        struct Result: Decodable { let conversationId: String? }
        let data = try await reviewWrite(owner.path + "/reset", body: [String: String]())
        return try Self.decoder().decode(Result.self, from: data).conversationId
    }
}
