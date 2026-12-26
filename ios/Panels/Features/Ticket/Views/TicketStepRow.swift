import SwiftUI

struct TicketStepRow: View {
    let field: TicketWorkerType.Field
    let presentation: TicketPresentation
    let decision: TicketDecisionState
    let refresh: () async -> Void
    @State private var reviewerEdit: ReviewerEdit?
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var disclosure: Bool?
    private var ticket: TicketDetail { presentation.ticket }
    private var current: Bool { field.id == presentation.currentField }
    private var expanded: Bool { disclosure ?? current }
    private var complete: Bool { presentation.isComplete(field.id) }
    private var sentBack: Bool { ticket.fieldApprovals[field.id]?.wasSentBack == true }
    private var failed: Bool { ticket.fieldApprovals[field.id]?.commandFailed == true }
    /// Who decided a completed step.
    private var passedWords: String? {
        guard complete, let approval = ticket.fieldApprovals[field.id] else { return nil }
        return ReviewWords.passed(approval, label: ticket.approvalLabels?[field.id])
    }
    private var reviewWords: String? {
        guard let stage = presentation.manifest.stages.first(where: { $0.gatingField == field.id })?.id,
              let reviewer = ticket.stageReviewers?[stage] else { return nil }
        return passedWords ?? ReviewWords.waiting(reviewer)
    }
    private var proposal: TicketProposal? {
        guard current, ticket.pendingProposal?.field == field.id else { return nil }
        return ticket.pendingProposal
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            StageHeader(label: field.label, current: current, row: .init(id: field.id, expanded: expanded) {
                withAnimation(reduceMotion ? nil : PanelsTiming.move.animation) { disclosure = !expanded }
            }, reviewWords: reviewWords) { mark } reviewer: { showsFace in
                if let stage = presentation.manifest.stages.first(where: { $0.gatingField == field.id })?.id,
                   let reviewer = ticket.stageReviewers?[stage] {
                    ReviewerKey(ticket: ticket, stage: stage, open: reviewerEdit != nil, showsFace: showsFace && passedWords == nil,
                                person: reviewer, passed: passedWords) {
                        reviewerEdit = ReviewerEdit(ticket: ticket, stage: stage)
                    }
                        .disabled(decision.pending || decision.busyAction != nil)
                }
            }
            .sheet(item: $reviewerEdit) { edit in reviewerSheet(edit) }
            if expanded {
                VStack(alignment: .leading, spacing: 12) {
                    // A completed step says it in its row.
                    if let approval = ticket.fieldApprovals[field.id], passedWords == nil || reviewWords == nil {
                        Text(ReviewWords.passed(approval, label: ticket.approvalLabels?[field.id]))
                            .foregroundStyle(PanelsTheme.Web.tertiary).padding(.leading, 20)
                    }
                    if sentBack { SentBackNote(ticket: ticket, field: field.id).padding(.leading, 20) }
                    if let proposal {
                        VStack(alignment: .leading, spacing: 12) {
                            ProposalContent(card: proposal.card, text: proposal.body, pages: proposal.pages, bleed: 12)
                                .environment(\.answersScope, decision.pending ? nil : AnswersScope(server: LocalStore.server(store.baseURL), ticketID: ticket.id, proposal: proposal))
                            CommandRunLine(proposal: proposal, ticketID: ticket.id)
                        }
                            .modifier(ProseLinkNavigation(dock: .ticketProposal(ticketID: ticket.id, source: proposal)))
                            .padding(.leading, 20)
                        if proposal.isBrief { WorkerSetupLine(ticket: ticket, refresh: refresh) }
                        if ticket.managerArchivedAt == nil {
                            TicketDecisionDock(presentation: presentation, proposal: proposal, decision: decision)
                                .padding(.bottom, 8).id(DecisionNoteInSight.target).padding(.bottom, -8)
                        }
                    } else if current {
                        if presentation.runsCommand {
                            Text("Running command").foregroundStyle(PanelsTheme.Web.tertiary).padding(.leading, 20)
                                .accessibilityIdentifier("ticket-running-command")
                        }
                        WorkerSetupLine(ticket: ticket, refresh: refresh)
                        CommandApprovalStep(ticket: ticket)
                    } else {
                        StageResult(ticket: ticket, field: field, editable: complete && !sentBack && !failed, refresh: refresh).padding(.leading, 20)
                    }
                }
                .padding(.horizontal, 12).padding(.bottom, 14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .transition(.opacity)
            }
        }
        .panelsCard(expanded ? (proposal == nil ? PanelsTheme.Web.surface2 : PanelsTheme.Web.cardFill) : .clear,
                    radius: PanelsTheme.Web.cardRadius, edge: expanded ? PanelsTheme.cardEdge : .clear)
        .onChange(of: current) { _, _ in disclosure = nil }
    }

