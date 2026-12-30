"""One private sheet. All pictures stay with the evidence, outside the checkout."""
from pathlib import Path
import base64,csv,html,json,shutil
out=Path('../artifacts')
build=Path('../build-cache')
dest=out/'four'
dest.mkdir(exist_ok=True)
def url(f):
    return 'data:image/png;base64,'+base64.b64encode(f.read_bytes()).decode()
def val(x):return ' '.join(f'{v:.2f}' for v in x)
measurements=[]
cards=[]
for screen,name in [('settings','Settings'),('server','Server'),('types','Task types'),('design','Design')]:
    key='design-native' if screen=='design' else screen
    original=out/'apple'/(key+'.png')
    result=build/(screen+'.png')
    shutil.copyfile(result,dest/result.name)
    details=[]
    for suffix,kind in [('', 'Frame'),('-ink','Ink')]:
        values=json.loads((build/(screen+suffix+'.json')).read_text())
        for row in values:
            measurements.append([name,kind,row['label'],*row['expected'],*(row.get('actual') or ['']*4),*row.get('delta',['']*4),row.get('max','missing')])
        count=sum(row.get('max',9)<=2.00001 for row in values)
        error=max(row.get('max',0) for row in values)
        details.append(f'{kind} &nbsp; {count}/{len(values)} · {error:.2f} pt')
    cards.append(f'''<article><h2>{name}</h2><div class="pair"><figure><figcaption>Apple</figcaption><img alt="{name} in the iPhone Simulator" src="{url(original)}"></figure>
    <figure><figcaption>Browser</figcaption><img alt="{name} from Swift and WebAssembly" src="{url(result)}"></figure></div>
    <div class="facts">{' <span>/</span> '.join(details)}</div></article>''')
with (out/'four.csv').open('w') as stream:
    writer=csv.writer(stream)
    writer.writerow(['Screen','Test','Element']+[f'{src} {d}' for src in ('Apple','Browser','Difference') for d in ('x','y','width','height')]+['Largest absolute difference'])
    writer.writerows(measurements)
assert len(measurements)==106 and all(row[-1]<=2.00001 for row in measurements)
body='''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Four iPhone views in the browser</title>
<style>
*{box-sizing:border-box}body{max-width:1660px;margin:auto;padding:3.1%;color:#202f31;background:#f3f1eb;font:17px/1.45 system-ui,sans-serif}
header{display:flex;align-items:end;justify-content:space-between;gap:26px;margin:0 0 25px}h1{font:500 clamp(32px,3.8vw,60px)/1.06 Georgia,serif;letter-spacing:-.035em;margin:9px 0}
p{margin:0;max-width:71ch}b{font:600 13px/1.3 system-ui;letter-spacing:.13em;color:#196454;text-transform:uppercase}
main{display:grid;grid-template-columns:1fr 1fr;gap:22px}
article{border-radius:21px;padding:3.1%;background:white;border:1px solid #dfded8}h2{font-size:23px;margin:0 0 7px;font-weight:600;letter-spacing:-.02em}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:3%}figure{position:relative;margin:0}figcaption{text-align:center;color:#5a625f;padding:0 0 9px;font-weight:500}
img{display:block;width:100%;border-radius:18px;border:1px solid #ece9e2}figure+figure figcaption{color:#196454}
aside{flex:none;padding:15px 20px;background:#dfece7;border-radius:16px;color:#154e43}strong{font-size:25px}footer{margin-top:22px;display:grid;grid-template-columns:1fr 1fr;gap:30px;font-size:15px}
.facts{font-size:15px;margin-top:12px;color:#365b52;text-align:center;font-variant-numeric:tabular-nums}span{color:#b4bab6;margin:0 .4em}
button{color:#184e43;background:#fff;border:1px solid #b5c8c0;padding:8px 15px;border-radius:22px;font:inherit;cursor:pointer}
nav{display:flex;gap:15px;align-items:center;margin-bottom:16px}.overlay .pair{display:block;position:relative;max-width:402px;margin:auto}.overlay figure+figure{position:absolute;inset:0;opacity:var(--mix,.5)}.overlay figcaption{visibility:hidden}.overlay figure:first-child figcaption{visibility:visible}
@media(max-width:940px){main,footer{grid-template-columns:1fr}header{display:block}aside{margin-top:15px}body{font-size:15px}.facts{font-size:13px}}@media print{nav{display:none}article{break-inside:avoid}}
</style>
<header><div><b>Regular Staff &nbsp; / &nbsp; iPhone study</b><h1>Four views in the browser</h1>
<p>Swift runs these views on Linux and in the browser. The preview builds 15 unchanged files out of 310, or 2,053 of 66,956 lines. It uses sample data. Review is still in progress.</p></div>
<aside><strong>34 of 34</strong> frames within 2 pt<br><strong>72 of 72</strong> ink bounds within 2 pt</aside></header>
<nav><button id="mode" aria-pressed="false">Overlay the pictures</button><label hidden id="mix">Apple <input aria-label="Browser opacity" type="range" value="50"> Browser</label></nav>
<main>'''+''.join(cards)+'''</main>
<footer><p>Each number gives the largest difference in position or size. Apple supplied the frames. A second check measured the visible edges of text and icons at 3×. The same pictures guided the spacing. We saw no different line breaks.</p>
<p>The iPhone 16 Pro Simulator and Linux Chromium used 402 × 874 points in light mode. The browser uses its own font and free or original symbols. The clock is fixed. The checks exclude the status bar and offscreen rows. They do not test actions or other sizes.</p></footer>
<script>const mode=document.querySelector('#mode'),mix=document.querySelector('#mix')
mode.onclick=()=>{const show=document.body.classList.toggle('overlay');mode.setAttribute('aria-pressed',show);mix.hidden=!show;mode.textContent=show?'Side by side':'Overlay the pictures';document.querySelectorAll('figure:first-child figcaption').forEach(e=>e.textContent=show?'Apple + browser':'Apple')}
mix.oninput=e=>document.body.style.setProperty('--mix',e.target.value/100)</script></html>'''
(out/'four.html').write_text(body)
(build/'four-print.html').write_text(body.replace('nav{display:flex','nav{display:none'))
