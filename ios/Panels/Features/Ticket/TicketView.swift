import SwiftUI
import UIKit

struct TicketView: View {
    let ticketID: String
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openRoute) private var openRoute
    private var resource: ResourceHandle<TicketRead> { store.resources.handle(TicketResources.detail(ticketID)) }
    private var detail: TicketDetail? { resource.value?.detail }
    private var manifestResource: ResourceHandle<TicketWorkerTypes>? {
        guard let detail, detail.workflow == nil, let type = detail.workerType else { return nil }
        return store.resources.handle(TicketResources.manifest(type))
    }
    private var manifest: TicketWorkerType? { detail?.workflow ?? manifestResource?.value?.workerTypes.first }
    @ScaledMetric(relativeTo: .title) private var titleSize = PanelsTheme.Web.pageTitleSize
    private var artifactResource: ResourceHandle<ArtifactPage> { store.resources.handle(ArtifactResources.page(owner)) }
    private var codeResource: ResourceHandle<TicketCode> { store.resources.handle(TicketResources.code(ticketID)) }
    private var error: String? { resource.error ?? manifestResource?.error }
    @Environment(PageFrame.self) private var frame: PageFrame?
    @State private var actionsOpen = false
    @State private var deleted = false
    @State private var moveOpen = false
    @State private var blockerRemoval = SheetAction()
    private var mover: WorkMoveOwner { WorkMoveOwner(Principal(kind: "ticket", id: ticketID)) }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var decision = TicketDecisionState()
    private var owner: ArtifactOwner { ArtifactOwner(kind: .ticket, id: ticketID) }
    private var presentation: TicketPresentation? {
        guard let detail, let manifest else { return nil }
        return TicketPresentation(ticket: detail, manifest: manifest, live: store.presentation?.ticketsById[detail.id])
    }

    var body: some View {
        ScreenTextEntryScope { textEntry in ticketContent(textEntry: textEntry) }
    }

    private func ticketContent(textEntry: ScreenTextEntryContext) -> some View {
        // Before the Ticket, so that a cold start restores the list first and its row comes with the page.
        let artifacts = artifactResource.value
        return ScrollView {
            VStack(alignment: .leading, spacing: PanelsTheme.Space.xl) {
                if let detail {
                    masthead(detail)
                    if let presentation {
                        VStack(spacing: 4) {
                            ForEach(presentation.manifest.fields) { field in
                                TicketStepRow(field: field, presentation: presentation, decision: decision,
                                              refresh: { await load(); await store.refresh() })
                                    .holdsPagePlace()
                            }
                        }
                        .animation(reduceMotion ? nil : PanelsTiming.move.animation, value: presentation.currentField)
                        .animation(reduceMotion ? nil : PanelsTiming.move.animation, value: detail.pendingProposal?.body)
                        .modifier(TicketDecisionHost(presentation: presentation, decision: decision) {
                            await load(); await store.refresh()
                        })
                        VStack(spacing: 0) {
                            if let code = codeResource.value, !code.repositories.isEmpty { TicketCodeRow(code: code) }
                            artifactRow(artifacts)
                        }
                    } else if error != nil || detail.workerType == nil {
                        LoadErrorView(message: error ?? "This task’s steps can’t load.") { await load() }
                    }
                } else if let row = store.presentation?.ticketsById[ticketID] {
                    VStack(alignment: .leading, spacing: PanelsTheme.Space.md) {
                        mastheadHead(managerId: row.managerId, managerTitle: row.managerTitle, title: row.title, locale: row.locale, machineId: row.machineId, machineName: nil)
                    }
                }
            }.frame(maxWidth: 720, alignment: .leading)
                .padding(.horizontal, AgentPageLayout.gutter).padding(.bottom, PanelsTheme.Space.lg)
                .frame(maxWidth: .infinity).pagePlaceContent()
        }
        .modifier(KeepsPagePlace())
        .scrollDismissesKeyboard(.interactively)
        .modifier(DecisionNoteInSight(focused: decision.noteFocused))
        .navigationTitle("").navigationBarTitleDisplayMode(.inline)
        .toolbar { if frame?.openChat == nil { ToolbarItem(placement: .topBarTrailing) { ticketMenu } } }
        // Beside the page, the Sidebar shows the way back. A task from a Review card returns to that card.
        .navigationBarBackButtonHidden(frame?.beside == true && (frame?.inReview == false || frame?.openChat != nil))
        .scrollContentBackground(.hidden).textCase(nil)
        .background(PanelsTheme.Web.surface).foregroundStyle(PanelsTheme.Web.text)
        .conversationNavigation(owner: .ticket(ticketID), conversationID: detail?.conversationId, refreshError: error, retry: { await load() }, textEntry: textEntry)
        .panelsRefreshable { await load(); await artifactResource.refreshNow(); await codeResource.refreshNow() }
        .screenLoadState("Task", hasContent: detail != nil, error: error) { await load() }
        .resourceDemand(resource)
        .resourceDemand(codeResource)
        // The home changes the Ticket when its code changes, as the web expects.
        .onChange(of: resource.entry.revision) { previous, _ in
            if previous != nil { Task { await codeResource.refreshNow() } }
        }
        .modifier(WorkMoveHost(owner: mover, currentMachineID: detail?.machineId, currentMachineName: detail?.machineName, isPresented: $moveOpen))
        .task(id: store.baseURL.absoluteString + "|" + (detail?.workerType ?? "") + "|" + String(detail?.workflow == nil)) {
            guard detail?.workflow == nil, let handle = manifestResource else { return }
            handle.acquire(); defer { handle.release() }
            await handle.refresh()
            while !Task.isCancelled { do { try await Task.sleep(for: .seconds(3600)) } catch { return } }
        }
        .navigationDemand("ticket:\(ticketID)", selected: ViewOwner(kind: "ticket", id: ticketID))
        .resourceDemand(artifactResource)
        .sheet(isPresented: $actionsOpen, onDismiss: {
            if deleted {
                dismiss()
                Task { await store.refresh() }
            }
        }) {
            if let detail {
                TicketActionsSheet(ticketID: detail.id, ticket: detail, manifest: manifest, client: store.client,
                    onDeleted: { deleted = true; actionsOpen = false },
                    refresh: { await load(); await store.refresh() })
            }
        }
        .modifier(ProseLinkNavigation(dock: .conversation(.ticket(ticketID))))
    }

    private var ticketMenu: some View {
        Button { actionsOpen = true } label: { BarIcon("Task actions", systemImage: "ellipsis") }.tint(PanelsTheme.Web.text)
            .accessibilityLabel("Task actions").accessibilityIdentifier("ticket-actions")
    }

    private func masthead(_ detail: TicketDetail) -> some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.md) {
            mastheadHead(managerId: detail.managerId, managerTitle: detail.managerTitle, title: detail.title, locale: detail.locale, machineId: detail.machineId, machineName: detail.machineName)
            WorkMoveLine(owner: mover) { moveOpen = true }
            if detail.recap.isEmpty {
                PendingRecap(requestedAt: detail.recapRequestedAt)
            } else {
                TicketRecapText(text: detail.recap)
                    .modifier(RecapMenu(target: Principal(kind: "ticket", id: detail.id), refresh: load))
            }
            if detail.managerArchivedAt == nil, let reason = detail.workerErrorReason {
                WorkerErrorCard(ticket: detail, reason: reason).id(reason)
            }
            if let wait = detail.githubWait {
                VStack(alignment: .leading, spacing: 0) {
                    let signIn = wait.contains("sign-in to GitHub")
                    Text(signIn ? wait + "." : wait + ". It starts by itself after that.").textSelection(.enabled).foregroundStyle(PanelsTheme.muted)
                    if signIn {
                        NavigationLink("Open Connections", value: AppRoute.settingsPage(.connections)).frame(minHeight: 44)
                            .accessibilityIdentifier("ticket.open-connections")
                    }
                }.font(PanelsTheme.TypeScale.small)
            }
            if let blockers = detail.blockerSummary?.blockedBy, !blockers.isEmpty {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
                    Text("Blocked by").textSelection(.enabled).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.faint)
                    ForEach(blockers, id: \.ticketId) { blocker in
                        let title = InlineMarkdown.label(blocker.title)
                        HStack(spacing: 0) {
                            NavigationLink(value: AppRoute.ticket(blocker.ticketId)) { Text(blocker.archived == true ? "\(title) (archived)" : title).multilineTextAlignment(.leading) }
                                .font(PanelsTheme.TypeScale.small).padding(.vertical, PanelsTheme.Space.xs)
                                .pageActionMenu([[.copy], [.removeBlocker]], can: { $0 == .copy || !blockerRemoval.busy }) { action in
                                    if action == .removeBlocker { remove(blocker) }
                                    else { UIPasteboard.general.string = title; Haptics.play(.success) }
                                }
                            Button { remove(blocker) } label: {
                                Image(systemName: "xmark").font(.caption).foregroundStyle(PanelsTheme.faint)
                                    .frame(width: 44, height: 44).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).disabled(blockerRemoval.busy)
                            .accessibilityLabel("Remove blocker \(title)").accessibilityIdentifier("remove-blocker-\(blocker.ticketId)")
                        }
                    }
                    if let error = blockerRemoval.error {
                        Text(error).textSelection(.enabled).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.Web.error)
                            .accessibilityIdentifier("remove-blocker-error")
                    }
                }
            }
            if detail.managerArchivedAt != nil {
                Text("This task was archived with its Manager.").textSelection(.enabled).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.faint)
            } else if detail.isBacklogged {
                Text(WorkerGroup.backlogged.title).textSelection(.enabled).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.faint)
            }
        }
    }

    @ViewBuilder private func mastheadHead(managerId: String?, managerTitle: String?, title: String, locale: String?, machineId: String?, machineName: String?) -> some View {
        HStack(spacing: 8) {
            Button {
                if let frame, frame.beside { frame.select(managerId.map { .manager($0) } ?? .chief) }
                else { openRoute(managerId.map { .orchestrator($0) } ?? .chief) }
            } label: {
                HStack(spacing: 6) {
                    FeltAvatarView(owner: managerId.map { .manager($0) } ?? .chief, size: 20, role: .still)
                    Text(InlineMarkdown.label(managerTitle ?? RoleName.boss)).lineLimit(1)
                }
            }
            .buttonStyle(.plain)
            .panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize)
            .foregroundStyle(PanelsTheme.Web.tertiary)
            .accessibilityLabel("Open \(InlineMarkdown.label(managerTitle ?? RoleName.boss))")
            .accessibilityIdentifier("ticket-owner")
            if let label = manifest?.label {
                Text(InlineMarkdown.label(label)).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.Web.tertiary)
            }
        }
        PanelsSelectableText(InlineMarkdown.label(title), font: .systemFont(ofSize: titleSize, weight: .semibold),
            color: UIColor(PanelsTheme.Web.strong), lineSpacing: 1, tracking: -0.26)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("ticket-title")
        TicketMachineLabel(locale: locale, machineId: machineId, machineName: machineName, selectable: true)
    }

    @ViewBuilder private func artifactRow(_ artifacts: ArtifactPage?) -> some View {
        if let error = artifactResource.error, artifacts == nil { LoadErrorView(message: error) { await artifactResource.refreshNow() } }
        if let artifacts, artifacts.total > 0 {
            ArtifactsRow(owner: owner, count: artifacts.total)
                .accessibilityIdentifier("ticket-artifacts")
        }
    }

    private func remove(_ blocker: TicketBlocker) {
        blockerRemoval.start({
            try await store.client.removeBlocker(blocker.ticketId, from: ticketID)
            await load()
        }, onSuccess: {})
    }

    private func load() async {
        store.resources.invalidate([resource.key])
        await resource.refresh()
        if detail?.workflow == nil { await manifestResource?.refresh() }
    }
}

