import SwiftUI

/// Settings: one list of pages. The home and its updates stand on top.
struct SettingsView: View {
    var body: some View {
        List { SettingsPlaces() }
            .panelsNavigationTitle("Settings").panelsScreen()
    }
}

extension AppStore {
    /// For the address form: why the home did not change, or nil when it did.
    func changeTypedHome(_ home: URL) async -> String? {
        let current = baseURL
        guard case .kept(let problem) = await changeHome(to: home) else { return nil }
        return problem.text(for: home) + " This iPhone still uses \(HomeCheck.name(current))."
    }
}

struct ServerAddressSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var address: String
    @State private var error: String?
    @State private var saving: Task<Void, Never>?
    /// Why the address was not saved, or nil when it was.
    let save: (URL) async -> String?

    init(initialAddress: String, save: @escaping (URL) async -> String?) {
        _address = State(initialValue: initialAddress)
        self.save = save
    }
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://machine.tailnet.ts.net", text: $address)
                        .textContentType(.URL).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .accessibilityLabel("HTTPS address")
                    if let error { MoreSelectableText(error, color: PanelsTheme.error) }
                } header: {
                    MoreSelectableText("HTTPS Address", style: .footnote, color: Color(uiColor: .secondaryLabel))
                }.listRowBackground(PanelsTheme.raised)
            }.panelsNavigationTitle("Server").navigationBarTitleDisplayMode(.inline).panelsScreen().modifier(ServerConnectionBannerInset())
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { saving?.cancel(); dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        if saving != nil { ProgressView() } else { Button("Save") {
                            guard let url = SettingsServerAddress.validated(address) else {
                                error = "Enter an HTTPS server address without a path."; Haptics.play(.error); return
                            }
                            error = nil
                            saving = Task {
                                error = await save(url)
                                saving = nil
                                guard !Task.isCancelled else { return }
                                Haptics.play(error == nil ? .success : .error)
                                if error == nil { dismiss() }
                            }
                        } }
                    }
                }
        }.presentationDragIndicator(.visible)
            // A sheet that was swiped away changes nothing later.
            .onDisappear { saving?.cancel() }
    }
}
