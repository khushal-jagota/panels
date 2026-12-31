import SwiftUI

/// Two parts and one list, as `CeilingPicker.svelte`. The second pick approves.
private struct ApprovalSheet: View {
    private enum Part { case stage, reviewer }

    /// A fast second tap must not land on the list that just appeared.
    private static let pause = Duration.milliseconds(350)
    private static let slide: CGFloat = 24

    let ticket: TicketDetail
    let manifest: ReviewWorkerManifest
    let approve: (String, Principal) -> Void
    @State private var part = Part.stage
    @State private var pickedStage: String?
    @State private var pickedReviewer: Principal?
    @State private var listChanged: ContinuousClock.Instant?
    @State private var approved = false
    @State private var height: CGFloat?
    @Namespace private var parts
    @AccessibilityFocusState private var focusedRow: String?
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var stage: String? { pickedStage ?? manifest.plannedReview(after: ticket)?.id }
    private var stageLabel: String {
        manifest.laterStages(after: ticket).first { $0.id == stage }.map { InlineMarkdown.label($0.label) } ?? ""
    }
    private var plannedReviewer: Principal { stage.flatMap { ticket.stageReviewers?[$0] ?? nil } ?? ticket.ceilingHolder }
    private var reviewer: Principal { pickedReviewer ?? plannedReviewer }
    private var stacked: Bool { typeSize.isAccessibilitySize }

    var body: some View {
        NavigationStack {
            ScrollViewReader { scroll in
                ScrollView {
                    Group {
                        if stacked {
                            VStack(spacing: RegularStaffTheme.Space.sm) { rail; Divider(); lists }
                        } else {
                            ApprovalColumns {
                                // The parts stay in reach while a long list scrolls.
                                rail.visualEffect { rail, box in rail.offset(y: max(0, -box.frame(in: .scrollView).minY)) }
                                RegularStaffTheme.border
                                lists
                            }
                        }
                    }
                    .padding(.horizontal, RegularStaffTheme.Space.sm).padding(.top, RegularStaffTheme.Space.xs).padding(.bottom, RegularStaffTheme.Space.sm)
                }
                .scrollBounceBehavior(.basedOnSize)
                .scrollIndicatorsFlash(onAppear: true)
                .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height + $0.contentInsets.top } action: { _, needed in
                    if needed > 0 { height = needed }
                }
                .onChange(of: height == nil) { if !stacked, part == .stage, let stage { scroll.scrollTo(stage) } }
            }
            .modifier(ServerConnectionBannerInset())
            .regularStaffNavigationTitle("Approve").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([height.map { .height($0) } ?? .medium])
        .presentationDragIndicator(.visible)
        .presentationBackground(RegularStaffTheme.Web.rail)
    }

    private var rail: some View {
        VStack(spacing: 0) {
            railRow(.stage, "Review stage", detail: stageLabel, identifier: "decision.part.stage")
            railRow(.reviewer, "Reviewer", detail: name(reviewer), identifier: "decision.part.reviewer")
        }
        .animation(reduceMotion ? nil : RegularStaffTiming.move.animation, value: part)
        .accessibilityElement(children: .contain).accessibilityLabel("Review settings")
    }

