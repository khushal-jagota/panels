import Foundation
import Observation

/// Credential values entered on a request card stay in memory only, never in the outbox, saved
/// conversation, drafts or logs.
@MainActor @Observable final class CredentialRequestDraft {
    var name: String
    var secret = ""
    var fields: [String: String] = [:]
    var files: [String: String] = [:]
    var busy = false
    var error: String?
    var stale = false
    var reviewed = false
    var saveFailed = false
    var helpOpen = false
    var local: ConversationBody?
    var localRow: ConversationBody?
    init(name: String) { self.name = name }
    func clearSecret() { secret = ""; fields = [:]; files = [:] }
}

@MainActor final class CredentialRequestDrafts {
    private var drafts: [String: CredentialRequestDraft] = [:]
    func draft(for body: ConversationBody) -> CredentialRequestDraft {
        let id = body.requestId ?? ""
        if let draft = drafts[id] { return draft }
        let draft = CredentialRequestDraft(name: body.name ?? "")
        drafts[id] = draft
        return draft
    }
    func clearSecrets() { for draft in drafts.values { draft.clearSecret() } }
    func removeAll() { clearSecrets(); drafts = [:] }
    func settle(_ items: [ConversationItem]) {
        for item in items {
            guard let body = item.body?.value, body.kind == "credential_request", body.state != "pending",
                  let draft = drafts[body.requestId ?? ""] else { continue }
            draft.clearSecret()
            if draft.localRow != body { draft.local = nil; draft.localRow = nil }
        }
    }
}

enum CredentialRequestAction: String, Sendable { case save, reject, review, retryDelivery = "retry-delivery" }

struct CredentialSave: Sendable {
    enum Value: Sendable, Equatable { case key(String), fields([String: String]) }
    let name: String
    let value: Value
    let expectedRevision: Int?
    func json() throws -> Data {
        let value: Any = switch self.value {
        case .key(let key): key
        case .fields(let fields): fields
        }
        let body: [String: Any] = ["name": name, "value": value, "expected_revision": expectedRevision as Any? ?? NSNull()]
        return try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
    }
}

/// The failure's text never includes the submitted body.
struct CredentialRequestFailure: LocalizedError, Sendable {
    let message: String
    let stale: Bool
    var errorDescription: String? { message }
}

protocol CredentialRequestServing: Sendable {
    func credentialRequest(_ requestID: String, _ action: CredentialRequestAction, save: CredentialSave?) async throws -> ConversationBody
}

