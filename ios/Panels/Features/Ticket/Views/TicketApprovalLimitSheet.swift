import SwiftUI

/// The Reviewer of a stage that does not wait for review. Keep the plan that was visible when the sheet opened, even across a refresh.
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
                CheckRow(label: "None", selected: selected == nil, face: ReviewerAvatar.none) { choose(nil) }
                    .accessibilityIdentifier("decision.reviewer.none")
                ForEach(ticket.holders, id: \.self) { person in
                    CheckRow(label: ticket.reviewerRole(person), selected: selected == person, face: .forReviewer(person)) { choose(person) }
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

/// Moves the review of a waiting proposal between the User and The Boss or the Manager. The User can
/// say what the new Reviewer must check, so the move goes with Save and not with the choice.
struct ReviewMoveSheet: View {
    /// The Ticket as the person read it when the sheet opened.
    @State var ticket: TicketDetail
    let save: (TicketDetail, Principal, String) async throws -> Void
    /// After a lost answer, the check found this move saved.
    let found: (TicketDetail, Principal) async -> Void
    @State private var action = SheetAction(lostAnswer: "No answer yet. Press Save again.")
    @State private var toAgent = true
    @State private var note = ""
    @State private var saved = false
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    private var agent: Principal { ticket.manager }
    private var choice: Principal { toAgent ? agent : Principal(kind: "owner", id: "owner") }
    private var moves: Bool { choice != ticket.currentReviewer }
    private var agentName: String { agent.kind == "chief" ? RoleName.boss : "the Manager" }
    private var server: String { LocalStore.server(store.baseURL) }
    /// The note belongs to the proposal that the person read. It outlives a closed sheet.
    private var draftID: String? {
        ticket.pendingProposal.map { DecisionGuidance.draftIdentity(ticketID: ticket.id, proposal: $0) + ":reviewer-note" }
    }
    /// The live view shows another proposal, stage or Reviewer. The move of this sheet is not a change.
    private var changed: Bool {
        guard !saved, !action.busy, !action.unconfirmed, let proposal = ticket.pendingProposal else { return false }
        return !store.permitsApproval(server: server, ticket: ticket, proposal: proposal)
    }

    var body: some View {
        SheetForm(title: "Reviewer", confirmTitle: "Save", canConfirm: moves && !changed, action: action, confirm: submit) {
            if changed, action.error != DecisionScopeChange.changedMessage {
                Section {
                    Text(DecisionScopeChange.changedMessage).textSelection(.enabled).foregroundStyle(PanelsTheme.error)
                        .accessibilityIdentifier("review-move.changed")
                }
            }
            Section {
                ReviewerChoice(agent: agent, agentName: ticket.reviewerRole(agent), toAgent: $toAgent)
                    .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
            }
            // The check after a lost answer looks for the same move, so it cannot change now.
            .disabled(action.unconfirmed)
            if toAgent {
                if moves, ticket.canNoteReview {
                    Section {
                        TextField("Any notes for \(agentName)'s review", text: $note, axis: .vertical)
                            .lineLimit(4...10)
                            .disabled(action.unconfirmed)
                            .accessibilityLabel("Notes for \(agentName)")
                            .accessibilityIdentifier("review-move.note")
                    }
                } else if !moves, case .text(let text) = ticket.reviewNote {
                    Section { Text(text).textSelection(.enabled).accessibilityIdentifier("review-move.saved-note") }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .onAppear { if let draftID { note = LocalStore.shared.draft(server: server, id: draftID) ?? "" } }
        .onChange(of: note) { _, note in
            if let draftID, !saved { LocalStore.shared.saveDraft(note, server: server, id: draftID) }
        }
    }

    private func submit() {
        let to = choice, words = note
        action.start(recorded: {
            let fresh = try await store.client.ticket(ticket.id)
            guard DecisionScopeChange.moved(ticket, to: to, in: fresh) else { return false }
            finished()
            await found(fresh, to)
            return true
        }, {
            try await save(ticket, to, words)
            finished()
        }, onSuccess: { dismiss() })
    }

    private func finished() {
        saved = true
        if let draftID { LocalStore.shared.saveDraft("", server: server, id: draftID) }
    }
}

/// The User, or the one who can review instead. The system's segmented control does not show a
/// character beside a name.
private struct ReviewerChoice: View {
    let agent: Principal
    let agentName: String
    @Binding var toAgent: Bool
    /// Half the height of the control. The form clips its row to round ends, so smaller corners look cut off.
    private static let corner: CGFloat = 25
    @Namespace private var parts
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
        layout { part(false); part(true) }
            .background {
                RoundedRectangle(cornerRadius: Self.corner - 3).fill(PanelsTheme.Web.choiceFill).shadow(color: .black.opacity(0.12), radius: 1, y: 1)
                    .matchedGeometryEffect(id: toAgent, in: parts, isSource: false)
            }
            .padding(3)
            .background(PanelsTheme.Item.well, in: RoundedRectangle(cornerRadius: Self.corner))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Reviewer").accessibilityValue(toAgent ? agentName : RoleName.user)
            .accessibilityAdjustableAction { choose($0 == .increment) }
            .accessibilityAction { choose(!toAgent) }
            .accessibilityIdentifier("review-move.choice")
    }

    private func part(_ isAgent: Bool) -> some View {
        Button { choose(isAgent) } label: {
            HStack(spacing: PanelsTheme.Space.sm) {
                if !size.isAccessibilitySize {
                    ReviewerFaceView(avatar: isAgent ? .forReviewer(agent) : .user, size: StageHeaderFit.sheetFaceSize)
                        .opacity(toAgent == isAgent ? 1 : 0.6)
                }
                Text(isAgent ? agentName : RoleName.user).font(.subheadline)
            }
            .foregroundStyle(toAgent == isAgent ? PanelsTheme.strong : PanelsTheme.muted)
            .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .matchedGeometryEffect(id: isAgent, in: parts)
    }

    private func choose(_ next: Bool) {
        guard next != toAgent else { return }
        Haptics.play(.selection)
        withAnimation(reduceMotion ? nil : PanelsTiming.move.animation) { toAgent = next }
    }
}
