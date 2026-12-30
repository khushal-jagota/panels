"""Build the private comparison page from the measured data. Do not commit the output."""
from pathlib import Path
import base64,csv,json,statistics,html
a=Path('../artifacts')
def read(name):return json.loads((a/name).read_text())
def photo(name):
    return 'data:image/png;base64,'+base64.b64encode((a/(name+'.png')).read_bytes()).decode()
def table(name):return list(csv.reader((a/name).open()))[1:]
def timing(count):
    rows=read(f'times-{count}.json')
    assert len(rows)==10
    return [statistics.median(r[k] for r in rows)/1000 for k in ('seen','checked')]
def link(path,label):
    return f'<a href="/files/tickets/{Path.cwd().parent.name}/artifacts/{path}">{label}</a>'
def section(name,browser,native,web,cnt):
    return f'''<section id="{name}"><h2>{name} <small>{cnt}</small></h2>
    <div class="pair"><figure><figcaption>Apple</figcaption><img src="{photo(native)}" alt="Apple {name}"></figure>
    <figure><figcaption>Browser</figcaption><img src="{photo(web)}" alt="Browser {name}"></figure></div>
    <details><summary>Slide one picture over the other</summary>
    <div class="stack"></div><input aria-label="{name} overlay" type="range" min="0" max="100" value="50"></details></section>'''
seen,checked=timing(122)
host=html.escape(Path('../build-cache/browser/private-host').read_text().strip())
outcomes=read('outcomes.json')
assert len(outcomes)==5
def count(label): return sum(entry[0]==label for entry in outcomes.values())

src=table('sources.csv')
assert len(src)==122
lines,code=[sum(int(r[i]) for r in src) for i in [1,2]]
times=read('times-122.json')
passing=sum(r['seen']<5000 for r in times)
measurements=table('four.csv')
def score(name):
    values=[float(r[-1]) for r in measurements if r[0]==name and r[1]=='Frame']
    if name=='Review':values=[r.get('max',999) for r in read('review.json')]
    assert values
    return f'{sum(v<=2.00001 for v in values)}/{len(values)} within 2 pt'
page='''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>How close is the browser to the iPhone?</title>
<style>
*{box-sizing:border-box}body{max-width:1060px;margin:auto;padding:32px 4%;font:16px/1.5 system-ui;color:#292e2a;background:#faf9f5}
h1{font:500 clamp(31px,5vw,55px)/1.06 Georgia,serif;letter-spacing:-.03em;margin:12px 0}p{max-width:78ch;margin:12px 0}small,a,b{color:#196053}a{text-underline-offset:3px}
#examples{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px}h2{font-size:20px;margin:15px 0 6px}h2 small{font-size:12px;display:block;font-weight:500}
.pair{display:flex;gap:6px}figure{margin:0;width:50%;font-size:13px;text-align:center}img{display:block;width:100%;border:1px solid #e8e4de;border-radius:12px}summary{cursor:pointer;color:#196053;font-size:14px;padding:8px 0}details{border-bottom:1px solid #e0ddd7;padding:3px 0}
.stack{display:grid;max-width:402px;margin:auto}.stack img{grid-area:1/1}input{width:100%;accent-color:#196053}
table{width:100%;max-width:620px;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{text-align:right;border-bottom:1px solid #e0ddd7;padding:6px}th:first-child,td:first-child{text-align:left}
@media(max-width:750px){#examples{grid-template-columns:1fr}h2 small{display:inline}}
</style><small>REGULAR STAFF &nbsp; / &nbsp; LINUX PREVIEW</small>'''
page+=f'''<h1>How close is the browser to the iPhone?</h1>
<p><b>28 of 28 sample pages opened.</b> Use the preview to try a change in a supported state. Confirm the result on Apple. In the {link('field.html','five merged changes')}, we saw {count("Shown right")} right, {count("Shown wrong")} wrong and {count("Not shown")} missing. </p>
<p><a href="{host}/preview.html">Open the private preview</a> · {link("limits.md","What it cannot show")} · {link("field.html","Before and after")}</p>
<p><b>{lines:,} of 66,956 lines compile unchanged</b> in 122 of 310 app files. That is {lines/66956:.1%} of the source. It includes branches we did not open. With the cloud trial’s stricter count, we compile {code:,} lines. OpenAI ran extracts with 233.</p>
<p>The median edit appeared in <b>{seen:.2f} seconds</b>. The Swift check finished in <b>{checked:.2f} seconds</b> from the same save. {passing} of 10 edits appeared in under five seconds.</p>
<div id="examples">'''
for name,screen,apple,web in [('Settings','settings','apple/settings','four/settings'),('Review','review','apple/review-native','review'),('Task types','types','apple/types','four/types')]:
    page+=section(name,screen,apple,web,score(name))
