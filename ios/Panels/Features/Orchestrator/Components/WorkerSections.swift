import SwiftUI
import UIKit

struct WorkerDisclosure<Content: View>: View {
    let group: WorkerGroup
    let count: Int
    let unreadCount: Int
    let working: Bool
    @ViewBuilder let content: () -> Content
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expanded: Bool

    init(group: WorkerGroup, count: Int, unreadCount: Int = 0, working: Bool = false, initiallyExpanded: Bool = false, @ViewBuilder content: @escaping () -> Content) {
        self.group = group; self.count = count; self.unreadCount = unreadCount; self.content = content
        self.working = working
        _expanded = State(initialValue: initiallyExpanded)
    }

    var body: some View {
        VStack(spacing: 0) {
            Button {
                withAnimation(reduceMotion ? nil : RegularStaffTiming.move.animation) { expanded.toggle() }
            } label: {
                (typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: RegularStaffTheme.Space.sm)) : AnyLayout(HStackLayout(spacing: RegularStaffTheme.Space.sm))) {
                    HStack(spacing: RegularStaffTheme.Space.sm) {
                        TicketActivityMark(mark: group.mark, still: !working).accessibilityHidden(true)
                        Text(group.title).font(RegularStaffTheme.TypeScale.sectionLabel).multilineTextAlignment(.leading)
                    }
                    if !typeSize.isAccessibilitySize { Spacer(minLength: RegularStaffTheme.Space.sm) }
                    Text(!expanded && unreadCount > 0 ? "\(unreadCount) unread" : count.formatted()).font(RegularStaffTheme.TypeScale.small).monospacedDigit().foregroundStyle(RegularStaffTheme.faint)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .foregroundStyle(RegularStaffTheme.muted)
                .padding(.horizontal, AgentPageLayout.rowInset).frame(minHeight: 44)
                .regularStaffCard(RegularStaffTheme.raised, radius: RegularStaffTheme.Radius.md)
                .contentShape(Rectangle())
            }.buttonStyle(.plain)
                .accessibilityLabel("\(group.title), \(count) \(count == 1 ? "task" : "tasks"), \(unreadCount) unread")
                .accessibilityHint(expanded ? "Hides tasks" : "Shows tasks")
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                .accessibilityIdentifier("worker-group-\(group.identifierTitle)")
            if expanded {
                content().transition(.opacity)
                    .padding(.vertical, RegularStaffTheme.Space.xs)
            }
        }.clipped()
    }
}

struct WorkerRows<T: GroupedWorker>: View {
    let tickets: [T]
    let refresh: () async -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(AppStore.self) private var store
    @Environment(ReviewSavedWork.self) private var savedWork: ReviewSavedWork?
    private var decidedTickets: Set<String> {
        ReviewSavedWork.decidedTickets(in: store.review?.items ?? [], decisions: savedWork?.decisions(LocalStore.server(store.baseURL)) ?? [])
    }
    @Environment(RowActions.self) private var actions
    var body: some View {
        let decided = decidedTickets
        VStack(spacing: 0) {
            if tickets.isEmpty {
                Text("No tasks").textSelection(.enabled).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.faint)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(RegularStaffTheme.Space.md)
            }
            ForEach(tickets) { ticket in
                let mark = TicketRowMark.visible(for: ticket, health: store.executorHealth(ticket.machineId), decided: decided.contains(ticket.id), stageDisplay: store.presentation?.ticketsById[ticket.id]?.stageDisplay)
                let group = WorkerGroup.classify(ticket)
                let repeatsMark = group.title == mark?.spokenLabel || (group == .answer && mark == .permission)
                let title = InlineMarkdown.label(ticket.title)
                let spoken = repeatsMark ? title : "\(title), \(group.title)"
                NavigationLink(value: AppRoute.ticket(ticket.id)) {
                    HStack(alignment: .center, spacing: RegularStaffTheme.Space.md) {
                        TicketMachineLabel(locale: ticket.locale, machineId: ticket.machineId, machineName: ticket.machineName).labelStyle(.iconOnly).frame(minWidth: 20)
                        Text(title).font(RegularStaffTheme.TypeScale.body)
                            .foregroundStyle((ticket.awaitingApproval || ticket.awaitingAnswer || ticket.assigned || ticket.agentState == "errored" || ticket.conversationSignal?.messageForOwner == true) ? RegularStaffTheme.strong : RegularStaffTheme.faint)
                            .lineLimit(typeSize.isAccessibilitySize ? nil : 2).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                        TicketActivityMark(mark: mark)
                    }.padding(.horizontal, AgentPageLayout.rowInset).padding(.vertical, RegularStaffTheme.Space.sm)
                        .frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain)
                    .accessibilityIdentifier("worker-\(ticket.id)")
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(TicketMachine.accessibilityLabel(spoken, locale: ticket.locale, machineId: ticket.machineId, machineName: ticket.machineName, machines: store.machines, health: store.executorHealth(ticket.machineId)))
                    .accessibilityValue(mark?.spokenLabel ?? "")
                    .pageActionMenu(PageAction.ticketMenu(group), can: { actions.can($0, ticket.id) }) {
                        actions.run($0, on: Principal(kind: "ticket", id: ticket.id), title: title, machineID: ticket.machineId, machineName: ticket.machineName, client: store.client, refresh: refresh)
                    }
                    .opacity(actions.isBusy(ticket.id) ? 0.45 : 1).disabled(actions.isBusy(ticket.id))
            }
        }
    }
}

