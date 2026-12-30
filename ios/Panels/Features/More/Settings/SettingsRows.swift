import SwiftUI

struct SettingsRow<Lead: View, Ending: View>: View {
    let title: String
    var detail: String?
    var titleColor = RegularStaffTheme.text
    var detailLines: Int?
    @ViewBuilder let lead: Lead
    @ViewBuilder let ending: Ending
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: RegularStaffTheme.Space.md) {
            lead
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) { words; ending }
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                words.frame(maxWidth: .infinity, alignment: .leading)
                ending
            }
        }.padding(.vertical, RegularStaffTheme.Space.xs)
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).foregroundStyle(titleColor)
            if let detail { Text(detail).lineLimit(detailLines).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted) }
        }.multilineTextAlignment(.leading)
    }
}

extension SettingsRow where Lead == SettingsRowIcon {
    init(_ title: String, symbol: String, detail: String? = nil, @ViewBuilder ending: () -> Ending) {
        self.init(title: title, detail: detail, lead: { SettingsRowIcon(symbol: symbol) }, ending: ending)
    }
}
extension SettingsRow where Lead == SettingsRowIcon, Ending == EmptyView {
    init(_ title: String, symbol: String, detail: String? = nil) {
        self.init(title, symbol: symbol, detail: detail) { EmptyView() }
    }
}
extension SettingsRow where Lead == EmptyView {
    init(_ title: String, detail: String? = nil, detailLines: Int? = nil, @ViewBuilder ending: () -> Ending) {
        self.init(title: title, detail: detail, detailLines: detailLines, lead: { EmptyView() }, ending: ending)
    }
}

struct SettingsRowIcon: View {
    let symbol: String
    var color = RegularStaffTheme.faint
    @ScaledMetric(relativeTo: .body) private var width: CGFloat = 24
    var body: some View {
        Image(systemName: symbol).foregroundStyle(color).frame(width: width).accessibilityHidden(true)
    }
}

struct SettingsChevron: View {
    var body: some View {
        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(RegularStaffTheme.faint).accessibilityHidden(true)
    }
}

struct SettingsActionRow<Lead: View, Words: View, Menu: View, Below: View>: View {
    @ViewBuilder let lead: Lead
    @ViewBuilder let words: Words
    @ViewBuilder let menu: Menu
    @ViewBuilder let below: Below
    @ScaledMetric(relativeTo: .body) private var leadWidth: CGFloat = 24

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: RegularStaffTheme.Space.md) {
                lead.frame(width: leadWidth)
                VStack(alignment: .leading, spacing: 2) { words }.frame(maxWidth: .infinity, alignment: .leading)
                menu
            }
            VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) { below }
                .padding(.leading, leadWidth + RegularStaffTheme.Space.md)
        }.padding(.vertical, RegularStaffTheme.Space.xs)
    }
}

struct SettingsMoreMark: View {
    var body: some View {
        Image(systemName: "ellipsis").foregroundStyle(RegularStaffTheme.muted).frame(width: 44, height: 32).contentShape(Rectangle())
    }
}

struct SettingsLink<Label: View>: View {
    let route: AppRoute
    let copies: String
    @ViewBuilder let label: Label
    var body: some View {
        NavigationLink(value: route) { label }.systemCopyText(copies)
    }
}

struct SettingsModelValue: View {
    let words: SettingsModelWords
    var backend: String?
    @Environment(AppStore.self) private var store
    var body: some View {
        HStack(spacing: RegularStaffTheme.Space.sm) {
            if let backend { ConversationBackendMark(backend: backend).accessibilityHidden(words.model == store.backendLabel(backend)) }
            (Text(words.model).foregroundStyle(RegularStaffTheme.muted)
                + Text([words.effort, words.account].compactMap { $0 }.map { " " + $0 }.joined()).foregroundStyle(RegularStaffTheme.faint))
                .font(.subheadline).multilineTextAlignment(.trailing)
        }
    }
}

struct SettingsHeading: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        MoreSelectableText(text, style: .footnote, weight: .medium, color: RegularStaffTheme.quietLabel)
    }
}

/// The description stays laid out underneath the failure, so the row keeps its height and no row
/// below it moves. At accessibility text sizes the row grows instead, so the failure is never cut.
private struct SettingsSwitchDetail: View {
    let description: AttributedString
    let failure: String?
    let retryIdentifier: String
    let retry: () async -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if typeSize.isAccessibilitySize {
            ZStack(alignment: .topLeading) {
                words
                if let failure {
                    VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) { message(failure); retryButton }
                        .font(RegularStaffTheme.TypeScale.small)
                }
            }
        } else {
            words.overlay(alignment: .topLeading) {
                if let failure {
                    HStack(alignment: .firstTextBaseline, spacing: RegularStaffTheme.Space.sm) { message(failure); retryButton }
                        .font(RegularStaffTheme.TypeScale.small)
                }
            }
        }
    }

    // Full width, so a short description still leaves the failure the whole line.
    private var words: some View {
        Text(description).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .opacity(failure == nil ? 1 : 0)
            .accessibilityHidden(failure != nil)
    }

    private func message(_ failure: String) -> some View {
        Text(ServerActionFailure.unsaved(failure)).foregroundStyle(RegularStaffTheme.error)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityLabel(ServerActionFailure.unsaved(failure, mark: ". "))
    }

    // Borderless, so a tap on the rest of the row does not retry.
    private var retryButton: some View {
        Button("Try again") { Task { await retry() } }
            .buttonStyle(.borderless).foregroundStyle(RegularStaffTheme.Item.action).fixedSize()
            .accessibilityIdentifier(retryIdentifier)
    }
}

/// A row's name, with quiet words after it. One text, so the words wrap with the name at large text sizes.
struct SettingsRowTitle: View {
    let title: String
    var tag: String?
    var color = RegularStaffTheme.text

    var body: some View {
        let name = Text(title).foregroundStyle(color)
        if let tag { Text("\(name)  \(Text(tag).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted))") }
        else { name }
    }
}

struct SettingsSwitchRow: View {
    let title: String
    /// What kind of thing the row is, in quiet words after the title.
    var tag: String?
    let description: String
    var styledDescription: AttributedString?
    /// What is wrong now, under the description.
    var problem: String?
    var titleColor = RegularStaffTheme.text
    var tint = RegularStaffTheme.accent
    let isOn: Bool
    let failure: String?
    let isSaving: Bool
    let identifier: String
    let save: (Bool) -> Void
    let retry: () async -> Void

    var body: some View {
        Toggle(isOn: Binding(get: { isOn }, set: { save($0) })) {
            VStack(alignment: .leading, spacing: RegularStaffTheme.Space.xs) {
                SettingsRowTitle(title: title, tag: tag, color: titleColor)
                SettingsSwitchDetail(description: styledDescription ?? AttributedString(description), failure: failure, retryIdentifier: identifier + ".retry", retry: retry)
                if let problem { Text(problem).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.error) }
            }
        }
        .tint(tint)
        .systemCopyText([title, failure.map { ServerActionFailure.unsaved($0, mark: ": ") } ?? description, problem].compactMap { $0 }.joined(separator: "\n"))
        .disabled(isSaving)
        .accessibilityIdentifier(identifier)
    }
}
