"""Extract views from this checkout for a small, offline SwiftUI target."""
import pathlib
import sys

panels = pathlib.Path('ios/Panels')
more = panels / 'Features/More'
settings = more / 'Settings'
out = pathlib.Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
for path in pathlib.Path('study/phone').glob('*.swift'):
    (out / path.name).write_text(path.read_text())


def part(path, first, last):
    return ''.join(path.read_text().splitlines(True)[first-1:last])


def save(name, code):
    (out / name).write_text('import SwiftUI\nimport Foundation\n\n' + code)


view = settings / 'SettingsView.swift'
rows = settings / 'SettingsRows.swift'
places = part(more / 'SettingsPlaces.swift', 4, 77)
places = places.replace('@Environment(AppStore.self) private var store', '@ObservedObject var store: AppStore')
sheet = part(view, 18, 63).replace('.modifier(ServerConnectionBannerInset())', '')
sheet = sheet.replace('Haptics.play(.error); ', '').replace('Haptics.play(error == nil ? .success : .error)', '')
save('Settings.swift', part(view, 3, 8).replace('SettingsPlaces()', 'SettingsPlaces(store: store)').replace('    var body:', '    @ObservedObject var store: AppStore\n    var body:') + places + sheet)
save('Rows.swift', part(rows, 3, 62) + part(rows, 90, 97))
save('Appearance.swift', (settings / 'AppearanceSettingsView.swift').read_text().replace('import SwiftUI', ''))

# Use the loaded list, with fixtures instead of resource demand and model editing.
types = settings / 'WorkerTypesView.swift'
models = settings / 'SettingsModels.swift'
listing = (part(types, 3, 3) + part(types, 5, 5) +
           '    let workers = SettingsWorker.samples\n' +
           part(types, 10, 11) + part(types, 13, 13) +
           '                    .map { (worker: $0, label: $0.label, words: $0.words) }\n' +
           part(types, 15, 23) + part(types, 25, 30) + part(types, 34, 36) +
           part(types, 39, 39) + part(types, 42, 42) +
           '        let count = worker.stages.count\n' + part(types, 45, 46) + '}\n')
listing = listing.replace('.settingsPage(.workerType(row.worker.workerType))', '.workerType(row.worker.workerType)')
save('List.swift', listing + part(rows, 99, 100) + part(rows, 103, 104) + part(rows, 106, 111)
     + part(models, 25, 29) + part(models, 39, 46))

# Use the current, loaded message path. Keep the card, message loop, and dock controls.
review = panels / 'Features/Review'
card = review / 'ReviewMessageCard.swift'
style = review / 'ReviewStyle.swift'
frame = part(review / 'ReviewView.swift', 469, 481).replace('.modifier(DecisionForegroundFade())', '')
button = part(style, 3, 28).replace('.regularStaffScaledFont(size: 14.5, weight: .semibold)', '.font(.system(size: 14.5, weight: .semibold))')
body = (part(card, 5, 5) + '    @ObservedObject var decision: ReviewMessageDecision\n' +
        part(card, 21, 23) + part(card, 31, 31) +
        '                        ReviewMessageContent(message: message)\n' +
        part(card, 35, 36) + part(card, 45, 46) +
        '            ReviewMessageDock(decision: decision)\n' +
        part(card, 48, 48) + '    }\n}\n')
buttons = part(card, 146, 150).replace('actions.markReadWithFeedback(decision, onResolve: onResolve)', 'decision.finish("Marked read")')
buttons = buttons.replace('!markReadAllowed || decision.holdsDraft || decision.markReadThrough == 0 || decision.busy || actions.capturing || actions.finished', 'decision.holdsDraft')
skip = (part(card, 181, 181) + part(card, 183, 184).replace('Haptics.play(.tap); onSkip()', 'decision.finish("Skipped")') + part(card, 187, 188))
save('Review.swift', frame + button + part(style, 89, 96) + body + """
struct ReviewMessageDock: View {
    @ObservedObject var decision: ReviewMessageDecision
    var body: some View {
        VStack(spacing: 10) {
            HStack {
                TextField("Reply…", text: $decision.draft).textFieldStyle(.roundedBorder)
                Button("Send") { decision.finish("Sent " + decision.draft) }
                    .disabled(!decision.holdsDraft)
            }
            ReviewButtonRow {
""" + buttons + '        }\n    }\n' + skip)
