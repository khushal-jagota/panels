import SwiftUI

/// The message that a text belongs to, so that the pages of this message can run in it.
struct LiveMessagePages {
    let pages: ChatPages
    let conversationID: String
    let sequence: Int
    /// Nil where nobody can answer, such as in an older conversation.
    let owner: ConversationOwner?

    /// An agent can write a link to a page of another message. It stays a link.
    func holds(_ link: MessagePageLink) -> Bool { link.file.conversation == conversationID && link.sequence == sequence }
}

/// Live HTML in a message, drawn as in a proposal. Its answers go to the agent as a message.
struct ChatPageView: View {
    let page: ChatPage
    let owner: ConversationOwner?
    @Environment(AppStore.self) private var store
    @Environment(\.conversationRowViewport) private var row
    @Environment(\.artifactDock) private var dock
    @State private var isFull = false
    @State private var me = UUID()
    /// The place in its row.
    @State private var place = CGRect.zero

    private var isHere: Bool { page.views.last == me }
    private var title: String { page.link.name.isEmpty ? "HTML" : page.link.name }

    var body: some View {
        let frame = page.frame
        VStack(alignment: .leading, spacing: 8) {
            LiveHTMLHead(label: page.link.name.isEmpty ? nil : page.link.name, title: title, frame: frame, isFull: $isFull)
            SealedHTMLView(frame: frame, title: title, answersName: page.link.name, holds: .page, isFull: $isFull, isHere: isHere,
                           read: { _ in try await store.client.messagePage(page.link) }) { EmptyView() }
                .environment(\.answersScope, owner == nil ? nil : page.scope)
            if page.answered != nil {
                Label("Sent", systemImage: "checkmark").regularStaffScaledFont(size: 13)
            } else if let error = page.error {
                Text(error).regularStaffScaledFont(size: 13).foregroundStyle(RegularStaffTheme.Web.error)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain).accessibilityIdentifier("chat-page")
        .onChange(of: page.answered, initial: true) { _, answered in frame.lockedAnswers = answered }
        .task(id: "\(page.isSaved)|\(store.connectionSession)") { await page.readSaved(store.client) }
        .onChange(of: owner, initial: true) { _, owner in
            if case .reviewMessage = dock { page.inReview = true }
            page.answersTo = owner.map { ($0, store.client) }
        }
        .onChange(of: owner != nil && frame.offersForm, initial: true) { _, active in page.offerForm(active) }
        .onAppear {
            page.views.removeAll { $0 == me }
            page.views.append(me)
            look()
        }
        .onDisappear {
            page.views.removeAll { $0 == me }
            guard page.views.isEmpty else { return }
            row?.watchers[page.link.address] = nil
            page.place = .away
        }
        .onChange(of: isHere) { _, here in if here { look() } }
        .onChange(of: row.map(ObjectIdentifier.init)) { _, _ in look() }
        .onChange(of: isFull) { _, full in
            row?.hasFullScreen = full
            if !full { look() }
        }
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(ConversationRowViewport.space)) } action: { place = $0; look() }
        .id(page.link.address)
        .modifier(NearInScrollView(isOn: row == nil) { page.place = $0 ? .onScreen : .away })
    }

    private func look() {
        guard let row, isHere, !place.isEmpty else { return }
        let page = page, place = place
        // The list calls this also for a row whose cell is off screen and gets no update.
        row.watchers[page.link.address] = { [weak page] visible in
            guard let page else { return }
            page.place = !visible.insetBy(dx: 0, dy: -visible.height / 2).intersects(place) ? .away
                : visible.intersects(place) ? .onScreen : .near
        }
        if let visible = row.visible { row.watchers[page.link.address]?(visible) }
    }
}

/// A Review card is one scroll view and has no rows.
private struct NearInScrollView: ViewModifier {
    let isOn: Bool
    let changed: (Bool) -> Void
    func body(content: Content) -> some View {
        if isOn { content.onScrollVisibilityChange(threshold: 0.01, changed) } else { content }
    }
}
