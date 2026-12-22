import SwiftUI

/// The parts that every settings page shares: a card's row, its heading and its background.

/// One row of a settings card: an optional lead, a title with a line under it, and what the
/// row ends with. At the largest text sizes the ending moves under the title.
struct SettingsRow<Lead: View, Ending: View>: View {
    let title: String
    var detail: String?
    var titleColor = PanelsTheme.text
    var detailLines: Int?
    @ViewBuilder let lead: Lead
    @ViewBuilder let ending: Ending
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: PanelsTheme.Space.md) {
            lead
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) { words; ending }
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                words.frame(maxWidth: .infinity, alignment: .leading)
                ending
            }
        }.padding(.vertical, PanelsTheme.Space.xs)
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).foregroundStyle(titleColor)
            if let detail { Text(detail).lineLimit(detailLines).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted) }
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

/// A row's icon. All icons take one width, so the titles of a card line up.
struct SettingsRowIcon: View {
    let symbol: String
    var color = PanelsTheme.faint
    @ScaledMetric(relativeTo: .body) private var width: CGFloat = 24
    var body: some View {
        Image(systemName: symbol).foregroundStyle(color).frame(width: width).accessibilityHidden(true)
    }
}

/// The system's own mark of a row that opens something, for a row that is a button.
struct SettingsChevron: View {
    var body: some View {
        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(PanelsTheme.faint).accessibilityHidden(true)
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
            HStack(spacing: PanelsTheme.Space.md) {
                lead.frame(width: leadWidth)
                VStack(alignment: .leading, spacing: 2) { words }.frame(maxWidth: .infinity, alignment: .leading)
                menu
            }
            VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) { below }
                .padding(.leading, leadWidth + PanelsTheme.Space.md)
        }.padding(.vertical, PanelsTheme.Space.xs)
    }
}

struct SettingsMoreMark: View {
    var body: some View {
        Image(systemName: "ellipsis").foregroundStyle(PanelsTheme.muted).frame(width: 44, height: 32).contentShape(Rectangle())
    }
}

/// A row that opens a page. A long press copies the row's words.
struct SettingsLink<Label: View>: View {
    let route: AppRoute
    let copies: String
    @ViewBuilder let label: Label
    var body: some View {
        NavigationLink(value: route) { label }.systemCopyText(copies)
    }
}

/// The model and the reasoning level that a launch uses. A part with no value shows nothing.
struct SettingsModelValue: View {
    let words: SettingsModelWords
    var backend: String?
    @Environment(AppStore.self) private var store
    var body: some View {
        HStack(spacing: PanelsTheme.Space.sm) {
            // The mark says the agent's name. With no model set, the words already say it.
            if let backend { ConversationBackendMark(backend: backend).accessibilityHidden(words.model == store.backendLabel(backend)) }
            (Text(words.model).foregroundStyle(PanelsTheme.muted)
                + Text(words.effort.map { " " + $0 } ?? "").foregroundStyle(PanelsTheme.faint))
                .font(.subheadline).multilineTextAlignment(.trailing)
        }
    }
}

struct SettingsHeading: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        MoreSelectableText(text, style: .footnote, weight: .medium, color: Color(uiColor: .secondaryLabel))
    }
}

/// A switch's grey description, or its failed save in the same space. The description stays
/// laid out underneath, so the row keeps its height and no row below it moves. A long reason
/// is cut to that space; VoiceOver and Copy carry it whole.
private struct SettingsSwitchDetail: View {
    let description: String
    let failure: String?
    let retryIdentifier: String
    let retry: () async -> Void

    /// The words for a lost connection already say what happened to the change.
    static func words(_ failure: String, mark: String) -> String {
        [ServerActionFailure.notDone, ServerActionFailure.notConfirmed].contains(failure) ? failure : "Not saved" + mark + failure
    }

    var body: some View {
        // Full width, so a short description still leaves the failure the whole line.
        Text(description).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .opacity(failure == nil ? 1 : 0)
            .accessibilityHidden(failure != nil)
            .overlay(alignment: .topLeading) {
                if let failure {
                    HStack(alignment: .firstTextBaseline, spacing: PanelsTheme.Space.sm) {
                        Text(Self.words(failure, mark: " · ")).foregroundStyle(PanelsTheme.error)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityLabel(Self.words(failure, mark: ". "))
                        // Borderless, so a tap on the rest of the row does not retry.
                        // The save clears the failure as it starts, so the description returns at once.
                        Button("Try again") { Task { await retry() } }
                            .buttonStyle(.borderless).foregroundStyle(PanelsTheme.Item.action).fixedSize()
                            .accessibilityIdentifier(retryIdentifier)
                    }.font(PanelsTheme.TypeScale.small)
                }
            }
    }
}

/// A switch that saves on the server. It shows the confirmed value until a save is accepted.
struct SettingsSwitchRow: View {
    let title: String
    let description: String
    var titleColor = PanelsTheme.text
    var tint = PanelsTheme.accent
    let isOn: Bool
    let failure: String?
    let isSaving: Bool
    let identifier: String
    let save: (Bool) -> Void
    let retry: () async -> Void

    var body: some View {
        Toggle(isOn: Binding(get: { isOn }, set: { save($0) })) {
            VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                Text(title).foregroundStyle(titleColor)
                SettingsSwitchDetail(description: description, failure: failure, retryIdentifier: identifier + ".retry", retry: retry)
            }
        }
        .tint(tint)
        .systemCopyText(title + "\n" + (failure.map { SettingsSwitchDetail.words($0, mark: ": ") } ?? description))
        .disabled(isSaving)
        .accessibilityIdentifier(identifier)
    }
}
