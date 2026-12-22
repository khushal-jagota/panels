import SwiftUI
import UIKit

/// A visible screen owns focus. Draft content remains with its existing model.
struct ScreenTextEntryScope<Content: View>: View {
    @ViewBuilder let content: (ScreenTextEntryContext) -> Content
    @FocusState private var focusedInput: UUID?

    var body: some View {
        let entry = ScreenTextEntryContext(focus: $focusedInput)
        content(entry).environment(\.screenTextEntry, entry)
    }
}

@MainActor struct ScreenTextEntryContext {
    let focus: FocusState<UUID?>.Binding

    func requestFocus(_ id: UUID) { focus.wrappedValue = id }
    func endEditing() {
        focus.wrappedValue = nil
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    func endEditingBeforeNavigation(_ navigate: () -> Void) {
        endEditing()
        navigate()
    }
}

private struct ScreenTextEntryKey: EnvironmentKey {
    static let defaultValue: ScreenTextEntryContext? = nil
}

extension EnvironmentValues {
    var screenTextEntry: ScreenTextEntryContext? {
        get { self[ScreenTextEntryKey.self] }
        set { self[ScreenTextEntryKey.self] = newValue }
    }
}

extension View {
    func screenTextInput(_ id: UUID) -> some View { modifier(ScreenTextInput(id: id)) }
}

private struct ScreenTextInput: ViewModifier {
    let id: UUID
    @Environment(\.screenTextEntry) private var entry
    @ViewBuilder func body(content: Content) -> some View {
        if let entry { content.focused(entry.focus, equals: id) }
        else { content }
    }
}
