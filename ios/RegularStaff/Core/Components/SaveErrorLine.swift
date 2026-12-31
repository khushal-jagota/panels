import SwiftUI

/// The line for work that this iPhone could not save. It leaves out the reason that a card on
/// the same page already shows.
struct SaveErrorLine: View {
    let shownOnCards: [String]

    private var text: String? {
        let store = LocalStore.shared
        guard let reason = store.outgoingReason, shownOnCards.contains(where: { $0.hasSuffix(reason) }) else {
            return store.outgoingError ?? store.saveError
        }
        return store.saveError == store.outgoingError ? nil : store.saveError
    }

    var body: some View {
        if let text { Text(text).font(.footnote).foregroundStyle(RegularStaffTheme.error).padding(8) }
    }
}

/// Puts the line below the page's navigation bar. Review has its own row of buttons and places
/// the line below that.
struct SaveErrorInset: ViewModifier {
    @State private var shownOnCards: [String] = []
    func body(content: Content) -> some View {
        content
            .onPreferenceChange(CardErrors.self) { shownOnCards = $0 }
            .safeAreaInset(edge: .top, spacing: 0) { SaveErrorLine(shownOnCards: shownOnCards) }
    }
}

/// The errors that the cards of a page show.
struct CardErrors: PreferenceKey {
    static let defaultValue: [String] = []
    static func reduce(value: inout [String], nextValue: () -> [String]) { value += nextValue() }
}

extension View {
    /// Marks the text of a card's error.
    func cardError(_ text: String) -> some View { preference(key: CardErrors.self, value: [text]) }
}
