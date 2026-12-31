import SwiftUI

@MainActor @Observable final class SheetAction {
    private(set) var busy = false
    private(set) var error: String?
    @ObservationIgnored private let confirmed = ConfirmedAction()
    var unconfirmed: Bool { confirmed.unconfirmed }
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

struct SheetPage {
    let shown: Binding<Bool>
    let busy: Bool
    let content: () -> AnyView
}

struct SheetForm<Content: View>: View {
    let title: String
    var confirmTitle: String? = nil
    var canConfirm = true
    var cancelTitle = "Cancel"
    var hasUnsavedChanges = false
    var showsError = true
    var isFullHeight = false
    var confirmColor = RegularStaffTheme.text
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
                    Section { Text(error).textSelection(.enabled).foregroundStyle(RegularStaffTheme.error).accessibilityIdentifier("sheet-error") }
                }
                content
            }
            .modifier(PaperSheet(isOn: isFullHeight))
            .disabled(action.busy)
            .navigationDestination(isPresented: page?.shown ?? .constant(false)) { page?.content() }
            .modifier(ServerConnectionBannerInset())
            .regularStaffNavigationTitle(title).navigationBarTitleDisplayMode(.inline)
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
                        Button(confirmTitle, action: confirm).foregroundStyle(canConfirm ? confirmColor : RegularStaffTheme.faint)
                            .disabled(!canConfirm).accessibilityIdentifier("sheet-confirm")
                    }
                }
            }
        }
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(action.busy || hasUnsavedChanges || page?.busy == true)
    }
}

struct CheckRow: View {
    let label: String
    var detail: String? = nil
    let selected: Bool
    var busy = false
    var face: ReviewerAvatar? = nil
    let action: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Button(action: action) {
            HStack {
                if let face, !typeSize.isAccessibilitySize {
                    HStack(spacing: 0) {
                        ReviewerFaceView(avatar: face, size: StageHeaderFit.sheetFaceSize)
                            .padding(.trailing, RegularStaffTheme.Space.sm)
                            .padding(.vertical, -2)
                        Text(InlineMarkdown.label(label))
                    }
                } else {
                    Text(InlineMarkdown.label(label))
                }
                Spacer()
                if let detail { Text(detail).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted) }
                if busy { ProgressView() }
                else if selected { Image(systemName: "checkmark").foregroundStyle(RegularStaffTheme.accent) }
            }.contentShape(Rectangle())
        }.foregroundStyle(.primary)
            .accessibilityAddTraits(selected ? .isSelected : []).systemCopyText(InlineMarkdown.label(label))
    }
}
