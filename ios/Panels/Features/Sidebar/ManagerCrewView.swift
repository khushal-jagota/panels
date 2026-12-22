import SwiftUI

/// Working crew standing on the ground of a Manager or The Boss card, below the name.
/// Always drawn in full color on iPhone; background only, never intercepts touches or VoiceOver.
struct ManagerCrewView: View {
    let cardId: String
    let look: AvatarLook?
    /// Working Ticket IDs for this card, or nil when an older home does not send the list.
    let tickets: [String]?
    let placement: CrewPlacement
    let clock: SidebarCrewClock
    /// True while this card is inside the visible scroll viewport.
    let visible: Bool
    /// True while scrolling or while the sidebar is opening, so arriving crews show at once.
    let suppressMotion: Bool

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.displayScale) private var displayScale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var seats: [String?]
    @State private var arrived: Bool
    @State private var staggerTask: Task<Void, Never>?

    init(
        cardId: String,
        look: AvatarLook?,
        tickets: [String]?,
        placement: CrewPlacement,
        clock: SidebarCrewClock,
        visible: Bool,
        suppressMotion: Bool
    ) {
        self.cardId = cardId
        self.look = look
        self.tickets = tickets
        self.placement = placement
        self.clock = clock
        self.visible = visible
        self.suppressMotion = suppressMotion
        let initial = tickets.map {
            CrewSeats.apply(CrewSeats.changes(from: CrewSeats.empty(), to: $0), to: CrewSeats.empty())
        } ?? CrewSeats.empty()
        _seats = State(initialValue: initial)
        _arrived = State(initialValue: tickets != nil)
    }

    private var serial: Int { CrewLayout.serial(for: cardId) }
    private var layout: CrewPlaces { CrewLayout.places(for: placement, serial: serial) }
    private var dark: Bool { colorScheme == .dark }

    var body: some View {
        let currentLayout = layout
        let currentSerial = serial
        ZStack(alignment: .bottomLeading) {
            if let look {
                ForEach(Array(currentLayout.places.enumerated()), id: \.offset) { index, place in
                    let present = index < seats.count && seats[index] != nil
                    let eyes = CrewLayout.eyesName(place: index, serial: currentSerial)
                    CrewFigureView(
                        character: look.avatar.character,
                        colour: look.colour,
                        eyes: eyes,
                        size: place.size,
                        dark: dark,
                        scale: displayScale,
                        present: present,
                        visible: visible,
                        reduceMotion: reduceMotion || suppressMotion,
                        nodState: clock.nodState(cardId: cardId, seat: index)
                    )
                    .zIndex(Double(place.depth))
                    .offset(x: place.left, y: -place.bottom)
                }
            }
        }
        .frame(width: placement.width, height: placement.height, alignment: .bottomLeading)
        .clipped()
        .mask(alignment: .top) {
            Rectangle().frame(height: max(0, placement.height - currentLayout.clip))
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onAppear {
            syncClockSeats(placeCount: currentLayout.places.count)
        }
        .onChange(of: currentLayout.places.count) { _, count in
            syncClockSeats(placeCount: count)
        }
        .onChange(of: tickets) { _, next in
            applyTickets(next, immediate: !arrived || reduceMotion || suppressMotion, placeCount: currentLayout.places.count)
        }
        .onDisappear {
            staggerTask?.cancel()
            staggerTask = nil
            clock.removeCard(cardId)
        }
    }

    private func syncClockSeats(placeCount: Int) {
        guard placeCount > 0 else {
            clock.updateSeats([], for: cardId)
            return
        }
        clock.updateSeats(Array(seats.prefix(placeCount)), for: cardId)
    }

    private func applyTickets(_ next: [String]?, immediate: Bool, placeCount: Int) {
        staggerTask?.cancel()
        staggerTask = nil
        guard let next else {
            setSeatsWithoutAnimation(CrewSeats.empty(), placeCount: placeCount)
            return
        }
        let changes = CrewSeats.changes(from: seats, to: next)
        if immediate || changes.isEmpty {
            let updated = CrewSeats.apply(changes, to: seats)
            setSeatsWithoutAnimation(updated, placeCount: placeCount)
            arrived = true
            return
        }
        arrived = true
        let apart = min(CrewConfig.staggerApart, CrewConfig.staggerInAll / Double(max(1, changes.count)))
        seats = CrewSeats.apply([changes[0]], to: seats)
        syncClockSeats(placeCount: placeCount)
        guard changes.count > 1 else { return }
        let remaining = Array(changes.dropFirst())
        staggerTask = Task {
            for change in remaining {
                do {
                    try await Task.sleep(for: .seconds(apart))
                } catch {
                    return
                }
                guard !Task.isCancelled else { return }
                seats = CrewSeats.apply([change], to: seats)
                syncClockSeats(placeCount: placeCount)
            }
        }
    }

    private func setSeatsWithoutAnimation(_ next: [String?], placeCount: Int) {
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            seats = next
        }
        syncClockSeats(placeCount: placeCount)
    }
}

