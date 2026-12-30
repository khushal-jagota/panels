"""Count inputs. This is not a trace of which branches executed."""
from pathlib import Path
import csv
manifest=Path('../build-cache/browser/selected.txt')
files=[Path(name) for name in manifest.read_text().splitlines()]
assert len(set(p.name for p in files)) == len(files)
def count(path):
    lines = path.read_text().splitlines()
    def included(raw):
        return bool(raw.strip('{} ')) and not raw.startswith(('//', 'import '))
    return len(lines), sum(included(line.strip()) for line in lines)
counts = []
with Path('../artifacts/sources.csv').open('w') as stream:
    writer = csv.writer(stream)
    writer.writerow(['Path','Source lines','Code lines using cloud trial filter'])
    for path in files:
        dest=Path('../build-cache/browser/consumer/Sources/Regular',path.name)
        assert dest.read_bytes()==path.read_bytes(),path
        counts.append(count(path))
        writer.writerow([path.resolve().relative_to(Path.cwd()),*counts[-1]])
print('Production',len(counts),*map(sum,zip(*counts)))
support=list(Path('study/browser/Sources').rglob('*.swift'))
print('Support',len(support),*map(sum,zip(*map(count,support))))
