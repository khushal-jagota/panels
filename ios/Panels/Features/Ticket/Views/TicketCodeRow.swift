import SwiftUI

/// The Ticket's repositories and their pull requests. Closed at first, like the row of files below it.
struct TicketCodeRow: View {
    let code: TicketCode
    @State private var opened = false

    var body: some View {
        VStack(spacing: 0) {
            Rectangle().fill(PanelsTheme.border).frame(height: 0.5)
            Button { opened.toggle() } label: {
                HStack {
                    Text("Code")
                    Spacer()
                    if let summary = code.summary { Text(summary).foregroundStyle(PanelsTheme.faint) }
                }
                .font(.body).foregroundStyle(PanelsTheme.text).frame(minHeight: 50).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Code")
            .accessibilityValue([code.summary, opened ? "expanded" : "collapsed"].compactMap { $0 }.joined(separator: ", "))
            .accessibilityIdentifier("ticket-code")
            if opened {
                VStack(spacing: PanelsTheme.Space.md) {
                    ForEach(code.repositories, id: \.id) { repository(_: $0) }
                }
                .padding(.leading, PanelsTheme.Space.md).padding(.bottom, PanelsTheme.Space.md)
            }
        }
    }

    /// With one pull request the whole repository opens it. With more, each one is its own target.
    @ViewBuilder private func repository(_ repository: TicketCode.Repository) -> some View {
        if repository.pullRequests.count == 1, let pull = repository.pullRequests.first {
            link(pull) {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                    name(repository)
                    line(pull)
                }
            }
        } else {
            VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                name(repository)
                ForEach(repository.pullRequests, id: \.url) { pull in
                    link(pull) { line(pull) }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func name(_ repository: TicketCode.Repository) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(repository.name).font(.body).foregroundStyle(PanelsTheme.text)
            if let note = repository.note { detail(note) }
        }
        .frame(minHeight: repository.pullRequests.isEmpty ? 44 : nil)
    }

    private func line(_ pull: TicketCode.PullRequest) -> some View {
        HStack(spacing: PanelsTheme.Space.md) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: "Pull request \(pull.number)").font(.subheadline).foregroundStyle(PanelsTheme.text)
                detail(pull.stateText)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            detail("+\(pull.additions) −\(pull.deletions)").fixedSize()
            Image(systemName: "chevron.right").font(.caption).foregroundStyle(PanelsTheme.faint)
        }
    }

    private func detail(_ text: String) -> some View {
        Text(verbatim: text).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.faint)
            .multilineTextAlignment(.leading)
    }

    @ViewBuilder private func link(_ pull: TicketCode.PullRequest, @ViewBuilder label: () -> some View) -> some View {
        if let url = URL(string: pull.url) {
            Link(destination: url) {
                label().frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("ticket-pull-request-\(pull.number)")
        }
    }
}
