"""Measure saved browser geometry, including the first run before the references."""
from pathlib import Path
import csv, json, sys

base = Path('../artifacts')
source = base / ('two' if '--updated' in sys.argv else 'blind')
with (source / 'comparison.csv').open('w') as stream:
    writer = csv.writer(stream)
    writer.writerow(['screen','role','label','Apple xywh','browser xywh','max error (pt)','within 2'])
    for name in ['machines','backends']:
        refs = json.loads((base/'apple'/'two'/(name+'.json')).read_text())['frames']
        nodes = [line.split() for line in (source/(name+'.txt')).read_text().splitlines()]
        def frames(key,x=None):
            return [list(map(float,row[1:5])) for row in nodes if row[0]==key and (x is None or float(row[1])==x)]
        rows = frames('padding-box',16)
        copies = frames('vstack',68)[::2]
        back, title = frames('BUTTON')[0], frames('H1')[0]
        if name=='machines':
            menus = frames('frame-box',326)
            values = [back,title,rows[0],copies[0],menus[0],rows[1],copies[1],menus[1]]
        else:
            values = [back,frames('toolbar-item')[0],frames('push-button')[0],title,
                      frames('section-block')[0],frames('SUMMARY')[0],rows[-2],copies[0],rows[-1],copies[1]]
        count = 0
        for ref,actual in zip(refs,values,strict=True):
            diff = round(max(abs(a-b) for a,b in zip(ref['frame'],actual)),3)
            count += diff<=2
            writer.writerow([name,ref['role'],ref['label'],ref['frame'],actual,diff,diff<=2])
        print(name,count,len(refs))
