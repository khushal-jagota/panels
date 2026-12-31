import SwiftUI

struct ModelListRead {
    var loaded = false
    var openingFailed = false
    @MainActor func error(_ catalog: ResourceHandle<TicketBackendCatalog>) -> String? {
        loaded && (openingFailed || catalog.value == nil) ? catalog.failure?.message : nil
    }
}

struct ModelListStatus: View {
    let catalog: ResourceHandle<TicketBackendCatalog>
    let read: ModelListRead
    let backend: String
    let selected: TicketBackend?
    @Environment(AppStore.self) private var store
    private var removed: String? { store.agentAccounts?.removedName(PickerRow.account(backend)) }

    var body: some View {
        switch ModelListNote.of(loaded: read.loaded && catalog.value != nil, failed: read.error(catalog) != nil, selected: selected) {
        case .loading: RingSpinner("Loading models…")
        case .unavailable:
            if let removed { Text("The account \"\(removed)\" was removed.") }
            else if !backend.isEmpty { Text("\(store.backendLabel(PickerRow.program(backend))) is unavailable on this machine.") }
            else if catalog.value?.pickerChoices().isEmpty != false { Text("No backends available on this machine.") }
        case nil: EmptyView()
        }
    }
}

/// The quiet line about the picked agent's model list.
struct ModelListNotes: View {
    let card: TicketBackend?
    @Environment(AppStore.self) private var store

    var body: some View {
        if let note = card?.modelNote(drivers: store.drivers) {
            Text(note).font(.footnote).foregroundStyle(RegularStaffTheme.faint)
        }
    }
}

struct ModelChoiceSections: View {
    let catalog: ResourceHandle<TicketBackendCatalog>
    let read: ModelListRead
    @Binding var picks: ModelChoice
    /// The agent that is saved now, which shows even when it is not installed.
    let saved: String?
    /// The name of the machine that the list is for.
    var machine = "this machine"
    var locked = false
    /// The rows that a locked conversation can still take: the other accounts of its program.
    var unlockedProgram: String?
    /// Only a confirmed sign-in can take over an open conversation.
    var switchingFrom: String?
    /// The conversation lost its account, so the rows show also with one account left.
    var needsAccount = false
    /// When the chosen account will be used.
    var note: String?
    var useTitle: String?
    /// A Worker type has no account of its own.
    var byAccount = true
    var worker = false
    var canUse = true
    var saveError: String?
    let use: (TicketBackend) -> Void
    @Environment(AppStore.self) private var store
    private var backends: [TicketBackend] { catalog.value?.pickerChoices(saved: saved, byAccount: byAccount, worker: worker, drivers: store.pickerDrivers) ?? [] }
    private var listsAccounts: Bool { needsAccount || backends.contains { $0.account != nil } }

    private func pick(_ row: String) {
        picks.selectBackend(row, in: backends, keepingModel: switchingFrom != nil)
        Haptics.play(.selection)
    }

    private func needsSignIn(_ entry: TicketBackend) -> Bool {
        guard let switchingFrom, entry.backendKey == unlockedProgram, (entry.account?.accountId ?? entry.backendKey) != switchingFrom else { return false }
        return entry.readiness?.login.state != "signed_in"
    }

