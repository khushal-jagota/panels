"""Bundle the indexed reading guides from the pinned GBrain source archive."""
import gzip
import json
from pathlib import Path
import sys
import tarfile

memory = Path(__file__).resolve().parents[1] / 'server/memory'
commit = json.loads((memory / 'release.json').read_text())['gbrain']['commit']
docs = memory / 'agents/docs'
paths = (docs / 'guides.txt').read_text().splitlines()
with tarfile.open(sys.argv[1]) as archive:
    guides = {path: archive.extractfile(f'gbrain-{commit}/{path}').read().decode()
              for path in paths}
data = json.dumps(guides, ensure_ascii=False, separators=(',', ':')).encode()
with (docs / 'guides.json.gz').open('wb') as output:
    with gzip.GzipFile(filename='', fileobj=output, mode='wb', mtime=0) as bundle:
        bundle.write(data)