enum CredentialRequestEntry {
    @MainActor static func current(_ body: ConversationBody, draft: CredentialRequestDraft) -> ConversationBody {
        guard let local = draft.local, draft.localRow == body else { return body }
        return local
    }
    static func isReplacement(_ body: ConversationBody) -> Bool { body.replacement != nil }
    static func requestedFields(_ body: ConversationBody) -> [ConversationBody.RequestField]? {
        body.authKind == "fields" ? body.fields ?? [] : nil
    }
    static func title(_ body: ConversationBody) -> String {
        let provider = body.provider ?? "API"
        return isReplacement(body) ? "Replace the \(provider) API key" : "\(provider) API key"
    }
    static func outcome(_ body: ConversationBody, compact: Bool = false) -> String {
        switch body.state {
        case "rejected": compact ? "Declined" : "API key declined"
        case "replaced": compact ? "Replaced" : "API key replaced"
        case "reused": "API key reused"
        default: "API key saved"
        }
    }
    static func settledLine(_ body: ConversationBody) -> String {
        let provider = body.state == "rejected" || body.state == "replaced" ? title(body) : body.provider
        return [provider, body.credential?.reference.name ?? body.name, outcome(body, compact: true)]
            .compactMap { $0 }.joined(separator: " · ")
    }
    static func deliveryNote(_ body: ConversationBody) -> (text: String, caution: Bool)? {
        switch body.delivery?.status {
        case "queued": ("Result queued for the staff member.", false)
        case "refused": ("Result delivery failed.", false)
        case "uncertain": ("Delivery is uncertain. Check the conversation before another attempt.", true)
        case "canceled": ("Result delivery canceled.", false)
        default: nil
        }
    }
    /// The same rule as the web card's pastedKeyNote. It never shows the key.
    static func pastedKeyNote(_ value: String, bearer: Bool) -> (text: String, removes: Bool)? {
        guard !value.isEmpty else { return nil }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        let saved = bearer ? trimmed.replacingOccurrences(of: #"^[Bb][Ee][Aa][Rr][Ee][Rr]\s+"#, with: "", options: .regularExpression) : trimmed
        var removed: [String] = []
        if trimmed != value { removed.append("spaces at the ends") }
        if saved != trimmed { removed.append("the \"Bearer \" prefix") }
        let count = saved.unicodeScalars.count
        let length = "\(count) \(count == 1 ? "character" : "characters")"
        return removed.isEmpty ? (length, false) : ("\(length) · Removes \(removed.joined(separator: " and "))", true)
    }
    @MainActor static func canSave(_ body: ConversationBody, draft: CredentialRequestDraft) -> Bool {
        hasSecret(body, draft: draft) && (isReplacement(body) || !draft.name.trimmingCharacters(in: .whitespaces).isEmpty)
    }
    @MainActor private static func hasSecret(_ body: ConversationBody, draft: CredentialRequestDraft) -> Bool {
        if let fields = requestedFields(body) {
            return fields.allSatisfy { !(draft.fields[$0.name] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        }
        return !draft.secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    @MainActor static func save(_ body: ConversationBody, draft: CredentialRequestDraft) -> CredentialSave {
        let fields = requestedFields(body)
        return CredentialSave(
            name: isReplacement(body) ? body.name ?? "" : draft.name.trimmingCharacters(in: .whitespaces),
            value: fields.map { list in .fields(Dictionary(list.map { ($0.name, draft.fields[$0.name] ?? "") }, uniquingKeysWith: { _, last in last })) } ?? .key(draft.secret),
            expectedRevision: body.replacement?.revision)
    }

    /// The server keeps at most 16384 characters per field; a larger file is not a key.
    static func readKeyFile(_ url: URL) throws -> String {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard size <= 65536 else { throw CredentialRequestFailure(message: "That file is too large for a key.", stale: false) }
        let data = try Data(contentsOf: url)
        guard data.count <= 65536, let text = String(data: data, encoding: .utf8) else {
            throw CredentialRequestFailure(message: data.count > 65536 ? "That file is too large for a key." : "That file is not a text key.", stale: false)
        }
        guard text.unicodeScalars.count <= 16384 else { throw CredentialRequestFailure(message: "That file is too large for a key.", stale: false) }
        return text
    }
}

extension CredentialRequestDraft {
    func submit(_ body: ConversationBody, row: ConversationBody, using service: any CredentialRequestServing) async {
        guard !busy, !stale, body.state == "pending" else { return }
        if !CredentialRequestEntry.isReplacement(body), name.trimmingCharacters(in: .whitespaces).isEmpty {
            error = "Enter a key name."; return
        }
        guard CredentialRequestEntry.canSave(body, draft: self), let requestID = body.requestId else {
            error = CredentialRequestEntry.requestedFields(body) == nil ? "Paste the API key." : "Enter every field."; return
        }
        let save = CredentialRequestEntry.save(body, draft: self)
        busy = true; error = nil; saveFailed = false
        defer { busy = false }
        do {
            local = try await service.credentialRequest(requestID, .save, save: save); localRow = row
            clearSecret(); helpOpen = false
        } catch let failure as CredentialRequestFailure where failure.stale {
            clearSecret(); stale = true
            error = "This key changed. Review it before you replace it. Your replacement was not saved."
        } catch {
            self.error = error.localizedDescription; saveFailed = true
        }
    }
    func act(_ action: CredentialRequestAction, _ body: ConversationBody, row: ConversationBody, using service: any CredentialRequestServing) async {
        guard !busy, action != .save, let requestID = body.requestId else { return }
        if action == .retryDelivery {
            guard body.state != "pending", body.delivery?.status == "refused" else { return }
        } else if body.state != "pending" { return }
        busy = true; error = nil
        defer { busy = false }
        do {
            local = try await service.credentialRequest(requestID, action, save: nil); localRow = row
            clearSecret()
            if action == .review { stale = false; saveFailed = false; reviewed = true } else { helpOpen = false }
        } catch {
            self.error = error.localizedDescription
        }
    }
}
