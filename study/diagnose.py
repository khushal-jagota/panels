"""Count actual emitted diagnostics. One row per missing name or diagnostic class."""
from pathlib import Path
from collections import Counter,defaultdict
import re,csv,sys
report=Path(sys.argv[1]).read_text(errors="replace")
rows=defaultdict(Counter)
files={p.name for p in Path("ios/Panels/Features/More").rglob("*.swift")}
for src,err in re.findall(r'/([^/\n]+\.swift):\d+:\d+: error: (.+)',report):
    if src not in files:continue
    match=re.search(r"(?:cannot find (?:type )?|no such module |cannot find operator )'([^']+)'",err)
    member=re.search(r"(?:value of type |type )'([^']+)' has no (?:dynamic )?member '([^']+)'",err)
    if match:key="Missing "+match[1]
    elif member:key="Missing "+member[1]+"."+member[2]
    else:key="Other "+re.sub(r"'[^']*'","…",err)[:85]
    rows[key][src]+=1
counts=Counter()
with open('../artifacts/folder.csv','w') as stream:
    writer=csv.writer(stream)
    writer.writerow(['Diagnostic','Occurrences','Files','Names'])
    for k,v in sorted(rows.items(),key=lambda x:-x[1].total()):
        writer.writerow([k,v.total(),len(v),', '.join(sorted(v))])
        counts.update(v)
print(len(files),'inputs',counts.total(),'errors in',len(counts),'files;',sum(v.total() for k,v in rows.items() if k.startswith('Missing')),'unresolved')
print(sorted([(v.total(),k) for k,v in rows.items() if k.startswith('Missing')],reverse=True)[:14])
print(sorted((counts[f],f) for f in files if f.endswith(('View.swift','Page.swift','Card.swift'))))
