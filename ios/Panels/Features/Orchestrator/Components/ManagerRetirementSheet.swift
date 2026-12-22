import SwiftUI

/// The archive or delete question in a sheet of its own, as from Settings › Archived.
struct ManagerRetirementSheet: View {
    @State private var model: ManagerRetirementModel
    @State private var height: CGFloat?
    @Environment(\.dismiss) private var dismiss

    init(_ action: ManagerRetirement, managerID: String, store: AppStore) {
        _model = State(initialValue: .init(action, managerID: managerID, client: store.client, finish: { store.managerLeft(managerID, $0) }))
    }

    var body: some View {
        NavigationStack { ManagerRetirementQuestion(model: model, pushed: false, height: $height) { dismiss() } }
            .presentationDetents([height.map { .height($0) } ?? .medium])
            .presentationDragIndicator(.visible)
            .interactiveDismissDisabled(model.busy)
    }
}

/// The question as a page of a sheet's navigation stack. The sheet reads the height that the page needs.
struct ManagerRetirementQuestion: View {
    let model: ManagerRetirementModel
    /// Back leads to the menu that pushed this page.
    let pushed: Bool
    @Binding var height: CGFloat?
    let close: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var archives: Bool { model.action == .archive }

    var body: some View {
        content
            // A pushed page brings its own white in light. The sheet stays as it was under the menu.
            .containerBackground(.clear, for: .navigation)
            .modifier(ServerConnectionBannerInset())
            .panelsNavigationTitle(archives ? "Archive Manager" : "Delete Manager").navigationBarTitleDisplayMode(.inline)
            .navigationBarBackButtonHidden(model.busy || closes)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if closes { Button(asks ? "Cancel" : "Close", action: close).disabled(model.busy) }
                    // The system's Back cannot be disabled, so this one holds its place.
                    else if model.busy { Button("Back", systemImage: "chevron.left") {}.disabled(true) }
                }
            }
            .task { await model.open() }
            .onDisappear { model.left() }
            .onChange(of: model.phase) { _, phase in
                switch phase {
                case .finished: Haptics.play(.success); close()
                case .unknown: Haptics.play(.warning)
                case .question where model.refusal != nil: Haptics.play(.error)
                default: break
                }
            }
    }

    /// Cancel promises that nothing happens, so it stays with the question.
    private var asks: Bool {
        switch model.phase {
        case .unavailable, .gone, .unknown: false
        default: true
        }
    }
    /// A page that has no way back to the menu.
    private var closes: Bool { !pushed || model.phase == .unknown || model.phase == .gone }

    @ViewBuilder private var content: some View {
        if model.phase == .reading {
            ManagerRetirementReading()
        } else {
            Form { sections }
                .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height + $0.contentInsets.top } action: { _, needed in
                    if needed > 0 { height = needed }
                }
                .disabled(model.busy)
        }
    }

    @ViewBuilder private var sections: some View {
        switch model.phase {
        case .unavailable(let message): note("Manager not available", message)
        case .gone: note("The Manager no longer exists.", nil)
        case .unknown:
            let words = ManagerRetirementWords.unknown(model.action)
            note(words.title, words.detail)
            Section {
                Button("Check again", systemImage: "arrow.clockwise") { run(model.checkAgain) }
                    .foregroundStyle(.primary).accessibilityIdentifier("manager-retirement-check")
            }
        default:
            if let facts = model.facts { question(facts) }
        }
    }

    @ViewBuilder private func question(_ facts: ManagerRetirementFacts) -> some View {
        if let refusal = model.refusal {
            Section { Text(InlineMarkdown.label(refusal)).textSelection(.enabled).foregroundStyle(PanelsTheme.error).accessibilityIdentifier("sheet-error") }
        }
        note(ManagerRetirementWords.question(model.action, facts), ManagerRetirementWords.explanation(model.action, facts))
        if archives, facts.open > 0 {
            Section { holderRow("Move \(ManagerRetirementWords.tickets(facts.open, "open")) to", facts) } footer: {
                Text(ManagerRetirementWords.workersGoOn(.archive, facts))
            }
        } else if !archives, facts.total > 0 {
            Section {
                holderRow("Move \(facts.total == 1 ? "it" : "them") to", facts, selected: !model.deletesTickets)
                CheckRow(label: "Delete \(facts.total == 1 ? "it" : "them") too", selected: model.deletesTickets) { choose { model.deletesTickets = true } }
                    .accessibilityIdentifier("manager-retirement-delete-tickets")
            } header: {
                Text(ManagerRetirementWords.count(facts)).textCase(nil)
            } footer: { fate(facts) }
        }
        Section {
            Button { run(model.submit) } label: {
                if model.busy {
                    HStack(spacing: PanelsTheme.Space.md) { RingSpinner(size: .small); Text(model.progress) }.foregroundStyle(PanelsTheme.text)
                } else {
                    Label(model.confirmTitle, systemImage: archives ? "archivebox" : "trash").foregroundStyle(archives ? PanelsTheme.text : PanelsTheme.error)
                }
            }.accessibilityIdentifier("manager-retirement-confirm")
        }
    }

    @ViewBuilder private func fate(_ facts: ManagerRetirementFacts) -> some View {
        if model.deletesTickets {
            VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
                Text(ManagerRetirementWords.ticketsGone(facts))
                if let unblocks = ManagerRetirementWords.unblocks(facts) { Text(unblocks) }
            }.foregroundStyle(PanelsTheme.PageKit.attention).transition(.opacity)
        } else if facts.open > 0 {
            Text(ManagerRetirementWords.workersGoOn(.delete, facts)).transition(.opacity)
        }
    }

    private func note(_ title: String, _ detail: String?) -> some View {
        Section {
            VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                Text(title).font(.headline).foregroundStyle(PanelsTheme.strong)
                if let detail { Text(detail).font(.subheadline).foregroundStyle(PanelsTheme.muted) }
            }.textSelection(.enabled).accessibilityElement(children: .combine)
        }
    }

    /// The Boss, then each active Manager. `selected` is nil where the move is the only choice.
    private func holderRow(_ label: String, _ facts: ManagerRetirementFacts, selected: Bool? = nil) -> some View {
        HStack(spacing: PanelsTheme.Space.md) {
            if selected == nil { Text(label) } else {
                Button { choose { model.deletesTickets = false } } label: { Text(label).frame(minHeight: 32).contentShape(Rectangle()) }
                    .buttonStyle(.borderless).foregroundStyle(.primary).accessibilityAddTraits(selected == true ? .isSelected : [])
            }
            Spacer(minLength: 0)
            Picker("Who takes the Tickets", selection: Binding(get: { model.holder }, set: { holder in choose { model.move(to: holder) } })) {
                Text(RoleName.boss).tag("chief")
                ForEach(facts.others) { Text(InlineMarkdown.label($0.title)).tag($0.id) }
            }.pickerStyle(.menu).labelsHidden().tint(PanelsTheme.muted).accessibilityIdentifier("manager-retirement-holder")
            if let selected {
                Image(systemName: "checkmark").foregroundStyle(PanelsTheme.accent).opacity(selected ? 1 : 0).accessibilityHidden(true)
            }
        }
    }

    private func choose(_ change: () -> Void) {
        Haptics.play(.selection)
        withAnimation((reduceMotion ? PanelsTiming.state : .move).animation, change)
    }

    private func run(_ work: @escaping @MainActor () async -> Void) {
        Haptics.play(.press)
        Task { await work() }
    }
}

/// Nothing for one second, then the ring, as on a page. The sheet keeps its height.
private struct ManagerRetirementReading: View {
    @State private var visible = false
    var body: some View {
        ZStack { if visible { RingSpinner("Checking Manager…") } }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .ignore).accessibilityLabel("Checking Manager")
            .task { do { try await Task.sleep(for: .seconds(1)); visible = true } catch {} }
    }
}
