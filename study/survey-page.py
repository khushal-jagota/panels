"""Count each merge once per observed cause, regardless of repeated diagnostics."""
import collections,csv,html,json,sys
from pathlib import Path
out=Path(sys.argv[1])
plan=json.loads((out/'plan.json').read_text())
records=[json.loads((out/(str(p['number'])+'.json')).read_text()) for p in plan['records']]
assert [r['revision'] for r in records]==[r['revision'] for r in plan['records']]
issues=collections.defaultdict(set)
excluded=collections.defaultdict(set)
def cause(error):
    file=error.split(':')[0]
    if file=='PictureStrip.swift':
        if any(s in error for s in ('comparisonWidth',"'arriving'")):return 'Reading the comparison picture'
        return 'Slider gestures, coordinates and accessibility'
    if 'replyRequest' in error:return 'Review reply position after starting an answer'
    if 'SealedFrame' in error:return 'The embedded page in the conversation list'
    return file
def tag(group):
    return ', '.join('#'+str(n) for n in sorted(group))
esc=html.escape
def row(*cells):
    return '<tr>'+''.join('<td>'+esc(str(x))+'</td>' for x in cells)+'</tr>'
rows=''
for r in records:
    n=r['number']
    failures={cause(e) for e in r.get('errors',[])}
    if 'error' in r and not failures:failures.add('Other build failure')
    for key in failures:issues[key].add(n)
    for path in r['excluded']:excluded[path].add(n)
    rows+=row('#'+str(n),r['revision'][:9],'Failed' if 'error' in r else 'Built',len(r['included']),len(r['excluded']),r.get('quick-link','—'),r.get('quick-check','—'))
allfiles=sum(len(r['included'])+len(r['excluded']) for r in records)
misses=sum(len(r['excluded']) for r in records)
ok=sum('error' not in r for r in records)
with (out/'files.csv').open('w') as f:
    w=csv.writer(f)
    w.writerow(['PR','Commit','Path','In build','Build passed'])
    for r in records:
        for k in ('included','excluded'):
            for path in r[k]:w.writerow([r['number'],r['revision'],path,k=='included','error' not in r])
issueRows=''
for key,group in sorted(issues.items(),key=lambda x:-len(x[1])):
    issueRows+=row(key,len(group),tag(group))
    print(key,len(group),tag(group))
omitted=''.join(row(path,len(group),tag(group)) for path,group in sorted(excluded.items(),key=lambda x:(-len(x[1]),x[0])))
print('Built',ok,'failed',len(records)-ok,'omitted',misses,'of',allfiles,'distinct omitted',len(excluded))
prefix=f'/files/tickets/{Path.cwd().parent.name}/artifacts/{out.name}/'
(out/'index.html').write_text(f"""<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Which iPhone changes build?</title><style>
*{{box-sizing:border-box}}body{{margin:32px auto;padding:0 4%;max-width:970px;font:16px/1.5 system-ui;background:#faf9f5;color:#272a25}}h1{{font:500 clamp(32px,5vw,54px)/1.07 Georgia,serif}}b,a{{color:#18584f}}p{{max-width:76ch}}table{{border-collapse:collapse;font:14px/1.4 system-ui;font-variant-numeric:tabular-nums;width:100%}}td,th{{border-bottom:1px solid #d6d5ca;padding:8px 5px;text-align:left}}div{{overflow:auto}}summary{{cursor:pointer;margin:20px auto}}details td{{overflow-wrap:anywhere}}
</style><h1>Which iPhone changes build?</h1>
<p><b>{ok} built and {len(records)-ok} failed.</b> Only {sum(not r['excluded'] for r in records)} included every changed file under ios/Panels. In {sum(not r['included'] for r in records)} changes the build included none. A successful build does not prove that the change appears.</p>
<p>The preview left out {misses} of {allfiles} file changes across {len(excluded)} distinct paths. We count a file once per merge. The rename alone changed {sum(len(r['excluded'])+len(r['included']) for r in records if r['number']==3160)} files.</p>
<h2>What stopped the compiler</h2><table><tr><th>Observed cause</th><th>Merges</th><th>Pull requests</th></tr>{issueRows}</table>
<p>Causes can overlap. Swift can stop before it examines a later file. The totals count failed revisions, including later changes that inherited an earlier fault.</p>
<h2>Other failures from the blind test</h2><p>One change could not reach the reply editor. The server move sheet showed the right change, but missed the half-height detent, grabber, dimming and 21-point lines. These are separate from compiler failures. The count of other affected sheets is unknown.</p><h2>Each version after the merge</h2><div><table><tr><th>PR</th><th>Revision</th><th>Result</th><th>In</th><th>Out</th><th>Build, s</th><th>Check, s</th></tr>{rows}</table></div>
<p>First-parent history of staging at {plan['tip'][:9]} from {plan['since']}. The sample includes the rename itself. We excluded {len(plan['skipped'])} changes before the rename. The limit was 40 eligible changes. Each build used the same preview and default sample data. We ran one at a time in date order with warm caches. The test stops before opening a page.</p>
<p><a href="{prefix}files.csv">Every changed file</a> · <a href="{prefix}plan.json">Selection</a></p>
<details><summary>Which files did the preview leave out?</summary><table><tr><th>File</th><th>Count</th><th>Pull requests</th></tr>{omitted}</table></details></html>""")
