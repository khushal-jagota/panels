import SwiftUI

enum DecisionSheet: String, Identifiable { case approve, reviewer; var id: String { rawValue } }

private struct ApprovalSheet: View {
    let ticket: TicketDetail
    let manifest: ReviewWorkerManifest
    let note: String?
    let approve: (String?, Principal?) async throws -> Void
    @State private var stage: String?
    @State private var reviewer: Principal?
    @State private var action = SheetAction()
    @Environment(\.dismiss) private var dismiss

    private var choices: [ReviewWorkerManifest.Stage] { manifest.approvalStages(after: ticket.stage).filter { $0.id != "done" } }
    private var savedPlan: String {
        guard let plan = ticket.stageReviewers else { return "Keep saved plan" }
        for choice in choices {
            if let person = plan[choice.id] ?? nil {
                return "Review at \(InlineMarkdown.label(choice.label)) · \(ticket.reviewerRole(person))"
            }
        }
        return "Keep saved plan"
    }

    var body: some View {
        SheetForm(title: "Approve", confirmTitle: "Approve", canConfirm: true, action: action, confirm: {
            let holder: Principal? = stage == nil ? nil : (reviewer ?? ticket.ceilingHolder)
            action.start({ try await approve(stage, holder) }, onSuccess: { dismiss() })
        }) {
            Section(quiet: "Saved plan") {
                CheckRow(label: savedPlan, selected: stage == nil) { stage = nil; reviewer = nil }
                    .accessibilityIdentifier("decision.savedPlan")
            }
            if let plan = ticket.stageReviewers {
                Section(quiet: "Change next review") {
                    ForEach(choices) { choice in
                        CheckRow(label: "Review at \(InlineMarkdown.label(choice.label))",
                                 selected: choice.id == stage) {
                            stage = choice.id
                            reviewer = plan[choice.id] ?? nil
                            Haptics.play(.selection)
                        }.accessibilityIdentifier("decision.stage.\(choice.id)")
                    }
                }
                if stage != nil {
                    Section(quiet: "Reviewer") {
                        ForEach(ticket.holders, id: \.self) { person in
                            CheckRow(label: ticket.reviewerRole(person), selected: (reviewer ?? ticket.ceilingHolder) == person) {
                                reviewer = person
                                Haptics.play(.selection)
                            }.accessibilityIdentifier("decision.holder.\(person.kind)")
                        }
                    }
                }
            }
            if let note, !note.isEmpty {
                Section(quiet: "Note to Worker") { Text(note).textSelection(.enabled).accessibilityIdentifier("decision.note") }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

extension View {
    func decisionSheets(_ sheet: Binding<DecisionSheet?>, ticket: TicketDetail?, manifest: ReviewWorkerManifest?, note: String?,
                        onDismiss: @escaping () -> Void,
                        approve: @escaping (String?, Principal?) async throws -> Void,
                        setReviewer: ((TicketDetail, Principal) async throws -> Void)? = nil,
                        reviewerFound: @escaping (TicketDetail, Principal) -> Void = { _, _ in }) -> some View {
        self.sheet(item: sheet, onDismiss: onDismiss) { kind in
            if let ticket, let manifest {
                if kind == .reviewer, let setReviewer {
                    StageReviewerSheet(ticket: ticket, stage: ticket.stage, save: { original, reviewer in
                        if let reviewer { try await setReviewer(original, reviewer) }
                    }, found: { fresh, reviewer in
                        if let reviewer { reviewerFound(fresh, reviewer) }
                    })
                } else {
                    ApprovalSheet(ticket: ticket, manifest: manifest, note: note, approve: approve)
                }
            }
        }
    }
}
