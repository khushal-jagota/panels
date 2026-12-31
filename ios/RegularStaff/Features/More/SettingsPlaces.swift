import SwiftUI
import UIKit

/// Every row of the Settings list: the home and its updates, then the pages in three groups.
struct SettingsPlaces: View {
    @Environment(AppStore.self) private var store
    @State private var showingServer = false

    var body: some View {
        Section {
            serverRow
            updatesRow
        }.listRowBackground(RegularStaffTheme.raised)
        Section {
            place("Appearance", symbol: "circle.lefthalf.filled", route: .settingsPage(.appearance))
            place("Notifications", symbol: "bell", route: .settingsPage(.notifications))
        }.listRowBackground(RegularStaffTheme.raised)
        Section {
            place("Managers and staff", symbol: "person", route: .settingsPage(.staff))
            place("Task types", symbol: "square.3.layers.3d", route: .settingsPage(.workerTypes))
            place("Schedules", symbol: "clock", route: .settingsPage(.schedules))
            place("Archived", symbol: "archivebox", route: .settingsPage(.archived))
            if store.memory.isShown {
                place(MemoryWords.name, symbol: "chart.line.uptrend.xyaxis", route: .settingsPage(.memory))
            }
        }.listRowBackground(RegularStaffTheme.raised)
        Section {
            place("Connections", symbol: "powerplug", route: .settingsPage(.connections))
            place("Usage", symbol: "chart.bar", route: .usage)
            place("Devices", symbol: "iphone", route: .devices)
            place("Machines", symbol: "desktopcomputer", route: .settingsPage(.machines))
            place("Backends", symbol: "terminal", route: .settingsPage(.backends))
            place("Diagnostics", symbol: "waveform.path.ecg", route: .vps)
        }.listRowBackground(RegularStaffTheme.raised)
    }

    /// What this home runs and where it is. A tap opens the address form; a long press copies
    /// the whole address.
    private var serverRow: some View {
        let sha = store.updateStatus?.appSha ?? ""
        let state = switch store.viewState {
        case .opening: "Connecting"
        case .reopening: "Reconnecting"
        case .current: sha.isEmpty ? "Connected" : "Running \(sha.prefix(7))"
        }
        let host = store.baseURL.host ?? store.baseURL.absoluteString
        return Button { showingServer = true } label: {
            SettingsRow("Regular Staff server", symbol: "server.rack", detail: "\(state), \(host)") { SettingsChevron() }
                .contentShape(Rectangle())
        }
        .foregroundStyle(RegularStaffTheme.text)
        .systemCopyText(store.baseURL.absoluteString)
        .accessibilityIdentifier("settings.deployment")
        .sheet(isPresented: $showingServer) {
            ServerAddressSheet(initialAddress: store.baseURL.absoluteString, save: store.changeTypedHome)
        }
    }

    /// The one Settings row that tells of an offer or a failed update.
    private var updatesRow: some View {
        let status = store.updateStatus
        let detail = status?.settingsDetail ?? (status?.state == "up_to_date" ? "Up to date" : nil)
        return SettingsLink(route: .updates, copies: ["Updates", detail].compactMap { $0 }.joined(separator: ", ")) {
            SettingsRow("Updates", symbol: "arrow.clockwise") {
                if let detail {
                    Text(detail).font(RegularStaffTheme.TypeScale.small)
                        .foregroundStyle(status?.settingsNeedsAttention == true ? RegularStaffTheme.error : RegularStaffTheme.faint)
                }
            }
        }
        .accessibilityIdentifier("settings.updates")
    }

    private func place(_ title: String, symbol: String, route: AppRoute) -> some View {
        SettingsLink(route: route, copies: title) { SettingsRow(title, symbol: symbol) }
    }
}

/// Native selection for static List/Form text; explicit roles retain their current type scale.
struct MoreSelectableText: View {
    let text: String
    let weight: UIFont.Weight
    let color: Color
    let monospacedDigits: Bool
    let lineLimit: Int?
    let nativeFont: UIFont?
    @ScaledMetric private var pointSize: CGFloat

    init(_ text: String, style: UIFont.TextStyle = .body, weight: UIFont.Weight = .regular,
         color: Color = RegularStaffTheme.text, monospacedDigits: Bool = false, lineLimit: Int? = nil, nativeFont: UIFont? = nil) {
        self.text = text; self.weight = weight; self.color = color
        self.monospacedDigits = monospacedDigits; self.lineLimit = lineLimit; self.nativeFont = nativeFont
        let size: CGFloat
        let relativeTo: Font.TextStyle
        switch style {
        case .footnote: size = 13; relativeTo = .footnote
        case .caption2: size = 11; relativeTo = .caption2
        case .title3: size = 20; relativeTo = .title3
        case .largeTitle: size = 34; relativeTo = .largeTitle
        default: size = 17; relativeTo = .body
        }
        _pointSize = ScaledMetric(wrappedValue: size, relativeTo: relativeTo)
    }

    var body: some View {
        let font = nativeFont ?? (monospacedDigits
            ? UIFont.monospacedDigitSystemFont(ofSize: pointSize, weight: weight)
            : UIFont.systemFont(ofSize: pointSize, weight: weight))
        RegularStaffSelectableText(text, font: font, color: UIColor(color), lineLimit: lineLimit)
            .alignmentGuide(.firstTextBaseline) { _ in font.ascender }
    }
}

/// Keep the system's labeled-value row layout while making both leaves selectable.
struct MoreSelectableValue: View {
    let title: String
    let value: String
    var monospacedDigits = false

    init(_ title: String, value: String, monospacedDigits: Bool = false) {
        self.title = title; self.value = value; self.monospacedDigits = monospacedDigits
    }

    var body: some View {
        LabeledContent {
            MoreSelectableText(value, color: RegularStaffTheme.quietLabel, monospacedDigits: monospacedDigits)
        } label: {
            MoreSelectableText(title, monospacedDigits: monospacedDigits)
        }
    }
}

/// Keep the system empty-state composition and use its native unavailable-content typography.
/// UIKit exposes these defaults; SwiftUI does not expose its resolved empty-state text font.
struct MoreUnavailableText: View {
    let text: String
    var secondary = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let defaults = UIContentUnavailableConfiguration.empty()
        let properties = secondary ? defaults.secondaryTextProperties : defaults.textProperties
        MoreSelectableText(text, color: secondary ? Color(dark: Color(uiColor: properties.color), light: RegularStaffTheme.quietLabel) : Color(uiColor: properties.color), nativeFont: properties.font)
    }
}
