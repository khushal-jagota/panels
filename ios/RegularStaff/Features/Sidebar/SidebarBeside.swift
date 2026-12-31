import SwiftUI

/// The open Manager's Tickets, in one list under its card, as on the desktop.
struct SidebarWorkers: View {
    let holder: PageHolder
    let selected: String?
    let open: (String) -> Void
    @Environment(AppStore.self) private var store
    @Environment(ReviewSavedWork.self) private var savedWork: ReviewSavedWork?
    @Environment(\.dynamicTypeSize) private var typeSize
    private var resource: ResourceHandle<ActiveTickets> { store.resources.handle(ActiveTickets.read(holder)) }

    var body: some View {
        let pages = resource.value?.pages ?? [:]
        let rows = WorkerGroup.active.flatMap { group in
            WorkerGroup.ordered(store.withLiveMarks(pages[group]?.tickets ?? []))
        }
        let decided = ReviewSavedWork.decidedTickets(in: store.review?.items ?? [],
                                                     decisions: savedWork?.decisions(LocalStore.server(store.baseURL)) ?? [])
        VStack(spacing: 0) {
            ForEach(rows) { ticket in row(ticket, decided: decided.contains(ticket.id)) }
        }
        .padding(rows.isEmpty ? 0 : RegularStaffTheme.Web.Rail.padding)
        .resourceDemand(resource)
    }

    private func row(_ ticket: TicketSummary, decided: Bool) -> some View {
        let mark = TicketRowMark.visible(for: ticket, health: store.executorHealth(ticket.machineId), decided: decided,
                                         stageDisplay: store.presentation?.ticketsById[ticket.id]?.stageDisplay)
        let title = InlineMarkdown.label(ticket.title), on = ticket.id == selected
        return Button { open(ticket.id) } label: {
            HStack(spacing: 8) {
                Text(title).regularStaffScaledFont(size: 14).multilineTextAlignment(.leading)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                TicketActivityMark(mark: mark)
            }
            .foregroundStyle(on ? RegularStaffTheme.Web.strong : RegularStaffTheme.Web.railRow)
            .padding(.leading, 10).padding(.trailing, 8).padding(.vertical, 4)
            .frame(minHeight: 36)
            .background(on ? RegularStaffTheme.Web.selected : .clear, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.md))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title).accessibilityValue(mark?.spokenLabel ?? "")
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("sidebar-worker-\(ticket.id)")
    }
}

/// A Manager's card in the Sidebar that stays: 76 points high, or its face alone.
struct SidebarBesideStyle: ButtonStyle {
    static let picture = ".beside"
    /// The card's own width.
    let width: CGFloat
    let cardId: String
    let title: String
    let look: AvatarLook?
    let signal: ConversationSignal?
    let selected: Bool
    let faces: Bool
    @ScaledMetric(relativeTo: .title3) private var titleSize: CGFloat = 17
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var scale
    @Environment(\.layoutDirection) private var direction
    @Environment(\.accessibilityReduceMotion) private var still
    private var colours: ColourSteps {
        RegularStaffTheme.PageKit.avatarColours[FeltPainter.Look.colourIndex(look?.colour ?? "colour-steel")]
    }

    func makeBody(configuration: Configuration) -> some View {
        Group {
            if faces { face } else { card(configuration.label) }
        }
        .contentShape(Rectangle())
    }

    private var face: some View {
        portrait(64)
            .frame(maxWidth: .infinity, minHeight: 68)
            .background(selected ? RegularStaffTheme.Web.selected : RegularStaffTheme.Web.rail)
            .overlay(alignment: .topTrailing) { mark(halo: false).padding(.top, 5).padding(.trailing, 4) }
    }