    /// The Ticket as it was when the sheet opened, so a proposal that arrives does not change the sheet.
    private struct ReviewerEdit: Identifiable {
        let id = UUID(), ticket: TicketDetail, stage: String
        var movesReview: Bool { stage == ticket.stage && ticket.pendingProposal != nil }
    }
    @ViewBuilder private func reviewerSheet(_ edit: ReviewerEdit) -> some View {
        if edit.movesReview {
            ReviewMoveSheet(ticket: edit.ticket, save: { original, person, note in
                _ = try await DecisionScopeChange().save(api: store.client, ticket: original, holder: person, note: note)
                await refresh()
            }, found: { _, _ in await refresh() })
        } else {
            StageReviewerSheet(ticket: edit.ticket, stage: edit.stage, save: { original, person in
                try await store.client.setReviewer(original, stage: edit.stage, reviewer: person)
                await refresh()
            }, found: { _, _ in await refresh() })
        }
    }

    @ViewBuilder private var mark: some View {
        let state = sentBack ? "sent-back" : failed ? "errored" : complete ? "completed" : current && decision.pending ? "current-decided" : current ? presentation.display?.mark ??
            (proposal == nil ? "current-waiting" : "current-awaiting-approval") : "upcoming"
        Group {
            switch state {
            case "completed": Circle().fill(PanelsTheme.Web.success).accessibilityLabel("Complete")
            case "sent-back": Image(systemName: "arrow.uturn.backward").font(.system(size: 9, weight: .semibold))
                .foregroundStyle(PanelsTheme.Web.tertiary).accessibilityLabel("Sent back")
            case "errored": Circle().fill(PanelsTheme.Web.error).accessibilityLabel(failed ? "Failed" : WorkerGroup.errored.title)
            case "current-running": RingSpinner(size: .compact, color: PanelsTheme.Web.accent).accessibilityLabel("Working")
            case "current-awaiting-approval": Circle().fill(PanelsTheme.Web.accent).accessibilityLabel("Needs review")
            case "current-decided": Circle().strokeBorder(PanelsTheme.Web.tertiary, lineWidth: 2).accessibilityLabel("Current stage")
            case "upcoming": Circle().strokeBorder(PanelsTheme.Web.tertiary, lineWidth: 2).opacity(0.56).accessibilityLabel("Upcoming")
            default: Circle().strokeBorder(PanelsTheme.Web.accent, lineWidth: 2).accessibilityLabel("Current stage")
            }
        }.frame(width: 9, height: 9)
    }
}

/// Why the proposal was sent back. The note holds its files as links.
private struct SentBackNote: View {
    @Environment(AppStore.self) private var store
    let ticket: TicketDetail
    let field: String

    var body: some View {
        if let note = ticket.sentBackNotes?[field] {
            PanelsMarkdown(source: note, baseURL: store.baseURL)
                .padding(.leading, 12)
                .overlay(alignment: .leading) { Rectangle().fill(PanelsTheme.Web.tertiary.opacity(0.4)).frame(width: 2) }
                .accessibilityIdentifier("ticket-sent-back-note")
        }
        if let missing = ticket.fieldApprovals[field]?.sentBack?.filesWithoutCopy, !missing.isEmpty {
            Text("No copy was kept of \(missing.joined(separator: ", ")). A link to it can open a newer file, or none.")
                .foregroundStyle(PanelsTheme.Web.tertiary)
        }
    }
}

