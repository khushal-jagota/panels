import SwiftUI

/// Settings › Machines: each machine that joined this home, and whether it answers.
struct MachinesView: View {
    @Environment(AppStore.self) private var store
    var body: some View {
        List {
            if store.joinedMachines.isEmpty {
                MoreSelectableText("No other machine joined this home.", color: PanelsTheme.muted).listRowBackground(Color.clear)
            } else {
                Section {
                    ForEach(store.joinedMachines, id: \.machineId) { machine in
                        let health = store.executorHealth(machine.machineId)
                        VStack(alignment: .leading, spacing: 2) {
                            MoreSelectableValue(machine.name, value: health?.activityKnown == true ? "Connected" : "Activity unknown")
                            MoreSelectableText(health?.contactSentence ?? "Last contact: unknown.", style: .footnote, color: PanelsTheme.muted)
                        }.padding(.vertical, PanelsTheme.Space.xs)
                    }
                }.listRowBackground(PanelsTheme.raised)
            }
        }.panelsNavigationTitle("Machines").panelsScreen()
    }
}
