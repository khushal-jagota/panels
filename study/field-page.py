"""Publish the sealed comparison. Do not recapture or alter the ten results."""
from pathlib import Path
import base64,collections,hashlib,html,json
from merged import cases
a=Path('../artifacts')
base=a/'merged'
tree=(base/'preview-tree.txt').read_text().strip()
for line in (base/'SHA256SUMS').read_text().splitlines():
    digest,name=line.split('  ',1)
    assert hashlib.sha256((base/name).read_bytes()).hexdigest()==digest
esc=html.escape
def link(path,caption):
    return f'<a href="/files/tickets/{Path.cwd().parent.name}/artifacts/{path}">{esc(caption)}</a>'
def photo(image,caption):
    prefix='data:image/png;base64,'
    return f'<figure><figcaption>{esc(caption)}</figcaption><img alt="{esc(caption)}" src="{prefix+base64.b64encode(image.read_bytes()).decode()}"></figure>'
def group(n,side):
    folder=base/str(n)/side
    data=json.loads((folder/'result.json').read_text())
    rev=data['revision'][:9]
    label=side.title()+' · '+rev
    prefix=f'merged/{n}/{side}/'
    detail=link(prefix+'result.json',label)
    if 'error' in data:
        return '<article>'+detail+'<p class="stop">No picture</p><code>'+esc(('The reply field did not open.' if data['error'].startswith('Command ') else data['error']).splitlines()[0][:165])+'</code></article>'
    image=folder/'screen.png'
    return '<article>'+detail+photo(image,'Browser')+'<p>'+link(prefix+'state.json','Text and controls')+'</p></article>'
scores=json.loads((a/'outcomes.json').read_text())
counts=collections.Counter()
rows=[]
for n,merge,page,fixture in cases:
    first,last=[json.loads((base/str(n)/s/'result.json').read_text()) for s in ('before','after')]
    assert first['base']==last['revision'] and first['revision']==last['base']
    assert first['included']==last['included'] and first['excluded']==last['excluded']
    assert last['revision'].startswith(merge)
    score,reason=scores[str(n)]
    if 'error' in first or 'error' in last: assert score=='Not shown'
    counts[score]+=1
    refs=['merged-apple/'+str(n)+'-'+s+'.png' for s in ['before','after']]
    pair=''
    if all((a/r).exists() for r in refs):
        pair=''.join(photo(a/r,'Apple · '+s) for r,s in zip(refs,['Before','After']))
    elif score in ['Shown right','Shown wrong']:raise ValueError('Missing reference pair')
    outside=first['excluded']
    files=''
    for title,key in [('Outside the build','excluded'),('Selected for compilation','included')]:
        names=first[key]
        files+='<h3>'+title+f' ({len(names)})</h3>'+''.join('<code>'+esc(p)+'</code>' for p in names)
    rows.append(f"""<section><span>{esc(score)}</span><h2>{esc(page)} · #{n}</h2><p>{esc(reason)}</p>
    <div class="grid">{group(n,'before')}{group(n,'after')}{pair}</div>
    <details><summary>Changed files · {len(outside)} outside the preview</summary>{files}</details></section>""")
summary=' &nbsp; · &nbsp; '.join(str(counts[k])+' '+k.lower() for k in ('Shown right','Shown wrong','Not shown','Awaiting Apple') if k!='Awaiting Apple' or counts[k])
(a/'field.html').write_text(f"""<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Five merged iPhone changes</title>
<style>
*{{box-sizing:border-box}}body{{background:#f9f8f4;color:#252923;margin:24px auto;max-width:1180px;padding:0 4%;font:16px/1.48 system-ui}}h1{{font:500 clamp(32px,5vw,55px)/1.08 Georgia,serif;margin:12px 0}}h2{{margin:0;font-size:21px}}h3{{font-size:14px}}b,a,summary{{color:#18584f}}p{{max-width:79ch}}section{{padding:22px 0;border-top:1px solid #d5dad3}}span{{float:right;font-weight:650;color:#734214}}.grid{{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;font-size:14px}}img{{display:block;width:100%;border:1px solid #e3e1da;border-radius:12px}}figure{{margin:0}}.grid>figure{{align-self:start;padding-top:21px}}figcaption{{margin:6px 0}}summary{{cursor:pointer;padding:9px 0}}code{{display:block;overflow-wrap:anywhere;font-size:13px}}.stop{{font-weight:600;color:#853515}}@media(max-width:760px){{.grid{{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;font-size:12px}}.grid>figure{{padding-top:0}}span{{float:none}}}}
</style><h1>Five merged iPhone changes</h1><p><b>{summary}</b></p>
<p>See {link("merged-apple/3165-notes.md","Apple’s notes")}, {link("merged-apple/3165-before.json","before frames")} and {link("merged-apple/3165-after.json","after frames")} for the one complete pair.</p><p>Each test compares one visible change with its first parent. We chose the five changes in advance. We kept the same preview, data and actions for both builds in each pair. The browser results were saved before we asked for Apple’s pictures.</p>
<p>Both pictures must show the intended state to judge it. We count a missing pair once. We judge the change itself, including whether the control is enabled. This does not certify the full pull request.</p>
<p>{link('merged/SHA256SUMS','Saved checksums')} · {link('merged/preview-tree.txt','Preview source tree '+tree[:10])} · {link('limits.md','What this test leaves out')}</p>
{''.join(rows)}</html>""")
print(summary)
