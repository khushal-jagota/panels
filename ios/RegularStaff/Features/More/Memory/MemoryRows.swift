import SwiftUI

/// One switch of self-improving staff. A refused change goes back, and the row says why.
struct MemorySwitchRow: View {
    let title: String
    var description = ""
    var lead: AnyView?
    let isOn: Bool
    let identifier: String
    let change: (Bool) -> MemoryChange
    @Environment(AppStore.self) private var store
    @State private var failure: String?
    @State private var wanted = false

    var body: some View {
        HStack(spacing: RegularStaffTheme.Space.md) {
            lead
            SettingsSwitchRow(title: title, description: description.isEmpty && failure != nil ? " " : description, isOn: isOn, failure: failure, isSaving: false, identifier: identifier,
                              save: { on in Task { await save(on) } }, retry: { await save(wanted) })
        }
    }
    private func save(_ on: Bool) async {
        wanted = on; failure = nil
        do { try await store.memory.change(change(on)) }
        catch { failure = ServerActionFailure.message(error); Haptics.play(.error) }
    }
}

/// Words with one button at the end.
struct MemoryActionRow: View {
    let title: String
    var text: String?
    var isProblem = false
    let button: String
    let failed: String
    let change: MemoryChange
    @Environment(AppStore.self) private var store
    @State private var busy = false
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.xs) {
            SettingsRow(title: title, detail: text, titleColor: isProblem ? RegularStaffTheme.error : RegularStaffTheme.text, lead: { EmptyView() }) {
                Button(button) { Haptics.play(.press); Task { await send() } }.buttonStyle(ConnectionKeyStyle()).disabled(busy)
                    .accessibilityLabel("\(button): \(title)")
            }
            if let failure { Text("\(failed) \(failure)").font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.error) }
        }
    }
    private func send() async {
        busy = true; failure = nil
        do { try await store.memory.change(change); Haptics.play(.success) }
        catch { failure = ServerActionFailure.message(error); Haptics.play(.error) }
        busy = false
    }
}

/// One of the two models. It opens the list of the agents on the home machine.
struct MemoryModelRow: View {
    let use: MemoryModelUse
    let view: MemoryView
    @State private var choosing = false

    var body: some View {
        Button { choosing = true } label: {
            SettingsRow(use.title) {
                HStack(spacing: RegularStaffTheme.Space.sm) {
                    if let backend = view.chosenModel(use)?.backendKey { ConversationBackendMark(backend: backend).accessibilityHidden(true) }
                    Text(view.modelName(use) ?? "Choose a model").font(.subheadline).foregroundStyle(RegularStaffTheme.muted).multilineTextAlignment(.trailing)
                    SettingsChevron()
                }.layoutPriority(1)
            }.contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityIdentifier("memory.model.\(use.title)")
        .sheet(isPresented: $choosing) { MemoryModelSheet(use: use, view: view) }
    }
}

private struct MemoryModelSheet: View {
    let use: MemoryModelUse
    let view: MemoryView
    @State private var backend: String
    @State private var model: String
    @State private var action = SheetAction()
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    init(use: MemoryModelUse, view: MemoryView) {
        self.use = use; self.view = view
        _backend = State(initialValue: view.chosenModel(use)?.backendKey ?? "")
        _model = State(initialValue: view.modelID(use) ?? "")
    }
    private var agent: MemoryAgent? { view.agent(backend) }

