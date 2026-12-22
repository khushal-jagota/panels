import SwiftUI

/// A proposal in parts, as a card. It needs only the card and a way to read what the card names.
/// `web/src/components/proposalCard` draws the same data.
struct ProposalCardView: View {
    let card: ProposalCard
    let home: URL
    let files: CardFiles
    /// The space at each side of the card. A row that scrolls sideways runs through it.
    var bleed: CGFloat = 0
    @State private var width: CGFloat = 0
    /// HTML that runs keeps its values, so a changed card is a new card.
    @State private var version = 0

    var body: some View {
        Group {
            if let design = card.designAddress { CardDesignView(card: card, design: design) { StandardCard(card: card) } }
            else { StandardCard(card: card) }
        }
        .id(version)
        .onChange(of: card) { version += 1 }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .environment(\.cardPlace, CardPlace(home: home, files: files, isEdited: card.editedAt != nil, bleed: bleed, width: width))
    }
}

/// What every part of one card knows about the card.
struct CardPlace {
    let home: URL
    let files: CardFiles
    /// After an edit of the text, the HTML parts are from before it.
    let isEdited: Bool
    let bleed: CGFloat
    let width: CGFloat
    var isNarrow: Bool { width <= 480 }
    func url(_ address: String) -> URL? { URL(string: address, relativeTo: home)?.absoluteURL }
}

extension EnvironmentValues {
    @Entry var cardPlace: CardPlace? = nil
}

private struct StandardCard: View {
    let card: ProposalCard
    @Environment(\.cardPlace) private var place

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            let rows = CardRow.rows(card)
            ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                switch row {
                case .part(let part):
                    // The text that says why stands close to the choice.
                    let follows = if index > 0, case .part(let before) = rows[index - 1] { part.lead && before.part.kind == .choice } else { false }
                    CardPartView(drawn: part).padding(.top, follows ? -16 : 0)
                case .facts(let facts): FactRow { ForEach(facts, id: \.part.id) { CardPartView(drawn: $0, isSmall: true) } }
                case .columns(let columns):
                    let side = (place?.width ?? 0) >= 548
                    let layout = side ? AnyLayout(HStackLayout(alignment: .top, spacing: 28)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 22))
                    layout {
                        ForEach(Array(columns.enumerated()), id: \.offset) { _, parts in
                            VStack(alignment: .leading, spacing: 20) { ForEach(parts, id: \.part.id) { CardPartView(drawn: $0) } }
                                .frame(maxWidth: side ? .infinity : nil, alignment: .leading)
                        }
                    }
                case .fold(let title, let parts): CardFold(title: title, parts: parts)
                }
            }
        }
    }
}

private struct CardDesignView<Standard: View>: View {
    let card: ProposalCard
    let design: String
    @ViewBuilder let standard: Standard
    @Environment(\.cardPlace) private var place
    @State private var frame: SealedFrame?

    var body: some View {
        ZStack {
            if let frame, let place {
                let source = CardDesignSource(card: card, page: .bundled, cardCSS: SealedPage.cardCSS)
                SealedHTMLView(frame: frame, title: "Proposal", holds: .design, files: source.files, isFull: .constant(false),
                               read: { try await source.read(design, theme: $0, files: place.files) }) { standard }
            } else { Color.clear.frame(height: 120) }
        }
        .onAppear { if frame == nil, let place { frame = SealedFrame(page: .bundled, home: place.home) } }
    }
}

private struct CardFold: View {
    let title: String
    let parts: [DrawnPart]
    @State private var isOpen = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(reduceMotion ? nil : PanelsTiming.move.animation) { isOpen.toggle() } } label: {
                HStack(spacing: 6) {
                    Text(title).panelsScaledFont(size: 15, weight: .semibold).foregroundStyle(PanelsTheme.Web.strong).multilineTextAlignment(.leading)
                    Image(systemName: "chevron.down").font(.caption2).foregroundStyle(PanelsTheme.Web.tertiary).rotationEffect(.degrees(isOpen ? 180 : 0))
                }.frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).padding(.vertical, -12).accessibilityValue(isOpen ? "Expanded" : "Collapsed")
            if isOpen {
                VStack(alignment: .leading, spacing: 20) { ForEach(parts, id: \.part.id) { CardPartView(drawn: $0) } }
                    .padding(.top, 8).transition(.opacity)
            }
        }
    }
}

/// Facts stand beside each other and wrap.
struct FactRow: Layout {
    var across: CGFloat = 30
    var down: CGFloat = 14

    private func rows(_ subviews: Subviews, _ width: CGFloat) -> [[(index: Int, size: CGSize)]] {
        var rows: [[(index: Int, size: CGSize)]] = [], used: CGFloat = 0
        for index in subviews.indices {
            var size = subviews[index].sizeThatFits(.unspecified)
            if size.width > width { size = subviews[index].sizeThatFits(ProposedViewSize(width: width, height: nil)) }
            if rows.isEmpty || used + across + size.width > width { rows.append([]); used = 0 } else { used += across }
            rows[rows.count - 1].append((index, size))
            used += size.width
        }
        return rows
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = rows(subviews, proposal.width ?? .infinity)
        let widths = rows.map { row in row.reduce(0) { $0 + $1.size.width } + across * CGFloat(row.count - 1) }
        let heights = rows.map { row in row.map(\.size.height).max() ?? 0 }
        return CGSize(width: widths.max() ?? 0, height: heights.reduce(0, +) + down * CGFloat(max(rows.count - 1, 0)))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in rows(subviews, bounds.width) {
            var x = bounds.minX
            for (index, size) in row {
                subviews[index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
                x += size.width + across
            }
            y += (row.map(\.size.height).max() ?? 0) + down
        }
    }
}