page+=f'''</div><p>At 402 × 874 points, the test compares position, width and height. We adjusted shared rules using these pictures. The captions count supplied frames and visible bounds. Offscreen rows and controls without a reference remain unmeasured.</p>
<p>{link('four.html','Server and Design overlays')} · {link('four.csv','Frames and ink')} · {link('review.json','Review bounds')} · {link('three.html','Earlier OpenAI comparison')}</p>
<details><summary>Can I trust a branch?</summary>
<p>On the prepared Linux host, run <code>study/preview my-branch "Task types" --base origin/staging</code> from the study checkout. Supply a fetched revision and a page name. The command returns a private link and picture or a diagnostic. Check the revision and the list of excluded files first. The picture alone carries no file list. A compiled change can still be on a path that the sample data never takes.</p>
<p>The named build finishes its check before sharing the picture. The edit times below measure the running watcher. {link("results.json","Interaction results")} · {link("simulated.png","Simulated late check failure")} · {link("dock-after.json","16 dock checks")}</p>
<p>These snapshots use trusted local app revisions, the same compatibility code and local data. They cannot run the rest of the app or test a dependency change. The study is on <a href="https://github.com/regularstaff/regular-staff/tree/ios-preview/regular-staff-m01w7up0/study">its own branch</a>.</p></details>
<details><summary>What happened on new pages?</summary>
<p>On Machines and Backends only <b>5 of 18</b> measurements matched at first sight. After fixing the width of controls, copy areas and selector rows, 17 matched. The Backends title is still 2.83 points wider. {link('two.html','Before and after')}</p>
<p>The final five began at 70 of 200 frames within two points. After shared layout changes, 194 matched. Six chat measurements miss by up to 4.2 points. The two groups use different elements. These results do not prove that the next page will match. {link('five.html','See the five pairs')}</p>
<p>Earlier groups measured 127 of 128 and 133 of 133 across frames, painted bounds and inferred positions. Sketch shows “With staff” from the real code. The Apple sample says “Worker owned”. {link('nine.html','First nine')} · {link('more-comparison.html','Next nine')}</p>
<p>An independent Worker used only the preview to move Task types above Managers and staff and rename it Task types and stages. Apple confirmed the order and single line. All 12 supplied frames matched within two points. {link('independent.png','Browser')} · {link('apple/settings-edited.png','Apple')} · {link('independent.json','Frames')}</p></details>
<details><summary>Ten edits, measured from each save</summary>
<table><tr><th>Change</th><th>Seen</th><th>Checked</th></tr>'''
for row in times:
    page+=f'<tr><td>{html.escape(row["kind"])}</td><td>{row["seen"]/1000:.3f} s</td><td>{row["checked"]/1000:.3f} s</td></tr>'
page+='</table><p>The local Chromium test waits for the changed content and two animation frames. It waits for the Swift check before each next save. A save during a check can wait longer. Checking covers the selected Swift files. Apple’s build is separate. A second sequence on the same number of files before the layout fixes gave medians of 5.18 seconds seen and 30.65 checked.</p><table><tr><th>App files</th><th>Wasm</th><th>Seen</th><th>Checked</th></tr>'
for count,size in [(30,35.64),(87,46.24),(122,54.64)]:
    s,c=timing(count)
    page+=f'<tr><td>{link(f"times-{count}.json",str(count))}</td><td>{size} MB</td><td>{s:.2f} s</td><td>{c:.2f} s</td></tr>'
page+=f'''</table><p>{link("pre-layout-122.json","Earlier measurements")} · The full 122-file package build with dependencies cached took 84 seconds. Swift reuses object files for edits. Changing a default color rebuilds callers too. In the 87-file trace, 13 other files rebuilt. A color change inside the body took 3.46 seconds to build. The same change in a default argument took 8.80.</p></details>
<details><summary>What still needs Apple?</summary>
<p>Check fonts, line breaks, symbols, materials, keyboard, touch selection, accessibility, transitions and scroll position on Apple. The browser uses its system font and Lucide or original paths. Linux uses Liberation Sans. Charts, date formatting, glass effects and avatars differ. The app code draws a loaded sample on both sides. The Worker tested touch in Chromium. A physical phone remains unverified. Apple’s Review fixture uses plain text for the same sentence.</p>
<p>Only invented data runs. The two offline iOS test scripts also require Apple modules that Linux lacks, including os and UniformTypeIdentifiers. The preview has no real authentication, uploads, microphone, system permissions, remote pages, PDF rendering, background delivery or server writes. It cannot verify delivery, animation frames or what happens when messages arrive. The 926-line list runs unchanged over browser cells. {link('chat-touch.json','Simulated touch test')} · {link('collection-api.csv','UIKit calls')} · {link('inventory.csv','Initial app survey')}</p>
<p>{link('sources.csv','Unchanged files')} · <a href="https://github.com/Vitorsilveira31/SwiftUIWeb/tree/bd9bd8287b2597637bb01768f12466cdc3634d6c">SwiftUIWeb, MPL 2.0</a> · {link('how-it-works.html','How OpenAI does it')}</p></details>
<h2>Where it pays off</h2>
<p>Use this for fast edits to lists, cards and forms. Keep Apple’s build for acceptance. My estimate for the rest of Regular Staff is several engineer-months, plus ongoing work for new controls and iOS releases. The missing code includes services and native integrations that the preview cannot validate. I recommend adding support only when a real edit needs it.</p>
<p>For Wren, first try one scene and one package in isolation. Its eight packages and custom rendering need separate work. I estimate weeks for that first test and months for broad coverage, with low confidence. I have no evidence for its drawing or gesture fidelity. I do not recommend funding full coverage yet.</p>
<script>for(const section of document.querySelectorAll('section')){{const stack=section.querySelector('.stack'),slider=section.querySelector('input');for(const image of section.querySelectorAll('figure img'))stack.append(image.cloneNode());slider.oninput=()=>stack.lastChild.style.clipPath='inset(0 '+(100-slider.value)+'% 0 0)';slider.oninput()}}</script></html>'''
(a/'findings.html').write_text(page)