struct StageKeyStyle: ButtonStyle {
    var reviewer = false
    var open = false
    func makeBody(configuration: Configuration) -> some View {
        let lit = configuration.isPressed || open
        configuration.label
            .foregroundStyle(lit && reviewer ? Color.white : PanelsTheme.Web.text)
            .background(lit ? (reviewer ? PanelsTheme.Web.reviewerPressed : PanelsTheme.Web.hover) : .clear,
                        in: RoundedRectangle(cornerRadius: PanelsTheme.Web.cardRadius))
    }
}

struct WorkerSetupLine: View {
    @Environment(AppStore.self) private var store
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(.ticket(ticket.id), machineID: ticket.machineId) }
    private var backend: TicketBackend? { catalog.value?.backends.first { $0.id == ticket.employeeBackend } }
    private var accountName: String? { store.agentAccounts?.shownName(ticket.employeeAccountId, of: ticket.employeeBackend) }
    let ticket: TicketDetail
    let refresh: () async -> Void
    @State private var open = false
    var body: some View {
        if ticket.employeeConfigurationEditable {
            VStack(alignment: .leading, spacing: 4) {
                TicketMachineLabel(locale: ticket.locale, machineId: ticket.machineId, machineName: ticket.machineName, selectable: true)
                let setup = [(backend?.label(in: store.drivers) ?? store.backendLabel(ticket.employeeBackend)) + (accountName.map { " " + $0 } ?? ""),
                             ModelName.display(ticket.employeeLaunchModel, in: backend),
                             ticket.employeeLaunchReasoningEffort?.capitalized]
                    .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
                Button { open = true } label: {
                    Text(setup).font(PanelsTheme.TypeScale.small).frame(minHeight: 44)
                }
                .systemCopyText(setup)
                .accessibilityIdentifier("ticket-worker-setup")
                .sheet(isPresented: $open) { TicketWorkerSetup(ticket: ticket, refresh: refresh) }
                .resourceDemand(catalog)
            }
        }
    }
}

private struct StageResult: View {
    let ticket: TicketDetail
    let field: TicketWorkerType.Field
    let editable: Bool
    let refresh: () async -> Void
    @Environment(AppStore.self) private var store
    @State private var editing = false
    @State private var original = ""
    @State private var draft = ""
    @State private var submitted = ""
    /// The draft is then the text that the agent filed, with all its parts.
    @State private var hasParts = false
    @State private var action = SheetAction()
    private var resource: ResourceHandle<TicketFieldBody> { store.resources.handle(TicketResources.field(ticket.id, field.id)) }

    var body: some View {
        Group {
            if let error = resource.error {
                LoadErrorView(message: error) { await resource.refresh() }
            } else if let value = resource.value?.value ?? ticket.fieldValues[field.id] {
                ProposalContent(card: resource.value?.card, text: value.isEmpty ? "Not written yet." : value, pages: resource.value?.pages, bleed: 12)
                if editable {
                    Button("Edit") {
                        hasParts = resource.value?.editableText != nil
                        original = resource.value?.editableText ?? value; draft = original; action = SheetAction(); editing = true
                    }
                        .frame(minHeight: 44).accessibilityLabel("Edit \(InlineMarkdown.label(field.label))")
                }
            } else { ProgressView() }
        }
        .resourceDemand(resource)
        .sheet(isPresented: $editing) {
            SheetForm(title: InlineMarkdown.label(field.label), confirmTitle: "Save", canConfirm: draft != original,
                      hasUnsavedChanges: draft != original, isFullHeight: true, action: action, confirm: {
                action.start(recorded: {
                    let saved = try await store.client.ticketField(ticket.id, field: field.id)
                    guard (hasParts ? saved.editableText : saved.value) == submitted else { return false }
                    // The home holds the last save. A later edit replaces that text.
                    original = submitted
                    if draft != submitted { return false }
                    await showSaved()
                    return true
                }, {
                    submitted = draft
                    try await store.client.editResult(ticket.id, field: field.id, value: draft, replacing: original, hasParts: hasParts)
                    await showSaved()
                }, onSuccess: { editing = false })
            }) {
                TextEditor(text: $draft).frame(minHeight: 210).accessibilityLabel(InlineMarkdown.label(field.label))
            }
        }
    }

    private func showSaved() async {
        store.resources.invalidate([resource.key])
        await resource.refresh()
        await refresh()
    }
}
