import SwiftUI

struct ReviewSummaryView: View {
    let summary: ReviewSummary
    let workingCount: Int
    let isActive: Bool
    var unavailable = false
    let onPass: (ReviewPass) -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.screenTextEntry) private var textEntry

    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text(unavailable ? "Unavailable." : summary.headline).textSelection(.enabled).panelsScaledFont(size: 31, relativeTo: .largeTitle, weight: .bold)
                        .foregroundStyle(PanelsTheme.Web.strong)
                        .accessibilityIdentifier("review.summary.headline")
                    Text(unavailable ? "Review can’t load right now." : summary.detail).textSelection(.enabled).panelsScaledFont(size: 31, relativeTo: .largeTitle, weight: .semibold)
                        .foregroundStyle(PanelsTheme.Web.heroMuted).padding(.top, 2)
                        .accessibilityIdentifier("review.summary.detail")
                    if !unavailable && !summary.passes.isEmpty {
                        HStack(spacing: 12) {
                            ForEach(summary.passes, id: \.self) { pass in
                                Button(pass == .new ? ReviewSummary.newPassTitle : ReviewSummary.skippedPassTitle) { textEntry?.endEditing(); onPass(pass) }
                                    .buttonStyle(ReviewQuietButtonStyle())
                                    .accessibilityIdentifier(Self.identifier(pass, in: summary))
                            }
                        }
                        .padding(.top, 24)
                    }
                }
                .tracking(-0.9).monospacedDigit()
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20)
                .padding(.top, max(PanelsTheme.Space.xl, geometry.size.height * 0.3))
                .frame(minHeight: geometry.size.height, alignment: .top)
                .accessibilityElement(children: .contain)
            }
            .modifier(DecisionForegroundFade())
            .modifier(DecisionScrollViewport())
            .scrollDismissesKeyboard(.interactively)
            .gesture(TapGesture().onEnded { textEntry?.endEditing() })
            .overlay(alignment: .bottomLeading) {
                if workingCount > 0 {
                    Text("\(workingCount) staff working").textSelection(.enabled)
                        .panelsScaledFont(size: 13.5).monospacedDigit().foregroundStyle(PanelsTheme.Web.tertiary)
                        .padding(.leading, 20).padding(.bottom, 12)
                        .accessibilityIdentifier("review.summary.working")
                }
            }
            .panelsRefreshable { await store.pull() }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            ReviewDock { ReviewChiefMessage(isActive: isActive) }
        }
    }
}

extension ReviewSummaryView {
    static func identifier(_ pass: ReviewPass, in summary: ReviewSummary) -> String {
        pass == summary.passes.first ? "review.return" : "review.returnSkipped"
    }
}

struct ReviewQuietButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .panelsScaledFont(size: 15.5, weight: .semibold)
            .tracking(-0.2)
            .foregroundStyle(PanelsTheme.strong)
            .padding(.horizontal, 22)
            .frame(minHeight: ReviewStyle.actionHeight)
            .background(configuration.isPressed ? PanelsTheme.Web.inputHover : PanelsTheme.Web.hover, in: RoundedRectangle(cornerRadius: PanelsTheme.Radius.lg))
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
    }
}
