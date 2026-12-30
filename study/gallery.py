"""Make a private contact sheet of the nine destinations after the first twelve."""
from pathlib import Path
import base64
src = Path('../build-cache')
out = Path('../artifacts')
photos = [('staff','Managers and staff'),('boss','The Boss'),('spec','Design skill'),('ar','Archived'),('conn','Connections'),('album','Album'),('custom','Lake studio'),('mem','Self-improving staff'),('channels','Channels')]
def shot(key, name):
    data = base64.b64encode((src/(key+'1.png')).read_bytes()).decode()
    return f'<img alt="{name}" width="402" height="874" src="data:image/png;base64,{data}">'
(out/'more.html').write_text('''<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Nine more Regular Staff screens</title><style>body{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,360px),1fr));margin:0 auto;gap:6px;max-width:1218px;background:#d6d3cf}img{width:100%;height:auto}</style>'''+''.join(shot(*pair) for pair in photos))
