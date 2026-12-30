"""Measure exact path coverage from a checked branch build and rank exclusions."""
import csv
import json
from pathlib import Path
import sys


def measure(history, result, output):
    report = json.loads(result.read_text())
    selected = set(report['selected'])
    assert len(selected) == report['compiled']
    blocked, totals = {}, [0, 0, 0]
    with history.open() as src, output.open('w') as dst:
        write = csv.writer(dst).writerow
        write(['PR', 'Title', 'Covered', 'Missing', 'Reason'])
        for number, group, title, _, changes in csv.reader(src):
            if group != 'Appearance':
                continue
            paths = set(changes.split(' | '))
            if all(p.startswith(('ios/Panels/Assets.xcassets/AppIcon.appiconset/',
                                 'ios/Panels/Assets.xcassets/update-app-icon.imageset/')) for p in paths):
                print('Only icons', number)
                continue
            missing = sorted(paths - selected)
            totals[0 if not missing else 1 if paths & selected else 2] += 1
            reasons = []
            for path in missing:
                reason = report['reasons'].get(path, 'Path absent at this revision')
                reasons.append(reason)
                impact = blocked.setdefault(path, [[], [], reason])
                impact[1].append(number)
                if len(missing) == 1:
                    impact[0].append(number)
            write([number, title, ' | '.join(sorted(paths & selected)),
                   ' | '.join(missing), ' | '.join(reasons)])
    with output.with_suffix('.rank.csv').open('w') as dst:
        write = csv.writer(dst).writerow
        write(['Missing path', 'Only gap', 'All affected', 'Freed changes', 'All changes', 'Reason'])
        for path, (solo, all_ids, reason) in sorted(blocked.items(), key=lambda p:
                (-len(p[1][0]), -len(p[1][1]), p[0])):
            write([path, len(solo), len(all_ids), ' '.join(solo), ' '.join(all_ids), reason])
    print(report['revision'], len(selected), 'files. All, some, none', totals)


if __name__ == '__main__':
    measure(*map(Path, sys.argv[1:]))
