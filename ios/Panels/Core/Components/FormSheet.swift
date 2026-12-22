import SwiftUI

/// One server action run inside a sheet. The sheet waits on it and shows its failure inline.
@MainActor @Observable final class SheetAction {
    private(set) var busy = false
    private(set) var error: String?
    @ObservationIgnored private let confirmed = ConfirmedAction()
    var unconfirmed: Bool { confirmed.unconfirmed }
    /// What the sheet says when the home's answer never came.
    private let lostAnswer: String
    init(lostAnswer: String = ServerActionFailure.notConfirmed) { self.lostAnswer = lostAnswer }

    func start(_ work: @escaping () async throws -> Void, onSuccess: @escaping () -> Void) {
        guard begin() else { return }
        Task { if await finish(work) { onSuccess() } }
    }

    /// For a change that the home refuses or repeats when it comes twice. After a lost answer,
    /// `recorded` reads whether the home already holds it, before `work` runs again.
    func start(recorded: @escaping () async throws -> Bool, _ work: @escaping () async throws -> Void, onSuccess: @escaping () -> Void) {
        guard begin() else { return }
        Task { if await finish({ _ = try await self.confirmed.run(recorded: recorded, send: work) }) { onSuccess() } }
    }

    /// Returns true when the work finished. The caller then dismisses the sheet.
    func run(_ work: () async throws -> Void) async -> Bool {
        guard begin() else { return false }
        return await finish(work)
    }

    private func begin() -> Bool {
        guard !busy else { return false }
        busy = true; error = nil; Haptics.play(.press); Haptics.prepare(.success)
        return true
    }

    private func finish(_ work: () async throws -> Void) async -> Bool {
        defer { busy = false }
        do { try await work(); Haptics.play(.success); return true }
        catch { self.error = ServerActionFailure.mayBeDone(error) ? lostAnswer : ServerActionFailure.message(error); Haptics.play(.error); return false }
    }
}

/// A page that a sheet pushes over its form.
struct SheetPage {
    let shown: Binding<Bool>
    /// The page runs a server action, so the sheet must stay.
    let busy: Bool
    let content: () -> AnyView
}

/// The standard sheet: a grouped inset Form with Cancel, a title and an optional confirm button.
struct SheetForm<Content: View>: View {
    let title: String
    var confirmTitle: String? = nil
    var canConfirm = true
    var cancelTitle = "Cancel"
    var hasUnsavedChanges = false
    /// False when the content shows the reason itself, beside its own button.
    var showsError = true
    /// The sheet opens at full height, where nothing shines through.
    var isFullHeight = false
    @State private var confirmDiscard = false
    let action: SheetAction
    var confirm: () -> Void = {}
    var page: SheetPage? = nil
    @ViewBuilder let content: Content
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                if showsError, let error = action.error {
                    Section { Text(error).textSelection(.enabled).foregroundStyle(PanelsTheme.error).accessibilityIdentifier("sheet-error") }
                }
                content
            }
            .modifier(PaperSheet(isOn: isFullHeight))
            .disabled(action.busy)
            .navigationDestination(isPresented: page?.shown ?? .constant(false)) { page?.content() }
            .modifier(ServerConnectionBannerInset())
            .panelsNavigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(cancelTitle) {
                        if hasUnsavedChanges { confirmDiscard = true }
                        else { dismiss() }
                    }
                    .disabled(action.busy)
                    .alert("Discard edit?", isPresented: $confirmDiscard) {
                        Button("Discard edit", role: .destructive) { dismiss() }
                        Button("Keep editing", role: .cancel) {}
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if action.busy { ProgressView().accessibilityIdentifier("sheet-progress") }
                    else if let confirmTitle {
                        // The app's text color would hide that the button is off.
                        Button(confirmTitle, action: confirm).foregroundStyle(canConfirm ? PanelsTheme.text : PanelsTheme.faint)
                            .disabled(!canConfirm).accessibilityIdentifier("sheet-confirm")
                    }
                }
            }
        }
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(action.busy || hasUnsavedChanges || page?.busy == true)
    }
}

/// A Form row that picks one value: an accent checkmark marks the chosen row.
struct CheckRow: View {
    let label: String
    let selected: Bool
    var busy = false
    /// An optional Reviewer face before the label. Hidden at accessibility sizes.
    var face: ReviewerAvatar? = nil
    let action: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Button(action: action) {
            HStack {
                if let face, !typeSize.isAccessibilitySize {
                    HStack(spacing: 0) {
                        ReviewerFaceView(avatar: face, size: StageHeaderFit.sheetFaceSize)
                            .padding(.trailing, PanelsTheme.Space.sm)
                            .padding(.vertical, -2)
                        Text(InlineMarkdown.label(label))
                    }
                } else {
                    Text(InlineMarkdown.label(label))
                }
                Spacer()
                if busy { ProgressView() }
                else if selected { Image(systemName: "checkmark").foregroundStyle(PanelsTheme.accent) }
            }.contentShape(Rectangle())
        }.foregroundStyle(.primary)
            .accessibilityAddTraits(selected ? .isSelected : []).systemCopyText(InlineMarkdown.label(label))
    }
}
