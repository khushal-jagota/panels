"""Build the reading index and bundle from the same source as the installed skills."""
import gzip
import json
from pathlib import Path
import re
import sys
import tarfile

memory = Path(__file__).resolve().parents[1] / 'server/memory'
commit = json.loads((memory / 'release.json').read_text())['gbrain']['commit']
docs = memory / 'agents/docs'
prefix = f'gbrain-{commit}/'
paths = set(Path(__file__).with_name('gbrain-reading.txt').read_text().splitlines())
notice = ('Regular Staff sets up, updates and repairs the memory of this home itself. '
          'The guides on setup and maintenance are for reading.')
schema = 'docs/GBRAIN_RECOMMENDED_SCHEMA.md'
# The resolver and the search convention use the public names of these two files.
evaluation = {'docs/eval/METRIC_GLOSSARY.md', 'docs/eval/SEARCH_MODE_METHODOLOGY.md'}
documents = {}
skills = 0
with tarfile.open(sys.argv[1], 'r|gz') as archive:
    for member in archive:
        if not member.isfile() or not member.name.startswith(prefix):
            continue
        path = member.name[len(prefix):]
        if path.startswith('skills/') and path.endswith('.md'):
            if path.startswith('skills/migrations/'):
                continue
            skills += path.endswith('/SKILL.md')
            text = archive.extractfile(member).read().decode()
            paths.update(re.findall(r'docs/[\w./-]+?\.md\b', text))
        elif path.startswith('docs/') and path.endswith('.md') or path.removeprefix('internal/') in evaluation:
            documents[path] = archive.extractfile(member).read().decode()
if not skills:
    raise ValueError('No installed skills in the pinned source archive')
for path in evaluation & paths:
    if path not in documents:
        documents[path] = documents['internal/' + path]
paths.discard(schema)  # The schema ships separately.
guides = {path: documents[path] for path in sorted(paths)}
data = json.dumps(guides, ensure_ascii=False, separators=(',', ':')).encode()
with (docs / 'guides.json.gz').open('wb') as output:
    with gzip.GzipFile(filename='', fileobj=output, mode='wb', mtime=0) as bundle:
        bundle.write(data)
(docs / 'guides.txt').write_text(notice + '\n\n' + '\n'.join(guides) + '\n')
print(f'{skills} skills, {len(guides)} guides')
