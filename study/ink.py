"""Measure the bounds of ink within separate components on 3x screenshots."""
from pathlib import Path
import json
from PIL import Image
root=Path('../artifacts')
build=Path('../build-cache')
def bounds(im,clip):
    x,y,r,b=[round(n*3) for n in clip]
    pixels=im.crop((x,y,r,b)).convert('L')
    found=pixels.point(lambda gray: 255 if gray<215 else 0).getbbox()
    if found:
        l,t,r,b=found
        return [(l+x)/3,(t+y)/3,(r-l)/3,(b-t)/3]
def measure(name):
    file='design-native' if name=='design' else name
    apple=Image.open(root/'apple'/(file+'.png'))
    ours=Image.open(build/(name+'.png'))
    assert apple.size==ours.size==(1206,2622)
    rows=json.loads((build/(name+'.json')).read_text())
    ink=[]
    def test(label,x,y,right,bottom):
        clip=[x,y,right,bottom]
        a,b=[bounds(im,clip) for im in (apple,ours)]
        if not a or not b:
            ink.append(dict(label=label,expected=a,actual=b,missing=True))
        else:
            d=[j-i for i,j in zip(a,b)]
            ink.append(dict(label=label,expected=a,actual=b,delta=d,max=max(map(abs,d))))
    for row in rows:
        label=row['label']
        x,y,w,h=row['expected']
        a=label.split(' • ')[0]
        if name=='server':
            if label in ('Cancel','Save'):test(label,x+10,y+8,x+w-10,y+h-8)
            elif label!='HTTPS address':test(label,x+2,y+2,x+w-2,y+h-2)
        elif label=='Back':test(a,x+8,y+7,x+w-8,y+h-7)
        elif y<165:test(a,x-3,y-3,x+w+6,y+h+3)
        elif label.startswith('Find'):
            test('Search icon',23,y+4,53,y+h-4)
            test(a,53,y+4,370,y+h-4)
        elif a=='B':
            test('B',17,y+5,40,y+h-5)
            test('Birch',40,y+5,195,y+h-5)
        else:
            testStart=32
            if name=='settings' or label=='Add stage':
                test(a+' icon',25,y+6,63,y+h-6)
                testStart=63
            if label!='Add stage':test(a+' arrow',354,y+4,382,y+h-4)
            if name=='types':
                test(a+' model',221,y+5,354,y+h-5)
            end=220 if name=='types' else 350
            if h>68:
                test(a,testStart,y+6,end,y+41)
                test(a+' detail',testStart,y+41,end,y+h-5)
            else:test(a,testStart,y+5,end,y+h-5)
    (build/(name+'-ink.json')).write_text(json.dumps(ink,indent=2))
    print(name,sum(i.get('max',9)<=2.00001 for i in ink),len(ink))
    for i in ink:
        if i.get('max',9)>2.00001: print(i['label'],[round(v,1) for v in i.get('delta',[])])
for n in ('settings','server','types','design'):measure(n)
