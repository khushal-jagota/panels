import SwiftUI

struct AppearanceSettingsView: View {
    @AppStorage(PanelsAppearance.key) private var appearance = PanelsAppearance.system
    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.md) {
                    VStack(alignment: .leading, spacing: 2) {
                        MoreSelectableText("Theme")
                        MoreSelectableText("System follows this device’s setting. Each device keeps its own choice.", style: .footnote, color: PanelsTheme.muted)
                    }
                    Picker("Theme", selection: $appearance) {
                        ForEach(PanelsAppearance.allCases, id: \.self) { choice in
                            Text(choice.rawValue.capitalized).tag(choice)
                        }
                    }.accessibleSegmentedPicker().labelsHidden()
                }.padding(.vertical, PanelsTheme.Space.xs)
            }.listRowBackground(PanelsTheme.raised)
        }.panelsNavigationTitle("Appearance").panelsScreen()
    }
}
