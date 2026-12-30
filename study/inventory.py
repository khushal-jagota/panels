"""Cross-reference Swift diagnostics with the app navigation roots. Run at checkout root."""
from pathlib import Path
import collections, csv, re, sys, html

out = Path(sys.argv[1])
probe = Path(sys.argv[2])
files = {p: p.read_text() for base in ['Panels','MessageSending','LiveActivity']
         for p in Path('ios',base).rglob('*.swift')}
navigation = files[Path('ios/Panels/App/Navigation.swift')].split('case .chief: ChiefView')[-1]
routes = [('chief','ChiefView')] + re.findall(r'case \.(\w+)[^:\n]*:\s*([A-Z]\w+)\(', navigation)
view = re.compile(r'\b(?:struct|class|enum|typealias)\s+([A-Z]\w+)(?:<[^\n{]+>)?\s*:\s*(?:[\w.]+,\s*)?(?:View|ViewModifier|UIViewRepresentable|UIViewControllerRepresentable|ButtonStyle|Layout)\b')
defined = collections.defaultdict(set)
for p, code in files.items():
    for name in view.findall(code):
        defined[name].add(p)
tokens = {p:set(re.findall(r'\b[A-Z]\w+\b', text)) for p,text in files.items()}
edges = {p:{f for t in names if t in defined for f in defined[t]} for p,names in tokens.items()}
reach = collections.defaultdict(set)
for route, root in routes:
    todo = list(defined[root])
    if not todo:
        print('Missing root',route,root)
    while todo:
        p = todo.pop()
        if route in reach[p]: continue
        reach[p].add(route)
        todo.extend(edges[p])
print(len(files),'files',len(routes),'destinations',len(set(r for routeset in reach.values() for r in routeset)),'mapped')
rows = collections.defaultdict(set)
catalog = Path('.study-tools/swiftuiweb/Sources/SwiftUIWebBrowser/LucideIcons.swift').read_text()
icons = {i for case in re.findall(r'case (.*?): return "',catalog) for i in re.findall(r'"([^"]+)"',case)}
for p,code in files.items():
    for m in re.findall(r'^\s*(?:@\w+ )?import (\S+)',code,re.M):
        rows['Import',m.split('.')[0]].add(p)
    for symbol in re.findall(r'(?:systemName|systemImage|symbol):\s*"([a-zA-Z0-9.]+)"',code):
        if symbol not in icons: rows['No direct icon mapping',symbol].add(p)
    for name in ['RegularStaffSelectableText','ConversationComposer','PicturedMessage','ReviewMessageCard','MoreSelectableText']:
        if name in tokens[p]: rows['Shared component',name].add(p)
for line in (probe/'deeper.log').read_text(errors='replace').splitlines() if (probe/'deeper.log').exists() else []:
    m=re.match(r'(ios/.*?\.swift):\d+:\d+: error: (.+)',line)
    if not m: continue
    path, issue = m.groups()
    missing=re.search(r"(?:cannot find (?:type )?|no such module |cannot find operator )'([^']+)'",issue)
    member=re.search(r"has no (?:dynamic )?member '([^']+)'",issue)
    if missing: rows['Unresolved name',missing[1]].add(Path(path))
    elif member: rows['Unresolved member',member[1]].add(Path(path))
    else: rows['Other diagnostic',issue].add(Path(path))
items=[]
for (kind,name),sources in rows.items():
    users=sorted({r for p in sources for r in reach[p]})
    items.append((kind,name,len(sources),len(users),', '.join(users),', '.join(str(f) for f in sorted(sources))))
items.sort(key=lambda i:(i[0],-i[3],-i[2],i[1]))
with (out/'inventory.csv').open('w') as stream:
    writer=csv.writer(stream)
    writer.writerow(['Kind','Name','Files','Routes','Route names','Source files','Preview'])
    for item in items:
        inactive = item[0]=='Import' and item[1] in 'ActivityKit AuthenticationServices AVFoundation AVKit CoreImage CryptoKit Intents Network Security UserNotifications VisionKit os'.split()
        writer.writerow((*item,'does nothing here' if inactive else ''))
print([(r[1],r[2],r[3]) for r in items if r[0] in ('Import','Shared component')])
print(collections.Counter(i[0] for i in items))
print([(r[1],r[2],r[3]) for r in items if r[0].startswith('Unresolved')][:16])
# Count literal names and calls on statically named or explicitly typed receivers.
# Inferred receivers, inherited members and dynamic dispatch need compiler resolution.
usage=collections.defaultdict(collections.Counter)
ui={p:s for p,s in files.items() if re.search(r'^\s*import UIKit\b',s,re.M)}
for p,s in ui.items():
    s=re.sub(r'//[^\n]*|/\*.*?\*/|"(?:[^"\\]|\\.)*"','',s,flags=re.S)
    receivers=dict(re.findall(r'\b(\w+)\s*(?::\s*|=\s*)(UI[A-Z]\w*)\b',s))
    for name in re.findall(r'\bUI[A-Z]\w*\b',s):
        if name!='UIKit': usage['Name',name][p]+=1
    for name in re.findall(r'\b(UI[A-Z]\w*)\s*\(',s):
        usage['Constructor',name][p]+=1
    for target,chain in re.findall(r'\b(\w+)((?:\??\.\w+)+)\s*\(',s):
        if target.startswith('UI'): usage['Static call',target+chain][p]+=1
        elif target in receivers: usage['Typed receiver candidate',receivers[target]+chain][p]+=1
with (out/'uikit.csv').open('w') as stream:
    writer=csv.writer(stream)
    writer.writerow(['Kind','Name','Files','Uses','Locations'])
    for (kind,name), counts in sorted(usage.items(),key=lambda i:(i[0][0],-len(i[1]),i[0][1])):
        writer.writerow([kind,name,len(counts),sum(counts.values()),', '.join(map(str,sorted(counts)))])
print(len(ui),collections.Counter(k for k,n in usage))
