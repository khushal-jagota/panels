"""Audit the Swift target produced by prepare.py. Run at the checkout root."""
from collections import Counter
import csv
from pathlib import Path
import sys

target = Path(sys.argv[1])
panels = Path('ios/Panels/Features')
settings = panels / 'More/Settings'
review = panels / 'Review'
origin = {}


def link(name, path, *spans):
    source = path.read_text().splitlines()
    for dest, first, last in spans:
        for i in range(first, last + 1):
            key = name, dest + i - first
            assert key not in origin
            origin[key] = (str(path), i, source[i-1])


# Each span gives the first generated line and the original start and end.
link('Settings', settings / 'SettingsView.swift', (4, 3, 3), (6, 4, 8), (85, 18, 63))
link('Settings', panels / 'More/SettingsPlaces.swift', (11, 4, 77))
link('Rows', settings / 'SettingsRows.swift', (4, 3, 62), (64, 90, 97))
link('Appearance', settings / 'AppearanceSettingsView.swift', (6, 3, 22))
link('List', settings / 'WorkerTypesView.swift',
     (4, 3, 3), (5, 5, 5), (7, 10, 11), (9, 13, 23), (20, 25, 30),
     (26, 34, 36), (29, 39, 39), (30, 42, 42), (31, 44, 46), (34, 53, 53))
link('List', settings / 'SettingsRows.swift', (35, 99, 100), (37, 103, 104), (39, 106, 111))
link('List', settings / 'SettingsModels.swift', (45, 25, 29), (50, 39, 46))
link('Review', review / 'ReviewView.swift', (4, 469, 481))
link('Review', review / 'ReviewStyle.swift', (17, 3, 28), (43, 89, 96))
link('Review', review / 'ReviewMessageCard.swift',
     (51, 5, 5), (52, 9, 9), (53, 21, 23), (56, 31, 31), (57, 34, 36),
     (60, 45, 48), (64, 65, 66), (67, 109, 109), (68, 112, 112),
     (69, 122, 123), (76, 145, 150), (82, 154, 154), (83, 166, 166),
     (84, 181, 181), (85, 183, 184), (87, 187, 188))


def screen(name, line):
    if name == 'Rows':
        if line <= 32 or line >= 64:
            return 'Both lists'
        return 'Task types' if 44 <= line <= 48 else 'Settings'
    if name == 'Preview':
        if 61 <= line <= 95 or line == 125:
            return 'Settings'
        if 109 <= line <= 119 or line == 124:
            return 'Both lists'
        return 'Shared'
    if name == 'Fixtures':
        return 'Task types' if line <= 30 else 'Review'
    return {'Appearance': 'Settings', 'Settings': 'Settings', 'List': 'Task types', 'Review': 'Review'}[name]


totals = Counter()
output = csv.writer(sys.stdout)
output.writerow(['Screen', 'Generated', 'Line', 'Kind', 'Original', 'Source line'])
for path in sorted(target.glob('*.swift')):
    for line, text in enumerate(path.read_text().splitlines(), 1):
        name = path.stem
        file, number, original = origin.pop((name, line), ('', '', None))
        raw = text.strip()
        if not raw.strip('{} ') or raw.startswith(('//', 'import ')):
            kind = 'Excluded'
        elif original is None:
            kind = 'Stand-in'
        elif text == original:
            kind = 'Unchanged'
        else:
            kind = 'Changed'
        group = screen(name, line)
        totals[group, kind] += 1
        output.writerow([group, path.name, line, kind, file, number])
assert not origin
assert sum(totals.values()) == 600
for group in sorted({k[0] for k in totals}):
    print(group, [totals[group, k] for k in ['Unchanged', 'Changed', 'Stand-in', 'Excluded']], file=sys.stderr)
