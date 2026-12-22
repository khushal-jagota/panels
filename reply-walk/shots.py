import json,sys,pathlib,shutil
K=pathlib.Path(__file__).parent/'walk'
for n in sys.argv[1:]:
    d=K/'out'/n/'shots'; o=K/'out'/n/'named'; o.mkdir(exist_ok=True)
    for t in json.loads((d/'manifest.json').read_text()):
        for a in t['attachments']:
            name=a['suggestedHumanReadableName'].split('_')[0]
            if a['exportedFileName'].endswith('.png'): shutil.copy(d/a['exportedFileName'], o/(name+'.png')); print(o/(name+'.png'))
