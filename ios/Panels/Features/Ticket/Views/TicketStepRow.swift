import SwiftUI

/// One persistent row per result. Only a change to this field's current status resets its disclosure.
struct TicketStepRow: View {
    let field: TicketWorkerType.Field
    let presentation: TicketPresentation
    let decision: TicketDecisionState
    let openReview: () -> Void
    let refresh: () async -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var size
    @State private var disclosure: Bool?
    private var ticket: TicketDetail { presentation.ticket }
    private var current: Bool { field.id == presentation.currentField }
    private var expanded: Bool { disclosure ?? current }
    private var complete: Bool { presentation.isComplete(field.id) }
    private var proposal: TicketProposal? {
        guard current, ticket.pendingProposal?.field == field.id else { return nil }
        return ticket.pendingProposal
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
                                                 : AnyLayout(HStackLayout(spacing: 8))
            layout {
                Button {
                    withAnimation(reduceMotion ? nil : PanelsTiming.move.animation) { disclosure = !expanded }
                } label: {
                    HStack(spacing: 10) {
                        mark
                        Text(InlineMarkdown.label(field.label)).panelsScaledFont(size: PanelsTheme.Web.bodySize, weight: current ? .semibold : .regular)
                        Spacer(minLength: 0)
                        if let status {
                            Text(InlineMarkdown.label(status)).panelsScaledFont(size: PanelsTheme.Web.smallSize)
                                .foregroundStyle(PanelsTheme.Web.tertiary).multilineTextAlignment(.trailing)
                        }
                    }
                    .foregroundStyle(current ? PanelsTheme.Web.strong : PanelsTheme.Web.secondary)
                    .multilineTextAlignment(.leading).padding(.horizontal, 12).padding(.vertical, 6)
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(StageKeyStyle()).accessibilityIdentifier("ticket-step-\(field.id)")
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                if let proposal {
                    ReviewerKey(ticket: ticket, inStage: true, open: decision.sheet != nil) {
                        decision.reloadNote()
                        _ = decision.capture(presentation: presentation, proposal: proposal, api: store.client)
                        decision.sheet = .reviewer
                    }
                    .disabled(decision.pending || decision.busyAction != nil || !decision.matches(presentation: presentation, proposal: proposal, api: store.client))
                }
            }
            if expanded {
                VStack(alignment: .leading, spacing: 12) {
                    if let proposal {
                        ProposalText(proposal: proposal, lead: false)
                            .modifier(ProseLinkNavigation(dock: .ticketProposal(ticketID: ticket.id, source: proposal)))
                            .padding(.leading, 20)
                        if field.id == "brief" { WorkerSetupLine(ticket: ticket, refresh: refresh) }
                        TicketDecisionDock(presentation: presentation, proposal: proposal, decision: decision)
                    } else if current {
                        if ticket.stage != "needs_brief" {
                            let stage = InlineMarkdown.label(presentation.ceilingLabel)
                            Button(action: openReview) {
                                Text(ticket.ceiling == "done" ? "**No further review**" : "Review at **\(stage)** · Reviewer **\(ticket.reviewerRole)**")
                                    .multilineTextAlignment(.leading).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            }.buttonStyle(.plain).accessibilityIdentifier("ticket-approval-limit")
                                .systemCopyText(ticket.ceiling == "done" ? "No further review" : "Review at \(stage) · Reviewer \(ticket.reviewerRole)")
                                .foregroundStyle(PanelsTheme.Web.secondary).padding(.leading, 20)
                        }
                        WorkerSetupLine(ticket: ticket, refresh: refresh)
                    } else {
                        StageResult(ticket: ticket, field: field, editable: complete, refresh: refresh).padding(.leading, 20)
                    }
                }
                .padding(.horizontal, 12).padding(.bottom, 14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .transition(.opacity)
            }
        }
        .background(expanded ? (proposal == nil ? PanelsTheme.Web.surface2 : PanelsTheme.Web.cardFill) : .clear,
                    in: RoundedRectangle(cornerRadius: PanelsTheme.Web.cardRadius))
        .onChange(of: current) { _, _ in disclosure = nil }
    }

    private var status: String? {
        if let approval = ticket.fieldApprovals[field.id] { return ticket.approvalLabels?[field.id] ?? approval.displayLabel }
        guard current, proposal == nil else { return nil }
        return presentation.display?.label ?? "Waiting"
    }

    @ViewBuilder private var mark: some View {
        let state = complete ? "completed" : current ? presentation.display?.mark ??
            (proposal == nil ? "current-waiting" : "current-awaiting-approval") : "upcoming"
        Group {
            switch state {
            case "completed": Circle().fill(PanelsTheme.Web.success).accessibilityLabel("Complete")
            case "errored": Circle().fill(PanelsTheme.Web.error).accessibilityLabel("Errored")
            case "current-running": RingSpinner(size: .compact, color: PanelsTheme.Web.accent).accessibilityLabel("Staff active")
            case "current-awaiting-approval": Circle().fill(PanelsTheme.Web.accent).accessibilityLabel("Needs review")
            case "upcoming": Circle().strokeBorder(PanelsTheme.Web.tertiary, lineWidth: 2).opacity(0.56).accessibilityLabel("Upcoming")
            default: Circle().strokeBorder(PanelsTheme.Web.accent, lineWidth: 2).accessibilityLabel("Current stage")
            }
        }.frame(width: 9, height: 9)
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
    let ticket: TicketDetail
    let refresh: () async -> Void
    @State private var open = false
    var body: some View {
        if ticket.employeeConfigurationEditable {
            VStack(alignment: .leading, spacing: 4) {
                TicketMachineLabel(locale: ticket.locale, machineId: ticket.machineId, selectable: true)
                Button { open = true } label: {
                    Text([ticket.employeeBackend, ticket.employeeLaunchModel, ticket.employeeLaunchReasoningEffort?.capitalized]
                        .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(PanelsTheme.TypeScale.small).frame(minHeight: 44)
                }.sheet(isPresented: $open) { TicketWorkerSetup(ticket: ticket, refresh: refresh) }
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
    @State private var action = SheetAction()
    private var resource: ResourceHandle<TicketFieldBody> { store.resources.handle(TicketResources.field(ticket.id, field.id)) }

    var body: some View {
        Group {
            if let error = resource.error {
                LoadErrorView(message: error) { await resource.refresh() }
            } else if let value = resource.value?.value ?? ticket.fieldValues[field.id] {
                PanelsMarkdown(source: value.isEmpty ? "Not written yet." : value, baseURL: store.baseURL)
                if editable {
                    Button("Edit") { original = value; draft = value; editing = true }
                        .frame(minHeight: 44).accessibilityLabel("Edit \(InlineMarkdown.label(field.label))")
                }
            } else { ProgressView() }
        }
        .resourceDemand(resource)
        .sheet(isPresented: $editing) {
            SheetForm(title: InlineMarkdown.label(field.label), confirmTitle: "Save", canConfirm: draft != original, action: action, confirm: {
                action.start({
                    try await store.client.editResult(ticket.id, field: field.id, value: draft, replacing: original)
                    store.resources.invalidate([resource.key])
                    await resource.refresh()
                    await refresh()
                }, onSuccess: { editing = false })
            }) {
                TextEditor(text: $draft).frame(minHeight: 210).accessibilityLabel(InlineMarkdown.label(field.label))
            }
        }
    }
}
