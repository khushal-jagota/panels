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
