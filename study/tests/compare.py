"""Compare complete 402 × 874 browser captures with private Simulator references.

A manifest is a JSON list of name, apple, browser and optional previous paths.
All paths are relative to the manifest. The report names every suspect change.
"""
import argparse
import json
from pathlib import Path
from PIL import Image, ImageChops, ImageStat

def points(path):
    with Image.open(path) as src:
        if src.width*874 != src.height*402:
            raise ValueError(f'Unexpected aspect ratio for {path.name} ({src.size})')
        return src.convert('RGB').resize((402,874),Image.Resampling.LANCZOS)

def compare(apple,browser):
    delta=ImageChops.difference(apple,browser)
    rgb=delta.split()
    worst=ImageChops.lighter(rgb[0],ImageChops.lighter(rgb[1],rgb[2]))
    error=sum(ImageStat.Stat(delta).mean)/3
    return dict(mean=round(error,3),percent=round(100*sum(worst.histogram()[25:])/(apple.width*apple.height),3))

def run(root,case):
    ref=points(root/case['apple'])
    now=points(root/case['browser'])
    stats=compare(ref,now)
    flags=[]
    result=dict(case,current=stats,flags=flags)
    if not now.getbbox() or max(ImageStat.Stat(now).stddev)<2: flags.append('blank')
    if 'previous' in case:
        previous=points(root/case['previous'])
        old=compare(ref,previous)
        result['prior']=old
        # These are review triggers. They are separate from the two-point frame test.
        if stats['percent']>old['percent']+1:flags.append('area')
        if stats['mean']>old['mean']+1:flags.append('color')
        loss=0
        for y in range(0,874-63,32):
            for x in range(0,402-63,32):
                box=(x,y,x+64,y+64)
                target=ref.crop(box)
                prior=compare(target,previous.crop(box))['mean']
                current=compare(target,now.crop(box))['mean']
                if current-prior>loss:
                    loss=current-prior
                    result['region']=[x,y,64,64]
        result['localIncrease']=round(loss,3)
        if loss>12:flags.append('local')
    return result

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('manifest',type=Path)
    parser.add_argument('output',type=Path)
    args=parser.parse_args()
    cases=json.loads(args.manifest.read_text())
    if not cases or len(set(c['name'] for c in cases))!=len(cases):
        raise ValueError('Supply distinct named comparisons.')
    results=[run(args.manifest.parent,case) for case in cases]
    args.output.write_text(json.dumps(results,indent=2))
    flagged=[r['name'] for r in results if r['flags']]
    print(len(results),'pictures checked.',len(flagged),'need inspection.',', '.join(flagged))
    if flagged: raise SystemExit(1)
if __name__=='__main__':main()