    var body: some View {
        SheetForm(title: "\(use.title) model", showsError: false, isFullHeight: true, action: action) {
            Section(quiet: "Backend") {
                Picker("Backend", selection: Binding(get: { backend }, set: { choose($0) })) {
                    if agent == nil { Text("Choose a backend").tag(backend) }
                    ForEach(view.agents) { agent in
                        if view.agents.count <= 3 { Text(agent.label).tag(agent.backendKey) }
                        else { ConversationBackendMark(backend: agent.backendKey).accessibilityLabel(agent.label).tag(agent.backendKey) }
                    }
                }.accessibleSegmentedPicker()
            }
            Section(quiet: "Model") {
                ForEach(agent?.models ?? []) { item in
                    CheckRow(label: item.name, selected: item.modelId == model) { model = item.modelId; Haptics.play(.selection) }
                }
            }
            if let error = action.error { Text(error).textSelection(.enabled).foregroundStyle(RegularStaffTheme.error) }
            Button(action: save) {
                Text("Use \(agent?.models.first { $0.modelId == model }?.name ?? "model")").frame(maxWidth: .infinity, minHeight: 44)
            }
            .listRowBackground(RegularStaffTheme.accent).foregroundStyle(RegularStaffTheme.ink)
            .disabled(agent?.models.contains { $0.modelId == model } != true).accessibilityIdentifier("memory.model-use")
        }
    }
    private func choose(_ key: String) {
        backend = key; Haptics.play(.selection)
        model = view.agent(key).flatMap(use.newest) ?? ""
    }
    private func save() {
        guard let agent else { return }
        let choice = MemoryView.pick(model, of: agent, for: use)
        let patch = use == .notes ? MemoryPatch(notesModel: choice) : MemoryPatch(memoryModel: choice)
        action.start({ try await store.memory.change(.choices(patch)) }, onSuccess: { dismiss() })
    }
}

/// The services that give a key for search by meaning.
struct MemorySearchServices: View {
    @Binding var service: MemorySearchService
    var fill = RegularStaffTheme.Item.control
    var ring = RegularStaffTheme.accent
    var body: some View {
        FlowRow(spacing: RegularStaffTheme.Space.sm) {
            ForEach(MemorySearchService.allCases) { item in
                let isOn = item == service
                Button { service = item; Haptics.play(.selection) } label: {
                    HStack(spacing: 5) {
                        Text(item.name).font(.subheadline.weight(.medium)).foregroundStyle(isOn ? RegularStaffTheme.strong : RegularStaffTheme.muted)
                        if item == .voyage { Text("Recommended").font(.caption).foregroundStyle(RegularStaffTheme.faint) }
                    }
                    .padding(.horizontal, 13).frame(minHeight: 38)
                    .background(fill, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.lg))
                    .overlay { if isOn { RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.lg).strokeBorder(ring, lineWidth: 2) } }
                    .contentShape(Rectangle().inset(by: -4))
                }
                .buttonStyle(.plain).accessibilityAddTraits(isOn ? .isSelected : [])
            }
        }
        .accessibilityElement(children: .contain).accessibilityLabel("Service")
    }
}

/// Puts the next one on a new line when the line is full.
private struct FlowRow: Layout {
    let spacing: CGFloat
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let places = places(proposal.width ?? .infinity, subviews)
        return CGSize(width: proposal.width ?? places.map(\.maxX).max() ?? 0, height: places.map(\.maxY).max() ?? 0)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, place) in zip(subviews, places(bounds.width, subviews)) {
            view.place(at: CGPoint(x: bounds.minX + place.minX, y: bounds.minY + place.minY), proposal: .init(place.size))
        }
    }
    private func places(_ width: CGFloat, _ subviews: Subviews) -> [CGRect] {
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0
        return subviews.map { view in
            let ideal = view.sizeThatFits(.unspecified)
            let size = ideal.width > width ? view.sizeThatFits(.init(width: width, height: nil)) : ideal
            if x > 0, x + size.width > width { x = 0; y += line + spacing; line = 0 }
            defer { x += size.width + spacing; line = max(line, size.height) }
            return CGRect(origin: CGPoint(x: x, y: y), size: size)
        }
    }
}

/// Changes or removes the key for search by meaning.
struct MemoryKeySheet: View {
    let saved: MemorySearchService?
    @State private var service: MemorySearchService
    @State private var key = ""
    @State private var action = SheetAction()
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    init(saved: MemorySearchService?) { self.saved = saved; _service = State(initialValue: saved ?? .voyage) }
    private var typed: String { key.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        SheetForm(title: "Key for better search", confirmTitle: "Save", canConfirm: !typed.isEmpty, isFullHeight: true, action: action,
                  confirm: { save(.save(service, typed)) }) {
            Section {
                MemorySearchServices(service: $service).padding(.vertical, RegularStaffTheme.Space.xs)
                Text("Finds pages by meaning, not only by words. It sends the text of the memory to \(service.name), which can charge for it.")
                    .font(.subheadline).foregroundStyle(RegularStaffTheme.muted)
                if let saved, saved != service {
                    Text("When you change the service, all pages are sent to \(service.name) once. It can charge for that.")
                        .font(.subheadline).foregroundStyle(RegularStaffTheme.muted)
                }
                ConnectField(label: "\(service.name) key", text: $key, secret: true, pastes: true).accessibilityIdentifier("memory.key")
            }.listRowSeparator(.hidden)
            if saved != nil {
                Section { Button("Remove key") { save(.remove) }.frame(maxWidth: .infinity).foregroundStyle(RegularStaffTheme.error) }
            }
        }
        .onChange(of: service) { _, _ in key = "" }
    }
    private func save(_ key: MemoryPatch.Key) {
        action.start({ try await store.memory.change(.choices(MemoryPatch(searchKey: key))) }, onSuccess: { dismiss() })
    }
}
