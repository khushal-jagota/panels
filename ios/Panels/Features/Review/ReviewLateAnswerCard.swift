import SwiftUI

/// An answer that waited on this phone and reached a closed connection request, so no request can show it.
struct ReviewLateAnswerCard: View {
    let item: ReviewItem
    let onResolve: (_ afterExit: (() -> Void)?) -> Void
    /// Kept while the card leaves, after its answer left the outbox.
    @State private var note: String
    @State private var finished = false
    @Environment(AppStore.self) private var store

    init(item: ReviewItem, note: String,
         onResolve: @escaping (_ afterExit: (() -> Void)?) -> Void) {
        self.item = item; self.onResolve = onResolve
        _note = State(initialValue: note)
    }

    var body: some View {
        ReviewCardFrame {
            Text(note).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("review.late-answer")
        } dock: {
            ReviewDock {
                ReviewButtonRow {
                    Button("Dismiss") { Haptics.play(.press); finish() }
                        .buttonStyle(ReviewButtonStyle()).accessibilityIdentifier("review.dismiss")
                }.disabled(finished)
            }
        }
    }

    private func finish() {
        guard !finished, (try? LocalStore.shared.outgoing.remove(server: LocalStore.server(store.baseURL), ids: [item.field])) != nil else { return }
        finished = true
        onResolve(nil)
    }
}
