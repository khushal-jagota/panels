import SwiftUI

/// An answer that waited on this phone and reached a closed connection request, so no request can show it.
struct ReviewLateAnswerCard: View {
    let item: ReviewItem
    let motion: ReviewCardMotion
    let onSkip: (CGFloat?) -> Void
    let onResolve: (_ afterExit: (() -> Void)?) -> Void
    /// Kept while the card leaves, after its answer left the outbox.
    @State private var note: String
    @State private var finished = false
    @Environment(AppStore.self) private var store

    init(item: ReviewItem, note: String, motion: ReviewCardMotion, onSkip: @escaping (CGFloat?) -> Void,
         onResolve: @escaping (_ afterExit: (() -> Void)?) -> Void) {
        self.item = item; self.motion = motion; self.onSkip = onSkip; self.onResolve = onResolve
        _note = State(initialValue: note)
    }

    var body: some View {
        ReviewCardFrame(title: item.title, recap: item.recap, recapTarget: item.recapTarget, motion: motion, locked: finished, onSkip: onSkip) {
            Text(note).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("review.late-answer")
        } dock: {
            ReviewDock {
                ReviewButtonRow {
                    Button("Skip") { Haptics.play(.tap); onSkip(nil) }
                        .buttonStyle(ReviewButtonStyle()).accessibilityIdentifier("review.skip")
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
