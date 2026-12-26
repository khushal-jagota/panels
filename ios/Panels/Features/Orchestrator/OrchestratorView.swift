import SwiftUI
import UIKit

struct OrchestratorView: View {
    let managerID: String
    let editOwner: PageSessionRoute
    @Environment(PageFrame.self) private var frame: PageFrame?
    @Environment(AppStore.self) private var store
    private var resource: ResourceHandle<ManagerDetail> { store.resources.handle(ManagerResources.detail(managerID)) }
    static func open(_ managerID: String, resources: ResourceOwner) -> [OpenedRead] {
        [resources.handle(ManagerResources.detail(managerID)).open(), resources.handle(ManagerResources.content(managerID)).open()]
            + HolderFirstReads(.manager(managerID), resources: resources).open()
    }
    private var detail: ManagerDetail? { resource.value }
    // IDs retained in links resolve only through the home's cutover map.
    private var currentManagerID: String { detail?.id ?? managerID }
    private var contentResource: ResourceHandle<ManagerDocumentContent> { store.resources.handle(ManagerResources.content(currentManagerID)) }
    private var error: String? { resource.error ?? contentResource.error }
    private var firstReads: HolderFirstReads { HolderFirstReads(.manager(currentManagerID), resources: store.resources) }
    private var settled: Bool { detail != nil && contentResource.answered && firstReads.answered }

    private var mover: WorkMoveOwner { WorkMoveOwner(Principal(kind: "manager", id: currentManagerID)) }
    @State private var moveOpen = false
    private var summary: ManagerSummary? { store.managers.first { $0.id == currentManagerID } }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: PanelsTheme.Space.xl) {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.md) {
                    AgentPageTitle(title: detail?.title ?? summary?.title ?? RoleName.manager, owner: .manager(currentManagerID))
                    if let failure = store.archives.failures[currentManagerID] {
                        Text(failure).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.error)
                            .accessibilityIdentifier("manager-archive-error")
                    }
                    if settled, let detail {
                        AgentRecap(recap: contentResource.value?.recap ?? detail.recap, requestedAt: contentResource.value?.recapRequestedAt ?? detail.recapRequestedAt)
                            .modifier(RecapMenu(target: store.archivedAt(currentManagerID) == nil ? Principal(kind: "manager", id: currentManagerID) : nil, refresh: load))
                            .modifier(ProseLinkNavigation(dock: .conversation(.manager(currentManagerID))))
                        WorkMoveLine(owner: mover) { moveOpen = true }
                    }
                }
                if settled, let detail {
                    AfterSidebarClose {
                        HolderContent(holder: .manager(detail.id), editOwner: editOwner)
                        VStack(spacing: 0) {
                            Divider().overlay(PanelsTheme.border)
                            ManagerGoalRow(goal: contentResource.value?.goal ?? detail.goal)
                                .modifier(ProseLinkNavigation(dock: .conversation(.manager(currentManagerID))))
                            ArtifactsRow(owner: ArtifactOwner(kind: .manager, id: detail.id), count: detail.artifacts.count)
                        }.font(PanelsTheme.TypeScale.body)
                    }
                }
            }.padding(.horizontal, AgentPageLayout.gutter).padding(.bottom, PanelsTheme.Space.xl)
                .besideWidth(frame?.beside == true).pagePlaceContent()
        }
        .modifier(KeepsPagePlace())
        .navigationTitle("").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if frame?.openChat == nil {
                ToolbarItem(placement: .topBarTrailing) {
                    AgentPageMenu(target: Principal(kind: "manager", id: currentManagerID), settled: detail?.settled ?? false) { await load(); await store.refresh() }
                }
            }
        }
        .panelsScreen()
        .modifier(WorkMoveHost(owner: mover, currentMachineID: contentResource.value?.machineId, isPresented: $moveOpen))
        .conversationNavigation(owner: .manager(currentManagerID), conversationID: detail?.manager.conversationId, refreshError: error, retry: { await load() })
        .navigationDemand("manager:\(currentManagerID)", selected: .manager(currentManagerID), windows: [NavigationScope.children(of: .manager(currentManagerID))])
        // Rebind the dock and navigation demand if the workspace replaces the link's ID.
        .id(currentManagerID)
        .resourceDemand(resource)
        .resourceDemand(contentResource)
        .holderFirstReads(firstReads)
        .reload(onChangeOf: store.managerStamp(currentManagerID)) { await resource.refreshAfterServerChange() }
        .panelsRefreshable { await load() }
        .screenLoadState("orchestrator", hasContent: settled, error: error) { await load() }
        .accessibilityIdentifier("orchestrator-screen")
    }

    private func load() async {
        store.resources.invalidate([resource.key, contentResource.key])
        async let detail: Void = resource.refresh()
        async let content: Void = contentResource.refresh()
        _ = await (detail, content)
    }

}

private struct ManagerGoalRow: View {
    let goal: String
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var opened = false
    private var isSet: Bool { !goal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(reduceMotion ? nil : PanelsTiming.move.animation) { opened.toggle() }
            } label: {
                HStack(spacing: PanelsTheme.Space.sm) {
                    Image(systemName: "flag").foregroundStyle(PanelsTheme.faint)
                    Text("Goal")
                    Spacer()
                    if !isSet { Text("Not set").foregroundStyle(PanelsTheme.faint) }
                    Image(systemName: opened ? "chevron.up" : "chevron.down").font(.caption).foregroundStyle(PanelsTheme.faint)
                }
                .font(.body).foregroundStyle(PanelsTheme.text).frame(minHeight: 50).contentShape(Rectangle())
            }.buttonStyle(.plain)
                .accessibilityLabel("Goal")
                .accessibilityValue((isSet ? "" : "Not set, ") + (opened ? "expanded" : "collapsed"))
                .accessibilityIdentifier("manager-goal")
            if opened {
                Group {
                    if isSet { PanelsMarkdown(source: goal, baseURL: store.baseURL) }
                    else { Text("No goal set.").foregroundStyle(PanelsTheme.muted) }
                }.padding(.bottom, PanelsTheme.Space.md).transition(.opacity)
            }
        }.clipped()
    }
}

/// A Chief or Manager page title. It carries no status mark: the conversation dock shows
/// working and unread.
struct AgentPageTitle: View {
    let title: String
    let owner: AvatarOwner
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        let title = InlineMarkdown.label(self.title)
        let font = UIFont.systemFont(ofSize: typeSize.uiFont(.title1).pointSize, weight: .semibold)
        HStack(alignment: .top, spacing: 10) {
            AvatarTitleTrigger(owner: owner, name: title).offset(y: (font.lineHeight - 40) / 2)
            PanelsSelectableText(title, font: font, color: UIColor(PanelsTheme.strong))
                .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                .frame(maxWidth: .infinity, alignment: .leading)
                .conversationAccessibility(label: title, signal: nil)
        }
    }
}

enum AgentPageLayout {
    static let gutter: CGFloat = 20
    static let rowInset: CGFloat = 14
}

