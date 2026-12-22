import SwiftUI

/// A decision saved on this phone, in place of the note and its buttons: the note as a quote,
/// what was decided and when it goes. Undo is there until a submit begins.
struct SavedDecisionView: View {
    let status: SavedDecisionStatus
    let approval: Bool
    let note: String
    let attachments: [ConversationSend.Piece]
    /// Nil once a submit began.
    let undo: (() -> Void)?
    private var words: String { note.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(spacing: 10) {
            if !words.isEmpty {
                ScrollView {
                    Text(words).textSelection(.enabled).panelsScaledFont(size: PanelsTheme.TypeScale.standardSize).foregroundStyle(PanelsTheme.Web.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(maxHeight: 132).fixedSize(horizontal: false, vertical: true)
                .padding(.leading, 12)
                .overlay(alignment: .leading) { Rectangle().fill(PanelsTheme.Web.tertiary.opacity(0.4)).frame(width: 2) }
                .accessibilityIdentifier("decision.saved.note")
            }
            if !attachments.isEmpty { ConversationAttachmentTray(pieces: attachments) }
            VStack(spacing: 6) {
                ReviewButtonRow {
                    if let undo {
                        Button("Undo", action: undo).buttonStyle(ReviewButtonStyle())
                            .accessibilityIdentifier("decision.undo")
                    }
                    HStack(spacing: 6) {
                        Image(systemName: approval ? "checkmark" : "arrow.uturn.backward")
                        Text(status.title)
                    }
                    .panelsScaledFont(size: PanelsTheme.TypeScale.standardSize, weight: .semibold)
                    .frame(maxWidth: .infinity, minHeight: ReviewStyle.actionHeight)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel([status.title, status.detail].compactMap { $0 }.joined(separator: ". "))
                    .accessibilityIdentifier("decision.saved")
                }
                if let detail = status.detail {
                    Text(detail).panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity).accessibilityHidden(true)
                }
            }
            .foregroundStyle(PanelsTheme.Web.secondary)
        }
    }
}
