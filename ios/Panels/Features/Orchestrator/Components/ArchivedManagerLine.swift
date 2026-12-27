import SwiftUI

/// Stands where the message box of an archived Manager was, or of a Worker archived with it.
struct ArchivedManagerLine: View {
    let managerID: String
    let archivedAt: Double
    var withManager = false
    @Environment(AppStore.self) private var store
    @State private var restoring = false
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
            HStack(spacing: PanelsTheme.Space.md) {
                Text(withManager ? "Archived with its Manager \(day). Restore the Manager to go on." : "Archived \(day). Restore it to send a message.")
                    .panelsScaledFont(size: 15).foregroundStyle(PanelsTheme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                RestoreManagerButton(restoring: restoring) { restore() }
            }
            if let failure {
                Text(failure).textSelection(.enabled).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.error)
            }
        }
        .padding(.horizontal, AgentPageLayout.gutter).padding(.bottom, PanelsTheme.Space.sm)
        .accessibilityElement(children: .contain).accessibilityIdentifier("manager-archived")
    }

    private var day: String { ManagerRetirementWords.archivedDay(archivedAt) }

    private func restore() {
        guard !restoring else { return }
        restoring = true; failure = nil
        Haptics.play(.press)
        Task {
            failure = await store.restoreManager(managerID)
            restoring = false
            Haptics.play(failure == nil ? .success : .error)
        }
    }
}

/// Keeps its width while the ring takes the place of the word.
struct RestoreManagerButton: View {
    let restoring: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text("Restore").panelsScaledFont(size: 15, weight: .medium).foregroundStyle(PanelsTheme.strong)
                .opacity(restoring ? 0 : 1)
                .overlay { if restoring { RingSpinner(size: .small) } }
                .padding(.horizontal, PanelsTheme.Space.md).frame(minHeight: 36)
                .background(PanelsTheme.lift.opacity(0.08), in: Capsule())
                .padding(.vertical, PanelsTheme.Space.xs).contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(restoring).fixedSize()
    }
}
