import SwiftUI
import UIKit

struct TicketRecapText: View {
    let text: String
    @ScaledMetric private var size = RegularStaffTheme.Web.bodySize
    var body: some View {
        TicketReadOnlyText(text: text, collapsedLines: AgentRecap.collapsedLines, font: .systemFont(ofSize: size),
            color: UIColor(RegularStaffTheme.Web.text), lineSpacing: 5)
            .accessibilityIdentifier("ticket-recap")
    }
}

private struct TicketReadOnlyText: View {
    let text: String
    let collapsedLines: Int
    let font: UIFont
    let color: UIColor
    let lineSpacing: CGFloat
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expanded = false
    @State private var fullHeight: CGFloat = 0
    @State private var collapsedHeight: CGFloat = 0
    private var rendered: AttributedString {
        InlineMarkdown.render(text, baseURL: store.baseURL)
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            RegularStaffSelectableText(rendered, font: font, color: color,
                lineSpacing: lineSpacing, lineLimit: expanded ? nil : collapsedLines)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background {
                    Text(rendered).font(Font(font)).lineSpacing(lineSpacing)
                        .lineLimit(collapsedLines).fixedSize(horizontal: false, vertical: true)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { collapsedHeight = $0 }
                        .hidden().accessibilityHidden(true)
                }
                .background {
                    Text(rendered).font(Font(font)).lineSpacing(lineSpacing)
                        .fixedSize(horizontal: false, vertical: true)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { fullHeight = $0 }
                        .hidden().accessibilityHidden(true)
                }
            if fullHeight > collapsedHeight + 1 || expanded {
                Button(expanded ? "Show less" : "Show more") {
                    withAnimation(reduceMotion ? nil : RegularStaffTiming.move.animation) { expanded.toggle() }
                }.buttonStyle(.plain).regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize)
                    .foregroundStyle(RegularStaffTheme.Web.secondary)
            }
        }.onChange(of: text) { _, _ in expanded = false }
    }
}
