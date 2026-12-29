import SwiftUI

struct SettingsView: View {
    var body: some View {
        List { SettingsPlaces() }
            .regularStaffNavigationTitle("Settings").regularStaffScreen()
    }
}

extension AppStore {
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
                    if let error { MoreSelectableText(error, color: RegularStaffTheme.error) }
                } header: {
                    MoreSelectableText("HTTPS Address", style: .footnote, color: RegularStaffTheme.quietLabel)
                }.listRowBackground(RegularStaffTheme.raised)
            }.regularStaffNavigationTitle("Server").navigationBarTitleDisplayMode(.inline).regularStaffScreen().modifier(ServerConnectionBannerInset())
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { saving?.cancel(); dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        if saving != nil { ProgressView() } else { Button("Save") {
                            guard let url = SettingsServerAddress.typed(address) else {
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