private struct CrewFigureView: View {
    let character: String
    let colour: String
    let eyes: String
    let size: CGFloat
    let dark: Bool
    let scale: CGFloat
    let present: Bool
    let visible: Bool
    let reduceMotion: Bool
    let nodState: CrewSeatNod

    /// Keeps the last painted bitmap so an LRU cache eviction or dark/light switch never leaves the figure blank.
    @State private var rendered: CGImage?

    private var pixels: Int { CrewPainter.pixelSize(points: size, scale: scale, dark: dark) }
    private var cacheKey: String { "\(character).\(colour).\(eyes).\(dark).\(pixels)" }

    private struct NodValues {
        var offsetY: CGFloat = 0
        var rotation: Double = 0
    }

    var body: some View {
        let cached = CrewPainter.shared.cached(
            character: character,
            colour: colour,
            eyes: eyes,
            dark: dark,
            points: size,
            scale: scale
        )
        let image = cached ?? rendered
        let shown = present && image != nil

        Group {
            if let image {
                Image(decorative: image, scale: CGFloat(image.width) / size)
                    .interpolation(.high)
            } else {
                Color.clear
            }
        }
        .frame(width: size, height: size)
        .keyframeAnimator(initialValue: NodValues(), trigger: nodState.token) { content, value in
            content
                .offset(y: reduceMotion ? 0 : value.offsetY)
                .rotationEffect(.degrees(reduceMotion ? 0 : value.rotation))
        } keyframes: { _ in
            KeyframeTrack(\.offsetY) {
                CubicKeyframe(-1.5, duration: CrewConfig.nodDuration * 0.35)
                CubicKeyframe(0, duration: CrewConfig.nodDuration * 0.35)
                CubicKeyframe(0, duration: CrewConfig.nodDuration * 0.30)
            }
            KeyframeTrack(\.rotation) {
                CubicKeyframe(-3.0, duration: CrewConfig.nodDuration * 0.35)
                CubicKeyframe(1.5, duration: CrewConfig.nodDuration * 0.35)
                CubicKeyframe(0, duration: CrewConfig.nodDuration * 0.30)
            }
        }
        .opacity(shown ? 1 : 0)
        .animation(reduceMotion ? nil : PanelsTiming.state.animation, value: shown)
        .offset(y: shown ? 0 : size * 0.7)
        .animation(reduceMotion ? nil : PanelsTiming.move.animation, value: shown)
        .task(id: (present && visible) ? cacheKey : "") {
            guard present, visible else { return }
            if let hit = CrewPainter.shared.cached(
                character: character,
                colour: colour,
                eyes: eyes,
                dark: dark,
                points: size,
                scale: scale
            ) {
                rendered = hit
                return
            }
            let painted = await CrewPainter.shared.loadImage(
                character: character,
                colour: colour,
                eyes: eyes,
                dark: dark,
                points: size,
                scale: scale
            )
            if let painted, !Task.isCancelled {
                rendered = painted
            }
        }
    }
}
