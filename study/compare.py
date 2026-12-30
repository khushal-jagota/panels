"""Private study only. Embed the three captures with their different provenance."""
from pathlib import Path
import base64
a=Path('../artifacts')
def photo(path,name):
    src=base64.b64encode((a/path).read_bytes()).decode()
    return f'<figure><figcaption>{name}</figcaption><img alt="{name}" src="data:image/png;base64,{src}"></figure>'
body='''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Three iPhone screens • First complete run</title>
<style>body{margin:4% auto;padding:0 4%;max-width:1000px;background:#f6f3eb;font:17px/1.5 system-ui;color:#222e2b}
h1{font:500 clamp(32px,5vw,54px)/1.08 Georgia;margin:10px 0}b{color:#246254}p{max-width:70ch}section{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:2%;background:white;padding:2%;border-radius:18px}figure{margin:0}img{width:100%;border-radius:10px;border:1px solid #eee}figcaption{text-align:center;margin-bottom:8px;font-size:clamp(11px,2vw,16px)}h2{margin-bottom:10px}</style>
<b>Regular Staff &nbsp; / &nbsp; First complete run</b>
<h1>Three screens from Swift</h1>
<p>Our browser build takes 6,513 lines from 28 unchanged app files. That counts compiled lines, including branches we did not open. OpenAI ran extracts with 233 distinct unchanged lines. Both use invented data.</p>
<p>Apple and our browser use the full Review card. The browser now uses the app’s Markdown, picture viewer and zoom controls. All 13 measured frames and visible bounds agree within two points at 402 × 874. OpenAI uses the earlier sample. All three columns use different symbols.</p>'''
for title,apple,cloud,web in [('Settings','settings','Settings','four/settings'),('Review','review-native','Poster','review'),('Task types','types','Task-types','four/types'),('Design','design-native','Design','four/design'),('Server','server','Server','four/server')]:
    body+=f'<h2>{title}</h2><section>'+photo('apple/'+apple+'.png','Apple')+photo(cloud+'.png','OpenAI')+photo(web+'.png','Our browser')+'</section>'
(a/'three.html').write_text(body+'</html>')
