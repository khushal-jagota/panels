import SwiftUI

enum DecisionSheet: String, Identifiable { case approve, reviewer; var id: String { rawValue } }

/// Both entry points use the same server choices. A reviewer-only change sends no stage.
struct ReviewSettings: View {
    let ticket: TicketDetail
    let manifest: ReviewWorkerManifest
    let intent: DecisionSheet?
    var note: String? = nil
    var approve: ((String, Principal) async throws -> Void)? = nil
    let save: (String?, Principal) async throws -> Void
    @State private var stage: String?
    @State private var reviewer: Principal?
    @State private var action = SheetAction()
    @Environment(\.dismiss) private var dismiss

    private var choices: [ReviewWorkerManifest.Stage] {
        manifest.reviewStages(from: ticket.stage)
    }
    private var selected: String {
        if let stage { return stage }
        if intent == .approve, reviewer == nil, let next = manifest.approvalStages(after: ticket.stage).first { return next.id }
        return ticket.ceiling
    }
    private var approves: Bool {
        guard let intent, stage != nil || (intent == .approve && reviewer == nil) else { return false }
        if let choices = ticket.reviewChoices {
            guard let choice = choices.first(where: { $0.stage == selected }) else { return false }
            return intent == .approve ? choice.approve : choice.scope
        }
        // Older homes only expose the approval path through the Approve sheet.
        return intent == .approve && manifest.selectionApprovesPending(ceiling: selected, waitingStage: ticket.stage)
    }
    private var holder: Principal { reviewer ?? ticket.ceilingHolder }
    private var changed: Bool { stage != nil && selected != ticket.ceiling || holder != ticket.ceilingHolder }
    private var title: String { intent == .reviewer && stage == nil ? "Reviewer" : approves ? "Approve" : "Review" }
    private var confirmation: String? {
        if intent == .reviewer && stage == nil { return nil }
        return approves ? "Approve" : "Save"
    }

    var body: some View {
        SheetForm(title: title, confirmTitle: confirmation,
                  canConfirm: ticket.holders.contains(holder) && (approves || changed), action: action,
                  confirm: { commit(holder) }) {
            if intent == .reviewer { people }
            if intent != .reviewer || ticket.reviewChoices != nil {
                Section("Review stage") {
                    ForEach(choices) { choice in
                        CheckRow(label: choice.id == "done" ? "No further review" : InlineMarkdown.label(choice.label),
                                 selected: choice.id == selected) {
                            stage = choice.id
                            Haptics.play(.selection)
                        }.accessibilityIdentifier("decision.stage.\(choice.id)")
                    }
                }
            }
            if intent != .reviewer { people }
            if let note, !note.isEmpty {
                Section("Note to Worker") { Text(note).textSelection(.enabled).accessibilityIdentifier("decision.note") }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private var people: some View {
        Section("Reviewer") {
            if !ticket.holders.contains(ticket.ceilingHolder) {
                LabeledContent("Current reviewer", value: ticket.reviewerRole)
            }
            ForEach(ticket.holders, id: \.self) { principal in
                CheckRow(label: label(principal), selected: holder == principal) {
                    if intent == .reviewer && stage == nil {
                        if principal == ticket.ceilingHolder { dismiss() }
                        else { commit(principal) }
                    } else {
                        reviewer = principal
                        Haptics.play(.selection)
                    }
                }
                .accessibilityIdentifier("decision.\(intent == .reviewer ? "reviewer" : "holder").\(principal.kind)")
            }
        }
    }

    private func label(_ principal: Principal) -> String {
        if intent == nil, principal.kind == "manager", let title = ticket.managerTitle { return "Manager · \(InlineMarkdown.label(title))" }
        return ticket.reviewerRole(principal)
    }

    private func commit(_ holder: Principal) {
        let limit = selected
        let change = stage == nil ? nil : limit
        let approval = approves
        action.start({
            if approval, let approve { try await approve(limit, holder) }
            else { try await save(change, holder) }
        }, onSuccess: { dismiss() })
    }
}

extension View {
    func decisionSheets(_ sheet: Binding<DecisionSheet?>, ticket: TicketDetail?, manifest: ReviewWorkerManifest?, note: String?,
                        onDismiss: @escaping () -> Void,
                        approve: @escaping (String, Principal) async throws -> Void,
                        setReviewer: @escaping (String?, Principal) async throws -> Void) -> some View {
        self.sheet(item: sheet, onDismiss: onDismiss) { kind in
            if let ticket, let manifest {
                ReviewSettings(ticket: ticket, manifest: manifest, intent: kind, note: note,
                               approve: approve, save: setReviewer)
            }
        }
    }
}
