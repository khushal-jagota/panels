"""Private comparisons. Do not copy reference images to the public branch."""
import base64,csv,html,json,shutil
from pathlib import Path
art=Path('../artifacts')
build=Path('../build-cache/nine')
names='appearance notifications devices updates limits diagnostics sketch schedules tokens'.split()
labels=['Appearance','Notifications','Devices','Updates','Usage · Limits','Diagnostics','Sketch','Schedules','Usage · Tokens, 7 days']
def uri(file):
    return 'data:image/png;base64,'+base64.b64encode(file.read_bytes()).decode()
def fmt(box):
    return ' '.join(f'{v:.2f}' for v in box) if box else 'Missing'
report=[]
frames=[]
with (art/'nine.csv').open('w') as stream:
    writer=csv.writer(stream)
    writer.writerow(['Screen','Role','Label','Reference']+[f'{src} {key}' for src in ['Apple','Browser','Difference'] for key in ['x','y','width','height']]+['Largest difference'])
    for name,label in zip(names,labels):
        rows=json.loads((build/(name+'.json')).read_text())
        frames+=rows
        details=[]
        for r in rows:
            writer.writerow([label,r['role'],r['label'],r['measurement'],*r['expected'],*(r['actual'] or ['']*4),*(r.get('delta') or ['']*4),r.get('max')])
            size=r.get('max')
            score='Missing' if size is None else f'{size:.2f}'
            details.append(f'<tr><td>{html.escape(r["label"])}<br><small>{r["role"]} · {r["measurement"]}</small></td><td>{fmt(r["expected"])}</td><td>{fmt(r["actual"])}</td><td>{score}</td></tr>')
        n=sum(r.get('max',999)<=2 for r in rows)
        worst=max(r.get('max',0) for r in rows)
        print(name,n,len(rows),round(worst,3))
        report.append(f'''<article><h2>{label}</h2><p>{n} of {len(rows)} within 2 pt · Largest difference {worst:.2f} pt</p>
        <div class="pair"><figure><figcaption>Apple</figcaption><img alt="{label} on iOS" src="{uri(art/'apple/nine'/(name+'.png'))}"></figure>
        <figure><figcaption>Browser</figcaption><img alt="{label} on Linux" src="{uri(build/(name+'3.png'))}"></figure></div>
        <details><summary>Measurements in points</summary><p>Each group gives left, top, width and height.</p><table><thead><tr><th>Element</th><th>Apple</th><th>Browser</th><th>Max</th></tr></thead><tbody>{''.join(details)}</tbody></table></details></article>''')
passed=sum(r.get('max',999)<=2 for r in frames)
ink=sum(r['measurement']=='visible pixels' for r in frames)
print(passed,len(frames),ink,max(r.get('max',0) for r in frames))
(art/'nine.html').write_text(f'''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nine Apple comparisons</title>
<style>body{{margin:32px auto;padding:0 12px;max-width:860px;background:#f4f1eb;color:#282923;font:16px/1.45 system-ui}}
h1{{font:500 clamp(32px,6vw,52px)/1.08 Georgia}}h2,p,figure{{margin:0}}p{{max-width:74ch;margin:6px 0 16px}}article{{background:white;border-radius:20px;margin-top:24px;padding:2.4%}}.pair{{display:grid;grid-template-columns:1fr 1fr;gap:2%}}img{{display:block;width:100%;border-radius:14px}}figcaption,summary{{font-weight:600;color:#2c6356;padding:8px 0}}details{{overflow:auto}}summary{{cursor:pointer}}table{{font:14px/1.5 system-ui;font-variant-numeric:tabular-nums}}td,th{{text-align:left;padding:8px 6px;border-bottom:1px solid #ddd}}small{{color:#6b665f}}</style>
<h1>Nine views, eight destinations</h1><p><strong>{passed} of {len(frames)} measurements are within 2 points.</strong> The Mac Worker measured {len(frames)-ink} UIKit frames and {ink} painted areas. The browser test reads the corresponding page elements and pixels at 3×. It checks all four coordinates. The two Usage pictures count as one destination.</p>
<p>The same Swift views use invented data. Apple drew them on an iPhone 16 Pro Simulator at 402 × 874 points. Chromium drew them on Linux. We used these pictures to adjust the preview. This score measures these fixtures only.</p>
<p>Text weight, symbols, switch shape, bar corners and the status bar still differ. The Diagnostics clock uses local time and the samples change. A copy area uses its visible row content as the browser reference. These measurements do not check gestures, every glyph or all text breaks. The Mac host uses local services, a still avatar and some shared row helpers.</p>
{''.join(report)}</html>''')
