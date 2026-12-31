/// What `/api/tickets/:id/code` says (`server/shared/ticketCode.ts`), with the words of the web's
/// `CodeBand`. The states stay text, so a state from a newer home does not lose the whole row.
struct TicketCode: Codable, Sendable {
    let repositories: [Repository]

    struct Repository: Codable, Sendable {
        let name: String
        let folder: String?
        let state: String
        let unpushedFiles: Int?
        let pullRequests: [PullRequest]

        var id: String { folder ?? "/\(name)" }
        var note: String? {
            if state == "getting" { return "Getting the code…" }
            if state == "waiting" { return "Comes when the work starts again" }
            guard let unpushedFiles, unpushedFiles > 0 else { return nil }
            return "\(unpushedFiles) \(unpushedFiles == 1 ? "file" : "files") not pushed"
        }
    }

    struct PullRequest: Codable, Sendable {
        let number: Int
        let url: String
        let state: String
        let baseBranch: String
        let additions: Int
        let deletions: Int

        var stateText: String {
            if state == "merged" { return "Merged into \(baseBranch)" }
            return state == "closed" ? "Closed" : "\(state == "draft" ? "Draft" : "Open"), into \(baseBranch)"
        }
    }

    var summary: String? {
        let pulls = repositories.flatMap(\.pullRequests)
        let open = pulls.filter { $0.state == "open" || $0.state == "draft" }.count
        let count = open > 0 ? open : pulls.filter { $0.state == "merged" }.count
        guard count > 0 else { return nil }
        return "\(count) \(open > 0 ? "open" : "merged") pull \(count == 1 ? "request" : "requests")"
    }
}