private struct WorkerErrorCard: View {
    let ticket: TicketDetail
    let reason: String
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var expanded = false
    @State private var rerunFailure: String?
    /// Lives as long as this error, so a press after Cancel still checks for a lost answer first.
    @State private var action = ConfirmedAction()
    /// The row that a person took. Nil is the present account.
    @State private var picked: String?
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(.ticket(ticket.id), machineID: ticket.machineId) }
    private var accountCards: [TicketBackend] {
        catalog.value?.backends.first { $0.backendKey == ticket.employeeBackend }?.accountCards ?? []
    }
    private var removed: Bool { store.agentAccounts?.removedName(ticket.employeeAccountId) != nil }
    private var choosesAccount: Bool { !ticket.isCommandStage && (removed || store.agentAccounts?.several(ticket.employeeBackend) == true) }
    private var present: String? { catalog.value?.row(ticket.employeeBackend, account: ticket.employeeAccountId, in: store.agentAccounts) }
    private var pickedCard: TicketBackend? { accountCards.first { $0.id == picked ?? present } }
    /// Nil restarts on the saved choice.
    private var restartChoice: EmployeeConfiguration? {
        guard let card = pickedCard, card.id != present else { return nil }
        return EmployeeConfiguration(employeeBackend: ticket.employeeBackend, employeeLaunchModel: ticket.employeeLaunchModel ?? card.defaultModelId ?? card.availableModels.first(where: \.enabled)?.modelId,
                                     employeeLaunchReasoningEffort: ticket.employeeLaunchReasoningEffort, employeeAccountId: card.account?.accountId ?? card.backendKey)
    }

    private func accountName(_ card: TicketBackend) -> String {
        card.account?.name ?? store.agentAccounts?.of(card.backendKey).first?.name ?? card.label(in: store.drivers)
    }
    /// The restart uses the saved account, also while its machine's list cannot be read.
    private var savedName: String? { removed ? nil : store.agentAccounts?.shownName(ticket.employeeAccountId, of: ticket.employeeBackend) }
    private var accountChoice: some View {
        let machine = store.machineName(ticket.machineId)
        let shown = pickedCard.map(accountName) ?? savedName ?? "Choose"
        let large = typeSize.isAccessibilitySize
        let row = large ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout())
        return VStack(alignment: .leading, spacing: 0) {
            PanelsTheme.border.frame(height: 1)
            row {
                Text("Account").accessibilityHidden(true)
                if !large { Spacer() }
                Menu {
                    Picker("Account", selection: Binding(get: { pickedCard?.id ?? "" }, set: { picked = $0; Haptics.play(.selection) })) {
                        if pickedCard == nil { Text("Choose").tag("") }
                        ForEach(accountCards) { card in
                            Text(accountName(card) + (card.accountDetail(machine: machine).map { ", " + $0 } ?? "")).tag(card.id).selectionDisabled(!card.selectable)
                        }
                    }
                } label: {
                    HStack(spacing: PanelsTheme.Space.xs) {
                        Text(shown).multilineTextAlignment(.leading)
                        Image(systemName: "chevron.up.chevron.down").font(.footnote)
                    }.foregroundStyle(PanelsTheme.accent).frame(minHeight: 44).contentShape(Rectangle())
                }.accessibilityLabel("Account, \(shown)").accessibilityIdentifier("ticket-restart-account")
            }
            PanelsTheme.border.frame(height: 1)
        }
    }

    var body: some View {
        let command = ticket.isCommandStage ? CommandErrorPresentation(reason: reason) : nil
        let words = WorkerErrorPresentation(reason: reason, feedback: ticket.unresolvedDecisionFeedback ?? [],
            machine: TicketMachine.name(ticket.locale, machineId: ticket.machineId, machineName: ticket.machineName, machines: store.machines))
        VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
            Button { expanded.toggle() } label: {
                HStack {
                    Text(command?.line ?? words.line).multilineTextAlignment(.leading)
                    Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.caption)
                }.frame(minHeight: 44)
            }.buttonStyle(.plain).foregroundStyle(PanelsTheme.Web.error)
                .accessibilityIdentifier("ticket-worker-error")
            if expanded {
                Text(command?.explanation ?? words.explanation)
                if let ends = command?.ends {
                    Text(ends).textSelection(.enabled).font(.system(.footnote, design: .monospaced)).foregroundStyle(PanelsTheme.Web.strong)
                }
                if let file = command?.file, let url = URL(string: file.href, relativeTo: store.baseURL) {
                    Link(file.label, destination: url).textLink().accessibilityIdentifier("ticket-command-file")
                }
                if let rerunFailure {
                    Text(rerunFailure).textSelection(.enabled).foregroundStyle(PanelsTheme.Web.error)
                        .accessibilityIdentifier("ticket-rerun-error")
                }
                if command == nil, words.uncertain {
                    Text("Restart and retry sends it again, so the task may receive it twice.")
                }
                if choosesAccount { accountChoice }
                HStack {
                    Button("Cancel") { expanded = false }
                    Spacer()
                    if command != nil {
                        WorkerRestartButton(ticketID: ticket.id, label: "Rerun", cardAction: action, rerunFailure: $rerunFailure)
                            .buttonStyle(.bordered)
                    } else {
                        WorkerRestartButton(ticketID: ticket.id, label: "Restart and retry", choice: restartChoice, cardAction: action)
                            .buttonStyle(.bordered).disabled(removed && pickedCard == nil)
                    }
                }
            }
        }
        .padding(expanded ? 16 : 0)
        .panelsCard(expanded ? PanelsTheme.Web.cardFill : .clear, radius: PanelsTheme.Web.cardRadius, edge: expanded ? PanelsTheme.cardEdge : .clear)
        .resourceDemand(catalog, active: expanded && choosesAccount)
    }
}

