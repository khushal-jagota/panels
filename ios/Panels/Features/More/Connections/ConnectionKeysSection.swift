import SwiftUI

/// The saved keys. Each opens in place. No value ever shows.
struct ConnectionKeysSection: View {
    @Environment(AppStore.self) private var store
    @Binding var open: String?
    private static let new = "new"
    private var keys: ResourceHandle<ConnectionKeys> { store.resources.handle(ConnectionResources.keys) }

    var body: some View {
        Section {
            if let saved = keys.value?.credentials {
                ForEach(saved.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }) { key in
                    row(key.name, detail: key.values.map { $0.label(in: key.authKind) }.joined(separator: ", "), symbol: "key", id: key.id)
                    if open == key.id { OpenConnectionKey(key: key) { open = nil }.id(key.id) }
                }
                row("Add a key", detail: nil, symbol: "plus", id: Self.new)
                if open == Self.new { NewConnectionKeyForm { open = nil } }
            } else {
                ConnectionPlaceholderRows(count: 2, error: keys.error, words: "Could not load the keys.") { await keys.refreshNow() }
            }
        } header: { SettingsHeading("Keys") }
        .listRowBackground(RegularStaffTheme.raised)
        .resourceDemand(keys)
        .onChange(of: store.baseURL) { _, _ in open = nil }
    }

    private func row(_ title: String, detail: String?, symbol: String, id: String) -> some View {
        Button {
            Haptics.play(.selection)
            withAnimation(RegularStaffTiming.move.animation) { open = open == id ? nil : id }
        } label: {
            SettingsRow(title: title, detail: detail) { SettingsRowIcon(symbol: symbol) } ending: {
                if id != Self.new { SettingsChevron().rotationEffect(.degrees(open == id ? 90 : 0)) }
            }.contentShape(Rectangle())
        }
        .foregroundStyle(RegularStaffTheme.text).listRowSeparator(open == id ? .hidden : .automatic, edges: .bottom)
        .accessibilityValue(open == id ? "Open" : "Closed").accessibilityIdentifier("connection-key.\(title)")
    }
}

private struct OpenConnectionKey: View {
    let key: ConnectionKey
    let onRemoved: () -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var editing: String?
    @State private var text = ""
    @State private var saved: Set<String> = []
    @State private var saving = SheetAction()
    @State private var removing = SheetAction()

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(key.values) { value in
                if editing == value.name { editor(value) } else { line(value) }
            }
            if key.values.contains(where: \.needsValue) {
                Text("Regular Staff cannot read this key any more. Give it again.").font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.error)
            } else {
                Text("Agents ask for it by name").font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.faint)
            }
            ConnectionRemoveButton(title: "Remove", question: "Remove for every agent?", action: removing) {
                try await store.client.removeConnectionKey(key)
                await refresh()
            } onRemoved: { onRemoved() }
            .buttonStyle(ConnectionButtonStyle(kind: .quiet))
        }.padding(.bottom, RegularStaffTheme.Space.xs)
    }

    private func line(_ value: ConnectionKey.Value) -> some View {
        let label = value.label(in: key.authKind)
        let state = value.needsValue ? "Needs its value" : saved.contains(value.name) ? "Saved" : "••••••••"
        return HStack(spacing: RegularStaffTheme.Space.md) {
            Text(label).font(.subheadline).lineLimit(typeSize.isAccessibilitySize ? 3 : 1).frame(maxWidth: .infinity, alignment: .leading)
            if !typeSize.isAccessibilitySize {
                Text(state).font(RegularStaffTheme.TypeScale.small).foregroundStyle(value.needsValue ? RegularStaffTheme.error : RegularStaffTheme.faint)
                    .accessibilityLabel(value.needsValue ? state : "Saved")
            }
            Button("Replace") { Haptics.play(.press); text = ""; saving = SheetAction(); withAnimation(RegularStaffTiming.move.animation) { editing = value.name } }
                .buttonStyle(ConnectionKeyStyle()).accessibilityLabel("Replace \(label)")
                .accessibilityIdentifier("connection-key-replace.\(value.name)")
        }.frame(minHeight: 44)
    }

    private func editor(_ value: ConnectionKey.Value) -> some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
            Text(value.label(in: key.authKind)).font(.footnote.weight(.medium)).foregroundStyle(RegularStaffTheme.text)
            ConnectField(label: "New value", text: $text, secret: true, pastes: true).disabled(saving.busy)
                .accessibilityIdentifier("connection-key-value")
            if let error = saving.error { Text(error).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.error) }
            HStack(spacing: RegularStaffTheme.Space.sm) {
                Button("Cancel") { close() }.buttonStyle(ConnectionButtonStyle(kind: .quiet)).disabled(saving.busy)
                Button(saving.busy ? "Saving" : "Save") {
                    saving.start {
                        try await store.client.replaceConnectionKeyValue(key, value: value.name, with: text.trimmingCharacters(in: .whitespacesAndNewlines))
                        await refresh()
                    } onSuccess: { Haptics.play(.success); saved.insert(value.name); close() }
                }
                .buttonStyle(ConnectionButtonStyle()).disabled(saving.busy || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityIdentifier("connection-key-save")
            }
        }
    }
    private func close() { text = ""; withAnimation(RegularStaffTiming.move.animation) { editing = nil } }
    private func refresh() async { await store.resources.handle(ConnectionResources.keys).refreshNow() }
}

