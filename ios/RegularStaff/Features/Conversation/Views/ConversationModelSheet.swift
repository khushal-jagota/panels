import SwiftUI
import UIKit

/// A backend's mark in a 16-point frame: the bundled mark, the driver's PNG icon, or its
/// initials. With no backend at all the frame stays clear, so nothing moves.
struct ConversationBackendMark: View {
    let backend: String?
    @Environment(AppStore.self) private var store
    @State private var picture: UIImage?
    @State private var pictureURL: URL?
    @State private var failedURL: URL?
    private var mark: DriverMark? {
        backend.map { key in DriverMark.resolve(key: key, catalog: store.drivers, bundled: { UIImage(named: $0) != nil }, server: store.baseURL) }
    }
    var body: some View {
        let mark = self.mark
        Group {
            switch mark {
            case .bundled(let name)?:
                // The asset's own rendering intent decides tinting.
                Image(name).resizable().scaledToFit()
            case .remote(let url, let template)?:
                if pictureURL == url, let picture {
                    // The rendering mode rides on the UIImage itself: a segmented Picker turns
                    // each segment into a UIImage and drops SwiftUI's .renderingMode, which
                    // would tint a full-colour picture as a template.
                    Image(uiImage: picture.withRenderingMode(template ? .alwaysTemplate : .alwaysOriginal))
                        .renderingMode(template ? .template : .original).resizable().scaledToFit()
                } else if failedURL == url {
                    initials(DriverMark.initials(backend ?? ""))
                } else { Color.clear }
            case .initials(let text)?: initials(text)
            case nil: Color.clear
            }
        }
        .frame(width: 16, height: 16)
        .accessibilityLabel(backend.map { store.backendLabel($0) } ?? "")
        .accessibilityHidden(backend == nil)
        .task(id: mark) {
            guard case .remote(let url, _)? = mark, pictureURL != url else { return }
            if let cached = DriverIconCache.pictures[url] { picture = cached; pictureURL = url; return }
            do {
                let data = try await store.client.driverIcon(url)
                guard let image = UIImage(data: data) else { throw URLError(.cannotDecodeContentData) }
                DriverIconCache.pictures[url] = image
                picture = image; pictureURL = url
            } catch {
                if !Task.isCancelled { failedURL = url }
            }
        }
    }
    private func initials(_ text: String) -> some View {
        RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.sm).fill(RegularStaffTheme.recessed)
            .overlay(Text(text).font(.caption2).lineLimit(1).minimumScaleFactor(0.5))
    }
}

/// Driver icons fetched this session, keyed by their versioned URL.
@MainActor enum DriverIconCache {
    static var pictures: [URL: UIImage] = [:]
}

