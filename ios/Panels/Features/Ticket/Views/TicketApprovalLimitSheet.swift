import SwiftUI

/// Keep the plan that was visible when the sheet opened, even across a refresh.
struct StageReviewerSheet: View {
    @State var ticket: TicketDetail
    let stage: String
    let save: (TicketDetail, Principal?) async throws -> Void
    /// After a lost answer, the check found this choice saved.
    let found: (TicketDetail, Principal?) async -> Void
    @State private var action = SheetAction()
    /// The last choice sent, as `.some(nil)` for None.
    @State private var submitted: Principal??
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    private var selected: Principal? { ticket.stageReviewers?[stage] ?? nil }

    var body: some View {
        SheetForm(title: "Reviewer", action: action) {
            Section {
                if stage != ticket.stage || ticket.pendingProposal == nil {
                    CheckRow(label: "None", selected: selected == nil) { choose(nil) }
                        .accessibilityIdentifier("decision.reviewer.none")
                }
                ForEach(ticket.holders, id: \.self) { person in
                    CheckRow(label: ticket.reviewerRole(person), selected: selected == person) { choose(person) }
                        .accessibilityIdentifier("decision.reviewer.\(person.kind)")
                }
            }
        }
        .presentationDetents([.medium])
    }

    private func choose(_ reviewer: Principal?) {
        guard reviewer != selected || action.unconfirmed else { dismiss(); return }
        action.start(recorded: {
            let fresh = try await store.client.ticket(ticket.id)
            guard let submitted, let plan = fresh.stageReviewers, (plan[stage] ?? nil) == submitted else { return false }
            // The home holds the last choice. Another choice changes the plan that it holds now.
            ticket = fresh
            guard reviewer == submitted else { return false }
            await found(fresh, reviewer)
            return true
        }, {
            submitted = .some(reviewer)
            try await save(ticket, reviewer)
        }, onSuccess: { dismiss() })
    }
}
