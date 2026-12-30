"""Fixed map from Apple frame order to the saved CSS boxes. Keep repeats in the raw score."""
from pathlib import Path
import csv, json, sys
from PIL import Image
root=Path('../artifacts')
folder=root/('after-five' if '--updated' in sys.argv else 'blind-five')
out=folder/'comparison.csv'
def paint(clip,light=False,cutoff=194):
    x,y,r,b=[round(n*3) for n in clip]
    m=im.crop((x,y,r,b)).convert('L').point(lambda n:255 if (n>185 if light else n<cutoff) else 0).getbbox()
    if not m:return None
    l,t,w,h=m
    return [round(v/3,3) for v in [x+l,y+t,w-l,h-t]]
def round_button():
    # Keep the largest dark component. The container stroke crosses the crop corners.
    area=im.crop((320*3,811*3,369*3,857*3)).convert('L')
    pixels={(x,y) for x in range(area.width) for y in range(area.height) if area.getpixel((x,y))<100}
    largest=[]
    while pixels:
        group=[pixels.pop()]
        for x,y in group:
            for n in ((x+1,y),(x-1,y),(x,y+1),(x,y-1)):
                if n in pixels:pixels.remove(n);group.append(n)
        if len(group)>len(largest):largest=group
    if not largest:return None
    x,y=zip(*largest)
    return [round(n,3) for n in (320+min(x)/3,811+min(y)/3,(max(x)-min(x)+1)/3,(max(y)-min(y)+1)/3)]
def allboxes(key,fn=lambda b:True):
    return [b for k,b,t in nodes if k==key and fn(b)]
def box(*args):
    a=allboxes(*args)
    return a[0] if a else None
def span(prefix,n=0):
    a=[b for k,b,t in nodes if k=='SPAN' and t.startswith(prefix)]
    return a[n] if n<len(a) else None
def wide(key):
    return allboxes(key,lambda b:b[2]>350 and b[0]>10)
def evaluate(refs,values,mode):
    for i,(ref,value) in enumerate(zip(refs,values,strict=True)):
        expected=ref['frame']
        diff=round(max(abs(x-y) for x,y in zip(expected,value)),4) if value else 999
        rows.append([name,mode,i,ref.get('kind',''),ref['label'],expected,value,diff,diff<=2])
total=[]
for name in 'chief manager worker file chat'.split():
    rows=[]
    d=json.loads((root/'apple/five'/('worker-default' if name=='worker' else name)).with_suffix('.json').read_text())
    im=Image.open(folder/(name+'3.png'))
    nodes=[]
    for line in (folder/(name+'.txt')).read_text().splitlines():
        p=line.split(maxsplit=5)
        if len(p)>=5:nodes.append((p[0],list(map(float,p[1:5])),p[5] if len(p)==6 else ''))
    back=box('BUTTON')
    more=box('toolbar-item',lambda b:b[0]>300)
    menu=box('SUMMARY',lambda b:b[1]<110) or box('push-button',lambda b:b[1]<110 and b[0]>300)
    # The browser has separate bar controls. Measure their band from Back down to content.
    bar=[0,back[1],im.width/3,(box('navigation-destination')[1] or box('bar-bottom')[1])-back[1]]
    dots=paint((347,75,381,95))
    field=box('DIV',lambda b:b[1]>800 and b[0]>50)
    add=box('SUMMARY',lambda b:b[1]>790)
    plus=paint((44,818,72,850))
    mic=box('push-button',lambda b:b[0]>300 and b[1]>800)
    glyph=paint((334,823,354,845),True)
    inner=box('overlay-layer',lambda b:b[0]==34 and b[1]>800)
    composer=[inner,add,plus,mic,field,span('Message'),glyph]
    line=[box('push-button',lambda b:b[0]==0 and b[1]>700),span('Idle'),span('›')]
    dock=box('backdrop-layer',lambda b:b[0]==0 and b[1]>750) if name!='chat' else [0,inner[1],im.width/3,im.height/3-inner[1]]
    inks={'Idle':paint((12,770,58,806)),'Chevron':paint((360,770,395,805)),'Avatar with edit badge':paint((15,108,66,161),cutoff=238),'Message':paint((75,815,157,852)),'Microphone button':round_button(),'Add symbol':plus}
    if name in ['chief','manager']:
        title=span('The Boss' if name=='chief' else 'Lake studio')
        recap=span('The poster' if name=='chief' else 'The blue')
        face=box('push-button',lambda b:b[0]<60 and b[1]<150)
        buttons=wide('push-button')
        task=box('navigation-link')
        values=[title,recap,field,add,bar,back,more,back,menu,face,face,title,title,recap,
                buttons[0],span('With you'),span('1'),task,task,paint((30,280,56,335)),span('Lake poster'),buttons[1],paint((30,340,55,383)),span('For later'),span('0'),buttons[2],paint((30,392,55,439)),span('Done'),span('0',1),*line,*composer]
    elif name=='worker':
        title,studio,recap=map(span,['Lake poster','Studio','Check the lake'])
        values=[title,studio,recap,field,add,bar,back,more,back,menu,box('push-button',lambda b:b[0]<50),span('Lake studio'),span('Design'),title,studio,studio,recap]
        marks=allboxes('frame-box',lambda b:b[2:]==[9,9])
        for label,button,mark in zip(['Brief','Sketch','Proof','Print'],wide('push-button'),marks,strict=True):
            values.extend([button,mark,span(label)])
        values.extend(line+composer)
    elif name=='file':
        title=span('Lake poster.md')
        text=[span('Lake poster',1),box('rich-text-run'),span('• Add'),span('• Keep')]
        values=[*text,field,add,bar,title,back,more,menu,back,title,title,menu,dots,*text,*line,*composer]
    else:
        values=[box('scroll-view'),field,add,bar,back,more,menu,back,menu,dots,*composer]
        for j in range(17,len(d['frames']),3):
            s=span(d['frames'][j]['label'][:20])
            def container(key):
                return next((b for b in allboxes(key) if s and b[1]<=s[1] and b[1]+b[3]>=s[1]+1 and (key!='fixed' or b[0]==0)),None)
            values.extend([container('fixed'),container('layout-item'),s])
    evaluate(d['frames'],values,'frame')
    evaluate(d['layoutFrames'],[dock,inner],'layout')
    evaluate(d['pixelBounds'],[inks[r['label']] for r in d['pixelBounds']],'ink')
    total+=rows
    for kind in ['frame','layout','ink']:
        group=[r for r in rows if r[1]==kind]
        print(name,kind,sum(r[-1] for r in group),len(group),max(r[-2] for r in group),[r[2] for r in group if not r[6]])
with out.open('w') as f:
    w=csv.writer(f)
    w.writerow(['Screen','Test','Index','Kind','Label','Apple xywh','Browser xywh','Largest error','Within 2'])
    w.writerows(total)
for kind in ['frame','layout','ink','all']:
    vals=[r for r in total if kind in ['all',r[1]]]
    print(kind,sum(r[-1] for r in vals),len(vals))