struct TicketActivityMark: View {
    let mark: TicketRowMark?
    var still = false

    var body: some View {
        ZStack {
            switch mark {
            case .message, .answer, .permission:
                Circle().fill(RegularStaffTheme.Web.accent).frame(width: 8, height: 8)
            case .blocked:
                Circle().fill(RegularStaffTheme.Web.error).frame(width: 8, height: 8)
            case .backlogged, .done:
                Image(systemName: mark == .backlogged ? "archivebox" : "checkmark")
                    .font(.system(size: 12)).foregroundStyle(RegularStaffTheme.Web.tertiary)
            case .working, .runningCommand, .settingUp:
                RingSpinner(size: .ticket, color: RegularStaffTheme.Web.tertiary, still: still)
            case .review, .agentReview, .paired, .errored:
                let agent = mark == .agentReview
                icon.stroke(mark == .errored ? RegularStaffTheme.Web.error : agent ? RegularStaffTheme.Web.tertiary : RegularStaffTheme.Web.accent,
                            style: StrokeStyle(lineWidth: agent ? 1.8 : 2.4, lineCap: .round, lineJoin: .round))
                    .frame(width: 24, height: 24).scaleEffect(14.0 / 24)
            case nil: EmptyView()
            }
        }.frame(width: 14, height: 14)
    }

    // These 24-unit icon paths are copied from the web's DestinationIcon, PairedIcon and
    // TicketMark and must stay in step.
    private var icon: Path {
        Path { path in
            switch mark {
            case .paired:
                path.addEllipse(in: CGRect(x: 6, y: 5.25, width: 6.5, height: 6.5))
                path.move(to: CGPoint(x: 3.25, y: 19.25))
                path.addCurve(to: CGPoint(x: 9.25, y: 14.25), control1: CGPoint(x: 3.9, y: 16.15), control2: CGPoint(x: 6.25, y: 14.25))
                path.addCurve(to: CGPoint(x: 15.25, y: 19.25), control1: CGPoint(x: 12.25, y: 14.25), control2: CGPoint(x: 14.6, y: 16.15))
                path.move(to: CGPoint(x: 15.5, y: 5.45))
                path.addArc(center: CGPoint(x: 14.378, y: 8.5), radius: 3.25, startAngle: .degrees(-69.8), endAngle: .degrees(69.8), clockwise: false)
                path.move(to: CGPoint(x: 17.6, y: 14.55))
                path.addCurve(to: CGPoint(x: 20.75, y: 19.25), control1: CGPoint(x: 19.35, y: 15.25), control2: CGPoint(x: 20.45, y: 16.85))
            case .errored:
                path.addEllipse(in: CGRect(x: 3.75, y: 3.75, width: 16.5, height: 16.5))
                path.addLines([CGPoint(x: 12, y: 7.75), CGPoint(x: 12, y: 12.5)])
                path.addLines([CGPoint(x: 12, y: 16.1), CGPoint(x: 12, y: 16.15)])
            default:
                path.addLines([CGPoint(x: 3.75, y: 13), CGPoint(x: 8.25, y: 13), CGPoint(x: 9.75, y: 15.5),
                               CGPoint(x: 14.25, y: 15.5), CGPoint(x: 15.75, y: 13), CGPoint(x: 20.25, y: 13)])
                path.move(to: CGPoint(x: 6.4, y: 5.25))
                path.addLine(to: CGPoint(x: 17.6, y: 5.25))
                path.addQuadCurve(to: CGPoint(x: 18.56, y: 5.97), control: CGPoint(x: 18.37, y: 5.25))
                path.addLine(to: CGPoint(x: 20.25, y: 12.5))
                path.addLine(to: CGPoint(x: 20.25, y: 17.5))
                path.addArc(center: CGPoint(x: 18.5, y: 17.5), radius: 1.75, startAngle: .zero, endAngle: .degrees(90), clockwise: false)
                path.addArc(center: CGPoint(x: 5.5, y: 17.5), radius: 1.75, startAngle: .degrees(90), endAngle: .degrees(180), clockwise: false)
                path.addLine(to: CGPoint(x: 3.75, y: 12.5))
                path.addLine(to: CGPoint(x: 5.44, y: 5.97))
                path.addQuadCurve(to: CGPoint(x: 6.4, y: 5.25), control: CGPoint(x: 5.63, y: 5.25))
                path.closeSubpath()
            }
        }
    }
}
