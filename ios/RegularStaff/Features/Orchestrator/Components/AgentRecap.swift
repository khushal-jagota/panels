import SwiftUI
import UIKit

struct PendingRecap: View {
    let requestedAt: Double?
    var body: some View {
        if let requestedAt, RecapWait.label(requestedAt: requestedAt, now: .now) != nil {
            let deadline = Date(timeIntervalSince1970: requestedAt + RecapWait.limit)
            TimelineView(.explicit([Date.now, deadline])) { tick in
                if let label = RecapWait.label(requestedAt: requestedAt, now: tick.date) {
                    Text(label).foregroundStyle(RegularStaffTheme.muted)
                }
            }
        }
    }
}

struct AgentRecap: View {
    static let collapsedLines = 3
    let recap: String
    var requestedAt: Double? = nil
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOverEnabled
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expanded = false
    @State private var fullHeight: CGFloat = 0
    @State private var clampedHeight: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
            if recap.isEmpty { PendingRecap(requestedAt: requestedAt) } else {
                if typeSize.isAccessibilitySize || voiceOverEnabled {
                    recapText().fixedSize(horizontal: false, vertical: true)
                } else {
                    // Animating lineLimit makes SwiftUI interpolate glyphs between lines, so only
                    // the clipping frame should animate.
                    recapText(lineLimit: Self.collapsedLines)
                        .background { GeometryReader { geometry in Color.clear.onChange(of: geometry.size.height, initial: true) { _, height in clampedHeight = height } } }
                        .hidden().accessibilityHidden(true)
                        .overlay(alignment: .topLeading) {
                            recapText().fixedSize(horizontal: false, vertical: true)
                                .background { GeometryReader { geometry in Color.clear.onChange(of: geometry.size.height, initial: true) { _, height in fullHeight = height } } }
                        }
                        .frame(height: fullHeight > 0 ? (expanded ? fullHeight : clampedHeight) : nil, alignment: .top)
                        .clipped()
                    if fullHeight > clampedHeight + 1 || expanded {
                        Button(expanded ? "Show less" : "Show more") {
                            withAnimation(reduceMotion ? nil : RegularStaffTiming.move.animation) { expanded.toggle() }
                        }.font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.faint)
                            .frame(minHeight: 44, alignment: .leading).accessibilityIdentifier("recap-disclosure")
                    }
                }
            }
        }.clipped()
    }

    private func recapText(lineLimit: Int? = nil) -> some View {
        RegularStaffSelectableText(InlineMarkdown.render(recap, baseURL: store.baseURL),
                             font: .preferredFont(forTextStyle: .body), color: UIColor(RegularStaffTheme.muted), lineSpacing: RegularStaffTheme.Space.xs, lineLimit: lineLimit)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct RecapMenu: ViewModifier {
    let target: Principal?
    var refresh: (() async -> Void)?
    @Environment(AppStore.self) private var store
    @State private var requesting = false
    @State private var failure: String?

    func body(content: Content) -> some View {
        content
            .environment(\.selectionMenuAction, target.map { target in
                UIAction(title: "Ask for a recap", image: UIImage(systemName: "arrow.clockwise"),
                         attributes: requesting ? .disabled : []) { _ in
                    Task { await request(target) }
                }
            })
            .alert("Recap request", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(failure ?? "") }
    }

    private func request(_ target: Principal) async {
        guard !requesting else { return }
        requesting = true
        defer { requesting = false }
        do {
            failure = try await store.client.requestRecap(target: target).recapNote
            await refresh?()
            await store.refresh()
        } catch {
            failure = ServerActionFailure.message(error)
        }
    }
}