    private func railRow(_ row: Part, _ label: String, detail: String, identifier: String) -> some View {
        Button { show(row) } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(label).foregroundStyle(part == row ? RegularStaffTheme.strong : RegularStaffTheme.Web.secondary)
                Text(detail).foregroundStyle(RegularStaffTheme.Web.secondary)
            }
            .regularStaffScaledFont(size: 13).fontDesign(.monospaced)
            .multilineTextAlignment(.leading)
            .padding(.horizontal, RegularStaffTheme.Space.md).padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(ApprovalRowStyle())
        // Outside the button, because the button animates its release also with Reduce Motion.
        .background { if part == row { HeldShape().matchedGeometryEffect(id: "held", in: parts) } }
        .accessibilityLabel(label).accessibilityValue(detail)
        .accessibilityAddTraits(part == row ? .isSelected : [])
        .accessibilityIdentifier(identifier)
    }

    /// Side by side, both lists stay in the layout, so the sheet keeps its height between them.
    private var lists: some View {
        ZStack(alignment: .top) {
            if part == .stage || !stacked {
                list(.stage, "Review stage", from: -Self.slide) {
                    ForEach(manifest.laterStages(after: ticket)) { choice in
                        listRow(InlineMarkdown.label(choice.label), row: choice.id, selected: choice.id == stage) { pick(stage: choice.id) }
                            .accessibilityIdentifier("decision.stage.\(choice.id)")
                    }
                }
            }
            if part == .reviewer || !stacked {
                list(.reviewer, "Reviewer", from: Self.slide) {
                    ForEach(ticket.holders(chosen: plannedReviewer, drivers: store.pickerDrivers), id: \.self) { person in
                        listRow(name(person), row: person.id, selected: person == reviewer, face: .forReviewer(person)) { pick(reviewer: person) }
                            .accessibilityIdentifier("decision.holder.\(person.kind)")
                    }
                }
            }
        }
    }

    private func list(_ shown: Part, _ label: String, from offset: CGFloat, @ViewBuilder rows: () -> some View) -> some View {
        VStack(spacing: 0, content: rows)
            .accessibilityElement(children: .contain).accessibilityLabel(label)
            .opacity(part == shown ? 1 : 0)
            .offset(x: part == shown || reduceMotion ? 0 : offset)
            // The old list goes at once, so that two lists never show on top of each other.
            .animation(part == shown && !reduceMotion ? RegularStaffTiming.move.animation : nil, value: part)
            .allowsHitTesting(part == shown)
            .accessibilityHidden(part != shown)
    }

    private func listRow(_ label: String, row: String, selected: Bool, face: ReviewerAvatar? = nil, pick: @escaping () -> Void) -> some View {
        Button(action: pick) {
            HStack(spacing: RegularStaffTheme.Space.sm) {
                if let face, !stacked { ReviewerFaceView(avatar: face, size: StageHeaderFit.sheetFaceSize) }
                Text(label).regularStaffScaledFont(size: 16).multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "checkmark").regularStaffScaledFont(size: 13, weight: .medium)
                    .opacity(selected ? 1 : 0).accessibilityHidden(true)
            }
            .foregroundStyle(selected ? RegularStaffTheme.strong : RegularStaffTheme.text)
            .padding(.horizontal, RegularStaffTheme.Space.md).padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 46)
            .background { if selected { HeldShape() } }
            .contentShape(Rectangle())
        }
        .buttonStyle(ApprovalRowStyle())
        .accessibilityLabel(label)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityFocused($focusedRow, equals: row)
        .id(row)
    }

    private func name(_ person: Principal) -> String { person.kind == "owner" ? "You" : ticket.reviewerRole(person) }

    private func show(_ next: Part) {
        guard next != part else { return }
        listChanged = .now
        part = next
    }

    private func pick(stage id: String) {
        guard takesPicks else { return }
        pickedStage = id
        if pickedReviewer != nil { finish(); return }
        Haptics.play(.selection)
        show(.reviewer)
        focusedRow = reviewer.id
    }

    private func pick(reviewer person: Principal) {
        guard takesPicks else { return }
        pickedReviewer = person
        if pickedStage != nil { finish(); return }
        Haptics.play(.selection)
        show(.stage)
        focusedRow = stage
    }

    private var takesPicks: Bool { !approved && listChanged.map { ContinuousClock.now - $0 >= Self.pause } ?? true }

    private func finish() {
        guard let stage else { return }
        approved = true
        approve(stage, reviewer)
        dismiss()
    }
}

/// The parts, a line and the list. A width read from the scroll view never settles when a long name wraps.
private struct ApprovalColumns: Layout {
    private static let parts: CGFloat = 0.43
    private static let gap = RegularStaffTheme.Space.sm

    private func widths(_ width: CGFloat) -> [CGFloat] {
        let line = (width * Self.parts).rounded()
        return [max(0, line - Self.gap), 1, max(0, width - line - 1 - Self.gap)]
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.replacingUnspecifiedDimensions().width, columns = widths(width)
        let height = [0, 2].map { subviews[$0].sizeThatFits(ProposedViewSize(width: columns[$0], height: nil)).height }.max() ?? 0
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        for (view, width) in zip(subviews, widths(bounds.width)) {
            view.place(at: CGPoint(x: x, y: bounds.minY), proposal: ProposedViewSize(width: width, height: bounds.height))
            x += width + Self.gap
        }
    }
}

private struct HeldShape: View {
    var body: some View {
        RoundedRectangle(cornerRadius: RegularStaffTheme.Web.cardRadius)
            .fill(Color(dark: RegularStaffTheme.lift.opacity(0.035), light: RegularStaffTheme.lift.opacity(0.06))
                .shadow(.inner(color: Color(dark: .black.opacity(0.38), light: RegularStaffTheme.lift.opacity(0.13)), radius: 1, y: 1)))
    }
}

private struct ApprovalRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(RegularStaffTheme.lift.opacity(configuration.isPressed ? 0.08 : 0), in: RoundedRectangle(cornerRadius: RegularStaffTheme.Web.cardRadius))
    }
}

extension View {
    func decisionSheets(_ sheet: Binding<DecisionSheet?>, ticket: TicketDetail?, manifest: ReviewWorkerManifest?,
                        onDismiss: @escaping () -> Void,
                        approve: @escaping (String, Principal) -> Void,
                        setReviewer: ((TicketDetail, Principal, String) async throws -> Void)? = nil,
                        reviewerFound: @escaping (TicketDetail, Principal) -> Void = { _, _ in }) -> some View {
        self.sheet(item: sheet, onDismiss: onDismiss) { kind in
            if let ticket, let manifest {
                if kind == .reviewer, let setReviewer {
                    ReviewMoveSheet(ticket: ticket, save: setReviewer, found: reviewerFound)
                } else {
                    ApprovalSheet(ticket: ticket, manifest: manifest, approve: approve)
                }
            }
        }
    }
}
