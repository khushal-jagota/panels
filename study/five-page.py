"""Private before and after comparisons. Keep the two measurement sets separate."""
from pathlib import Path
import base64,csv,html
a=Path('../artifacts')
def rows(folder):
    with (a/folder/'comparison.csv').open() as f:return list(csv.reader(f))[1:]
old,now=rows('blind-five'),rows('after-five')
assert len(old)==len(now)==235 and all(x[:6]==y[:6] for x,y in zip(old,now))
def image(f):
    return 'data:image/png;base64,'+base64.b64encode((a/f).read_bytes()).decode()
def score(data,name=None,kind='frame'):
    matches=[r for r in data if (not name or r[0]==name) and r[1]==kind]
    return f'{sum(r[-1]=="True" for r in matches)}/{len(matches)}'
def rule(row):
    name,kind,idx,role,label=row[:5]
    i=int(idx)
    if kind=='ink' or label in ['Open conversation','Add','Microphone']:
        return 'Glyph scale, baseline or clipping at the edge of a scroll area.'
    if name=='chat' and i>=17:
        return 'Leading and fractional cell heights moved the rows. Font advances change the width.'
    if name=='chat' and i==0:return 'The list viewport started below a transparent bar.'
    if label.endswith('actions'):return 'The button, toolbar target and icon have different bounds.'
    if name in ['chief','manager']:
        if i in (9,10):return 'The avatar crop and the tap area shared one box.'
        if i in (17,18,19,20):return 'A plain link drew a second arrow. The recap also moved the row.'
        if i in range(14,29):return 'The recap omitted interline spacing. Every row below moved.'
    if name=='worker' and 17<=i<=28:return 'The title and recap heights moved all stage rows.'
    if name=='worker' and i in (1,14,15):return 'The label inherited the wrong size beside a symbol.'
    return 'Font width, line height or spacing between lines.'
parts=[]
for name,title in zip('chief manager worker file chat'.split(),['The Boss','Manager','Worker','File','Chat']):
    ref='worker-default' if name=='worker' else name
    pics=''.join(f'<figure><figcaption>{label}</figcaption><img loading="lazy" alt="{title} · {label}" src="{image(src)}"></figure>' for label,src in [('Apple',f'apple/five/{ref}.png'),('First sight',f'blind-five/{name}3.png'),('After repairs',f'after-five/{name}3.png')])
    details=[]
    for before,after in zip(old,now):
        if before[0]!=name or before[-1]==after[-1]=='True':continue
        reason=rule(before)
        if after[-1]=='False':reason+=' The width still differs.'
        details.append(f'<tr><td>{before[1]} {before[2]}<br>{html.escape(before[4])}</td><td>{float(before[7]):.2f}</td><td class="{after[-1]}">{float(after[7]):.2f}</td><td>{reason}</td></tr>')
    parts.append(f'''<article><h2>{title}</h2><p>{score(old,name)} at first sight · {score(now,name)} after repairs</p><div class="row">{pics}</div>
    <details><summary>Each miss and its likely cause</summary><table><tr><th>Element</th><th>First</th><th>After</th><th>Rule</th></tr>{''.join(details)}</table></details></article>''')
prefix=f'/files/tickets/{Path.cwd().parent.name}/artifacts/'
(a/'five.html').write_text(f'''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Five iPhone screens before and after repairs</title>
<style>body{{max-width:1180px;margin:auto;padding:28px 3%;background:#f6f5f0;color:#282e2b;font:16px/1.5 system-ui}}h1{{font:500 clamp(32px,5vw,54px)/1.07 Georgia;letter-spacing:-.03em}}p{{max-width:76ch}}.row{{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:1%}}figure,h2{{margin:0}}img{{display:block;width:100%;border-radius:12px}}article{{background:white;border:1px solid #e6e5df;border-radius:20px;padding:2%;margin:26px 0}}figcaption,summary,a{{color:#165b51}}figcaption{{text-align:center;font-size:clamp(11px,1.5vw,16px);padding:4px}}summary{{cursor:pointer;padding:15px 0}}details{{overflow:auto}}td,th{{text-align:left;padding:7px;border-top:1px solid #ddd;vertical-align:top}}table{{font-size:14px;font-variant-numeric:tabular-nums}}.False{{color:#973a17;font-weight:700}}</style>
<h1>Five screens on their first try</h1>
<p><b>{score(old)} frames</b> matched within two points before we saw Apple’s pictures. <b>{score(now)} matched after repairs.</b> Three messages still differ in width by up to 4.2 points. The test counts each bubble and its text separately. The visible lines now break in the same places in this sample.</p>
<p>The browser uses the <a href="https://developer.apple.com/design/human-interface-guidelines/typography">standard Large text styles</a>. It accounts for the smaller text box inside a control and adds paragraph spacing between lines. The shadow now follows the rounded shape. A list scrolls under a translucent bar. Plain links outside lists omit the extra arrow. We adjusted symbol sizes and let the avatar extend beyond its row.</p>
<p>The changes apply to shared controls. Font spacing and glyph sizes are estimates. The browser uses its system font and substitute symbols. The tones, status bar, shadows and control shapes still differ. The app supplies the five complete views. Both versions use invented data and offline helpers. Sketch opens on both.</p>
<p>Each frame must match in x, y, width and height at 402 × 874 points. The score includes repeated accessibility targets and their labels. The test uses DOM boxes and visible pixels for symbols. It measures the navigation band from Back to the content inset, including when chat scrolls under it. Separate checks give {score(old,kind="ink")} → {score(now,kind="ink")} painted bounds and {score(old,kind="layout")} → {score(now,kind="layout")} inferred layout boxes.</p>
<p><a href="{prefix}blind-five/comparison.csv">First frames</a> · <a href="{prefix}after-five/comparison.csv">After repairs</a> · <a href="{prefix}blind-five/SHA256SUMS">Original capture hashes</a> · <a href="{prefix}apple/five/five-sources.md">Apple setup</a></p>{''.join(parts)}</html>''')
