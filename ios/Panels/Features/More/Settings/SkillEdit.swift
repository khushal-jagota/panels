import Foundation
import Observation

/// One open edit of a skill's description or instructions. It keeps the text that the home sent,
/// so that a change made somewhere else in the meantime is not lost.
@MainActor @Observable final class SkillEdit: Identifiable {
    enum Field: String, Sendable { case description, instructions = "markdown_body" }
    let skill: String
    let field: Field
    var text: String
    private(set) var error: String?
    private(set) var isSaving = false
    @ObservationIgnored private var opened: String
    /// A save whose answer was lost. If the home holds it, the next save starts from it.
    @ObservationIgnored private var unconfirmed: String?

    init(_ skill: ManagedSkill, _ field: Field) {
        self.skill = skill.name; self.field = field
        opened = field == .description ? skill.description : skill.markdownBody
        text = opened
    }

    var changed: Bool { text != opened }

    /// True when the home holds the text. A refusal keeps the text and what it started from: with
    /// the newer text as its start, the next save would replace that text with no warning.
    func save(using client: APIClient) async -> Bool {
        guard !isSaving else { return false }
        isSaving = true; error = nil
        defer { isSaving = false }
        let next = text
        do {
            do { try await client.saveSkill(skill, field, text: next, editedFrom: opened) }
            catch let refusal as APIError where refusal.status == 409 {
                guard let unconfirmed, unconfirmed != opened else { throw refusal }
                try await client.saveSkill(skill, field, text: next, editedFrom: unconfirmed)
            }
            opened = next; unconfirmed = nil
            return true
        } catch {
            if ServerActionFailure.mayBeDone(error) { unconfirmed = next }
            self.error = ServerActionFailure.message(error)
            return false
        }
    }
}

extension APIClient {
    /// The home refuses the save with 409 when it holds another text than `editedFrom`.
    func saveSkill(_ name: String, _ field: SkillEdit.Field, text: String, editedFrom: String) async throws {
        struct Edit: Encodable {
            enum CodingKeys: String, CodingKey { case description, instructions = "markdown_body", editedFrom = "edited_from" }
            let key: CodingKeys, text: String, editedFrom: String
            func encode(to encoder: Encoder) throws {
                var out = encoder.container(keyedBy: CodingKeys.self)
                try out.encode(text, forKey: key)
                var from = out.nestedContainer(keyedBy: CodingKeys.self, forKey: .editedFrom)
                try from.encode(editedFrom, forKey: key)
            }
        }
        let edit = Edit(key: field == .description ? .description : .instructions, text: text, editedFrom: editedFrom)
        _ = try await reviewWrite("/api/skills/" + name, method: "PATCH", body: edit)
    }
}
