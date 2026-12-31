import SwiftUI

/// Keep the plan that was visible when the sheet opened, even across a refresh.
struct StageReviewerSheet: View {
    @State var ticket: TicketDetail
    let stage: String
    let save: (TicketDetail, Principal?) async throws -> Void
    let found: (TicketDetail, Principal?) async -> Void
    @State private var action = SheetAction()
    @State private var submitted: Principal??
    @State private var choosingAgent = false
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    private var selected: Principal? { ticket.stageReviewers?[stage] ?? nil }

    var body: some View {
        SheetForm(title: "Reviewer", action: action) {
            Section {
                CheckRow(label: ReviewWords.waiting(nil), selected: selected == nil, face: ReviewerAvatar.none) { choose(nil) }
                    .accessibilityIdentifier("decision.reviewer.none")
                ForEach(ticket.holders(chosen: selected, drivers: store.pickerDrivers), id: \.self) { person in
                    CheckRow(label: ticket.reviewerRole(person), selected: selected == person, face: .forReviewer(person)) { choose(person) }
                        .accessibilityIdentifier("decision.reviewer.\(person.kind)")
                }
                if ticket.takesAgentReviewer {
                    Button("Another agent…") { choosingAgent = true }
                        .accessibilityIdentifier("decision.reviewer.another-agent")
                }
            }
        }
        .presentationDetents([.medium])
        .sheet(isPresented: $choosingAgent) {
            if let start = ticket.holders(chosen: selected, drivers: store.pickerDrivers).last { ReviewerAgentSheet(ticket: ticket, start: start) { choose($0) } }
        }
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

struct ReviewMoveSheet: View {
    @State var ticket: TicketDetail
    let save: (TicketDetail, Principal, String) async throws -> Void
    let found: (TicketDetail, Principal) async -> Void
    @State private var action = SheetAction(lostAnswer: "No answer yet. Press Change again.")
    @State private var picked: Principal?
    @State private var choosingAgent = false
    @State private var note = ""
    @State private var saved = false
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    private var choice: Principal { picked ?? ticket.manager }
    private var people: [Principal] { ticket.holders(chosen: choice.agentRun == nil ? ticket.currentReviewer : choice, drivers: store.pickerDrivers) }
    private var moves: Bool { choice != ticket.currentReviewer }
    private var name: String { choice.agentName ?? (choice.kind == "chief" ? RoleName.boss : "the Manager") }
    private var server: String { LocalStore.server(store.baseURL) }
    /// The note belongs to the proposal that the person read. It outlives a closed sheet.
    private var draftID: String? {
        ticket.pendingProposal.map { DecisionGuidance.draftIdentity(ticketID: ticket.id, proposal: $0) + ":reviewer-note" }
    }
    /// The move of this sheet is not a change.
    private var changed: Bool {
        guard !saved, !action.busy, !action.unconfirmed, let proposal = ticket.pendingProposal else { return false }
        return !store.permitsApproval(server: server, ticket: ticket, proposal: proposal)
    }

    var body: some View {
        SheetForm(title: "Reviewer", confirmTitle: "Change", canConfirm: moves && !changed, action: action, confirm: submit) {
            if changed, action.error != DecisionScopeChange.changedMessage {
                Section {
                    Text(DecisionScopeChange.changedMessage).textSelection(.enabled).foregroundStyle(RegularStaffTheme.error)
                        .accessibilityIdentifier("review-move.changed")
                }
            }
            Section {
                ReviewerChoice(people: people, choice: choice) { picked = $0 }
                    .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                if ticket.takesAgentReviewer && !people.contains(where: { $0.kind == "agent" }) {
                    Button("Choose an agent…") { choosingAgent = true }
                }
            }
            // The check after a lost answer looks for the same move, so it cannot change now.
            .disabled(action.unconfirmed)
            if let run = choice.agentRun {
                Section {
                    Button { choosingAgent = true } label: {
                        HStack {
                            Text(name)
                            if !run.effort.isEmpty { Text(run.effort.capitalized).foregroundStyle(RegularStaffTheme.muted) }
                            Spacer()
                            Image(systemName: "chevron.right").font(.footnote).foregroundStyle(RegularStaffTheme.faint)
                        }.contentShape(Rectangle())
                    }
                    .foregroundStyle(.primary)
                    .accessibilityLabel("Model").accessibilityValue(run.effort.isEmpty ? name : "\(name), \(run.effort)")
                    .accessibilityIdentifier("review-move.model")
                }
                .disabled(action.unconfirmed)
            }
            if choice.kind != "owner" {
                if moves, ticket.canNoteReview {
                    Section {
                        TextField("Any notes for the review", text: $note, axis: .vertical)
                            .lineLimit(4...10)
                            .disabled(action.unconfirmed)
                            .accessibilityLabel("Notes for the review")
                            .accessibilityIdentifier("review-move.note")
                    }
                } else if !moves, case .text(let text) = ticket.reviewNote {
                    Section { Text(text).textSelection(.enabled).accessibilityIdentifier("review-move.saved-note") }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .sheet(isPresented: $choosingAgent) { ReviewerAgentSheet(ticket: ticket, start: choice) { picked = $0 } }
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

/// The system's segmented control does not show a character beside a name.
private struct ReviewerChoice: View {
    let people: [Principal]
    let choice: Principal
    let choose: (Principal) -> Void
    /// The form clips its row to round ends, so smaller corners look cut off.
    private static let corner: CGFloat = 25
    @Namespace private var parts
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
        layout { ForEach(people, id: \.kind) { part($0) } }
            .background {
                RoundedRectangle(cornerRadius: Self.corner - 3).fill(RegularStaffTheme.Web.choiceFill).shadow(color: .black.opacity(0.12), radius: 1, y: 1)
                    .matchedGeometryEffect(id: choice.kind, in: parts, isSource: false)
            }
            .padding(3)
            .background(RegularStaffTheme.Item.well, in: RoundedRectangle(cornerRadius: Self.corner))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Reviewer").accessibilityValue(label(choice))
            .accessibilityAdjustableAction { step($0 == .increment ? 1 : -1) }
            .accessibilityAction { step(1, around: true) }
            .accessibilityIdentifier("review-move.choice")
    }

    private func label(_ person: Principal) -> String {
        person.kind == "agent" ? "Agent" : RoleName.title(person.kind, fallback: RoleName.manager)
    }

    private func part(_ person: Principal) -> some View {
        let chosen = person.kind == choice.kind
        return Button { pick(person) } label: {
            HStack(spacing: RegularStaffTheme.Space.sm) {
                if !size.isAccessibilitySize {
                    ReviewerFaceView(avatar: .forReviewer(person), size: StageHeaderFit.sheetFaceSize).opacity(chosen ? 1 : 0.6)
                }
                Text(label(person)).font(.subheadline).lineLimit(1)
            }
            .foregroundStyle(chosen ? RegularStaffTheme.strong : RegularStaffTheme.muted)
            .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .matchedGeometryEffect(id: person.kind, in: parts)
    }

    private func step(_ by: Int, around: Bool = false) {
        guard let at = people.firstIndex(where: { $0.kind == choice.kind }) else { return }
        let next = around ? (at + by) % people.count : at + by
        if people.indices.contains(next) { pick(people[next]) }
    }

    private func pick(_ next: Principal) {
        guard next.kind != choice.kind else { return }
        Haptics.play(.selection)
        withAnimation(reduceMotion ? nil : RegularStaffTiming.move.animation) { choose(next) }
    }
}

/// The model and the reasoning of an agent Reviewer.
private struct ReviewerAgentSheet: View {
    let ticket: TicketDetail
    let start: Principal
    let choose: (Principal) -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var read = ModelListRead()
    @State private var picks = ModelChoice()
    private var saved: ModelChoice {
        guard var run = start.agentRun else { return ModelChoice() }
        run.backend = catalog.value?.row(run.backend, account: start.agentAccount, in: store.agentAccounts) ?? run.backend
        return run
    }
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(.ticket(ticket.id), machineID: ticket.machineId) }

    var body: some View {
        NavigationStack {
            Form {
                ModelChoiceSections(catalog: catalog, read: read, picks: $picks, saved: saved.backend, machine: store.machineName(ticket.machineId)) { card in
                    let account = card.accountToSave(replacing: start.agentAccount, of: start.agentRun?.backend ?? "", in: store.agentAccounts)
                    choose(.agent(backend: PickerRow.id(card.backendKey, account: account), model: picks.model, effort: picks.effort))
                    dismiss()
                }
            }
            .regularStaffScreen().modifier(ServerConnectionBannerInset())
            .navigationTitle("Model").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .modifier(ModelListLoading(catalog: catalog, read: $read, picks: $picks, saved: saved.backend) { _ in saved })
        }
        .presentationDragIndicator(.visible)
    }
}