struct WorkerRestartButton: View {
    let ticketID: String
    let label: String
    var choice: EmployeeConfiguration? = nil
    /// The card's own, which outlives the button.
    var cardAction: ConfirmedAction? = nil
    var rerunFailure: Binding<String?>? = nil
    private var rerun: Bool { rerunFailure != nil }
    @Environment(AppStore.self) private var store
    @State private var failure: String?
    @State private var ownAction = ConfirmedAction()
    private var action: ConfirmedAction { cardAction ?? ownAction }
    private var resource: ResourceHandle<TicketRead> { store.resources.handle(TicketResources.detail(ticketID)) }

    var body: some View {
        if let detail = resource.value?.detail, detail.workerErrorReason != nil, detail.isCommandStage == rerun {
            let busy = store.restartingWorkers.contains(ticketID)
            Button(busy ? (rerun ? "Rerunning…" : "Restarting…") : label) { Task { await restart() } }
                .disabled(busy)
                .accessibilityIdentifier("worker-restart")
                .alert(action.unconfirmed ? "Restart the task" : "Could not restart the task", isPresented: Binding(
                    get: { failure != nil }, set: { if !$0 { failure = nil } }
                )) { Button("OK") {} } message: { Text(failure ?? "") }
        }
    }

    private func restart() async {
        guard store.restartingWorkers.insert(ticketID).inserted else { return }
        defer { store.restartingWorkers.remove(ticketID) }
        let earlier = resource.value?.detail
        rerunFailure?.wrappedValue = nil
        do {
            // A repeat would end the new Worker's conversation, or run the command twice.
            _ = try await action.run(recorded: {
                try await store.client.ticket(ticketID).restarted(since: earlier, rerun: rerun)
            }, send: { try await store.client.restartWorker(ticketID, rerun: rerun, choice: choice) })
            await resource.refreshNow()
            await store.refresh()
        } catch {
            let message = ServerActionFailure.message(error)
            if let rerunFailure { rerunFailure.wrappedValue = message } else { failure = message }
        }
    }
}