private struct NewConnectionKeyForm: View {
    let onSaved: () -> Void
    @Environment(AppStore.self) private var store
    @State private var key = NewConnectionKey()
    @State private var saving = SheetAction()

    var body: some View {
        let named = key.values.count > 1
        VStack(spacing: 10) {
            ConnectField(label: "Name", text: $key.name).accessibilityIdentifier("connection-key-name")
            ForEach($key.values) { $value in
                VStack(spacing: RegularStaffTheme.Space.sm) {
                    if named {
                        HStack(spacing: RegularStaffTheme.Space.sm) {
                            ConnectField(label: "Name of this value", text: Binding(get: { value.name }, set: { value.name = NewConnectionKey.valueName($0) }))
                                .accessibilityIdentifier("connection-key-value-name.\(value.id)")
                            Button { withAnimation(RegularStaffTiming.move.animation) { key.removeValue(value.id) } } label: {
                                Image(systemName: "xmark").font(.footnote.weight(.semibold)).foregroundStyle(RegularStaffTheme.faint)
                                    .frame(width: 32, height: 44).contentShape(Rectangle())
                            }.buttonStyle(.plain).accessibilityLabel("Remove this value")
                        }
                    }
                    ConnectField(label: "Value", text: $value.text, secret: true, pastes: true)
                        .accessibilityIdentifier("connection-key-value.\(value.id)")
                }.padding(.bottom, named ? RegularStaffTheme.Space.xs : 0)
            }
            if named {
                Text(key.repeatsAName ? "Two values have the same name." : "A script asks for each value by its name.")
                    .font(RegularStaffTheme.TypeScale.small).foregroundStyle(key.repeatsAName ? RegularStaffTheme.error : RegularStaffTheme.faint)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if key.canAddValue {
                Button("Add another value") { withAnimation(RegularStaffTiming.move.animation) { key.addValue() } }
                    .buttonStyle(ConnectionButtonStyle(kind: .quiet))
            }
            if let error = saving.error { Text(error).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.error) }
            Button(saving.busy ? "Saving" : "Save key") {
                let key = key
                saving.start {
                    try await store.client.addConnectionKey(key)
                    await store.resources.handle(ConnectionResources.keys).refreshNow()
                } onSuccess: { Haptics.play(.success); onSaved() }
            }
            .buttonStyle(ConnectionButtonStyle()).disabled(!key.canSave || saving.busy)
            .accessibilityIdentifier("connection-key-add")
        }
        .disabled(saving.busy).padding(.bottom, RegularStaffTheme.Space.xs)
    }
}
