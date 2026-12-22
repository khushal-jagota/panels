import SwiftUI

/// The remote branch for new checkouts. An empty field saves the Project default.
struct StartingBranchSheet: View {
    let current: String?
    let save: (String?) async throws -> Void
    @State private var branch: String
    @State private var action = SheetAction()
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    init(current: String?, save: @escaping (String?) async throws -> Void) {
        self.current = current; self.save = save
        _branch = State(initialValue: current ?? "")
    }
    private var value: String? {
        let trimmed = branch.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    var body: some View {
        SheetForm(title: PageAction.startingBranch.title, confirmTitle: "Save", canConfirm: value != current, action: action, confirm: submit) {
            TextField("Project default", text: $branch, prompt: .panelsPrompt("Project default"))
                .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.asciiCapable)
                .submitLabel(.done).focused($focused).onSubmit { if value != current { submit() } }
                .accessibilityLabel(PageAction.startingBranch.title).accessibilityIdentifier("starting-branch")
        }
        .presentationDetents([.medium])
        .onAppear { focused = true }
    }

    private func submit() { action.start({ try await save(value) }, onSuccess: { dismiss() }) }
}
