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
    /// True while scrolling or while the sidebar is opening, so arriving crews show at once.
    let suppressMotion: Bool

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.displayScale) private var displayScale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var seats: [String?] = CrewSeats.empty()
    @State private var arrived = false
    @State private var staggerTask: Task<Void, Never>?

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
            applyTickets(tickets, immediate: true)
        }
        .onChange(of: tickets) { _, next in
            applyTickets(next, immediate: !arrived || reduceMotion || suppressMotion)
        }
        .onDisappear {
            staggerTask?.cancel()
            staggerTask = nil
            clock.removeCard(cardId)
        }
    }

    private func applyTickets(_ next: [String]?, immediate: Bool) {
        staggerTask?.cancel()
        staggerTask = nil
        guard let next else {
            seats = CrewSeats.empty()
            clock.updateSeats(seats, for: cardId)
            return
        }
        let changes = CrewSeats.changes(from: seats, to: next)
        if immediate || changes.isEmpty {
            seats = CrewSeats.apply(changes, to: seats)
            arrived = true
            clock.updateSeats(seats, for: cardId)
            return
        }
        arrived = true
        let apart = min(CrewConfig.staggerApart, CrewConfig.staggerInAll / Double(max(1, changes.count)))
        seats = CrewSeats.apply([changes[0]], to: seats)
        clock.updateSeats(seats, for: cardId)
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
                clock.updateSeats(seats, for: cardId)
            }
        }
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
    let reduceMotion: Bool
    let nodState: CrewSeatNod

    @State private var rendered: CGImage?
    @State private var renderedKey = ""

    private var pixels: Int { CrewPainter.pixelSize(points: size, scale: scale, dark: dark) }
    private var cacheKey: String { "\(character).\(colour).\(eyes).\(dark).\(pixels)" }

    private struct NodValues {
        var offsetY: CGFloat = 0
        var rotation: Double = 0
    }

    var body: some View {
        let image = CrewPainter.shared.cached(
            character: character,
            colour: colour,
            eyes: eyes,
            dark: dark,
            points: size,
            scale: scale
        ) ?? (renderedKey == cacheKey ? rendered : nil)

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
        .opacity(present ? 1 : 0)
        .animation(reduceMotion ? nil : PanelsTiming.state.animation, value: present)
        .offset(y: present ? 0 : size * 0.7)
        .animation(reduceMotion ? nil : PanelsTiming.move.animation, value: present)
        .task(id: present ? cacheKey : "") {
            guard present else { return }
            let key = cacheKey
            if CrewPainter.shared.cached(
                character: character,
                colour: colour,
                eyes: eyes,
                dark: dark,
                points: size,
                scale: scale
            ) != nil {
                return
            }
            let (character, colour, eyes, dark, size, scale) = (character, colour, eyes, dark, size, scale)
            let painted = await Task.detached(priority: .utility) {
                try? CrewPainter.shared.image(
                    character: character,
                    colour: colour,
                    eyes: eyes,
                    dark: dark,
                    points: size,
                    scale: scale
                )
            }.value
            if let painted, !Task.isCancelled {
                rendered = painted
                renderedKey = key
            }
        }
    }
}
