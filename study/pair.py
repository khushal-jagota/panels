"""Private first-sight and adjusted comparisons for the two computer pages."""
from pathlib import Path
import base64,csv,html
a=Path('../artifacts')
def rows(folder):
    with (a/folder/'comparison.csv').open() as f:return list(csv.DictReader(f))
old,now=rows('blind'),rows('two')
causes={
  3:'The rich text rule replaced an explicit 13 pt font with 15 pt. The copy area grew with the text.',
  5:'The preceding mixed text ran too tall. The small lines also had excess leading.',
  6:'The same font override widened the second copy area.',
  7:'The action centers in its row. Both row heights affected the center.',
  9:'The toolbar let the label inherit the smaller browser button font.',
  10:'The button filled the glass surround. It needs its own 4 pt inset.',
  11:'The fallback bold font has different glyph widths. We kept the shared font and tracking.',
  12:'A horizontal stack inside the selector inherited the taller padded row minimum.',
  13:'The browser centered an intrinsic menu. It must start at the leading edge and keep its own width.',
  14:'The first section displaced the whole group. Its gap was correct.',
  15:'The group started too low. The copy area also took the proposed width instead of the longest painted line.',
  16:'The height error in the first section displaced this row too.',
  17:'The same offset reached the copy area. Its width already passed.'
}
def image(path):return 'data:image/png;base64,'+base64.b64encode(path.read_bytes()).decode()
def score(data):return sum(r['within 2']=='True' for r in data)
parts=[]
for n in ('machines','backends'):
    pictures=''.join(f'<figure><b>{label}</b><img alt="{n} {label}" src="{image(a/folder/(n+ext))}"></figure>' for label,folder,ext in [('Apple','apple/two','.png'),('Before','blind','3.png'),('After','two','3.png')])
    details=''
    for i,(before,after) in enumerate(zip(old,now,strict=True)):
        if before['screen']!=n:continue
        def cell(v):return '<td class="'+('pass' if v['within 2']=='True' else 'miss')+'">'+v['max error (pt)']+'</td>'
        details+=f"""<tr><td>{html.escape(before['label'])}<br><small>{before['role']}</small></td>{cell(before)}{cell(after)}<td>{causes.get(i,'Already within 2 points.')}</td></tr>"""
    parts.append(f'<h2>{n.title()}</h2><section>{pictures}</section><details open><summary>Largest error in points</summary><table><tr><th>Element</th><th>Before</th><th>After</th><th>Why it moved</th></tr>{details}</table></details>')
(a/'two.html').write_text(f"""<!doctype html><html lang=en><meta charset=utf-8><title>Two new pages · First sight and after adjustment</title><meta name=viewport content="width=device-width, initial-scale=1">
<style>body{{margin:32px auto;max-width:980px;padding:0 12px;font:16px/1.45 system-ui;color:#302c24;background:#f4f1eb}}h1,h2{{font:normal clamp(30px,5vw,46px) Georgia}}section{{display:flex;gap:8px;overflow:auto}}figure{{flex:1;min-width:170px;margin:0}}img{{display:block;width:100%;margin-top:8px;border-radius:20px}}table{{font:14px/1.4 system-ui;border-collapse:collapse;width:100%}}td,th{{border-bottom:1px solid #ccc;padding:8px;text-align:left}}details{{margin-block:14px;background:white;border-radius:14px;padding:12px;overflow:auto}}summary{{cursor:pointer}}.pass{{color:#236454}}.miss{{color:#943415;font-weight:bold}}p{{max-width:74ch}}</style>
<h1>Two pages at first sight</h1><p><b>{score(old)} of 18 before Apple’s pictures. {score(now)} of 18 after adjustment.</b> At 402 × 874 points, all four numbers for each frame must agree within 2 points. We saved browser positions to 0.1 point. One initial miss of 0.03 is smaller than that precision. The copy area uses the box around the text.</p>
<p>The new rules use control structure and font size. None selects a page or a label. The earlier preview has some rules for individual controls. The Linux font, icons, glass effect and status bar still differ. The Backends title is 2.83 points wider. The Mac used the same sample data and local services.</p>{''.join(parts)}</html>""")