    private func card(_ label: ButtonStyleConfiguration.Label) -> some View {
        let day = scheme == .light ? SceneByDay(fill: colours.css[3], calm: true) : nil
        let lineHeight = titleSize * 21 / 17, leading: CGFloat = 78, trailing: CGFloat = 30
        let font = UIFont.systemFont(ofSize: titleSize, weight: .semibold)
        // The name goes under the portrait when larger text no longer fits a whole word beside it.
        let stacked = title.split(whereSeparator: \.isWhitespace).contains {
            (String($0) as NSString).size(withAttributes: [.font: font]).width > width - leading - trailing
        }
        let name = label.font(.system(size: titleSize, weight: .semibold)).tracking(-0.014 * titleSize)
            .foregroundStyle(RegularStaffTheme.Web.strong).multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .background { GeometryReader { Color.clear.preference(key: SidebarTitleSize.self, value: $0.size) } }
            .frame(maxWidth: .infinity, alignment: .leading)
        return Group {
            if stacked {
                VStack(alignment: .leading, spacing: RegularStaffTheme.Web.Rail.gap) { portrait(68); name }.padding(12)
            } else {
                name.padding(.leading, leading).padding(.trailing, trailing).padding(.vertical, 12)
                    .frame(minHeight: 76)
                    .overlay(alignment: .bottomLeading) { portrait(68).offset(y: 2) }
            }
        }
        .backgroundPreferenceValue(SidebarTitleSize.self) { size in
            GeometryReader { card in
                let print = StoryPrint(character: look?.avatar.character, colours: colours.css, day: day, calm: true, scale: scale,
                                       card: card.size, stacked: stacked, label: size, leading: leading,
                                       lineHeight: lineHeight, direction: direction)
                let ground = day.map { Color(css: $0.sky) } ?? colours.lit.opacity(0.64 * SceneCalm.strength)
                // A Manager that is not open rests in gray, as on the web.
                ZStack {
                    RegularStaffTheme.Web.rail
                    SidebarScene(place: ScenePlace(card: cardId + Self.picture, light: scheme == .light),
                                 ground: look == nil ? .clear : ground, print: print)
                        .saturation(selected ? SceneCalm.saturation : 0).opacity(selected ? 1 : 0.55)
                }
                .animation(still ? nil : RegularStaffTiming.move.animation, value: selected)
            }
        }
        .overlay(alignment: .trailing) { mark(halo: true).padding(.trailing, 12) }
        .clipped()
    }

    @ViewBuilder private func mark(halo: Bool) -> some View {
        if signal?.messageForOwner == true {
            Circle().fill(RegularStaffTheme.Web.accent).frame(width: 8, height: 8)
                .padding(halo ? 4 : 0).background(halo ? RegularStaffTheme.Web.rail : .clear, in: Circle())
                .frame(width: 14, height: 14)
        }
    }

    private func portrait(_ size: CGFloat) -> some View {
        ZStack {
            if let look {
                FeltImage(look: FeltPainter.Look(look, markStep: .lit), size: size, role: .mini)
            }
        }.frame(width: size, height: size)
    }
}

/// The Manager's card and the list under it are one panel.
struct SidebarOpenManager<Workers: View>: ViewModifier {
    let shows: Bool
    /// The top card follows the screen's round corner, 8 points in.
    let first: Bool
    @ViewBuilder let workers: () -> Workers

    func body(content: Content) -> some View {
        if shows {
            VStack(spacing: 0) { content; workers() }
                .background(RegularStaffTheme.Web.rail)
                .clipShape(UnevenRoundedRectangle(topLeadingRadius: first ? 47 : RegularStaffTheme.Web.cardRadius,
                                                  bottomLeadingRadius: RegularStaffTheme.Web.cardRadius,
                                                  bottomTrailingRadius: RegularStaffTheme.Web.cardRadius,
                                                  topTrailingRadius: RegularStaffTheme.Web.cardRadius, style: .continuous))
        } else {
            content
        }
    }
}

/// The edge of the Sidebar that stays. A drag changes its width, and so does VoiceOver.
struct SidebarGrip: View {
    let width: CGFloat
    let resize: (CGFloat) -> Void
    let ended: () -> Void
    @State private var start: CGFloat?
    @GestureState private var dragging = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Capsule().fill(Color(dark: .white.opacity(0.4), light: RegularStaffTheme.lift.opacity(0.4)))
            .frame(width: 4, height: start == nil ? 44 : 72)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.15), value: start == nil)
            .frame(width: 24).frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .global)
                .updating($dragging) { _, dragging, _ in dragging = true }
                .onChanged { drag in
                    let from = start ?? width
                    if start == nil { start = from; Haptics.prepare(.snap) }
                    resize(SidebarWidth.dragged(to: from + drag.translation.width))
                })
            // A cancelled gesture never calls onEnded.
            .onChange(of: dragging) { _, dragging in if !dragging { start = nil; ended() } }
            .accessibilityElement()
            .accessibilityLabel("Sidebar width")
            .accessibilityValue(width == SidebarWidth.faces ? "Only faces" : "\(Int(width)) points")
            .accessibilityAdjustableAction { direction in
                resize(SidebarWidth.next(after: width, wider: direction == .increment))
                ended()
            }
            .accessibilityIdentifier("sidebar-grip")
    }
}