struct ConversationModelSheet: View {
    @Bindable var model: ConversationModel
    let owner: ConversationOwner
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(owner, machineID: model.presentedMachineId) }
    @State private var read = ModelListRead()
    @State private var picks = ModelChoice()
    @State private var action = SheetAction()
    private var worker: Bool { if case .ticket = owner { true } else { false } }
    private var locked: Bool { model.conversationID != nil }
    private var saved: EmployeeConfiguration? { store.savedChoice(owner) }
    /// The row of the open conversation.
    private var presentRow: String {
        guard let program = model.backendKey else { return "" }
        return catalog.value?.row(program, account: model.accountID, in: store.agentAccounts) ?? program
    }
    private var switchable: Bool { model.canSwitchAccount(in: store.drivers) }
    private var canSaveNext: Bool { locked && !switchable && owner.savesNextAccount && model.accountID != nil }
    private var canPickAccount: Bool { switchable || canSaveNext }
    /// The account of the open conversation is gone, perhaps with one account left. Then the rows
    /// still show, because a person must choose one.
    private var lostAccount: Bool {
        guard canPickAccount, let program = model.backendKey, let list = catalog.value else { return false }
        return list.card(program, account: model.accountID, in: store.agentAccounts) == nil
    }
    private var changesProgram: Bool { locked && !picks.backend.isEmpty && PickerRow.program(picks.backend) != model.runningProgram }
    private var savesNext: Bool { !changesProgram && canSaveNext && !picks.backend.isEmpty && picks.backend != presentRow }
    private var nextNote: String? {
        if changesProgram {
            return model.lastKnownStatus?.turnRunning == true ? "The next message will switch agents after this turn ends." : "The next message will switch agents in this chat."
        }
        if switchable && !picks.backend.isEmpty && picks.backend != presentRow {
            return model.lastKnownStatus?.turnRunning == true
                ? "The next message will use this account after this turn ends."
                : "The next message will use this account."
        }
        guard savesNext, let accounts = store.agentAccounts, let program = model.backendKey,
              let next = catalog.value?.pickerChoices(saved: program).first(where: { $0.id == picks.backend })?.account?.name ?? accounts.of(program).first?.name else { return nil }
        let stays = accounts.removedName(model.accountID) == nil ? accounts.shownName(model.accountID, of: program) : nil
        return (stays.map { "This conversation stays on \($0). " } ?? "") + "The next one uses \(next)."
    }

    private func start(_ backends: [TicketBackend]) -> ModelChoice {
        if locked {
            guard let program = model.backendKey else { return ModelChoice() }
            // The sheet opens on the account that waits, as the line above the message box says.
            if canSaveNext, let saved, saved.employeeBackend == program, let next = saved.employeeAccountId, next != model.accountID,
               let row = catalog.value?.row(program, account: next, in: store.agentAccounts), backends.contains(where: { $0.id == row }) {
                return ModelChoice(backend: row, model: saved.employeeLaunchModel ?? "", effort: saved.employeeLaunchReasoningEffort ?? "")
            }
            return ModelChoice(backend: presentRow, model: model.selectedModel ?? "", effort: model.reasoningEffort ?? "")
        }
        let chosen = model.backendKey.map {
            EmployeeConfiguration(employeeBackend: $0, employeeLaunchModel: model.selectedModel, employeeLaunchReasoningEffort: model.reasoningEffort, employeeAccountId: model.accountID)
        }
        return catalog.value?.newConversationStart(chosen: chosen, saved: saved, standard: DriverCatalog.composerBackend(nil, in: store.drivers),
                                                   known: store.agentAccounts, cards: backends) ?? ModelChoice()
    }

    private func use(_ card: TicketBackend) {
        guard savesNext, let id = owner.launchDefaultsID else {
            let replaced = model.accountID ?? saved?.employeeAccountId
            let program = (model.accountID == nil ? saved?.employeeBackend : model.backendKey) ?? card.backendKey
            let account: String?
            if locked && (changesProgram || model.runningProgram != model.backendKey) {
                account = card.account?.accountId ?? card.backendKey
            } else {
                account = locked && !switchable ? nil : card.accountToSend(replacing: replaced, of: program, in: store.agentAccounts)
            }
            model.choose(picks, on: card, account: account)
            Haptics.play(.success); return dismiss()
        }
        let client = store.client
        let next = EmployeeConfiguration(employeeBackend: card.backendKey, employeeLaunchModel: picks.model,
                                         employeeLaunchReasoningEffort: picks.effort.isEmpty ? nil : picks.effort,
                                         employeeAccountId: card.account?.accountId ?? card.backendKey)
        action.start({
            try await client.saveNextConversation(next, for: id)
            await store.refreshSavedChoice(owner)
        }, onSuccess: { dismiss() })
    }

    var body: some View {
        NavigationStack {
            Form {
                ModelChoiceSections(catalog: catalog, read: read, picks: $picks, saved: model.backendKey, machine: store.machineName(model.presentedMachineId),
                                    locked: false, unlockedProgram: canPickAccount ? model.backendKey : nil,
                                    switchingFrom: switchable ? model.runningAccountID : nil, needsAccount: lostAccount, note: nextNote,
                                    useTitle: savesNext ? "Save for the next conversation" : nil,
                                    worker: worker, canUse: !action.busy && (!locked || changesProgram || PickerRow.program(picks.backend) == model.runningProgram && model.runningProgram != model.backendKey || (canPickAccount && PickerRow.program(picks.backend) == model.backendKey) || picks.backend == presentRow), saveError: action.error, use: use)
            }.regularStaffScreen().modifier(ServerConnectionBannerInset()).navigationTitle("Model").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
                .modifier(ModelListLoading(catalog: catalog, read: $read, picks: $picks, saved: model.backendKey, worker: worker, start: start))
        }.presentationDragIndicator(.visible)
    }
}
