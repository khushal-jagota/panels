import SwiftUI

/// Keep the plan that was visible when the sheet opened, even across a refresh.
struct StageReviewerSheet: View {
    @State var ticket: TicketDetail
    let stage: String
    let save: (TicketDetail, Principal?) async throws -> Void
    @State private var action = SheetAction()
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
        guard reviewer != selected else { dismiss(); return }
        action.start({ try await save(ticket, reviewer) }, onSuccess: { dismiss() })
    }
}
