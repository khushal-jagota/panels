import SwiftUI

struct AppearanceSettingsView: View {
    @AppStorage(RegularStaffAppearance.key) private var appearance = RegularStaffAppearance.system
    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: RegularStaffTheme.Space.md) {
                    VStack(alignment: .leading, spacing: 2) {
                        MoreSelectableText("Theme")
                        MoreSelectableText("System follows this device’s setting. Each device keeps its own choice.", style: .footnote, color: RegularStaffTheme.muted)
                    }
                    Picker("Theme", selection: $appearance) {
                        ForEach(RegularStaffAppearance.allCases, id: \.self) { choice in
                            Text(choice.rawValue.capitalized).tag(choice)
                        }
                    }.accessibleSegmentedPicker().labelsHidden()
                }.padding(.vertical, RegularStaffTheme.Space.xs)
            }.listRowBackground(RegularStaffTheme.raised)
        }.regularStaffNavigationTitle("Appearance").regularStaffScreen()
    }
}
