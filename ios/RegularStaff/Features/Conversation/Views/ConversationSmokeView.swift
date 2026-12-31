import SwiftUI

#if DEBUG
struct ConversationSmokeView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var refreshError: String?
    @State private var path: [AppRoute] = []
    @State private var savedReviewWork = ReviewSavedWork()
    @State private var reviewSession = ReviewSession()
    var body: some View {
        RouteStack(path: $path) {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    Text(RoleName.boss).font(RegularStaffTheme.TypeScale.detailTitle)
                    Text("Keep the whole operation in view.").foregroundStyle(RegularStaffTheme.faint)
                    ForEach(0..<12) { Text("Worker \($0 + 1)").frame(maxWidth: .infinity, minHeight: 50, alignment: .leading); Divider() }
                    NavigationLink("Worker details") {
                        Text("Worker details").frame(maxWidth: .infinity, maxHeight: .infinity)
                            .regularStaffScreen().modifier(ServerConnectionBannerInset()).navigationTitle("Worker details")
                    }
                }.padding(.horizontal, 20)
            }.accessibilityIdentifier("conversation-page").regularStaffScreen().conversationNavigation(owner: .chief, conversationID: "stub", refreshError: refreshError, retry: refresh)
                .screenLoadState(RoleName.boss, hasContent: true, error: refreshError, retry: refresh)
                .task {
                    while !Task.isCancelled {
                        await refresh()
                        do { try await Task.sleep(for: .milliseconds(700)) } catch { return }
                    }
                }
        }
        .environment(savedReviewWork)
        .environment(reviewSession)
        .task(id: "outbox:\(store.baseURL):\(scenePhase == .active)") {
            if scenePhase == .active { await Outbox.shared.run(api: store.client) }
        }
    }
    private func refresh() async {
        do { _ = try await store.client.chiefConversation(); refreshError = nil }
        catch { if !Task.isCancelled { refreshError = ServerReadFailure.note(error) } }
    }
}
#endif