    private func accountRow(_ entry: TicketBackend) -> some View {
        let refused = entry.accountRefusal(machine: machine) ?? (needsSignIn(entry) ? "Sign-in not confirmed on \(machine)" : nil)
        let off = refused != nil || (locked && entry.backendKey != unlockedProgram && entry.id != picks.backend)
        return Button { pick(entry.id) } label: {
            HStack(spacing: RegularStaffTheme.Space.md) {
                ConversationBackendMark(backend: entry.backendKey).accessibilityLabel(entry.label(in: store.drivers))
                let name = Text(entry.account?.name ?? entry.label(in: store.drivers))
                let detail = (refused ?? entry.account?.cachedUsage?.leftText()).map {
                    Text($0).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
                }
                let words = ViewThatFits(in: .horizontal) {
                    HStack { name.lineLimit(1); Spacer(); detail?.lineLimit(1) }
                    VStack(alignment: .leading, spacing: 2) { name; detail }.frame(maxWidth: .infinity, alignment: .leading)
                }
                if let signIn = entry.signInEmail {
                    let email = Text(signIn).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted).lineLimit(1)
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .firstTextBaseline) { name.lineLimit(1).layoutPriority(1); email.emailBesideName(); detail?.lineLimit(1).layoutPriority(1) }
                        VStack(alignment: .leading, spacing: 2) { words; email }
                    }.help(signIn)
                } else {
                    words
                }
                Image(systemName: "checkmark").foregroundStyle(RegularStaffTheme.accent).opacity(entry.id == picks.backend ? 1 : 0).accessibilityHidden(true)
            }.contentShape(Rectangle())
        }
        .foregroundStyle(off ? RegularStaffTheme.faint : RegularStaffTheme.text).disabled(off)
        .accessibilityElement(children: .combine).accessibilityAddTraits(entry.id == picks.backend ? .isSelected : [])
        .accessibilityIdentifier("model-account.\(entry.id)")
    }

    var body: some View {
        let selected = backends.first { $0.id == picks.backend }, efforts = picks.efforts(in: selected)
        let choice = picks.picked(in: selected), error = read.error(catalog)
        Section {
            if !worker, store.drivers?.driver(PickerRow.program(picks.backend))?.workerOnly == true {
                Text("This program can only run Workers. Choose another program.")
            } else {
                ModelListStatus(catalog: catalog, read: read, backend: picks.backend, selected: selected)
            }
            if read.loaded && listsAccounts {
                ForEach(backends, content: accountRow)
            } else if read.loaded && !backends.isEmpty {
                Picker("Backend", selection: Binding(get: { picks.backend }, set: { pick($0) })) {
                    if selected == nil { Text("Choose a backend").tag(picks.backend) }
                    ForEach(backends) { entry in
                        let name = entry.label(in: store.drivers)
                        if backends.count <= 3 {
                            Text(name).tag(entry.id)
                        } else {
                            ConversationBackendMark(backend: entry.id)
                                .accessibilityLabel(name).tag(entry.id)
                        }
                    }
                }.pickerStyle(.segmented).disabled(locked)
            }
            if read.loaded { ModelListNotes(card: selected) }
        } header: {
            if locked, let selected {
                Label("Backend locked to \(selected.label(in: store.drivers))", systemImage: "lock.fill")
                    .foregroundStyle(RegularStaffTheme.text)
            } else { Text("Backend") }
        }
        if let note {
            Text(note).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
                .listRowBackground(Color.clear).listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                .accessibilityIdentifier("model-account-note")
        }
        Section(quiet: "Model") {
            if selected?.selectable == false, let reason = selected?.readiness?.reason {
                Text(reason).foregroundStyle(RegularStaffTheme.faint)
            }
            Picker("Model", selection: Binding(get: { picks.model }, set: { picks.model = $0; Haptics.play(.selection) })) {
                ForEach(picks.rows(in: selected)) { item in Text(item.name).tag(item.id) }
            }.pickerStyle(.inline).labelsHidden().disabled(selected?.selectable == false)
        }
        if !efforts.isEmpty {
            Section(quiet: "Reasoning") { Picker("Reasoning", selection: Binding(get: { picks.effort }, set: { picks.effort = $0; Haptics.play(.selection) })) { ForEach(efforts, id: \.self) { Text($0.capitalized).tag($0) } }.pickerStyle(.segmented).disabled(selected?.selectable == false) }
        }
        if let error { Text(error).textSelection(.enabled).foregroundStyle(RegularStaffTheme.error) }
        if let saveError { Text(saveError).textSelection(.enabled).foregroundStyle(RegularStaffTheme.error).accessibilityIdentifier("sheet-error") }
        Button { if let selected { use(selected) } } label: {
            Text(useTitle ?? "Use \(choice?.name ?? "model")\(picks.effort.isEmpty ? "" : ", " + picks.effort)").frame(maxWidth: .infinity, minHeight: 44)
        }.listRowBackground(RegularStaffTheme.accent).foregroundStyle(RegularStaffTheme.ink).disabled(!picks.usable(in: selected) || !canUse || selected.map(needsSignIn) == true)
            .accessibilityIdentifier("model-use")
    }
}

/// Attach it to the whole form, because a modifier on its sections runs once for each of them.
struct ModelListLoading: ViewModifier {
    let catalog: ResourceHandle<TicketBackendCatalog>
    @Binding var read: ModelListRead
    @Binding var picks: ModelChoice
    let saved: String?
    var byAccount = true
    var worker = false
    @Environment(AppStore.self) private var store
    let start: ([TicketBackend]) -> ModelChoice
    private var backends: [TicketBackend] { catalog.value?.pickerChoices(saved: saved, byAccount: byAccount, worker: worker, drivers: store.pickerDrivers) ?? [] }

    private func seed() {
        guard read.loaded, catalog.value != nil else { return }
        picks.fill(from: start(backends), in: backends)
    }
    func body(content: Content) -> some View {
        content
            .resourceDemand(catalog)
            .task(id: catalog.entry.server + catalog.key) {
                read.loaded = false; picks = ModelChoice()
                let catalog = catalog
                await catalog.refresh()
                guard !Task.isCancelled else { return }
                read.openingFailed = catalog.failure != nil
                read.loaded = true
                seed()
            }
            .onChange(of: store.pickerDrivers) { _, _ in seed() }
            .onChange(of: catalog.entry.publication) { _, _ in seed() }
            .onChange(of: catalog.failure == nil) { _, recovered in
                if recovered { read.openingFailed = false }
            }
            .onChange(of: picks.model) { _, _ in picks.dropMissingEffort(in: backends) }
            .onChange(of: picks.efforts(in: backends.first { $0.id == picks.backend })) { _, _ in picks.dropMissingEffort(in: backends) }
    }
}

extension View {
    /// In `ViewThatFits`, an email shares the line with a name only where its first 120 points fit. Then its end is cut.
    func emailBesideName() -> some View { frame(minWidth: 0, idealWidth: 120, maxWidth: .infinity, alignment: .leading) }
}
