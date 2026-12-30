"""Possible reach of shared view files after the first four openings."""
from pathlib import Path
import collections,csv,re
files = {p:p.read_text() for p in Path("ios/Panels").rglob("*.swift")}
nav=files[Path("ios/Panels/App/Navigation.swift")].split("switch route {")[-1]
routes=re.findall(r'case \.(\w+)[^:\n]*:\s*([A-Z]\w+)\(',nav)
routes=[(name,view) for name,view in routes if name not in ("appearance","workerTypes","workerType","settings")]
assert len(routes)==24,routes
defined=collections.defaultdict(set)
for p,source in files.items():
    for name in re.findall(r'\b(?:struct|class|enum|typealias)\s+([A-Z]\w+)(?:<[^\n{]+>)?\s*:\s*(?:[\w.]+,\s*)?(?:View|ViewModifier|UIViewRepresentable|UIViewControllerRepresentable|ButtonStyle|Layout)\b',source):
        defined[name].add(p)
edges={p:{f for t in re.findall(r'\b[A-Z]\w+\b',re.sub(r'//[^\n]*','',source)) for f in defined[t]} for p,source in files.items()}
hits=collections.defaultdict(set)
direct=collections.defaultdict(set)
for name,root in routes:
    todo=list(defined[root])
    assert todo,root
    for p in todo:
        for f in edges[p]:direct[f].add(name)
    while todo:
        p=todo.pop()
        if name in hits[p]:continue
        hits[p].add(name)
        todo.extend(edges[p])
ready={p.split('/')[-1] for p in Path('study/files').read_text().splitlines()}
with Path('../artifacts/reach.csv').open('w') as f:
    w=csv.writer(f)
    w.writerow(['File','Route roots referencing this file','Possible reach','Routes','In build'])
    for p,names in sorted(hits.items(),key=lambda x:(-len(x[1]),-len(direct[x[0]]),str(x[0]))):
        w.writerow([p,len(direct[p]),len(names),', '.join(sorted(names)),p.name in ready])
        if len(names)>=4 and p.name not in ready: print(p.stem,len(direct[p]),len(names))
